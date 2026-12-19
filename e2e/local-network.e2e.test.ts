/**
 * \file local-network.e2e.test.ts
 *
 * \author angel.castillo
 *
 * Copyright 2026 Biglup Labs
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import {
  type AppProof,
  appContext,
  type Attestation,
  claimBinding,
  createHolder,
  proveForApp,
  requestAttestation,
  witnessesFor
} from "@biglup/twdiw-midnight-client";
import {
  credentialTypeId,
  type HolderPrivateState,
  isClaimedBy,
  nullifierBinding,
  proofTimeBound
} from "@biglup/twdiw-midnight-contract";
import {
  type ConnectedWallet,
  connectWallet,
  createProviders,
  findHolderContract,
  HolderContract,
  type HolderContractHandle,
  LOCAL_DEV_SEED,
  LOCAL_NETWORK,
  readLedger,
  type TwdiwMidnightProviders
} from "@biglup/twdiw-midnight-contract/deploy";
import { runDeployCli } from "@biglup/twdiw-midnight-contract/deploy-cli";
import {
  createPresentation,
  createStatusList,
  currentTime,
  DEFAULT_CREDENTIAL_TYPE,
  DEFAULT_PHONE_CLAIM,
  issueCredential,
  statusListKeySet,
  statusListUrl,
  TEST_ISSUER_BASE,
  TEST_ISSUER_KEY
} from "@biglup/twdiw-midnight-fixtures";
import {
  DEPLOYMENT_FILE,
  generateDeployment,
  type GeneratedDeployment,
  Operator,
  runCli,
  type RunningServer,
  startOperatorServer,
  type StatusFetcher,
  writeDeployment
} from "@biglup/twdiw-midnight-operator";
import { createUnprovenCallTx, ProviderFailedError, submitTx } from "@midnightntwrk/midnight-js-contracts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/** The audience the presentations are made for. */
const AUDIENCE = "https://verifier.example/api/oidvp/response";

/** The address of the trusted status list key set of the fixture issuer. */
const STATUS_KEYS_URL = TEST_ISSUER_BASE + "api/keys";

/** The identifier the contract handle reads the holder's attestation from. */
const PRIVATE_STATE_ID = "holder";

/** The app context of the pre-sale. */
const PRESALE = "show-2027-03-presale";

/** Another app context the same attestation proves to. */
const OTHER_DROP = "drop-2027-04-limited";

/** The app context a client that skips the local nullifier check claims twice. */
const FAUCET = "faucet-2027-05-daily";

/** The binding of the holder's claims: the app session the proofs are reported under. */
const HOLDER_BINDING = claimBinding("session-holder");

/** The binding of an observer that copies the holder's claim under its own session. */
const OBSERVER_BINDING = claimBinding("session-observer");

/** How the node refuses a transaction whose guaranteed part reads a ledger value other than the one it was built on. */
const NODE_REFUSAL = "1010: Invalid Transaction: Custom error: 104";

/**
 * Serves the fixture issuer's status list and key set from memory, so the operators check revocation
 * without contacting anything.
 *
 * @param url The requested address.
 * @returns The served text.
 */
const fetchStatus: StatusFetcher = (url) => {
  if (url === STATUS_KEYS_URL) {
    return Promise.resolve(statusListKeySet());
  }

  if (url === statusListUrl(DEFAULT_CREDENTIAL_TYPE)) {
    return Promise.resolve(createStatusList({ now: currentTime() }));
  }

  return Promise.reject(new Error("Not found"));
};

/**
 * Wraps the proof provider of a provider set to record how long each proof takes.
 *
 * @param providers The providers.
 * @param durations Receives the duration of each proof in milliseconds.
 * @returns The providers with the timed proof provider.
 */
function timeProofs(providers: TwdiwMidnightProviders, durations: number[]): TwdiwMidnightProviders {
  const { proofProvider } = providers;

  return {
    ...providers,
    proofProvider: {
      supportedEras: proofProvider.supportedEras,
      proveTx: async (tx, config) => {
        const start = performance.now();

        try {
          return await proofProvider.proveTx(tx, config);
        } finally {
          durations.push(performance.now() - start);
        }
      }
    }
  };
}

