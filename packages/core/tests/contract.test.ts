/**
 * \file contract.test.ts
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
  credentialTypeId,
  type HolderPrivateState,
  type JubjubSchnorrSignature,
  MAX_OPERATORS,
  operatorSlots,
  proofTimeBound
} from "@biglup/twdiw-midnight-contract";
import { type DeploymentParameters, TwdiwMidnightSimulator } from "@biglup/twdiw-midnight-contract/simulator";
import { describe, expect, it } from "vitest";

import {
  attestationMessage,
  dealPrfKey,
  evaluatePartial,
  generateHolderSecret,
  generateSigningKeyPair,
  holderCommitment,
  nullifier,
  seedFromPartials,
  signAttestation,
  type SigningKeyPair,
  verifyAttestationSignature
} from "../src/index.js";

const NOW = 1_800_000_000;
const EXPIRY = BigInt(NOW + 30 * 24 * 60 * 60);
const VALID_UNTIL = proofTimeBound(BigInt(NOW));
const APP_CONTEXT = new TextEncoder().encode("show-2027-03-presale".padEnd(32, "\0"));
const OTHER_APP_CONTEXT = new TextEncoder().encode("faucet-2027-week-12".padEnd(32, "\0"));
const BINDING = new Uint8Array(32).fill(7);

/** A deployment of n operators that hold both a signing key and a share of the PRF key. */
interface Deployment {
  readonly signers: readonly SigningKeyPair[];
  readonly deal: ReturnType<typeof dealPrfKey>;
  readonly parameters: DeploymentParameters;
}

/**
 * Sets up a deployment: signing keys for every operator, a dealt PRF key and the constructor arguments.
 *
 * @param count The number of operators n.
 * @param threshold The threshold t.
 * @returns The deployment.
 */
function deployment(count: number, threshold: number): Deployment {
  const signers = Array.from({ length: count }, generateSigningKeyPair);

  return {
    signers,
    deal: dealPrfKey(count, threshold),
    parameters: {
      keys: operatorSlots(signers.map((signer) => signer.publicKey)),
      count: BigInt(count),
      threshold: BigInt(threshold),
      credentialType: credentialTypeId("MobilePhoneNumberCard"),
      deploymentId: generateHolderSecret()
    }
  };
}

/**
 * Runs the attestation flow with core: the operators in the given slots evaluate their PRF shares on the
 * phone number, each checks every partial and derives the seed, and each signs the attestation message.
 *
 * @param setup The deployment.
 * @param holderSecret The holder secret.
 * @param phoneNumber The phone number as the credential writes it.
 * @param slots The slots of the operators that take part.
 * @returns The holder private state.
 */
function attest(
  setup: Deployment,
  holderSecret: Uint8Array,
  phoneNumber: string,
  slots: readonly number[]
): HolderPrivateState {
  const partials = slots.map((slot) => {
    const share = setup.deal.shares[slot];

    if (share === undefined) {
      throw new Error(`No share for slot ${String(slot)}`);
    }

    return evaluatePartial(share, phoneNumber);
  });
  const seed = seedFromPartials(setup.deal.publicShares, setup.deal.threshold, phoneNumber, partials);
  const message = attestationMessage({
    deploymentId: setup.parameters.deploymentId,
    holderCommitment: holderCommitment(holderSecret),
    seed,
    expiry: EXPIRY,
    credentialType: setup.parameters.credentialType
  });
  const signatures = Array.from({ length: MAX_OPERATORS }, (_, slot): JubjubSchnorrSignature | undefined => {
    const signer = setup.signers[slot];

    if (!slots.includes(slot) || signer === undefined) {
      return undefined;
    }

    expect(seedFromPartials(setup.deal.publicShares, setup.deal.threshold, phoneNumber, partials)).toEqual(seed);

    const signature = signAttestation(signer.secretKey, message);

    expect(verifyAttestationSignature(signer.publicKey, message, signature)).toBe(true);

    return signature;
  });

  return { holderSecret, seed, expiry: EXPIRY, signatures };
}

