/**
 * \file twdiw-midnight.test.ts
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
  CompactTypeBytes,
  CompactTypeField,
  CompactTypeUnsignedInteger,
  ecMulGenerator,
  JUBJUB_SCALAR_MODULUS,
  jubjubSampleScalar
} from "@midnight-ntwrk/compact-runtime";
import { describe, expect, it } from "vitest";

import {
  credentialTypeId,
  type HolderPrivateState,
  IDENTITY_POINT,
  isClaimedBy,
  MAX_OPERATORS,
  nullifierBinding,
  operatorSlots,
  proofTimeBound,
  pureCircuits,
  TIME_BOUND_GRANULARITY
} from "../src/index.js";
import {
  type DeploymentParameters,
  generateOperatorKeyPair,
  messageFor,
  type OperatorKeyPair,
  type ProveResult,
  randomBytes32,
  signAttestation,
  TwdiwMidnightSimulator
} from "../src/simulator.js";

const NOW = 1_800_000_000;
const EXPIRY = BigInt(NOW + 30 * 24 * 60 * 60);
const VALID_UNTIL = proofTimeBound(BigInt(NOW));
const BYTES32 = new CompactTypeBytes(32);
const UINT64 = new CompactTypeUnsignedInteger(2n ** 64n - 1n, 8);
const CREDENTIAL_TYPE = credentialTypeId("MobilePhoneNumberCredential");
const APP_CONTEXT = new TextEncoder().encode("show-2027-03-presale".padEnd(32, "\0"));
const OTHER_APP_CONTEXT = new TextEncoder().encode("faucet-2027-week-12".padEnd(32, "\0"));
const BINDING = new Uint8Array(32).fill(7);
const OTHER_BINDING = new Uint8Array(32).fill(9);

/** A deployment under test with its operator signing keys. */
interface Fixture {
  readonly operators: readonly OperatorKeyPair[];
  readonly parameters: DeploymentParameters;
  readonly holder: HolderPrivateState;
}

/**
 * Builds a deployment with fresh operators and an unsigned holder.
 *
 * @param count The number of operators.
 * @param threshold The threshold.
 * @param slots The number of slots that get a real key. Slots past count are inactive.
 * @returns The fixture.
 */
function fixture(count: number, threshold: number, slots = count): Fixture {
  const operators = Array.from({ length: slots }, generateOperatorKeyPair);

  return {
    operators,
    parameters: {
      keys: operatorSlots(operators.map((operator) => operator.publicKey)),
      count: BigInt(count),
      threshold: BigInt(threshold),
      credentialType: CREDENTIAL_TYPE,
      deploymentId: randomBytes32()
    },
    holder: { holderSecret: randomBytes32(), seed: randomBytes32(), expiry: EXPIRY, signatures: [] }
  };
}

/**
 * Signs the holder's attestation with the operators in the given slots.
 *
 * @param data The fixture.
 * @param slots The slots whose operators sign.
 * @returns The holder private state with the signatures.
 */
function signedBy(data: Fixture, slots: readonly number[]): HolderPrivateState {
  const message = messageFor(data.parameters, data.holder);
  const signatures = Array.from({ length: MAX_OPERATORS }, (_, slot) => {
    const operator = data.operators[slot];

    return slots.includes(slot) && operator !== undefined ? signAttestation(operator.secretKey, message) : undefined;
  });

  return { ...data.holder, signatures };
}

/**
 * Deploys a fixture with a holder signed by the given slots.
 *
 * @param data The fixture.
 * @param slots The slots whose operators sign.
 * @returns The simulator.
 */
function deploySignedBy(data: Fixture, slots: readonly number[]): Promise<TwdiwMidnightSimulator> {
  return TwdiwMidnightSimulator.deploy(data.parameters, signedBy(data, slots));
}

/**
 * Encodes bytes as lowercase hex.
 *
 * @param bytes The bytes.
 * @returns The hex string.
 */
function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/**
 * Encodes a Bytes<32> value the way the public data carries it, in hex.
 *
 * @param value The value.
 * @returns The hex string.
 */
