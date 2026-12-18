/**
 * \file scalar.test.ts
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

import { JUBJUB_SCALAR_MODULUS } from "@midnight-ntwrk/compact-runtime";
import { describe, expect, it } from "vitest";

import {
  assertSecretScalar,
  decodeScalar,
  encodeScalar,
  hashToScalar,
  invertScalar,
  isScalar,
  randomScalar,
  reduceScalar,
  SCALAR_ORDER
} from "../src/index.js";

describe("SCALAR_ORDER", () => {
  it("is the order of the Jubjub prime-order subgroup", () => {
    expect(SCALAR_ORDER).toBe(JUBJUB_SCALAR_MODULUS);
  });
});

describe("reduceScalar", () => {
  it("wraps values at or above the order", () => {
    expect(reduceScalar(SCALAR_ORDER + 5n)).toBe(5n);
  });

  it("wraps negative values to the positive range", () => {
    expect(reduceScalar(-1n)).toBe(SCALAR_ORDER - 1n);
  });
});

describe("isScalar", () => {
  it("accepts the range from zero to the order minus one", () => {
    expect(isScalar(0n)).toBe(true);
    expect(isScalar(SCALAR_ORDER - 1n)).toBe(true);
  });

  it("rejects negative values and the order", () => {
    expect(isScalar(-1n)).toBe(false);
    expect(isScalar(SCALAR_ORDER)).toBe(false);
  });
});

describe("assertSecretScalar", () => {
  it("returns a non-zero scalar", () => {
    expect(assertSecretScalar("Key", 7n)).toBe(7n);
  });

  it("rejects zero and out of range values", () => {
    expect(() => assertSecretScalar("Key", 0n)).toThrow("Key must be a non-zero Jubjub scalar");
    expect(() => assertSecretScalar("Key", SCALAR_ORDER)).toThrow("Key must be a non-zero Jubjub scalar");
  });
});

describe("invertScalar", () => {
  it("returns the multiplicative inverse", () => {
    const value = randomScalar();

    expect((value * invertScalar(value)) % SCALAR_ORDER).toBe(1n);
  });

  it("inverts negative values modulo the order", () => {
    expect(reduceScalar(-2n * invertScalar(-2n))).toBe(1n);
  });

  it("rejects zero", () => {
    expect(() => invertScalar(SCALAR_ORDER)).toThrow("Zero has no inverse");
  });
});

describe("randomScalar", () => {
  it("returns distinct non-zero canonical scalars", () => {
    const values = Array.from({ length: 8 }, randomScalar);

    expect(values.every((value) => value !== 0n && isScalar(value))).toBe(true);
    expect(new Set(values).size).toBe(values.length);
  });
});

describe("encodeScalar and decodeScalar", () => {
  it("encode 32 bytes, least significant byte first, and decode them back", () => {
    const encoded = encodeScalar(0x0102n);

    expect(encoded.length).toBe(32);
    expect(Array.from(encoded.subarray(0, 3))).toEqual([2, 1, 0]);
    expect(decodeScalar(encoded)).toBe(0x0102n);
  });

  it("round-trip the largest scalar", () => {
    expect(decodeScalar(encodeScalar(SCALAR_ORDER - 1n))).toBe(SCALAR_ORDER - 1n);
  });

  it("reject values outside the scalar range", () => {
    expect(() => encodeScalar(SCALAR_ORDER)).toThrow("not a canonical Jubjub scalar");
    expect(() => decodeScalar(new Uint8Array(32).fill(0xff))).toThrow("do not encode a canonical Jubjub scalar");
  });

  it("reject encodings of the wrong length", () => {
    expect(() => decodeScalar(new Uint8Array(31))).toThrow("must be 32 bytes, got 31");
  });
});

describe("hashToScalar", () => {
  it("is deterministic and returns a canonical scalar", () => {
    const value = hashToScalar("sha512", "tag", Uint8Array.of(1));

    expect(hashToScalar("sha512", "tag", Uint8Array.of(1))).toBe(value);
    expect(isScalar(value)).toBe(true);
  });

  it("separates domains by tag, data and hash function", () => {
    const values = [
      hashToScalar("sha256", "tag", Uint8Array.of(1)),
      hashToScalar("sha256", "other", Uint8Array.of(1)),
      hashToScalar("sha256", "tag", Uint8Array.of(2)),
      hashToScalar("sha512", "tag", Uint8Array.of(1))
    ];

    expect(new Set(values).size).toBe(values.length);
  });

  it("does not let tag bytes move into the data", () => {
    expect(hashToScalar("sha256", "ab", Uint8Array.of(0x63))).not.toBe(hashToScalar("sha256", "abc"));
  });

  it("rejects a tag longer than 255 bytes", () => {
    expect(() => hashToScalar("sha256", "x".repeat(256))).toThrow("at most 255 bytes");
  });
});
