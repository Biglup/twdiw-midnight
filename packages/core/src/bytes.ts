/**
 * \file bytes.ts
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

/**
 * Joins byte arrays into one, in the order given. Hash inputs and encoded keys are built this way.
 *
 * @param parts The byte arrays to join.
 * @returns A new array with the bytes of every part.
 */
export function concatBytes(...parts: readonly Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;

  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }

  return result;
}

/**
 * Checks that a value is 32 bytes long, the size of every identifier, commitment, seed and hash.
 *
 * @param name The name used in the error message.
 * @param value The value to check.
 * @returns The value.
 * @throws {Error} If the value is not 32 bytes long.
 */
export function assertBytes32(name: string, value: Uint8Array): Uint8Array {
  if (value.length !== 32) {
    throw new Error(`${name} must be 32 bytes, got ${String(value.length)}`);
  }

  return value;
}

/**
 * Encodes a non-negative integer in a fixed number of bytes, least significant byte first, the byte order
 * Midnight uses for field elements.
 *
 * @param value The integer.
 * @param length The number of bytes.
 * @returns The encoded integer.
 * @throws {Error} If the integer is negative or does not fit in the given length.
 */
export function bigintToBytesLE(value: bigint, length: number): Uint8Array {
  if (value < 0n || value >= 1n << BigInt(8 * length)) {
    throw new Error(`Value does not fit in ${String(length)} bytes`);
  }

  const result = new Uint8Array(length);
  let remaining = value;

  for (let index = 0; index < length; index++) {
    result[index] = Number(remaining & 0xffn);
    remaining >>= 8n;
  }

  return result;
}

/**
 * Decodes a non-negative integer stored least significant byte first.
 *
 * @param bytes The encoded integer.
 * @returns The integer.
 */
export function bytesToBigintLE(bytes: Uint8Array): bigint {
  let result = 0n;

  for (let index = bytes.length - 1; index >= 0; index--) {
    result = (result << 8n) | BigInt(bytes[index] ?? 0);
  }

  return result;
}

/** The alphabet of base64url, the URL and file name safe variant of base64. */
const BASE64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/**
 * Encodes bytes as base64url without padding, the encoding of OID4VP nonces and JWT parts.
 *
 * @param bytes The bytes to encode.
 * @returns The base64url text.
 */
export function bytesToBase64Url(bytes: Uint8Array): string {
  let result = "";

  for (let index = 0; index < bytes.length; index += 3) {
    const chunk = bytes.subarray(index, index + 3);
    const bits = ((chunk[0] ?? 0) << 16) | ((chunk[1] ?? 0) << 8) | (chunk[2] ?? 0);

    for (let position = 0; position <= chunk.length; position++) {
      result += BASE64URL_ALPHABET.charAt((bits >> (18 - 6 * position)) & 0x3f);
    }
  }

  return result;
}