/**
 * Runs the prove circuit locally against the current ledger and builds the unproven call transaction,
 * without proving or submitting it. Two claims built this way before either is submitted carry the same
 * nullifier, as a client that skips the local check would send them.
 *
 * @param providers The holder's providers, with the attestation stored under the private state identifier.
 * @param contractAddress The address of the contract.
 * @param context The 32-byte app context.
 * @param binding The 32-byte binding of the claimant.
 * @returns The unproven call transaction and the nullifier it publishes.
 */
async function buildClaim(
  providers: TwdiwMidnightProviders,
  contractAddress: string,
  context: Uint8Array,
  binding: Uint8Array
) {
  const call = await createUnprovenCallTx(providers, {
    compiledContract: HolderContract,
    contractAddress,
    circuitId: "prove",
    args: [context, binding, proofTimeBound(BigInt(Math.floor(Date.now() / 1000)))],
    privateStateId: PRIVATE_STATE_ID
  });

  return { unprovenTx: call.private.unprovenTx, nullifier: call.private.result.nullifier };
}

/**
 * Lists the messages of an error and of each error in its cause chain, outermost first.
 *
 * @param error The error.
 * @returns The messages.
 */
function causeMessages(error: unknown): string[] {
  const messages: string[] = [];

  for (let current = error; current instanceof Error; current = current.cause) {
    messages.push(current.message);
  }

  return messages;
}

