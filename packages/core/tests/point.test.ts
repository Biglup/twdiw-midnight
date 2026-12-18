/**
 * \file point.test.ts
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

import { ecMul, ecMulGenerator, FIELD_MODULUS, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";
import { describe, expect, it } from "vitest";

import {
  assertSubgroupPoint,
  decodePoint,
  encodePoint,
  GENERATOR,
  hexToPoint,
  isSubgroupPoint,
  pointsEqual,
  pointToHex,
  randomScalar,
  SCALAR_ORDER
} from "../src/index.js";

/** The identity of the curve. */
const IDENTITY: JubjubPoint = { x: 0n, y: 1n };
/** A point of order two: on the curve but outside the prime-order subgroup. */
const SMALL_ORDER_POINT: JubjubPoint = { x: 0n, y: FIELD_MODULUS - 1n };
/** The generator plus the point of order two: on the curve but outside the prime-order subgroup. */
const MIXED_POINT: JubjubPoint = { x: FIELD_MODULUS - GENERATOR.x, y: FIELD_MODULUS - GENERATOR.y };
/** The negated generator plus the point of order two. */
const NEGATED_MIXED_POINT: JubjubPoint = { x: GENERATOR.x, y: FIELD_MODULUS - GENERATOR.y };
/** Coordinates that do not satisfy the curve equation. */
const OFF_CURVE_POINT: JubjubPoint = { x: 1n, y: 2n };

/**
 * Reduces an integer modulo the field modulus.
 *
 * @param value The integer.
 * @returns The field element.
 */
function mod(value: bigint): bigint {
  return ((value % FIELD_MODULUS) + FIELD_MODULUS) % FIELD_MODULUS;
}

/**
 * Raises a field element to a power.
 *
 * @param base The field element.
 * @param exponent The exponent.
 * @returns base^exponent in the field.
 */
function power(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let square = mod(base);

  for (let rest = exponent; rest > 0n; rest >>= 1n) {
    result = (rest & 1n) === 1n ? mod(result * square) : result;
    square = mod(square * square);
  }

  return result;
}

/**
 * Inverts a non-zero field element.
 *
 * @param value The field element.
 * @returns Its inverse.
 */
function invert(value: bigint): bigint {
  return power(value, FIELD_MODULUS - 2n);
}

/**
 * Computes a square root of a field element with the Tonelli-Shanks algorithm.
 *
 * @param value The field element, which must be a square.
 * @returns A square root.
 */
function squareRoot(value: bigint): bigint {
  let odd = FIELD_MODULUS - 1n;
  let twos = 0n;

  while ((odd & 1n) === 0n) {
    odd >>= 1n;
    twos++;
  }

  let nonResidue = 2n;

  while (power(nonResidue, (FIELD_MODULUS - 1n) / 2n) !== FIELD_MODULUS - 1n) {
    nonResidue++;
  }

  let m = twos;
  let c = power(nonResidue, odd);
  let t = power(value, odd);
  let root = power(value, (odd + 1n) / 2n);

  while (t !== 1n) {
    let i = 0n;

    for (let square = t; square !== 1n; square = mod(square * square)) {
      i++;
    }

    const b = power(c, 1n << (m - i - 1n));

    m = i;
    c = mod(b * b);
    t = mod(t * c);
    root = mod(root * b);
  }

  return root;
}

/** The curve constant d. */
const CURVE_D = mod(-10240n * invert(10241n));

/**
 * Adds two curve points with the affine twisted Edwards formulas.
 *
 * @param a The first point.
 * @param b The second point.
 * @returns The sum.
 */
function addPoints(a: JubjubPoint, b: JubjubPoint): JubjubPoint {
  const product = mod(CURVE_D * a.x * b.x * a.y * b.y);

  return {
    x: mod((a.x * b.y + a.y * b.x) * invert(1n + product)),
    y: mod((a.y * b.y + a.x * b.x) * invert(1n - product))
  };
}

