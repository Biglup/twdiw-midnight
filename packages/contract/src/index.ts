/**
 * \file index.ts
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

import { CompactTypeBytes, type JubjubPoint, persistentHash } from "@midnight-ntwrk/compact-runtime";

import type { Ledger } from "./managed/twdiw-midnight/contract/index.js";
import { MAX_OPERATORS } from "./witnesses.js";

export {
  Contract,
  ledger,
  pureCircuits,
  type ImpureCircuits,
  type JubjubSchnorrSignature,
  type Ledger,
  type Maybe,
  type ProofOutput,
  type PureCircuits,
  type Witnesses
} from "./managed/twdiw-midnight/contract/index.js";
export { isJubjubSubgroupPoint } from "./jubjub.js";
export { MAX_OPERATORS, witnesses, type HolderPrivateState } from "./witnesses.js";

/** Default granularity, in seconds, of the public time bound of a proof. */
export const TIME_BOUND_GRANULARITY = 3600n;

/** The identity point of the Jubjub curve, used to fill operator slots that are not active. */
export const IDENTITY_POINT: JubjubPoint = { x: 0n, y: 1n };

/**
 * Computes the credential type identifier the contract stores: the persistent hash of the UTF-8 type name.
 *
 * @param name The credential type name.
 * @returns The 32-byte identifier.
 */
export function credentialTypeId(name: string): Uint8Array {
  const bytes = new TextEncoder().encode(name);

  return persistentHash(new CompactTypeBytes(bytes.length), bytes);
}

/**
 * Lays out operator keys in the fixed number of slots the constructor expects. Slots after the given keys
 * hold the identity point and are never active.
 *
 * @param keys The operator signing keys, in slot order.
 * @returns The keys followed by identity points, MAX_OPERATORS entries in total.
 * @throws {Error} If there are more keys than slots.
 */
export function operatorSlots(keys: readonly JubjubPoint[]): JubjubPoint[] {
  if (keys.length > MAX_OPERATORS) {
    throw new Error(`At most ${String(MAX_OPERATORS)} operators are supported, got ${String(keys.length)}`);
  }

  return [...keys, ...Array.from({ length: MAX_OPERATORS - keys.length }, () => IDENTITY_POINT)];
}

/**
 * Chooses the public time bound of a proof: the current time rounded up to the next multiple of the
 * granularity, plus one more granularity step as a margin for the transaction to reach a block. The bound
 * reveals only roughly when the proof was made, so proofs made from the same attestation for different app
 * contexts cannot be linked through it. It must not be later than the attestation expiry; if it is, the
 * holder needs a fresh attestation.
 *
 * @param now The current time in seconds since the Unix epoch.
 * @param granularity The rounding step in seconds. Defaults to one hour.
 * @returns The time bound in seconds since the Unix epoch.
 * @throws {Error} If the granularity is not positive or the time is negative.
 */
export function proofTimeBound(now: bigint, granularity: bigint = TIME_BOUND_GRANULARITY): bigint {
  if (granularity <= 0n) {
    throw new Error(`Granularity must be positive, got ${String(granularity)}`);
  }

  if (now < 0n) {
    throw new Error(`Time must not be negative, got ${String(now)}`);
  }

  return ((now + granularity - 1n) / granularity + 1n) * granularity;
}

/**
 * Returns the binding the ledger recorded for a nullifier, that is the binding of the proof that used it.
 *
 * @param state The ledger of the contract.
 * @param nullifier The 32-byte nullifier.
 * @returns The 32-byte binding, or undefined if the nullifier has not been used.
 */
export function nullifierBinding(state: Ledger, nullifier: Uint8Array): Uint8Array | undefined {
  return state.nullifiers.member(nullifier) ? state.nullifiers.lookup(nullifier) : undefined;
}

/**
 * Tells whether a reported nullifier was recorded by a proof made under the given binding. An app accepts a
 * nullifier only if this holds for the binding it expects, such as one derived from the user's address or its
 * own session id.
 *
 * @param state The ledger of the contract.
 * @param nullifier The 32-byte nullifier.
 * @param binding The 32-byte binding the app expects.
 * @returns True if the ledger maps the nullifier to that binding.
 */
export function isClaimedBy(state: Ledger, nullifier: Uint8Array, binding: Uint8Array): boolean {
  const recorded = nullifierBinding(state, nullifier);

  return (
    recorded !== undefined &&
    recorded.length === binding.length &&
    recorded.every((byte, index) => byte === binding[index])
  );
}