function bytes32(value: Uint8Array): string {
  return hex(Buffer.concat(BYTES32.toValue(value)));
}

/**
 * Encodes a Uint<64> value the way the public data carries it, in hex.
 *
 * @param value The value.
 * @returns The hex string.
 */
function uint64(value: bigint): string {
  return hex(Buffer.concat(UINT64.toValue(value)));
}

/**
 * Serialises everything a proof call makes public: its public transcript and its output.
 *
 * @param result The proof call result.
 * @returns The public data as a string, with bytes in hex.
 */
function publicDataOf(result: ProveResult): string {
  const { publicTranscript, output } = result.proofData;

  return JSON.stringify([publicTranscript, output], (_key, value: unknown) =>
    value instanceof Uint8Array ? hex(value) : typeof value === "bigint" ? value.toString() : value
  );
}

/**
 * Lists, in the encoding of the public data, the private values a proof must never disclose: the holder
 * secret, seed, holder commitment, attestation message, expiry and signature responses.
 *
 * @param parameters The deployment.
 * @param holder The holder private state.
 * @returns The encoded values.
 */
function privateValuesOf(parameters: DeploymentParameters, holder: HolderPrivateState): string[] {
  const responses = holder.signatures.flatMap((signature) => (signature === undefined ? [] : [signature.response]));

  return [
    bytes32(holder.holderSecret),
    bytes32(holder.seed),
    bytes32(pureCircuits.holderCommitment(holder.holderSecret)),
    bytes32(messageFor(parameters, holder)),
    uint64(holder.expiry),
    holder.expiry.toString(),
    ...responses.map((response) => response.toString())
  ];
}

/**
 * Lists the values of at least four bytes found in serialised public data.
 *
 * @param publicData The public data.
 * @returns The hex values, without duplicates.
 */
function encodedValuesOf(publicData: string): string[] {
  return [...new Set([...publicData.matchAll(/"([0-9a-f]{8,})"/g)].map(([, value]) => value ?? ""))];
}

/**
 * Lists, in the encoding of the public data, the deployment values every proof reads from the ledger: the
 * deployment id, the credential type and the operator key coordinates.
 *
 * @param parameters The deployment.
 * @returns The encoded values.
 */
function deploymentValuesOf(parameters: DeploymentParameters): string[] {
  const field = (value: bigint): string => hex(Buffer.concat(CompactTypeField.toValue(value)));

  return [
    bytes32(parameters.deploymentId),
    bytes32(parameters.credentialType),
    ...parameters.keys.flatMap((key) => [field(key.x), field(key.y)])
  ];
}

describe("constructor", () => {
  it("stores the operator set, threshold, credential type and deployment id", async () => {
    const data = fixture(3, 2);
    const state = (await TwdiwMidnightSimulator.deploy(data.parameters, data.holder)).getLedger();

    expect(state.operatorKeys).toEqual(data.parameters.keys);
    expect(state.operatorCount).toBe(3n);
    expect(state.threshold).toBe(2n);
    expect(state.credentialType).toEqual(CREDENTIAL_TYPE);
    expect(state.deploymentId).toEqual(data.parameters.deploymentId);
    expect(state.nullifiers.isEmpty()).toBe(true);
  });

  it("accepts 1 of 1 and 7 of 7", async () => {
    for (const count of [1, MAX_OPERATORS]) {
      const data = fixture(count, count);

      await expect(TwdiwMidnightSimulator.deploy(data.parameters, data.holder)).resolves.toBeDefined();
    }
  });

  it("rejects a threshold of 0", async () => {
    const data = fixture(3, 0);

    await expect(TwdiwMidnightSimulator.deploy(data.parameters, data.holder)).rejects.toThrow(
      "Threshold must be at least 1"
    );
  });

  it("rejects a threshold above the number of operators", async () => {
    const data = fixture(3, 4);

    await expect(TwdiwMidnightSimulator.deploy(data.parameters, data.holder)).rejects.toThrow(
      "Threshold exceeds the number of operators"
    );
  });

  it("rejects more than 7 operators", async () => {
    const data = fixture(8, 2, MAX_OPERATORS);

    await expect(TwdiwMidnightSimulator.deploy(data.parameters, data.holder)).rejects.toThrow("Too many operators");
  });

  it("rejects the identity point as an active operator key", async () => {
    const data = fixture(3, 2, 2);

    await expect(TwdiwMidnightSimulator.deploy(data.parameters, data.holder)).rejects.toThrow(
      "Operator key must not be the identity point"
    );
  });

  it("rejects an operator listed twice", async () => {
    const data = fixture(3, 2);
    const [first, second] = data.parameters.keys;
    const keys = operatorSlots([first ?? IDENTITY_POINT, second ?? IDENTITY_POINT, first ?? IDENTITY_POINT]);

    await expect(TwdiwMidnightSimulator.deploy({ ...data.parameters, keys }, data.holder)).rejects.toThrow(
      "Operator keys must be distinct"
    );
  });
});

