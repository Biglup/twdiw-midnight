/**
 * \file encoding.test.ts
 *
 * uthor angel.castillo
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

import { ecMulGenerator } from "@midnight-ntwrk/compact-runtime";
import { describe, expect, it } from "vitest";

import {
  bytesToHex,
  decodeDleqProof,
  decodeSignature,
  encodeDleqProof,
  encodeSignature,
  GENERATOR,
  hexToBytes,
  hexToPoint,
  hexToScalar,
  pointToHex,
  proveDleq,
  randomScalar,
  SCALAR_ORDER,
  scalarToHex,
  signAttestation
} from "../src/index.js";

describe("bytesToHex", () => {
  it("writes two lowercase digits per byte", () => {
    expect(bytesToHex(Uint8Array.of(0, 1, 0xab, 0xff))).toBe("0001abff");
    expect(bytesToHex(new Uint8Array())).toBe("");
  });
});

describe("hexToBytes", () => {
  it("reads lowercase and uppercase digits", () => {
    expect(hexToBytes("Value", "0001abFF", 4)).toEqual(Uint8Array.of(0, 1, 0xab, 0xff));
  });

  it("rejects text of the wrong length or with other characters", () => {
    expect(() => hexToBytes("Value", "0001", 3)).toThrow("Value must be 3 bytes as hexadecimal digits");
    expect(() => hexToBytes("Value", "000", 2)).toThrow();
    expect(() => hexToBytes("Value", "zz", 1)).toThrow();
    expect(() => hexToBytes("Value", "+1", 1)).toThrow();
  });
});

describe("scalars", () => {
  it("round-trip through hexadecimal digits", () => {
    const value = randomScalar();

    expect(scalarToHex(value)).toHaveLength(64);
    expect(hexToScalar("Scalar", scalarToHex(value))).toBe(value);
  });

  it("refuse a value that is not canonical", () => {
    expect(() => scalarToHex(SCALAR_ORDER)).toThrow();
    expect(() => hexToScalar("Scalar", "ff".repeat(32))).toThrow("Scalar must be a Jubjub scalar");
  });
});

describe("points", () => {
  it("round-trip through hexadecimal digits", () => {
    const point = ecMulGenerator(randomScalar());

    expect(pointToHex(point)).toHaveLength(128);
    expect(hexToPoint("Point", pointToHex(point))).toEqual(point);
  });

  it("refuse coordinates outside the subgroup", () => {
    expect(() => hexToPoint("Point", "01".repeat(64))).toThrow("Point must be a point of the Jubjub prime-order");
  });
});

describe("proofs and signatures", () => {
  it("round-trip a DLEQ proof", () => {
    const proof = proveDleq(randomScalar(), GENERATOR);

    expect(decodeDleqProof(encodeDleqProof(proof))).toEqual(proof);
  });

  it("round-trip a Schnorr signature", () => {
    const signature = signAttestation(randomScalar(), new Uint8Array(32).fill(7));

    expect(decodeSignature(encodeSignature(signature))).toEqual(signature);
  });

  it("refuse malformed members", () => {
    expect(() => decodeDleqProof({ challenge: "00", response: "00" })).toThrow("Proof challenge");
    expect(() => decodeSignature({ announcement: "00", response: scalarToHex(1n) })).toThrow("Signature announcement");
  });
});
