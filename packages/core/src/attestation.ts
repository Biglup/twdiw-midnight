/**
 * \file attestation.ts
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

import { pureCircuits } from "@biglup/twdiw-midnight-contract";
import { sha256 } from "@noble/hashes/sha2.js";

import { assertBytes32, bigintToBytesLE, bytesToBase64Url, concatBytes } from "./bytes.js";

/** Domain tag of the OID4VP nonce. */
export const PRESENTATION_NONCE_TAG = "twdiw-midnight:presentation-nonce:v2";

/** What the operators sign for a holder. */
export interface AttestationClaims {
  /** The identifier of the deployment the attestation is for. */
  readonly deploymentId: Uint8Array;
  /** The holder's commitment to its secret. */
  readonly holderCommitment: Uint8Array;
  /** The seed derived from the holder's phone number. */
  readonly seed: Uint8Array;
  /** Time, in seconds since the Unix epoch, after which the attestation is no longer accepted. */
  readonly expiry: bigint;
  /** The hash of the credential type name, as the contract stores it. */
  readonly credentialType: Uint8Array;
}

/**
 * Generates a random holder secret. It stays on the holder's device.
 *
 * @returns The 32-byte secret.
 */
export function generateHolderSecret(): Uint8Array {
  return globalThis.crypto.getRandomValues(new Uint8Array(32));
}

/**
 * Computes the commitment to a holder secret with the contract's holderCommitment circuit.
 *
 * @param holderSecret The 32-byte holder secret.
 * @returns The 32-byte commitment.
 */
export function holderCommitment(holderSecret: Uint8Array): Uint8Array {
  return pureCircuits.holderCommitment(holderSecret);
}

/**
 * Computes the message the operators sign with the contract's attestationMessage circuit.
 *
 * @param claims What the attestation states.
 * @returns The 32-byte message.
 */
export function attestationMessage(claims: AttestationClaims): Uint8Array {
  return pureCircuits.attestationMessage(
    claims.deploymentId,
    claims.holderCommitment,
    claims.seed,
    claims.expiry,
    claims.credentialType
  );
}

/**
 * Computes the nullifier of a seed in an app context of a deployment with the contract's nullifier circuit.
 *
 * @param deploymentId The 32-byte identifier of the deployment.
 * @param seed The 32-byte seed.
 * @param appContext The 32-byte app context.
 * @returns The 32-byte nullifier.
 */
export function nullifier(deploymentId: Uint8Array, seed: Uint8Array, appContext: Uint8Array): Uint8Array {
  return pureCircuits.nullifier(deploymentId, seed, appContext);
}

/**
 * Computes the nonce of the OID4VP request that binds a presentation to a holder commitment and to the
 * holder's encryption key, so a copied presentation yields no operator answer anyone else can read:
 * base64url without padding of SHA-256(len(tag) || tag || holderCommitment || encryptionKey || deploymentId
 * || timestamp), with the tag {@link PRESENTATION_NONCE_TAG} and the timestamp as 8 bytes, least
 * significant byte first. The holder and the operators compute it from the same inputs, so it is
 * deterministic.
 *
 * @param commitment The 32-byte holder commitment.
 * @param encryptionKey The holder's 32-byte X25519 public key the operators encrypt their answers to.
 * @param deploymentId The 32-byte deployment identifier.
 * @param timestamp The request time in seconds since the Unix epoch.
 * @returns The nonce text.
 * @throws {Error} If an input has the wrong size.
 */
export function presentationNonce(
  commitment: Uint8Array,
  encryptionKey: Uint8Array,
  deploymentId: Uint8Array,
  timestamp: bigint
): string {
  const label = new TextEncoder().encode(PRESENTATION_NONCE_TAG);
  const input = concatBytes(
    Uint8Array.of(label.length),
    label,
    assertBytes32("Holder commitment", commitment),
    assertBytes32("Encryption key", encryptionKey),
    assertBytes32("Deployment id", deploymentId),
    bigintToBytesLE(timestamp, 8)
  );

  return bytesToBase64Url(sha256(input));
}
