/**
 * \file sealing.test.ts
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

import { createDecipheriv, createPrivateKey, createPublicKey, diffieHellman, hkdfSync } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  bigintToBytesLE,
  generateEncryptionKeyPair,
  openResponse,
  RESPONSE_SEALING_INFO,
  type ResponseContext,
  responseAssociatedData,
  sealResponse
} from "../src/index.js";

const RECIPIENT = generateEncryptionKeyPair();
const CONTEXT: ResponseContext = {
  deploymentId: new Uint8Array(32).fill(2),
  operatorIndex: 3,
  route: "share",
  holderCommitment: new Uint8Array(32).fill(4),
  timestamp: 1_800_000_000n
};
const PLAINTEXT = new TextEncoder().encode('{"index":3,"partial":"00"}');

/** The prime of the field of Curve25519. */
const P = 2n ** 255n - 19n;

/** The u coordinates of points of low order on Curve25519 or its twist, as 32 bytes least significant first. */
const LOW_ORDER_KEYS = [
  0n,
  1n,
  P - 1n,
  325606250916557431795983626356110631294008115727848805560023387167927233504n,
  39382357235489614581723060781553021112529911719440698176882885853963445705823n
].map((u) => bigintToBytesLE(u, 32));

/**
 * Seals the test plaintext to the test recipient in the test context.
 *
 * @returns The sealed response.
 */
function sealed() {
  return sealResponse({ ...CONTEXT, recipientKey: RECIPIENT.publicKey, plaintext: PLAINTEXT });
}

/**
 * Builds an X25519 private key object of Node.js from raw bytes.
 *
 * @param secretKey The 32-byte secret key.
 * @param publicKey The 32-byte public key.
 * @returns The key object.
 */
function nodePrivateKey(secretKey: Uint8Array, publicKey: Uint8Array) {
  return createPrivateKey({
    key: {
      kty: "OKP",
      crv: "X25519",
      d: Buffer.from(secretKey).toString("base64url"),
      x: Buffer.from(publicKey).toString("base64url")
    },
    format: "jwk"
  });
}

/**
 * Opens a sealed response with the X25519, HKDF and ChaCha20-Poly1305 of Node.js, building the associated data
 * by hand from the documented layout.
 *
 * @param ephemeralKey The ephemeral public key of the response.
 * @param ciphertext The ciphertext with its tag.
 * @returns The plaintext.
 */
function openWithNode(ephemeralKey: Uint8Array, ciphertext: Uint8Array): Buffer {
  const shared = diffieHellman({
    privateKey: nodePrivateKey(RECIPIENT.secretKey, RECIPIENT.publicKey),
    publicKey: createPublicKey({
      key: { kty: "OKP", crv: "X25519", x: Buffer.from(ephemeralKey).toString("base64url") },
      format: "jwk"
    })
  });
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      shared,
      Buffer.concat([ephemeralKey, RECIPIENT.publicKey]),
      Buffer.from("twdiw-midnight:response:v1", "ascii"),
      32
    )
  );
  const time = Buffer.alloc(8);

  time.writeBigUInt64LE(CONTEXT.timestamp);

  const associatedData = Buffer.concat([
    CONTEXT.deploymentId,
    Buffer.of(3, 5),
    Buffer.from("share", "ascii"),
    CONTEXT.holderCommitment,
    time,
    ephemeralKey,
    RECIPIENT.publicKey
  ]);
  const body = ciphertext.subarray(0, ciphertext.length - 16);
  const decipher = createDecipheriv("chacha20-poly1305", key, Buffer.alloc(12), { authTagLength: 16 });

  decipher.setAAD(associatedData, { plaintextLength: body.length });
  decipher.setAuthTag(ciphertext.subarray(ciphertext.length - 16));

  return Buffer.concat([decipher.update(body), decipher.final()]);
}

describe("generateEncryptionKeyPair", () => {
  it("returns a fresh X25519 key pair of 32-byte keys", () => {
    const pair = generateEncryptionKeyPair();
    const derived = nodePrivateKey(pair.secretKey, pair.publicKey).export({ format: "jwk" });

    expect(pair.secretKey).toHaveLength(32);
    expect(pair.publicKey).toHaveLength(32);
    expect(derived.x).toBe(Buffer.from(pair.publicKey).toString("base64url"));
    expect(generateEncryptionKeyPair().secretKey).not.toEqual(pair.secretKey);
  });
});