describe("a 2 of 3 deployment on a local Midnight network", () => {
  const proofDurations: number[] = [];
  let directory: string;
  let generated: GeneratedDeployment;
  let servers: RunningServer[] = [];
  let wallet: ConnectedWallet | undefined;
  let providers: TwdiwMidnightProviders;
  let contractAddress: string;
  let expectedDeployment = "";
  let attestation: Attestation;
  let contract: HolderContractHandle;
  let presaleProof: AppProof;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), "twdiw-midnight-e2e-"));
    generated = generateDeployment({
      count: 3,
      threshold: 2,
      acceptedIssuers: [TEST_ISSUER_KEY.did],
      audience: AUDIENCE,
      statusListKeys: STATUS_KEYS_URL,
      credentialType: DEFAULT_CREDENTIAL_TYPE,
      phoneClaim: DEFAULT_PHONE_CLAIM,
      lifetimeSeconds: 30 * 86_400,
      basePort: 0
    });
    await writeDeployment(directory, generated);
    await runCli(["digest", "--deployment", DEPLOYMENT_FILE], {
      stdout: (text) => {
        expectedDeployment += text.trim();
      },
      stderr: () => undefined,
      env: {},
      cwd: directory
    });
    servers = await Promise.all(
      generated.configs.map(async (config) =>
        startOperatorServer(await Operator.create(config, { fetchStatus }), { port: 0, log: () => undefined })
      )
    );
  });

  afterAll(async () => {
    await Promise.all(servers.map((server) => server.close()));
    await wallet?.close();
    await rm(directory, { recursive: true, force: true });

    if (proofDurations.length > 0) {
      process.stdout.write(
        `Proof durations in ms: ${proofDurations.map((duration) => duration.toFixed(0)).join(", ")}\n`
      );
    }
  });

  it("deploys the contract from the keygen deployment file with the deploy command line", async () => {
    const started = performance.now();

    contractAddress = await runDeployCli(["--deployment", DEPLOYMENT_FILE], {
      stdout: () => undefined,
      env: {},
      cwd: directory
    });
    process.stdout.write(`Deployment took ${(performance.now() - started).toFixed(0)} ms\n`);

    wallet = await connectWallet(LOCAL_NETWORK, LOCAL_DEV_SEED);
    providers = timeProofs(createProviders<HolderPrivateState>(wallet.provider, LOCAL_NETWORK), proofDurations);

    const state = await readLedger(providers, contractAddress);

    expect(state.operatorCount).toBe(3n);
    expect(state.threshold).toBe(2n);
    expect(state.operatorKeys.slice(0, 3)).toEqual(generated.deployment.operators.map((entry) => entry.signingKey));
    expect(state.credentialType).toEqual(credentialTypeId(DEFAULT_CREDENTIAL_TYPE));
    expect(state.deploymentId).toEqual(generated.deployment.deploymentId);
    expect(state.nullifiers.isEmpty()).toBe(true);
  });

  it("obtains an attestation from the operators with a fixture presentation", async () => {
    const holder = createHolder();
    const timestamp = currentTime();
    const presentation = createPresentation({
      credentials: [issueCredential({ now: timestamp })],
      audience: AUDIENCE,
      nonce: holder.nonceFor(generated.deployment.deploymentId, timestamp),
      now: timestamp
    });

    attestation = await requestAttestation({
      operators: servers.map((server) => server.url),
      expectedDeployment,
      holder,
      presentation,
      timestamp
    });

    expect(attestation.deploymentId).toEqual(generated.deployment.deploymentId);
    expect(attestation.signatures.filter((signature) => signature !== undefined).length).toBeGreaterThanOrEqual(2);
  });

  it("proves for the pre-sale and records the nullifier", async () => {
    contract = await findHolderContract(providers, contractAddress, PRIVATE_STATE_ID, witnessesFor(attestation));

    const started = performance.now();

    presaleProof = await proveForApp({
      attestation,
      appContext: appContext(PRESALE),
      binding: HOLDER_BINDING,
      contract,
      providers,
      privateStateId: PRIVATE_STATE_ID
    });
    process.stdout.write(`Proving for the pre-sale took ${(performance.now() - started).toFixed(0)} ms end to end\n`);

    const state = await readLedger(providers, contractAddress);

    expect(presaleProof.appContext).toEqual(appContext(PRESALE));
    expect(presaleProof.binding).toEqual(HOLDER_BINDING);
    expect(state.nullifiers.member(presaleProof.nullifier)).toBe(true);
    expect(nullifierBinding(state, presaleProof.nullifier)).toEqual(HOLDER_BINDING);
    expect(isClaimedBy(state, presaleProof.nullifier, OBSERVER_BINDING)).toBe(false);
    expect(state.nullifiers.size()).toBe(1n);
  });

  it("refuses a second proof with the same attestation for the pre-sale under another binding", async () => {
    await expect(
      proveForApp({
        attestation,
        appContext: appContext(PRESALE),
        binding: OBSERVER_BINDING,
        contract,
        providers,
        privateStateId: PRIVATE_STATE_ID
      })
    ).rejects.toThrow("Nullifier already used");

    const state = await readLedger(providers, contractAddress);

    expect(state.nullifiers.size()).toBe(1n);
    expect(isClaimedBy(state, presaleProof.nullifier, HOLDER_BINDING)).toBe(true);
  });

  it("proves for another app context with a nullifier that differs", async () => {
    const proof = await proveForApp({
      attestation,
      appContext: appContext(OTHER_DROP),
      binding: HOLDER_BINDING,
      contract,
      providers,
      privateStateId: PRIVATE_STATE_ID
    });
    const state = await readLedger(providers, contractAddress);

    expect(proof.nullifier).not.toEqual(presaleProof.nullifier);
    expect(isClaimedBy(state, proof.nullifier, HOLDER_BINDING)).toBe(true);
    expect(state.nullifiers.size()).toBe(2n);
  });

  it("refuses on chain a claim whose nullifier was recorded after it was built", async () => {
    const first = await buildClaim(providers, contractAddress, appContext(FAUCET), HOLDER_BINDING);
    const replay = await buildClaim(providers, contractAddress, appContext(FAUCET), OBSERVER_BINDING);

    expect(replay.nullifier).toEqual(first.nullifier);

    await submitTx(providers, { unprovenTx: first.unprovenTx, circuitId: "prove" });
    expect((await readLedger(providers, contractAddress)).nullifiers.member(first.nullifier)).toBe(true);

    const started = performance.now();
    const refusal = await submitTx(providers, { unprovenTx: replay.unprovenTx, circuitId: "prove" }).catch(
      (error: unknown) => error
    );
    process.stdout.write(`Submitting the replayed claim took ${(performance.now() - started).toFixed(0)} ms\n`);

    expect(refusal).toBeInstanceOf(ProviderFailedError);
    expect(causeMessages(refusal).join("\n")).toContain(NODE_REFUSAL);
    const state = await readLedger(providers, contractAddress);

    expect(state.nullifiers.size()).toBe(3n);
    expect(isClaimedBy(state, first.nullifier, HOLDER_BINDING)).toBe(true);
  });
});