describe("core with the contract simulator", () => {
  it("accepts an attestation signed by t of n operators and discloses the nullifier core computes", async () => {
    const setup = deployment(3, 2);
    const holder = attest(setup, generateHolderSecret(), "0900000000", [0, 2]);
    const simulator = await TwdiwMidnightSimulator.deploy(setup.parameters, holder);
    const { output } = await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);

    expect(output.nullifier).toEqual(nullifier(setup.parameters.deploymentId, holder.seed, APP_CONTEXT));
    expect(
      simulator.getLedger().nullifiers.member(nullifier(setup.parameters.deploymentId, holder.seed, APP_CONTEXT))
    ).toBe(true);
  });

  it("accepts every choice of t of n operators", async () => {
    const setup = deployment(4, 3);

    for (const slots of [
      [0, 1, 2],
      [0, 1, 3],
      [0, 2, 3],
      [1, 2, 3]
    ]) {
      const holder = attest(setup, generateHolderSecret(), "0900000000", slots);
      const simulator = await TwdiwMidnightSimulator.deploy(setup.parameters, holder);

      await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).resolves.toBeDefined();
    }
  });

  it("accepts 1 of 1 and 7 of 7", async () => {
    for (const [count, threshold] of [
      [1, 1],
      [MAX_OPERATORS, MAX_OPERATORS]
    ] as const) {
      const setup = deployment(count, threshold);
      const slots = Array.from({ length: count }, (_, slot) => slot);
      const simulator = await TwdiwMidnightSimulator.deploy(
        setup.parameters,
        attest(setup, generateHolderSecret(), "0900000000", slots)
      );

      await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).resolves.toBeDefined();
    }
  });

  it("rejects an attestation with fewer than t signatures", async () => {
    const setup = deployment(3, 2);
    const holder = attest(setup, generateHolderSecret(), "0900000000", [0, 1]);
    const simulator = await TwdiwMidnightSimulator.deploy(setup.parameters, {
      ...holder,
      signatures: holder.signatures.map((signature, slot) => (slot === 1 ? undefined : signature))
    });

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Not enough operator signatures"
    );
  });

  it("refuses an attestation made for another deployment with the same operators and threshold", async () => {
    const setup = deployment(3, 2);
    const holder = attest(setup, generateHolderSecret(), "0900000000", [0, 1]);
    const other = { ...setup.parameters, deploymentId: generateHolderSecret() };
    const intended = await TwdiwMidnightSimulator.deploy(setup.parameters, holder);
    const replayed = await TwdiwMidnightSimulator.deploy(other, holder);

    await expect(intended.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).resolves.toBeDefined();
    await expect(replayed.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Not enough operator signatures"
    );
  });

  it("gives one phone number one nullifier per app context whatever operators and holder secret", async () => {
    const setup = deployment(3, 2);
    const first = attest(setup, generateHolderSecret(), "0900000000", [0, 1]);
    const second = attest(setup, generateHolderSecret(), "+886 900 000 000", [1, 2]);

    expect(second.seed).toEqual(first.seed);

    const simulator = await TwdiwMidnightSimulator.deploy(setup.parameters, first);

    await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);
    simulator.privateState = second;

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow("Nullifier already used");

    const { output } = await simulator.prove(OTHER_APP_CONTEXT, BINDING, VALID_UNTIL, NOW);

    expect(output.nullifier).toEqual(nullifier(setup.parameters.deploymentId, second.seed, OTHER_APP_CONTEXT));
  });

  it("gives different phone numbers different nullifiers", async () => {
    const setup = deployment(3, 2);
    const first = attest(setup, generateHolderSecret(), "0900000000", [0, 1]);
    const second = attest(setup, generateHolderSecret(), "0900000001", [0, 1]);
    const simulator = await TwdiwMidnightSimulator.deploy(setup.parameters, first);

    await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);
    simulator.privateState = second;

    const { output } = await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);

    expect(output.nullifier).not.toEqual(nullifier(setup.parameters.deploymentId, first.seed, APP_CONTEXT));
  });
});
