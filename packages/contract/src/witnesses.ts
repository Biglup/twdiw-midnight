/**
 * \file witnesses.ts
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

import type { JubjubSchnorrSignature, Maybe, Witnesses } from "./managed/twdiw-midnight/contract/index.js";

/** Maximum number of operator slots the contract holds. */
export const MAX_OPERATORS = 7;

/**
 * What the holder keeps on the device and feeds to the circuit. None of it reaches the ledger.
 */
export interface HolderPrivateState {
  /** The 32-byte secret behind the holder commitment. */
  readonly holderSecret: Uint8Array;
  /** The 32-byte seed the operators derived from the holder's phone number. */
  readonly seed: Uint8Array;
  /**
   * Time, in seconds since the Unix epoch, after which the attestation is no longer accepted. It is never
   * disclosed: a proof only shows a public time bound that is not later than it.
   */
  readonly expiry: bigint;
  /** The operator signatures by slot. A missing or undefined entry means no signature from that slot. */
  readonly signatures: readonly (JubjubSchnorrSignature | undefined)[];
}

/**
 * Checks that a value is 32 bytes long.
 *
 * @param name The name used in the error message.
 * @param value The value to check.
 * @returns The value.
 * @throws {Error} If the value is not 32 bytes long.
 */
function bytes32(name: string, value: Uint8Array): Uint8Array {
  if (value.length !== 32) {
    throw new Error(`${name} must be 32 bytes, got ${String(value.length)}`);
  }

  return value;
}

/**
 * Witness implementation that reads the holder's attestation from the private state. The circuit treats
 * every value as untrusted and checks it against the operator signatures.
 */
export const witnesses: Witnesses<HolderPrivateState> = {
  holderSecret: ({ privateState }) => [privateState, bytes32("holderSecret", privateState.holderSecret)],
  attestationSeed: ({ privateState }) => [privateState, bytes32("seed", privateState.seed)],
  attestationExpiry: ({ privateState }) => [privateState, privateState.expiry],
  operatorSignature: ({ privateState }, slot) => {
    const signature = privateState.signatures[Number(slot)];
    const value: Maybe<JubjubSchnorrSignature> =
      signature === undefined
        ? { is_some: false, value: { announcement: { x: 0n, y: 1n }, response: 0n } }
        : { is_some: true, value: signature };

    return [privateState, value];
  }
};
