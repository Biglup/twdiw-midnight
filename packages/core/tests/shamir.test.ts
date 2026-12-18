/**
 * \file shamir.test.ts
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

import { describe, expect, it } from "vitest";

import {
  assertIntegerInRange,
  invertScalar,
  lagrangeCoefficient,
  randomScalar,
  reduceScalar,
  SCALAR_ORDER,
  type SecretShare,
  splitSecret
} from "../src/index.js";

/**
 * Recovers a secret from shares with Lagrange interpolation at zero.
 *
 * @param shares The shares.
 * @returns The secret.
 */
function recover(shares: readonly SecretShare[]): bigint {
  const indices = shares.map((share) => share.index);

  return shares.reduce((sum, share) => reduceScalar(sum + share.value * lagrangeCoefficient(share.index, indices)), 0n);
}

/**
 * Evaluates at x the polynomial of lowest degree through the given points, modulo the group order.
 *
 * @param points The points, with distinct indices.
 * @param x Where to evaluate.
 * @returns The value at x.
 */
function interpolateAt(points: readonly SecretShare[], x: number): bigint {
  return points.reduce((sum, point) => {
    const weight = points
      .filter((other) => other.index !== point.index)
      .reduce(
        (product, other) =>
          reduceScalar(product * BigInt(x - other.index) * invertScalar(BigInt(point.index - other.index))),
        1n
      );

    return reduceScalar(sum + point.value * weight);
  }, 0n);
}

/**
 * Lists every subset of a given size.
 *
 * @param items The items.
 * @param size The subset size.
 * @returns The subsets.
 */
function subsets<T>(items: readonly T[], size: number): T[][] {
  if (size === 0) {
    return [[]];
  }

  return items.flatMap((item, position) => subsets(items.slice(position + 1), size - 1).map((rest) => [item, ...rest]));
}

describe("assertIntegerInRange", () => {
  it("returns an integer in the range", () => {
    expect(assertIntegerInRange("Count", 3, 1, 7)).toBe(3);
  });

  it("rejects values outside the range and non-integers", () => {
    expect(() => assertIntegerInRange("Count", 0, 1, 7)).toThrow("Count must be an integer from 1 to 7, got 0");
    expect(() => assertIntegerInRange("Count", 8, 1, 7)).toThrow("got 8");
    expect(() => assertIntegerInRange("Count", 1.5, 1, 7)).toThrow("got 1.5");
  });
});

describe("splitSecret", () => {
  it("returns one share per index starting from 1", () => {
    expect(splitSecret(randomScalar(), 5, 3).map((share) => share.index)).toEqual([1, 2, 3, 4, 5]);
  });

  it("recovers the secret from every subset of threshold shares", () => {
    const secret = randomScalar();
    const shares = splitSecret(secret, 5, 3);

    for (const subset of subsets(shares, 3)) {
      expect(recover(subset)).toBe(secret);
    }
  });

  it("gives every share the secret itself when the threshold is 1", () => {
    const secret = randomScalar();

    expect(splitSecret(secret, 3, 1).map((share) => share.value)).toEqual([secret, secret, secret]);
  });

  it("leaves the secret undetermined by threshold - 1 shares", () => {
    const known = splitSecret(randomScalar(), 5, 3).slice(0, 2);
    const other = randomScalar();
    const polynomial = [{ index: 0, value: other }, ...known];

    for (const index of [3, 4, 5]) {
      expect(recover([...known, { index, value: interpolateAt(polynomial, index) }])).toBe(other);
    }
  });

  it("rejects a zero secret and counts or thresholds out of range", () => {
    expect(() => splitSecret(0n, 3, 2)).toThrow("Secret must be a non-zero Jubjub scalar");
    expect(() => splitSecret(1n, 0, 1)).toThrow("Share count must be an integer");
    expect(() => splitSecret(1n, 3, 0)).toThrow("Threshold must be an integer from 1 to 3");
    expect(() => splitSecret(1n, 3, 4)).toThrow("Threshold must be an integer from 1 to 3");
  });
});

describe("lagrangeCoefficient", () => {
  it("is 1 for a single index", () => {
    expect(lagrangeCoefficient(4, [4])).toBe(1n);
  });

  it("matches the closed form for indices 1 and 2", () => {
    expect(lagrangeCoefficient(1, [1, 2])).toBe(2n);
    expect(lagrangeCoefficient(2, [1, 2])).toBe(SCALAR_ORDER - 1n);
  });

  it("sums to 1 over any set, so a constant polynomial is recovered", () => {
    const indices = [2, 5, 7];
    const sum = indices.reduce((total, index) => total + lagrangeCoefficient(index, indices), 0n);

    expect(reduceScalar(sum)).toBe(1n);
  });

  it("rejects repeated, non-positive or missing indices", () => {
    expect(() => lagrangeCoefficient(1, [1, 1])).toThrow("Share indices must be distinct");
    expect(() => lagrangeCoefficient(1, [0, 1])).toThrow("Share index must be an integer");
    expect(() => lagrangeCoefficient(3, [1, 2])).toThrow("Share index 3 is not in the set being combined");
  });
});
