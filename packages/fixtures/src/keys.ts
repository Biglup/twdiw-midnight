/**
 * \file keys.ts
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

import { createECDH, createHash, createPrivateKey, sign } from "node:crypto";

import { toBase64Url } from "./encoding.js";

/** The order of the P-256 group, the exclusive upper bound of a private scalar. */
const P256_ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
/** The Bitcoin base58 alphabet used by did:key identifiers. */
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
/** The multicodec prefix of a JSON Web Key public key, as the wallet writes it in a did:key. */
const JWK_MULTICODEC = Uint8Array.of(0xd1, 0xd6, 0x03);

/**
 * The public half of a P-256 key as a JSON Web Key.
 */
export interface PublicJwk {
  /** The key type, always elliptic curve. */
  readonly kty: "EC";
  /** The curve, always P-256. */
  readonly crv: "P-256";
  /** The x coordinate as base64url. */
  readonly x: string;
  /** The y coordinate as base64url. */
  readonly y: string;
}

/**
 * A P-256 key pair derived from a label. THE KEYS OF THIS PACKAGE ARE FOR TESTS ONLY: the label
 * is public, so anyone can compute the private key, and it must never sign a real credential.
 */
export interface TestKey {
  /** The public key. */
  readonly publicJwk: PublicJwk;
  /** The did:key identifier of the public key. */
  readonly did: string;
  /** Signs an ASCII message with ES256 and returns the base64url of the 64 byte signature. */
  readonly sign: (message: string) => string;
}

/**
 * Encodes bytes as base58 with the Bitcoin alphabet.
 *
 * @param data The bytes to encode.
 * @returns The base58 text.
 */
function toBase58(data: Uint8Array): string {
  let value = BigInt("0x" + Buffer.from(data).toString("hex"));
  let text = "";

  while (value > 0n) {
    text = BASE58_ALPHABET.charAt(Number(value % 58n)) + text;
    value /= 58n;
  }

  const zeros = data.findIndex((byte) => byte !== 0);

  return "1".repeat(zeros < 0 ? data.length : zeros) + text;
}

/**
 * Builds the did:key identifier that embeds the compact JSON text of a public key.
 *
 * @param jwk The public key.
 * @returns The identifier, as the wallet writes it.
 */
export function didFromJwk(jwk: PublicJwk): string {
  const text = Buffer.from(JSON.stringify({ kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y }), "utf8");

  return "did:key:z" + toBase58(Buffer.concat([JWK_MULTICODEC, text]));
}

/**
 * Derives a test-only P-256 key from a label, so the same label gives the same key in every run.
 *
 * @param label A text that names the key.
 * @returns The key with its public JWK, its did:key and a signing function.
 */
export function createTestKey(label: string): TestKey {
  const digest = createHash("sha256")
    .update("twdiw-midnight test-only key " + label)
    .digest();
  const scalar = (BigInt("0x" + digest.toString("hex")) % (P256_ORDER - 1n)) + 1n;
  const privateKey = Buffer.from(scalar.toString(16).padStart(64, "0"), "hex");
  const ecdh = createECDH("prime256v1");
  ecdh.setPrivateKey(privateKey);
  const point = ecdh.getPublicKey();
  const publicJwk: PublicJwk = {
    kty: "EC",
    crv: "P-256",
    x: toBase64Url(point.subarray(1, 33)),
    y: toBase64Url(point.subarray(33, 65))
  };
  const key = createPrivateKey({ key: { ...publicJwk, d: toBase64Url(privateKey) }, format: "jwk" });

  return {
    publicJwk,
    did: didFromJwk(publicJwk),
    sign: (message) => toBase64Url(sign("sha256", Buffer.from(message, "ascii"), { key, dsaEncoding: "ieee-p1363" }))
  };
}

/**
 * Signs a JSON header and payload as a compact JWS with ES256.
 *
 * @param key The signing key.
 * @param header The JOSE header.
 * @param payload The payload claims.
 * @returns The JWT text.
 */
export function signJwt(key: TestKey, header: object, payload: object): string {
  const input = toBase64Url(JSON.stringify(header)) + "." + toBase64Url(JSON.stringify(payload));

  return input + "." + key.sign(input);
}
