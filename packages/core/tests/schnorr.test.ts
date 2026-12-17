/**
 * \file schnorr.test.ts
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

import { pureCircuits } from "@biglup/twdiw-midnight-contract";
import {
  CompactTypeField,
  CompactTypeVector,
  degradeToTransient,
  ecMulGenerator,
  FIELD_MODULUS,
  jubjubSchnorrSign,
  jubjubSchnorrVerify
} from "@midnight-ntwrk/compact-runtime";
import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  encodeScalar,
  generateSigningKeyPair,
  hashToScalar,
  isSubgroupPoint,
  SCALAR_ORDER,
  SCHNORR_NONCE_TAG,
  signAttestation,
  signingPublicKey,
  verifyAttestationSignature
} from "../src/index.js";

const MESSAGE_TYPE = new CompactTypeVector(1, CompactTypeField);

/**
 * Generates a random 32-byte message.
 *
 * @returns The message.
 */
function randomMessage(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

describe("signingPublicKey", () => {
  it("is the secret key times the generator", () => {
    expect(signingPublicKey(5n)).toEqual(ecMulGenerator(5n));
  });

  it("rejects zero and out of range keys", () => {
    expect(() => signingPublicKey(0n)).toThrow("Signing key must be a non-zero Jubjub scalar");
    expect(() => signingPublicKey(SCALAR_ORDER)).toThrow("Signing key must be a non-zero Jubjub scalar");
  });
});

describe("generateSigningKeyPair", () => {
  it("returns a fresh key with its public key", () => {
    const first = generateSigningKeyPair();
    const second = generateSigningKeyPair();

    expect(first.publicKey).toEqual(signingPublicKey(first.secretKey));
    expect(isSubgroupPoint(first.publicKey)).toBe(true);
    expect(second.secretKey).not.toBe(first.secretKey);
  });
});

describe("signAttestation", () => {
  it("produces signatures the runtime's jubjubSchnorrVerify accepts over [degradeToTransient(message)]", () => {
    const { secretKey, publicKey } = generateSigningKeyPair();
    const message = randomMessage();

    expect(
      jubjubSchnorrVerify(MESSAGE_TYPE, [degradeToTransient(message)], publicKey, signAttestation(secretKey, message))
    ).toBe(true);
  });

  it("uses the documented deterministic nonce and the contract's challenge", () => {
    const { secretKey, publicKey } = generateSigningKeyPair();
    const message = randomMessage();
    const nonce = hashToScalar("sha512", SCHNORR_NONCE_TAG, encodeScalar(secretKey), message);
    const signature = signAttestation(secretKey, message);
    const challenge = pureCircuits.schnorrChallenge(signature.announcement, publicKey, message);

    expect(signature.announcement).toEqual(ecMulGenerator(nonce));
    expect(signature.response).toBe((nonce + challenge * secretKey) % SCALAR_ORDER);
  });

  it("is deterministic for one key and message and changes with either", () => {
    const { secretKey } = generateSigningKeyPair();
    const message = randomMessage();
    const signature = signAttestation(secretKey, message);

    expect(signAttestation(secretKey, message)).toEqual(signature);
    expect(signAttestation(secretKey, randomMessage()).announcement).not.toEqual(signature.announcement);
    expect(signAttestation(generateSigningKeyPair().secretKey, message).announcement).not.toEqual(
      signature.announcement
    );
  });

  it("rejects a message that is not 32 bytes long", () => {
    expect(() => signAttestation(5n, new Uint8Array(31))).toThrow("Message must be 32 bytes, got 31");
  });
});

describe("verifyAttestationSignature", () => {
  const { secretKey, publicKey } = generateSigningKeyPair();
  const message = randomMessage();
  const signature = signAttestation(secretKey, message);

  it("accepts a valid signature", () => {
    expect(verifyAttestationSignature(publicKey, message, signature)).toBe(true);
  });

  it("accepts a signature from the runtime's randomised signer", () => {
    const randomised = jubjubSchnorrSign(MESSAGE_TYPE, [degradeToTransient(message)], secretKey);

    expect(verifyAttestationSignature(publicKey, message, randomised)).toBe(true);
  });

  it("rejects another message, another key or a tampered signature", () => {
    expect(verifyAttestationSignature(publicKey, randomMessage(), signature)).toBe(false);
    expect(verifyAttestationSignature(generateSigningKeyPair().publicKey, message, signature)).toBe(false);
    expect(
      verifyAttestationSignature(publicKey, message, {
        ...signature,
        response: (signature.response + 1n) % SCALAR_ORDER
      })
    ).toBe(false);
    expect(verifyAttestationSignature(publicKey, message, { ...signature, announcement: ecMulGenerator(7n) })).toBe(
      false
    );
  });

  it("rejects non-canonical responses, points outside the subgroup and short messages", () => {
    expect(
      verifyAttestationSignature(publicKey, message, { ...signature, response: signature.response + SCALAR_ORDER })
    ).toBe(false);
    expect(verifyAttestationSignature({ x: 0n, y: FIELD_MODULUS - 1n }, message, signature)).toBe(false);
    expect(verifyAttestationSignature(publicKey, message.subarray(1), signature)).toBe(false);
  });
});
