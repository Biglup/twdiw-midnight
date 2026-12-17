/**
 * \file schnorr.ts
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

import { type JubjubSchnorrSignature, pureCircuits } from "@biglup/twdiw-midnight-contract";
import { ecAdd, ecMul, ecMulGenerator, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";

import { assertBytes32 } from "./bytes.js";
import { isSubgroupPoint, pointsEqual } from "./point.js";
import { assertSecretScalar, encodeScalar, hashToScalar, isScalar, randomScalar, reduceScalar } from "./scalar.js";

/** Domain tag of the deterministic Schnorr nonce. */
export const SCHNORR_NONCE_TAG = "twdiw-midnight:schnorr-nonce:v1";

/** An operator's Jubjub Schnorr signing key and the public key the contract lists. */
export interface SigningKeyPair {
  /** The secret scalar. */
  readonly secretKey: bigint;
  /** The public key, the secret scalar times the generator. */
  readonly publicKey: JubjubPoint;
}

/**
 * Computes the public key of a signing key.
 *
 * @param secretKey The secret scalar.
 * @returns The public key.
 * @throws {Error} If the secret key is not a non-zero scalar.
 */
export function signingPublicKey(secretKey: bigint): JubjubPoint {
  return ecMulGenerator(assertSecretScalar("Signing key", secretKey));
}

/**
 * Generates a random signing key pair.
 *
 * @returns The key pair.
 */
export function generateSigningKeyPair(): SigningKeyPair {
  const secretKey = randomScalar();

  return { secretKey, publicKey: signingPublicKey(secretKey) };
}

/**
 * Signs an attestation message so that the contract's jubjubSchnorrVerify accepts it. The nonce is
 * deterministic: r = SHA-512(len(tag) || tag || secretKey || message) mod order, with the tag
 * {@link SCHNORR_NONCE_TAG} and the key as 32 bytes least significant byte first, so signing never depends on
 * a random source and the same key never reuses a nonce for different messages. The signature is
 * (R, s) with R = r * G, s = r + c * secretKey mod order and c the contract's schnorrChallenge(R, publicKey,
 * message).
 *
 * @param secretKey The operator signing key.
 * @param message The 32-byte attestation message.
 * @returns The signature.
 * @throws {Error} If the key is not a non-zero scalar or the message is not 32 bytes long.
 */
export function signAttestation(secretKey: bigint, message: Uint8Array): JubjubSchnorrSignature {
  const publicKey = signingPublicKey(secretKey);
  const nonce = hashToScalar("sha512", SCHNORR_NONCE_TAG, encodeScalar(secretKey), assertBytes32("Message", message));

  if (nonce === 0n) {
    throw new Error("Derived a zero nonce");
  }

  const announcement = ecMulGenerator(nonce);
  const challenge = pureCircuits.schnorrChallenge(announcement, publicKey, message);

  return { announcement, response: reduceScalar(nonce + challenge * secretKey) };
}

/**
 * Checks a signature over an attestation message the way the contract does: s * G = R + c * publicKey with
 * c the contract's schnorrChallenge. Only canonical responses and subgroup points are accepted.
 *
 * @param publicKey The operator public key.
 * @param message The 32-byte attestation message.
 * @param signature The signature.
 * @returns True if the signature is valid.
 */
export function verifyAttestationSignature(
  publicKey: JubjubPoint,
  message: Uint8Array,
  signature: JubjubSchnorrSignature
): boolean {
  if (
    message.length !== 32 ||
    !isScalar(signature.response) ||
    !isSubgroupPoint(publicKey) ||
    !isSubgroupPoint(signature.announcement)
  ) {
    return false;
  }

  const challenge = pureCircuits.schnorrChallenge(signature.announcement, publicKey, message);

  return pointsEqual(ecMulGenerator(signature.response), ecAdd(signature.announcement, ecMul(publicKey, challenge)));
}