/**
 * Adds a point to itself a number of times.
 *
 * @param point The point.
 * @param times The positive multiplier.
 * @returns times * point.
 */
function multiplyPoint(point: JubjubPoint, times: number): JubjubPoint {
  return Array.from({ length: times - 1 }, () => point).reduce(addPoints, point);
}

/** A square root of -1, which gives the points of order four. */
const SQRT_MINUS_ONE = squareRoot(FIELD_MODULUS - 1n);

/**
 * Derives the eight points of small order. Points of order eight double to a point of order four, which has
 * y = 0, so they satisfy y^2 = -x^2 and x^2 = (1 +- sqrt(1 + d)) / d.
 *
 * @returns The identity, the point of order two, the two points of order four and the four points of order eight.
 */
function smallOrderPoints(): JubjubPoint[] {
  const root = squareRoot(mod(1n + CURVE_D));
  const xSquared = [mod((1n + root) * invert(CURVE_D)), mod((1n - root) * invert(CURVE_D))].find(
    (candidate) => power(candidate, (FIELD_MODULUS - 1n) / 2n) === 1n
  );

  if (xSquared === undefined) {
    throw new Error("No point of order eight");
  }

  const x = squareRoot(xSquared);
  const y = mod(x * SQRT_MINUS_ONE);

  return [
    IDENTITY,
    SMALL_ORDER_POINT,
    { x: SQRT_MINUS_ONE, y: 0n },
    { x: mod(-SQRT_MINUS_ONE), y: 0n },
    { x, y },
    { x, y: mod(-y) },
    { x: mod(-x), y },
    { x: mod(-x), y: mod(-y) }
  ];
}

/** Every point of small order. */
const SMALL_ORDER_POINTS = smallOrderPoints();

describe("GENERATOR", () => {
  it("is one times the generator and has the subgroup order", () => {
    expect(GENERATOR).toEqual(ecMulGenerator(1n));
    expect(ecMulGenerator(SCALAR_ORDER)).toEqual({ x: 0n, y: 1n });
  });
});

describe("pointsEqual", () => {
  it("compares both coordinates", () => {
    expect(pointsEqual(GENERATOR, { ...GENERATOR })).toBe(true);
    expect(pointsEqual(GENERATOR, { ...GENERATOR, y: GENERATOR.y + 1n })).toBe(false);
    expect(pointsEqual(GENERATOR, { ...GENERATOR, x: GENERATOR.x + 1n })).toBe(false);
  });
});

describe("small-order points", () => {
  it("are on the curve and have the expected orders", () => {
    const orders = SMALL_ORDER_POINTS.map(
      (point) => [1, 2, 4, 8].find((order) => pointsEqual(multiplyPoint(point, order), IDENTITY)) ?? 0
    );

    expect(orders).toEqual([1, 2, 4, 4, 8, 8, 8, 8]);
    expect(addPoints(GENERATOR, SMALL_ORDER_POINT)).toEqual(MIXED_POINT);
    expect(addPoints({ x: mod(-GENERATOR.x), y: GENERATOR.y }, SMALL_ORDER_POINT)).toEqual(NEGATED_MIXED_POINT);
  });
});

