/**
 * \file sealing.ts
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

import { chacha20poly1305 } from "@noble/ciphers/chacha.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

import { assertBytes32, bigintToBytesLE, concatBytes } from "./bytes.js";

/** The HKDF info of the key that encrypts an operator response. */
export const RESPONSE_SEALING_INFO = "twdiw-midnight:response:v1";

/** The ChaCha20-Poly1305 nonce of every sealed response: 12 zero bytes, safe because every key is used once. */
const RESPONSE_NONCE = new Uint8Array(12);

/** The operator route a sealed response answers. */
export type ResponseRoute = "share" | "sign";

/** An X25519 key pair the holder receives operator responses with. */
export interface EncryptionKeyPair {
  /** The 32-byte secret key. It never leaves the holder's memory. */
  readonly secretKey: Uint8Array;
  /** The 32-byte public key, committed in the presentation nonce. */
  readonly publicKey: Uint8Array;
}

/** What a sealed response is bound to besides the two X25519 keys. */
export interface ResponseContext {
  /** The 32-byte identifier of the deployment. */
  readonly deploymentId: Uint8Array;
  /** The index of the operator that answers, from 1 to 255. */
  readonly operatorIndex: number;
  /** The route the response answers. */
  readonly route: ResponseRoute;
  /** The 32-byte holder commitment of the request. */
  readonly holderCommitment: Uint8Array;
  /** The request time in seconds since the Unix epoch. */
  readonly timestamp: bigint;
}

/** A response encrypted to a holder's encryption key. */
export interface SealedResponse {
  /** The 32-byte X25519 public key made for this response alone. */
  readonly ephemeralKey: Uint8Array;
  /** The ChaCha20-Poly1305 ciphertext followed by its 16-byte tag. */
  readonly ciphertext: Uint8Array;
}

/** Options of {@link sealResponse}. */
export interface SealResponseOptions extends ResponseContext {
  /** The holder's 32-byte X25519 public key, the one committed in the presentation nonce. */
  readonly recipientKey: Uint8Array;
  /** The bytes to encrypt. */
  readonly plaintext: Uint8Array;
}

/** Options of {@link openResponse}. */
export interface OpenResponseOptions extends ResponseContext, SealedResponse {
  /** The holder's 32-byte X25519 secret key. */
  readonly secretKey: Uint8Array;
}

/**
 * Generates a fresh X25519 key pair for a holder.
 *
 * @returns The key pair.
 */
export function generateEncryptionKeyPair(): EncryptionKeyPair {
  const { secretKey, publicKey } = x25519.keygen();

  return { secretKey, publicKey };
}

/**
 * Encodes the associated data a sealed response is authenticated with, a fixed layout of 138 bytes plus the
 * route: deploymentId (32) || operatorIndex (1) || len(route) (1) || route (ASCII) || holderCommitment (32) ||
 * timestamp (8, least significant byte first) || ephemeralKey (32) || recipientKey (32).
 *
 * @param context The deployment, operator index, route, holder commitment and request time.
 * @param ephemeralKey The 32-byte ephemeral public key of the response.
 * @param recipientKey The 32-byte public key of the holder.
 * @returns The associated data.
 * @throws {Error} If an input has the wrong size or the operator index is not between 1 and 255.
 */
export function responseAssociatedData(
  context: ResponseContext,
  ephemeralKey: Uint8Array,
  recipientKey: Uint8Array
): Uint8Array {
  const { operatorIndex } = context;
  const route = new TextEncoder().encode(context.route);

  if (!Number.isInteger(operatorIndex) || operatorIndex < 1 || operatorIndex > 255) {
    throw new Error("Operator index must be between 1 and 255");
  }

  return concatBytes(
    assertBytes32("Deployment id", context.deploymentId),
    Uint8Array.of(operatorIndex, route.length),
    route,
    assertBytes32("Holder commitment", context.holderCommitment),
    bigintToBytesLE(context.timestamp, 8),
    assertBytes32("Ephemeral key", ephemeralKey),
    assertBytes32("Recipient key", recipientKey)
  );
}

/**
 * Derives the key of one sealed response: HKDF-SHA256 with the X25519 shared secret as input key material,
 * ephemeralKey || recipientKey as salt, {@link RESPONSE_SEALING_INFO} as info and 32 bytes of output.
 *
 * @param shared The X25519 shared secret.
 * @param ephemeralKey The ephemeral public key.
 * @param recipientKey The holder's public key.
 * @returns The 32-byte ChaCha20-Poly1305 key.
 * @throws {Error} If the shared secret is all zeros.
 */
function responseKey(shared: Uint8Array, ephemeralKey: Uint8Array, recipientKey: Uint8Array): Uint8Array {
  if (shared.every((byte) => byte === 0)) {
    throw new Error("X25519 shared secret is zero");
  }

  return hkdf(
    sha256,
    shared,
    concatBytes(ephemeralKey, recipientKey),
    new TextEncoder().encode(RESPONSE_SEALING_INFO),
    32
  );
}

/**
 * Encrypts an operator response to the holder's encryption key. A fresh X25519 key pair is made for every
 * response; the key is derived from the shared secret of its secret key and the holder's public key with
 * HKDF-SHA256, and the response is encrypted with ChaCha20-Poly1305 under a zero nonce and the associated
 * data of {@link responseAssociatedData}, so it opens only for the same deployment, operator, route, holder
 * commitment, request time and keys.
 *
 * @param options The context, the holder's public key and the plaintext.
 * @returns The ephemeral public key and the ciphertext.
 * @throws {Error} If an input has the wrong size, or the holder's key is of low order.
 */
export function sealResponse(options: SealResponseOptions): SealedResponse {
  const recipientKey = assertBytes32("Recipient key", options.recipientKey);
  const ephemeral = x25519.keygen();
  const associatedData = responseAssociatedData(options, ephemeral.publicKey, recipientKey);
  const key = responseKey(x25519.getSharedSecret(ephemeral.secretKey, recipientKey), ephemeral.publicKey, recipientKey);

  return {
    ephemeralKey: ephemeral.publicKey,
    ciphertext: chacha20poly1305(key, RESPONSE_NONCE, associatedData).encrypt(options.plaintext)
  };
}

/**
 * Decrypts a response sealed by {@link sealResponse} with the holder's secret key and the context the holder
 * expects. Any difference in the context, the keys or the ciphertext makes it fail.
 *
 * @param options The context, the sealed response and the holder's secret key.
 * @returns The plaintext.
 * @throws {Error} If the response cannot be opened.
 */
export function openResponse(options: OpenResponseOptions): Uint8Array {
  try {
    const secretKey = assertBytes32("Secret key", options.secretKey);
    const ephemeralKey = assertBytes32("Ephemeral key", options.ephemeralKey);
    const recipientKey = x25519.getPublicKey(secretKey);
    const associatedData = responseAssociatedData(options, ephemeralKey, recipientKey);
    const key = responseKey(x25519.getSharedSecret(secretKey, ephemeralKey), ephemeralKey, recipientKey);

    return chacha20poly1305(key, RESPONSE_NONCE, associatedData).decrypt(options.ciphertext);
  } catch (error) {
    throw new Error("The response cannot be opened", { cause: error });
  }
}