describe("responseAssociatedData", () => {
  it("lays out the deployment, index, route, commitment, time and keys", () => {
    const ephemeralKey = new Uint8Array(32).fill(6);
    const recipientKey = new Uint8Array(32).fill(7);
    const data = responseAssociatedData({ ...CONTEXT, route: "sign" }, ephemeralKey, recipientKey);

    expect(Buffer.from(data).toString("hex")).toBe(
      "02".repeat(32) +
        "03" +
        "04" +
        Buffer.from("sign").toString("hex") +
        "04".repeat(32) +
        "00d2496b00000000" +
        "06".repeat(32) +
        "07".repeat(32)
    );
  });

  it("refuses an operator index outside 1 to 255 and inputs of the wrong size", () => {
    for (const operatorIndex of [0, 256, 1.5]) {
      expect(() =>
        responseAssociatedData({ ...CONTEXT, operatorIndex }, RECIPIENT.publicKey, RECIPIENT.publicKey)
      ).toThrow("Operator index must be between 1 and 255");
    }

    expect(() => responseAssociatedData(CONTEXT, new Uint8Array(31), RECIPIENT.publicKey)).toThrow(
      "Ephemeral key must be 32 bytes, got 31"
    );
    expect(() =>
      responseAssociatedData(
        { ...CONTEXT, holderCommitment: new Uint8Array(33) },
        RECIPIENT.publicKey,
        RECIPIENT.publicKey
      )
    ).toThrow("Holder commitment must be 32 bytes, got 33");
  });
});

describe("sealResponse and openResponse", () => {
  it("round-trip a response", () => {
    const response = sealed();

    expect(response.ephemeralKey).toHaveLength(32);
    expect(response.ciphertext).toHaveLength(PLAINTEXT.length + 16);
    expect(openResponse({ ...CONTEXT, ...response, secretKey: RECIPIENT.secretKey })).toEqual(PLAINTEXT);
  });

  it("uses a fresh ephemeral key for every response", () => {
    const first = sealed();
    const second = sealed();

    expect(second.ephemeralKey).not.toEqual(first.ephemeralKey);
    expect(second.ciphertext).not.toEqual(first.ciphertext);
  });

  it("matches an independent X25519, HKDF-SHA256 and ChaCha20-Poly1305 implementation", () => {
    const response = sealed();

    expect(RESPONSE_SEALING_INFO).toBe("twdiw-midnight:response:v1");
    expect(new Uint8Array(openWithNode(response.ephemeralKey, response.ciphertext))).toEqual(PLAINTEXT);
  });

  it("does not open with another secret key", () => {
    const response = sealed();

    expect(() => openResponse({ ...CONTEXT, ...response, secretKey: generateEncryptionKeyPair().secretKey })).toThrow(
      "The response cannot be opened"
    );
  });

  it.each<[string, Partial<ResponseContext>]>([
    ["deployment", { deploymentId: new Uint8Array(32).fill(9) }],
    ["operator index", { operatorIndex: 4 }],
    ["route", { route: "sign" }],
    ["holder commitment", { holderCommitment: new Uint8Array(32).fill(9) }],
    ["request time", { timestamp: CONTEXT.timestamp + 1n }]
  ])("does not open for another %s", (_, change) => {
    const response = sealed();

    expect(() => openResponse({ ...CONTEXT, ...change, ...response, secretKey: RECIPIENT.secretKey })).toThrow(
      "The response cannot be opened"
    );
  });

  it("does not open a ciphertext or ephemeral key with a flipped bit", () => {
    const response = sealed();

    for (const field of ["ciphertext", "ephemeralKey"] as const) {
      for (const position of [0, response[field].length - 1]) {
        const changed = Uint8Array.from(response[field]);

        changed[position] = (changed[position] ?? 0) ^ 0x01;

        expect(() =>
          openResponse({ ...CONTEXT, ...response, [field]: changed, secretKey: RECIPIENT.secretKey })
        ).toThrow("The response cannot be opened");
      }
    }
  });

  it("does not open a truncated ciphertext", () => {
    const response = sealed();

    expect(() =>
      openResponse({
        ...CONTEXT,
        ...response,
        ciphertext: response.ciphertext.subarray(0, 15),
        secretKey: RECIPIENT.secretKey
      })
    ).toThrow("The response cannot be opened");
  });

  it("refuses a recipient key of low order", () => {
    for (const recipientKey of LOW_ORDER_KEYS) {
      expect(() => sealResponse({ ...CONTEXT, recipientKey, plaintext: PLAINTEXT })).toThrow();
    }
  });

  it("refuses a low-order ephemeral key when opening", () => {
    const response = sealed();

    for (const ephemeralKey of LOW_ORDER_KEYS) {
      expect(() => openResponse({ ...CONTEXT, ...response, ephemeralKey, secretKey: RECIPIENT.secretKey })).toThrow(
        "The response cannot be opened"
      );
    }
  });

  it("refuses a recipient key of the wrong size", () => {
    expect(() => sealResponse({ ...CONTEXT, recipientKey: new Uint8Array(31), plaintext: PLAINTEXT })).toThrow(
      "Recipient key must be 32 bytes, got 31"
    );
  });
});
