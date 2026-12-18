/**
 * \file holder.ts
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

import { assertBytes32, generateHolderSecret, holderCommitment, presentationNonce } from "@biglup/twdiw-midnight-core";

/** The holder's identity on its own device: a secret and the commitment the operators sign. */
export interface Holder {
  /** The 32-byte secret. It never leaves the device. */
  readonly holderSecret: Uint8Array;
  /** The 32-byte commitment to the secret, sent to the operators and bound into the presentation nonce. */
  readonly holderCommitment: Uint8Array;
  /**
   * Computes the nonce of the OID4VP request for this holder, so the wallet's presentation is bound to the
   * holder commitment and is useless to anyone else.
   *
   * @param deploymentId The 32-byte deployment identifier.
   * @param timestamp The request time in seconds since the Unix epoch. The same time goes to the operators.
   * @returns The nonce text.
   */
  readonly nonceFor: (deploymentId: Uint8Array, timestamp: number) => string;
}

/**
 * Creates a holder from a fresh random secret, or restores one from a secret kept earlier.
 *
 * @param secret The 32-byte holder secret. Defaults to a new random one.
 * @returns The holder.
 * @throws {Error} If the secret is not 32 bytes long.
 */
export function createHolder(secret: Uint8Array = generateHolderSecret()): Holder {
  const holderSecret = Uint8Array.from(assertBytes32("Holder secret", secret));
  const commitment = holderCommitment(holderSecret);

  return {
    holderSecret,
    holderCommitment: commitment,
    nonceFor: (deploymentId, timestamp) => presentationNonce(commitment, deploymentId, BigInt(timestamp))
  };
}
