/**
 * \file shamir.ts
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

import { assertSecretScalar, invertScalar, randomScalar, reduceScalar } from "./scalar.js";

/** One share of a secret scalar: the value of the sharing polynomial at a non-zero index. */
export interface SecretShare {
  /** The index the polynomial is evaluated at, starting from 1. */
  readonly index: number;
  /** The value of the polynomial at the index. */
  readonly value: bigint;
}

/**
 * Checks that a number is an integer in a range.
 *
 * @param name The name used in the error message.
 * @param value The value to check.
 * @param min The smallest allowed value.
 * @param max The largest allowed value.
 * @returns The value.
 * @throws {Error} If the value is not an integer in the range.
 */
export function assertIntegerInRange(name: string, value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${String(min)} to ${String(max)}, got ${String(value)}`);
  }

  return value;
}

/**
 * Splits a secret scalar with Shamir secret sharing over the Jubjub scalar field. The secret is the constant
 * term of a random polynomial of degree threshold - 1, and share i is its value at i, for i from 1 to count.
 * Any threshold shares determine the secret; fewer reveal nothing about it.
 *
 * @param secret The non-zero secret scalar.
 * @param count The number of shares.
 * @param threshold The number of shares needed to recover the secret, from 1 to count.
 * @returns The shares, in index order.
 * @throws {Error} If the secret is not a non-zero scalar or the count or threshold is out of range.
 */
export function splitSecret(secret: bigint, count: number, threshold: number): SecretShare[] {
  assertSecretScalar("Secret", secret);
  assertIntegerInRange("Share count", count, 1, 255);
  assertIntegerInRange("Threshold", threshold, 1, count);

  const coefficients = [secret, ...Array.from({ length: threshold - 1 }, randomScalar)];

  return Array.from({ length: count }, (_, position) => {
    const index = position + 1;
    const value = coefficients.reduceRight((sum, coefficient) => reduceScalar(sum * BigInt(index) + coefficient), 0n);

    return { index, value };
  });
}

/**
 * Computes the Lagrange coefficient at zero of one index in a set of share indices: the product over the
 * other indices j of j / (j - index), modulo the group order. Summing each share times its coefficient
 * recovers the secret, and the same weights combine points computed from the shares.
 *
 * @param index The index whose coefficient is computed.
 * @param indices The distinct positive indices of the shares being combined, including the index.
 * @returns The coefficient.
 * @throws {Error} If the indices are not distinct positive integers or do not include the index.
 */
export function lagrangeCoefficient(index: number, indices: readonly number[]): bigint {
  for (const value of indices) {
    assertIntegerInRange("Share index", value, 1, Number.MAX_SAFE_INTEGER);
  }

  if (new Set(indices).size !== indices.length) {
    throw new Error("Share indices must be distinct");
  }

  if (!indices.includes(index)) {
    throw new Error(`Share index ${String(index)} is not in the set being combined`);
  }

  let numerator = 1n;
  let denominator = 1n;

  for (const other of indices) {
    if (other !== index) {
      numerator = reduceScalar(numerator * BigInt(other));
      denominator = reduceScalar(denominator * BigInt(other - index));
    }
  }

  return reduceScalar(numerator * invertScalar(denominator));
}