describe("prove", () => {
  it("succeeds with exactly t valid signatures", async () => {
    const data = fixture(5, 3);
    const simulator = await deploySignedBy(data, [0, 2, 4]);

    const { output } = await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);

    expect(output.nullifier).toEqual(
      pureCircuits.nullifier(data.parameters.deploymentId, data.holder.seed, APP_CONTEXT)
    );
    expect(simulator.getLedger().nullifiers.member(output.nullifier)).toBe(true);
    expect(output.binding).toEqual(BINDING);
  });

  it("succeeds with every operator signing", async () => {
    const data = fixture(MAX_OPERATORS, 4);
    const simulator = await deploySignedBy(data, [0, 1, 2, 3, 4, 5, 6]);

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).resolves.toBeDefined();
  });

  it("fails with t - 1 valid signatures", async () => {
    const data = fixture(5, 3);
    const simulator = await deploySignedBy(data, [1, 3]);

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Not enough operator signatures"
    );
    expect(simulator.getLedger().nullifiers.isEmpty()).toBe(true);
  });

  it("does not count a signature from a slot at or after n", async () => {
    const data = fixture(3, 3, 4);
    const simulator = await deploySignedBy(data, [0, 1, 3]);

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Not enough operator signatures"
    );
  });

  it("does not count a signature under the wrong key", async () => {
    const data = fixture(3, 3);
    const outsider = generateOperatorKeyPair();
    const holder = signedBy(data, [0, 1, 2]);
    const signatures = [...holder.signatures];

    signatures[2] = signAttestation(outsider.secretKey, messageFor(data.parameters, data.holder));

    const simulator = await TwdiwMidnightSimulator.deploy(data.parameters, { ...holder, signatures });

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Not enough operator signatures"
    );
  });

  it("does not count one operator's signature placed in another operator's slot", async () => {
    const data = fixture(3, 2);
    const holder = signedBy(data, [0]);
    const signatures = [holder.signatures[0], holder.signatures[0]];
    const simulator = await TwdiwMidnightSimulator.deploy(data.parameters, { ...holder, signatures });

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Not enough operator signatures"
    );
  });

  it.each([
    ["seed", (holder: HolderPrivateState) => ({ ...holder, seed: randomBytes32() })],
    ["expiry", (holder: HolderPrivateState) => ({ ...holder, expiry: holder.expiry + 1n })],
    ["holder commitment", (holder: HolderPrivateState) => ({ ...holder, holderSecret: randomBytes32() })]
  ])("rejects signatures after the %s is changed", async (_, tamper) => {
    const data = fixture(3, 2);
    const simulator = await TwdiwMidnightSimulator.deploy(data.parameters, tamper(signedBy(data, [0, 1, 2])));

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Not enough operator signatures"
    );
  });

  it.each([
    [
      "credential type",
      (parameters: DeploymentParameters) => ({ ...parameters, credentialType: credentialTypeId("Other") })
    ],
    ["deployment id", (parameters: DeploymentParameters) => ({ ...parameters, deploymentId: randomBytes32() })]
  ])("rejects signatures made for another %s", async (_, change) => {
    const data = fixture(3, 2);
    const simulator = await TwdiwMidnightSimulator.deploy(change(data.parameters), signedBy(data, [0, 1, 2]));

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Not enough operator signatures"
    );
  });

  it("refuses an attestation made for another deployment with the same operators and threshold", async () => {
    const data = fixture(3, 2);
    const holder = signedBy(data, [0, 1, 2]);
    const other = { ...data.parameters, deploymentId: randomBytes32() };
    const intended = await TwdiwMidnightSimulator.deploy(data.parameters, holder);
    const replayed = await TwdiwMidnightSimulator.deploy(other, holder);

    await expect(intended.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).resolves.toBeDefined();
    await expect(replayed.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Not enough operator signatures"
    );
    expect(replayed.getLedger().nullifiers.isEmpty()).toBe(true);
  });

  it("accepts a time bound up to the attestation expiry while the block time is before it", async () => {
    const data = fixture(3, 2);
    const simulator = await deploySignedBy(data, [0, 1]);

    await expect(simulator.prove(APP_CONTEXT, BINDING, EXPIRY, Number(EXPIRY) - 1)).resolves.toBeDefined();
  });

  it("rejects a time bound after the attestation expiry", async () => {
    const data = fixture(3, 2);
    const simulator = await deploySignedBy(data, [0, 1]);

    await expect(simulator.prove(APP_CONTEXT, BINDING, EXPIRY + 1n, NOW)).rejects.toThrow(
      "Time bound is after the attestation expiry"
    );
    expect(simulator.getLedger().nullifiers.isEmpty()).toBe(true);
  });

  it("rejects a proof once the block time reaches the time bound", async () => {
    const data = fixture(3, 2);
    const simulator = await deploySignedBy(data, [0, 1]);

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, Number(VALID_UNTIL))).rejects.toThrow(
      "Time bound has passed"
    );
    await expect(simulator.prove(APP_CONTEXT, BINDING, EXPIRY, Number(EXPIRY))).rejects.toThrow(
      "Time bound has passed"
    );
    expect(simulator.getLedger().nullifiers.isEmpty()).toBe(true);
  });

  it("rejects the same seed twice in one app context", async () => {
    const data = fixture(3, 2);
    const simulator = await deploySignedBy(data, [0, 1]);

    await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow("Nullifier already used");
    expect(simulator.getLedger().nullifiers.size()).toBe(1n);
  });

  it("records the binding of the proof for its nullifier", async () => {
    const data = fixture(3, 2);
    const simulator = await deploySignedBy(data, [0, 1]);

    const { output } = await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);
    const state = simulator.getLedger();

    expect(state.nullifiers.lookup(output.nullifier)).toEqual(BINDING);
    expect(nullifierBinding(state, output.nullifier)).toEqual(BINDING);
    expect(isClaimedBy(state, output.nullifier, BINDING)).toBe(true);
    expect(isClaimedBy(state, output.nullifier, OTHER_BINDING)).toBe(false);
  });

  it("refuses a second proof under another binding and keeps the first binding", async () => {
    const data = fixture(3, 2);
    const simulator = await deploySignedBy(data, [0, 1]);

    const { output } = await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);

    await expect(simulator.prove(APP_CONTEXT, OTHER_BINDING, VALID_UNTIL, NOW)).rejects.toThrow(
      "Nullifier already used"
    );
    expect(nullifierBinding(simulator.getLedger(), output.nullifier)).toEqual(BINDING);
    expect(isClaimedBy(simulator.getLedger(), output.nullifier, OTHER_BINDING)).toBe(false);
  });

  it("knows no binding for a nullifier that was never used", async () => {
    const data = fixture(3, 2);
    const simulator = await deploySignedBy(data, [0, 1]);
    const unused = pureCircuits.nullifier(data.parameters.deploymentId, data.holder.seed, APP_CONTEXT);

    expect(nullifierBinding(simulator.getLedger(), unused)).toBeUndefined();
    expect(isClaimedBy(simulator.getLedger(), unused, BINDING)).toBe(false);
  });

  it("rejects the same seed under a new holder secret in the same app context", async () => {
    const data = fixture(3, 2);
    const simulator = await deploySignedBy(data, [0, 1]);

    await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);
    simulator.privateState = signedBy({ ...data, holder: { ...data.holder, holderSecret: randomBytes32() } }, [1, 2]);

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).rejects.toThrow("Nullifier already used");
  });

  it("accepts the same seed in another app context with a different nullifier", async () => {
    const data = fixture(3, 2);
    const simulator = await deploySignedBy(data, [0, 1]);

    const first = await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);
    const second = await simulator.prove(OTHER_APP_CONTEXT, BINDING, VALID_UNTIL, NOW);

    expect(second.output.nullifier).not.toEqual(first.output.nullifier);
    expect(second.output.appContext).toEqual(OTHER_APP_CONTEXT);
    expect(simulator.getLedger().nullifiers.size()).toBe(2n);
  });

  it("discloses only the nullifier, the app context, the binding and the time bound", async () => {
    const data = fixture(3, 2);
    const holder = signedBy(data, [0, 2]);
    const simulator = await TwdiwMidnightSimulator.deploy(data.parameters, holder);
    const before = simulator.getLedger();

    const result = await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);
    const after = simulator.getLedger();
    const nullifier = pureCircuits.nullifier(data.parameters.deploymentId, holder.seed, APP_CONTEXT);
    const publicData = publicDataOf(result);

    expect(result.output).toEqual({ nullifier, appContext: APP_CONTEXT, binding: BINDING });
    expect([...after.nullifiers]).toEqual([[nullifier, BINDING]]);
    expect(after.operatorKeys).toEqual(before.operatorKeys);
    expect(after.threshold).toBe(before.threshold);
    expect(publicData).toContain(bytes32(nullifier));
    expect(publicData).toContain(bytes32(BINDING));
    expect(publicData).toContain(uint64(VALID_UNTIL));

    for (const secret of privateValuesOf(data.parameters, holder)) {
      expect(publicData).not.toContain(secret);
    }
  });

  it("keeps two proofs from one attestation unlinkable across app contexts", async () => {
    const data = fixture(3, 2);
    const holder = signedBy(data, [0, 1]);
    const simulator = await TwdiwMidnightSimulator.deploy(data.parameters, holder);
    const later = NOW + 9 * 24 * 60 * 60;
    const otherBound = proofTimeBound(BigInt(later));

    const first = await simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW);
    const second = await simulator.prove(OTHER_APP_CONTEXT, OTHER_BINDING, otherBound, later);
    const firstData = publicDataOf(first);
    const secondData = publicDataOf(second);
    const firstValues = [bytes32(first.output.nullifier), bytes32(APP_CONTEXT), bytes32(BINDING), uint64(VALID_UNTIL)];
    const secondValues = [
      bytes32(second.output.nullifier),
      bytes32(OTHER_APP_CONTEXT),
      bytes32(OTHER_BINDING),
      uint64(otherBound)
    ];

    expect(otherBound).not.toBe(VALID_UNTIL);
    expect(first.output.nullifier).not.toEqual(second.output.nullifier);

    for (const value of firstValues) {
      expect(firstData).toContain(value);
      expect(secondData).not.toContain(value);
    }

    for (const value of secondValues) {
      expect(secondData).toContain(value);
      expect(firstData).not.toContain(value);
    }

    for (const secret of privateValuesOf(data.parameters, holder)) {
      expect(firstData).not.toContain(secret);
      expect(secondData).not.toContain(secret);
    }
    const shared = encodedValuesOf(secondData).filter((value) => encodedValuesOf(firstData).includes(value));

    expect(shared.filter((value) => !deploymentValuesOf(data.parameters).includes(value))).toEqual([]);
  });
});

