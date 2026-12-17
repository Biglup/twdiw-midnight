/**
 * \file dleq.test.ts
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

import { ecAdd, ecMul, ecMulGenerator, FIELD_MODULUS } from "@midnight-ntwrk/compact-runtime";
import { describe, expect, it } from "vitest";

import {
  DLEQ_CHALLENGE_TAG,
  DLEQ_NONCE_TAG,
  encodePoint,
  encodeScalar,
  GENERATOR,
  hashPhoneNumber,
  hashToScalar,
  proveDleq,
  randomScalar,
  SCALAR_ORDER,
  verifyDleq
} from "../src/index.js";

const BASE = hashPhoneNumber("0900000000");

describe("proveDleq", () => {
  it("uses the documented deterministic nonce and Fiat-Shamir challenge", () => {
    const secret = randomScalar();
    const nonce = hashToScalar("sha512", DLEQ_NONCE_TAG, encodeScalar(secret), encodePoint(BASE));
    const challenge = hashToScalar(
      "sha256",
      DLEQ_CHALLENGE_TAG,
      ...[GENERATOR, BASE, ecMulGenerator(secret), ecMul(BASE, secret), ecMulGenerator(nonce), ecMul(BASE, nonce)].map(
        encodePoint
      )
    );

    expect(proveDleq(secret, BASE)).toEqual({ challenge, response: (nonce + challenge * secret) % SCALAR_ORDER });
  });

  it("is deterministic for one statement and differs between statements", () => {
    const secret = randomScalar();
    const proof = proveDleq(secret, BASE);

    expect(proveDleq(secret, BASE)).toEqual(proof);
    expect(proveDleq(secret, hashPhoneNumber("0900000001"))).not.toEqual(proof);
  });

  it("rejects a zero secret and a base outside the subgroup", () => {
    expect(() => proveDleq(0n, BASE)).toThrow("Secret must be a non-zero Jubjub scalar");
    expect(() => proveDleq(1n, { x: 0n, y: FIELD_MODULUS - 1n })).toThrow("Base is not a point");
  });
});

describe("verifyDleq", () => {
  const secret = randomScalar();
  const publicKey = ecMulGenerator(secret);
  const point = ecMul(BASE, secret);
  const proof = proveDleq(secret, BASE);

  it("accepts an honest proof", () => {
    expect(verifyDleq(publicKey, BASE, point, proof)).toBe(true);
  });

  it("rejects a point computed with another secret", () => {
    const wrong = ecMul(BASE, randomScalar());

    expect(verifyDleq(publicKey, BASE, wrong, proof)).toBe(false);
    expect(verifyDleq(publicKey, BASE, wrong, proveDleq(secret, BASE))).toBe(false);
  });

  it("rejects a proof for another public key or another base", () => {
    expect(verifyDleq(ecMulGenerator(randomScalar()), BASE, point, proof)).toBe(false);
    expect(verifyDleq(publicKey, hashPhoneNumber("0900000001"), point, proof)).toBe(false);
  });

  it("rejects a tampered challenge or response", () => {
    expect(verifyDleq(publicKey, BASE, point, { ...proof, challenge: (proof.challenge + 1n) % SCALAR_ORDER })).toBe(
      false
    );
    expect(verifyDleq(publicKey, BASE, point, { ...proof, response: (proof.response + 1n) % SCALAR_ORDER })).toBe(
      false
    );
  });

  it("rejects a point shifted by a small-order point", () => {
    const shifted = { x: FIELD_MODULUS - point.x, y: FIELD_MODULUS - point.y };

    expect(verifyDleq(publicKey, BASE, shifted, proof)).toBe(false);
  });

  it("rejects non-canonical scalars", () => {
    expect(verifyDleq(publicKey, BASE, point, { ...proof, response: proof.response + SCALAR_ORDER })).toBe(false);
    expect(verifyDleq(publicKey, BASE, point, { ...proof, challenge: -1n })).toBe(false);
  });

  it("rejects a forgery that reuses one proof for a point offset by a known multiple of the base", () => {
    const offset = ecAdd(point, BASE);

    expect(verifyDleq(publicKey, BASE, offset, proof)).toBe(false);
  });
});
