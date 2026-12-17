/**
 * \file scalar.ts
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

import { JUBJUB_SCALAR_MODULUS, jubjubSampleScalar } from "@midnight-ntwrk/compact-runtime";
import { sha256, sha512 } from "@noble/hashes/sha2.js";

import { bigintToBytesLE, bytesToBigintLE, concatBytes } from "./bytes.js";

/** The order of the Jubjub prime-order subgroup. Scalars are integers modulo this value. */
export const SCALAR_ORDER = JUBJUB_SCALAR_MODULUS;

/** The hash functions that can be reduced to a scalar. */
export type ScalarHash = "sha256" | "sha512";

/**
 * Reduces an integer modulo the group order, so negative values wrap around.
 *
 * @param value The integer.
 * @returns The scalar in the range [0, order).
 */
export function reduceScalar(value: bigint): bigint {
  const result = value % SCALAR_ORDER;

  return result < 0n ? result + SCALAR_ORDER : result;
}

/**
 * Checks whether a value is a scalar in canonical form, in the range [0, order).
 *
 * @param value The value to check.
 * @returns True if the value is a canonical scalar.
 */
export function isScalar(value: bigint): boolean {
  return value >= 0n && value < SCALAR_ORDER;
}

/**
 * Checks that a value is a non-zero scalar in canonical form, as every secret key and key share must be.
 *
 * @param name The name used in the error message.
 * @param value The value to check.
 * @returns The value.
 * @throws {Error} If the value is zero or not in the range [0, order).
 */
export function assertSecretScalar(name: string, value: bigint): bigint {
  if (value === 0n || !isScalar(value)) {
    throw new Error(`${name} must be a non-zero Jubjub scalar`);
  }

  return value;
}

/**
 * Computes the inverse of a scalar modulo the group order.
 *
 * @param value The scalar.
 * @returns The scalar whose product with the value is one.
 * @throws {Error} If the value is zero modulo the order.
 */
export function invertScalar(value: bigint): bigint {
  let base = reduceScalar(value);

  if (base === 0n) {
    throw new Error("Zero has no inverse");
  }

  let exponent = SCALAR_ORDER - 2n;
  let result = 1n;

  while (exponent > 0n) {
    if ((exponent & 1n) === 1n) {
      result = (result * base) % SCALAR_ORDER;
    }

    base = (base * base) % SCALAR_ORDER;
    exponent >>= 1n;
  }

  return result;
}

/**
 * Samples a uniformly random non-zero scalar.
 *
 * @returns The scalar.
 */
export function randomScalar(): bigint {
  let value = reduceScalar(jubjubSampleScalar());

  while (value === 0n) {
    value = reduceScalar(jubjubSampleScalar());
  }

  return value;
}

/**
 * Encodes a scalar as 32 bytes, least significant byte first.
 *
 * @param value The scalar.
 * @returns The encoded scalar.
 * @throws {Error} If the value is not a canonical scalar.
 */
export function encodeScalar(value: bigint): Uint8Array {
  if (!isScalar(value)) {
    throw new Error("Value is not a canonical Jubjub scalar");
  }

  return bigintToBytesLE(value, 32);
}

/**
 * Decodes a scalar from 32 bytes, least significant byte first.
 *
 * @param bytes The encoded scalar.
 * @returns The scalar.
 * @throws {Error} If the input is not 32 bytes long or does not encode a canonical scalar.
 */
export function decodeScalar(bytes: Uint8Array): bigint {
  if (bytes.length !== 32) {
    throw new Error(`An encoded scalar must be 32 bytes, got ${String(bytes.length)}`);
  }

  const value = bytesToBigintLE(bytes);

  if (!isScalar(value)) {
    throw new Error("Bytes do not encode a canonical Jubjub scalar");
  }

  return value;
}

/**
 * Hashes a domain tag and data to a scalar. The input is the length of the UTF-8 tag in one byte, the tag and
 * the parts in order; the digest is read least significant byte first and reduced modulo the group order.
 * SHA-512 gives a reduction with negligible bias and is used for secret nonces; SHA-256 is used for public
 * challenges.
 *
 * @param algorithm The hash function.
 * @param tag The domain tag, at most 255 bytes of UTF-8.
 * @param parts The data to hash.
 * @returns The scalar.
 * @throws {Error} If the tag is longer than 255 bytes.
 */
export function hashToScalar(algorithm: ScalarHash, tag: string, ...parts: readonly Uint8Array[]): bigint {
  const label = new TextEncoder().encode(tag);

  if (label.length > 255) {
    throw new Error("Domain tag must be at most 255 bytes");
  }

  const hash = algorithm === "sha256" ? sha256 : sha512;
  const digest = hash(concatBytes(Uint8Array.of(label.length), label, ...parts));

  return reduceScalar(bytesToBigintLE(digest));
}