describe("pure circuits", () => {
  it("computes the Schnorr challenge that the contract verifies", async () => {
    const data = fixture(1, 1);
    const [operator] = data.operators;

    if (operator === undefined) {
      throw new Error("Missing operator");
    }

    const message = messageFor(data.parameters, data.holder);
    const nonce = jubjubSampleScalar();
    const announcement = ecMulGenerator(nonce);
    const challenge = pureCircuits.schnorrChallenge(announcement, operator.publicKey, message);
    const response = (nonce + challenge * operator.secretKey) % JUBJUB_SCALAR_MODULUS;
    const simulator = await TwdiwMidnightSimulator.deploy(data.parameters, {
      ...data.holder,
      signatures: [{ announcement, response }]
    });

    await expect(simulator.prove(APP_CONTEXT, BINDING, VALID_UNTIL, NOW)).resolves.toBeDefined();
  });

  it("derives a seed that depends on both point coordinates", () => {
    const point = ecMulGenerator(jubjubSampleScalar());

    expect(pureCircuits.deriveSeed(point)).toEqual(pureCircuits.deriveSeed({ ...point }));
    expect(pureCircuits.deriveSeed(point)).not.toEqual(pureCircuits.deriveSeed(ecMulGenerator(jubjubSampleScalar())));
  });

  it("hashes a phone number to a fixed point that differs between numbers", () => {
    const phone = new TextEncoder().encode("0912345678".padEnd(32, "\0"));
    const other = new TextEncoder().encode("0912345679".padEnd(32, "\0"));

    expect(pureCircuits.hashPhoneNumber(phone)).toEqual(pureCircuits.hashPhoneNumber(phone));
    expect(pureCircuits.hashPhoneNumber(phone)).not.toEqual(pureCircuits.hashPhoneNumber(other));
    expect(pureCircuits.hashPhoneNumber(phone)).not.toEqual(IDENTITY_POINT);
  });

  it("separates the holder commitment from the other hashes", () => {
    const value = randomBytes32();

    expect(pureCircuits.holderCommitment(value)).not.toEqual(pureCircuits.nullifier(value, value, new Uint8Array(32)));
    expect(pureCircuits.holderCommitment(value)).toHaveLength(32);
  });

  it("binds the nullifier to the deployment", () => {
    const seed = randomBytes32();

    expect(pureCircuits.nullifier(randomBytes32(), seed, APP_CONTEXT)).not.toEqual(
      pureCircuits.nullifier(randomBytes32(), seed, APP_CONTEXT)
    );
  });
});

