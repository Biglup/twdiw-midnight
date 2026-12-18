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
  createHolder,
  proveForApp,
  requestAttestation,
  witnessesFor
} from "@biglup/twdiw-midnight-client";
import { credentialTypeId, type HolderPrivateState } from "@biglup/twdiw-midnight-contract";
import {
  type ConnectedWallet,
  connectWallet,
  createProviders,
  findHolderContract,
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
  type RunningServer,
  startOperatorServer,
  type StatusFetcher,
  writeDeployment
} from "@biglup/twdiw-midnight-operator";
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

describe("a 2 of 3 deployment on a local Midnight network", () => {
  const proofDurations: number[] = [];
  let directory: string;
  let generated: GeneratedDeployment;
  let servers: RunningServer[] = [];
  let wallet: ConnectedWallet | undefined;
  let providers: TwdiwMidnightProviders;
  let contractAddress: string;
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
      contract,
      providers,
      privateStateId: PRIVATE_STATE_ID
    });
    process.stdout.write(`Proving for the pre-sale took ${(performance.now() - started).toFixed(0)} ms end to end\n`);

    const state = await readLedger(providers, contractAddress);

    expect(presaleProof.appContext).toEqual(appContext(PRESALE));
    expect(state.nullifiers.member(presaleProof.nullifier)).toBe(true);
    expect(state.nullifiers.size()).toBe(1n);
  });

  it("refuses a second proof with the same attestation for the pre-sale", async () => {
    await expect(
      proveForApp({
        attestation,
        appContext: appContext(PRESALE),
        contract,
        providers,
        privateStateId: PRIVATE_STATE_ID
      })
    ).rejects.toThrow("Nullifier already used");

    expect((await readLedger(providers, contractAddress)).nullifiers.size()).toBe(1n);
  });

  it("proves for another app context with a nullifier that differs", async () => {
    const proof = await proveForApp({
      attestation,
      appContext: appContext(OTHER_DROP),
      contract,
      providers,
      privateStateId: PRIVATE_STATE_ID
    });
    const state = await readLedger(providers, contractAddress);

    expect(proof.nullifier).not.toEqual(presaleProof.nullifier);
    expect(state.nullifiers.member(proof.nullifier)).toBe(true);
    expect(state.nullifiers.size()).toBe(2n);
  });
});
