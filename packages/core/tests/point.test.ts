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

import { ecMulGenerator, FIELD_MODULUS, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";
import { describe, expect, it } from "vitest";

import {
  assertSubgroupPoint,
  decodePoint,
  encodePoint,
  GENERATOR,
  isSubgroupPoint,
  pointsEqual,
  randomScalar,
  SCALAR_ORDER
} from "../src/index.js";

/** A point of order two: on the curve but outside the prime-order subgroup. */
const SMALL_ORDER_POINT: JubjubPoint = { x: 0n, y: FIELD_MODULUS - 1n };
/** The generator plus the point of order two: on the curve but outside the prime-order subgroup. */
const MIXED_POINT: JubjubPoint = { x: FIELD_MODULUS - GENERATOR.x, y: FIELD_MODULUS - GENERATOR.y };
/** Coordinates that do not satisfy the curve equation. */
const OFF_CURVE_POINT: JubjubPoint = { x: 1n, y: 2n };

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

describe("isSubgroupPoint", () => {
  it("accepts subgroup points and the identity", () => {
    expect(isSubgroupPoint(ecMulGenerator(randomScalar()))).toBe(true);
    expect(isSubgroupPoint({ x: 0n, y: 1n })).toBe(true);
  });

  it("rejects points off the curve, of small order or with a small-order component", () => {
    expect(isSubgroupPoint(OFF_CURVE_POINT)).toBe(false);
    expect(isSubgroupPoint(SMALL_ORDER_POINT)).toBe(false);
    expect(isSubgroupPoint(MIXED_POINT)).toBe(false);
  });

  it("rejects coordinates outside the field", () => {
    expect(isSubgroupPoint({ x: GENERATOR.x + FIELD_MODULUS, y: GENERATOR.y })).toBe(false);
    expect(isSubgroupPoint({ x: -1n, y: GENERATOR.y })).toBe(false);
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
});