describe("operatorSlots", () => {
  it("fills the remaining slots with the identity point", () => {
    const key = generateOperatorKeyPair().publicKey;

    expect(operatorSlots([key])).toEqual([key, ...Array.from({ length: 6 }, () => IDENTITY_POINT)]);
  });

  it("rejects more keys than slots", () => {
    const keys = Array.from({ length: 8 }, () => generateOperatorKeyPair().publicKey);

    expect(() => operatorSlots(keys)).toThrow("At most 7 operators are supported, got 8");
  });
});

describe("proofTimeBound", () => {
  it("rounds up to the next granularity step and adds one step of margin", () => {
    const hour = TIME_BOUND_GRANULARITY;

    expect(proofTimeBound(10n * hour)).toBe(11n * hour);
    expect(proofTimeBound(10n * hour + 1n)).toBe(12n * hour);
    expect(proofTimeBound(11n * hour - 1n)).toBe(12n * hour);
    expect(proofTimeBound(95n, 10n)).toBe(110n);
  });

  it("gives the same bound to every proof made within one step", () => {
    expect(proofTimeBound(BigInt(NOW) + 1n)).toBe(proofTimeBound(BigInt(NOW) + TIME_BOUND_GRANULARITY - 1n));
  });

  it("rejects a non-positive granularity and a negative time", () => {
    expect(() => proofTimeBound(BigInt(NOW), 0n)).toThrow("Granularity must be positive, got 0");
    expect(() => proofTimeBound(-1n)).toThrow("Time must not be negative, got -1");
  });
});

describe("credentialTypeId", () => {
  it("is deterministic and depends on the name", () => {
    expect(credentialTypeId("A")).toEqual(credentialTypeId("A"));
    expect(credentialTypeId("A")).not.toEqual(credentialTypeId("B"));
    expect(credentialTypeId("A")).toHaveLength(32);
  });
});
