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

import {
  assertBytes32,
  generateEncryptionKeyPair,
  generateHolderSecret,
  holderCommitment,
  openResponse,
  presentationNonce,
  type ResponseContext,
  type SealedResponse
} from "@biglup/twdiw-midnight-core";

/**
 * The holder's identity on its own device: a secret and the commitment the operators sign, and an encryption
 * key pair the operators encrypt their answers to.
 */
export interface Holder {
  /** The 32-byte secret. It never leaves the device. */
  readonly holderSecret: Uint8Array;
  /** The 32-byte commitment to the secret, sent to the operators and bound into the presentation nonce. */
  readonly holderCommitment: Uint8Array;
  /**
   * The 32-byte X25519 public key the operators encrypt their answers to, bound into the presentation nonce.
   * Its secret key lives only in this object: it is never stored, and a restored holder gets a new pair.
   */
  readonly encryptionKey: Uint8Array;
  /**
   * Computes the nonce of the OID4VP request for this holder, so the wallet's presentation is bound to the
   * holder commitment and the encryption key, and the operators' answers to it can only be read by this holder.
   *
   * @param deploymentId The 32-byte deployment identifier.
   * @param timestamp The request time in seconds since the Unix epoch. The same time goes to the operators.
   * @returns The nonce text.
   */
  readonly nonceFor: (deploymentId: Uint8Array, timestamp: number) => string;
  /**
   * Decrypts an operator answer sealed to this holder's encryption key for its holder commitment.
   *
   * @param sealed The ephemeral key and the ciphertext of the answer.
   * @param context The deployment, operator index, route and request time the answer must be bound to.
   * @returns The plaintext.
   * @throws {Error} If the answer cannot be opened.
   */
  readonly openResponse: (sealed: SealedResponse, context: Omit<ResponseContext, "holderCommitment">) => Uint8Array;
}

/**
 * Creates a holder from a fresh random secret, or restores one from a secret kept earlier. Either way a new
 * encryption key pair is made, kept in memory only.
 *
 * @param secret The 32-byte holder secret. Defaults to a new random one.
 * @returns The holder.
 * @throws {Error} If the secret is not 32 bytes long.
 */
export function createHolder(secret: Uint8Array = generateHolderSecret()): Holder {
  const holderSecret = Uint8Array.from(assertBytes32("Holder secret", secret));
  const commitment = holderCommitment(holderSecret);
  const { secretKey, publicKey } = generateEncryptionKeyPair();

  return {
    holderSecret,
    holderCommitment: commitment,
    encryptionKey: publicKey,
    nonceFor: (deploymentId, timestamp) => presentationNonce(commitment, publicKey, deploymentId, BigInt(timestamp)),
    openResponse: (sealed, context) => openResponse({ ...context, ...sealed, holderCommitment: commitment, secretKey })
  };
}