describe("isSubgroupPoint", () => {
  it("accepts the generator and its multiples", () => {
    expect(isSubgroupPoint(GENERATOR)).toBe(true);
    expect(isSubgroupPoint(ecMulGenerator(SCALAR_ORDER - 1n))).toBe(true);

    for (let i = 0; i < 16; i++) {
      expect(isSubgroupPoint(ecMulGenerator(randomScalar()))).toBe(true);
    }
  });

  it("rejects the identity and every other point of small order", () => {
    for (const point of SMALL_ORDER_POINTS) {
      expect(isSubgroupPoint(point)).toBe(false);
    }
  });

  it("rejects subgroup points plus any small-order component", () => {
    const points = [GENERATOR, ecMulGenerator(randomScalar())];

    expect(isSubgroupPoint(MIXED_POINT)).toBe(false);
    expect(isSubgroupPoint(NEGATED_MIXED_POINT)).toBe(false);

    for (const point of points) {
      for (const torsion of SMALL_ORDER_POINTS.slice(1)) {
        expect(isSubgroupPoint(addPoints(point, torsion))).toBe(false);
      }
    }
  });

  it("rejects points off the curve", () => {
    expect(isSubgroupPoint(OFF_CURVE_POINT)).toBe(false);
    expect(isSubgroupPoint({ x: GENERATOR.x, y: GENERATOR.y + 1n })).toBe(false);
  });

  it("rejects coordinates outside the field", () => {
    expect(isSubgroupPoint({ x: GENERATOR.x + FIELD_MODULUS, y: GENERATOR.y })).toBe(false);
    expect(isSubgroupPoint({ x: GENERATOR.x, y: GENERATOR.y + FIELD_MODULUS })).toBe(false);
    expect(isSubgroupPoint({ x: -1n, y: GENERATOR.y })).toBe(false);
  });

  it("checks hostile points without the runtime, which keeps working afterwards", () => {
    const hostile = [MIXED_POINT, NEGATED_MIXED_POINT, ...SMALL_ORDER_POINTS];

    for (let i = 0; i < 2000; i++) {
      const point = hostile[i % hostile.length] ?? IDENTITY;

      expect(isSubgroupPoint(point)).toBe(false);
      expect(() => decodePoint(encodePoint(point))).toThrow("not a point of the Jubjub prime-order subgroup");
      expect(() => hexToPoint("Point", pointToHex(point))).toThrow("Point must be a point of the Jubjub");
    }

    expect(ecMul(GENERATOR, 2n)).toEqual(ecMulGenerator(2n));
    expect(ecMul(ecMulGenerator(3n), SCALAR_ORDER)).toEqual(IDENTITY);
  });
});

describe("assertSubgroupPoint", () => {
  it("returns a subgroup point", () => {
    expect(assertSubgroupPoint("Key", GENERATOR)).toBe(GENERATOR);
  });

  it("rejects other points and names the value", () => {
    expect(() => assertSubgroupPoint("Key", MIXED_POINT)).toThrow(
      "Key is not a point of the Jubjub prime-order subgroup"
    );
    expect(() => assertSubgroupPoint("Key", IDENTITY)).toThrow("Key is not a point of the Jubjub prime-order subgroup");
  });
});

describe("encodePoint and decodePoint", () => {
  it("encode x then y, each 32 bytes least significant byte first", () => {
    const encoded = encodePoint({ x: 1n, y: 2n });

    expect(encoded.length).toBe(64);
    expect(encoded[0]).toBe(1);
    expect(encoded[32]).toBe(2);
  });

  it("round-trip a subgroup point", () => {
    const point = ecMulGenerator(randomScalar());

    expect(decodePoint(encodePoint(point))).toEqual(point);
  });

  it("reject coordinates outside the field when encoding", () => {
    expect(() => encodePoint({ x: FIELD_MODULUS, y: 1n })).toThrow("must be field elements");
  });

  it("reject encodings of the wrong length or of points outside the subgroup", () => {
    expect(() => decodePoint(new Uint8Array(63))).toThrow("must be 64 bytes, got 63");
    expect(() => decodePoint(encodePoint(MIXED_POINT))).toThrow("not a point of the Jubjub prime-order subgroup");
  });

  it("reject the identity and every other point of small order when decoding", () => {
    for (const point of SMALL_ORDER_POINTS) {
      expect(() => decodePoint(encodePoint(point))).toThrow("not a point of the Jubjub prime-order subgroup");
      expect(() => hexToPoint("Point", pointToHex(point))).toThrow("Point must be a point of the Jubjub");
    }
  });
});
