/**
 * \file known-answers.test.ts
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

import {
  type CompactType,
  CompactTypeBytes,
  CompactTypeUnsignedInteger,
  persistentHash,
  type Value
} from "@midnight-ntwrk/compact-runtime";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  attestationMessage,
  DEPLOYMENT_DIGEST_TAG,
  type Deployment,
  deploymentDigest,
  deploymentToJson,
  deriveSeed,
  hashPhoneNumber,
  holderCommitment,
  nullifier,
  PRESENTATION_NONCE_TAG,
  presentationNonce,
  proveDleq,
  signAttestation,
  signingPublicKey
} from "../src/index.js";

const BYTES32 = new CompactTypeBytes(32);
const UINT64 = new CompactTypeUnsignedInteger(2n ** 64n - 1n, 8);
const EXPIRY = 1_800_000_000n;

/**
 * Returns 32 bytes that all hold one value.
 *
 * @param value The byte value.
 * @returns The bytes.
 */
function filled(value: number): Uint8Array {
  return new Uint8Array(32).fill(value);
}

/**
 * Encodes bytes as lowercase hex.
 *
 * @param bytes The bytes.
 * @returns The hex text.
 */
function hex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("hex");
}

/**
 * Builds a deployment of two operators from fixed keys, so its digest is a known answer.
 *
 * @returns The deployment.
 */
function fixedDeployment(): Deployment {
  return {
    deploymentId: filled(9),
    threshold: 2,
    credentialType: "MobilePhoneNumberCard",
    phoneClaim: "mobile_number",
    audience: "https://verifier.example/api/oidvp/response",
    acceptedIssuers: ["did:key:issuer"],
    statusListKeys: "https://issuer.example/api/keys",
    lifetimeSeconds: 2_592_000,
    operators: [1, 2].map((index) => ({
      index,
      signingKey: signingPublicKey(BigInt(100 + index)),
      publicShare: signingPublicKey(BigInt(200 + index))
    }))
  };
}

/**
 * Pads a domain tag with zeros to 32 bytes, as the contract's pad(32, tag) does.
 *
 * @param tag The tag.
 * @returns The padded tag.
 */
function tag(tag: string): Uint8Array {
  const bytes = new Uint8Array(32);

  bytes.set(new TextEncoder().encode(tag));

  return bytes;
}

/**
 * Builds the runtime type of a tuple from the types of its fields, in order.
 *
 * @param fields The field types.
 * @returns The tuple type.
 */
function tuple(fields: readonly CompactType<unknown>[]): CompactType<unknown[]> {
  return {
    alignment: () => fields.flatMap((field) => field.alignment()),
    toValue: (values) => fields.flatMap((field, position): Value => field.toValue(values[position])),
    fromValue: (value) => fields.map((field) => field.fromValue(value))
  };
}

describe("known answers", () => {
  it("pins hashPhoneNumber", () => {
    const point = hashPhoneNumber("0900000000");

    expect(point.x.toString(16)).toBe("244a25b7c210c0adc3ef3b2959e1fe03ebfd504b7f0458d175022ef4da46ba9d");
    expect(point.y.toString(16)).toBe("3dae37f47b3fbedc96b0d8ced8efb0db08266e14c3fa252480f1978732bb09d2");
  });

  it("pins deriveSeed", () => {
    expect(hex(deriveSeed(hashPhoneNumber("0900000000")))).toBe(
      "1e8e37bc1eba4de15e00ada3bb3473be0cbe9a40c0ba23564df1d2582348aa98"
    );
  });

  it("pins holderCommitment", () => {
    expect(hex(holderCommitment(filled(1)))).toBe("f5899f23cf04cb2ce7693d39a794a5447e4a44c6b6c9065b4c2d67e0151a2f3a");
  });

  it("pins attestationMessage", () => {
    const message = attestationMessage({
      deploymentId: filled(2),
      holderCommitment: filled(3),
      seed: filled(4),
      expiry: EXPIRY,
      credentialType: filled(5)
    });

    expect(hex(message)).toBe("8c19d79d3c8fec0a918721e4f094bb72bafb873ff58a701f3395e5647338ece1");
  });

  it("pins nullifier", () => {
    expect(hex(nullifier(filled(2), filled(4), filled(6)))).toBe(
      "da94e3cc8965d4b88c42909c6925964711fa1f3eb07ffbef18671972547986f0"
    );
  });

  it("pins the deterministic Schnorr signature", () => {
    const publicKey = signingPublicKey(12345n);
    const signature = signAttestation(12345n, filled(7));

    expect(publicKey.x.toString(16)).toBe("43bb4cd5eae27faf13d8ed621d3af55da3cd4d416efec0af141a44219df0a89");
    expect(publicKey.y.toString(16)).toBe("5201546b8d25ac418f763d30717e6822ce09f0ecd2fd10885a9cb80264ecede5");
    expect(signature.announcement.x.toString(16)).toBe(
      "3a3120034428f22ea26dc5a2f3675260233e3188d215c6d6cb5e1169ea5d906d"
    );
    expect(signature.announcement.y.toString(16)).toBe(
      "2e5197da2af7fb93789d3fdf5a401134f7630c2f4122b97983eef1ecc976d97a"
    );
    expect(signature.response.toString(16)).toBe("d4240f6bcaa895dd7f0440d626c397382c1a3ee6042ff95e0fe5d09ac19b3b4");
  });

  it("pins the deterministic DLEQ proof", () => {
    const proof = proveDleq(6789n, hashPhoneNumber("0900000000"));

    expect(proof.challenge.toString(16)).toBe("8551c010d2aa7c59871e0003e7bb4432fe7a433155bddd354485c2953d4ffac");
    expect(proof.response.toString(16)).toBe("2018ca7c162d0901e13c26abf27c20fb879929dbac766b47307e3f7dcb7ee2c");
  });

  it("pins presentationNonce", () => {
    expect(presentationNonce(filled(3), filled(8), filled(2), EXPIRY)).toBe(
      "CtxjJZJ1_zdsXXjiKbAy17XoBr-LXsTOh8XWxA99n-M"
    );
  });

  it("pins deploymentDigest", () => {
    expect(hex(deploymentDigest(fixedDeployment()))).toBe(
      "7c9778d94ddf090ecc5826231b6eb02b27a5203e2a0b793d3c7dd723a369c98a"
    );
  });
});

describe("independent encodings", () => {
  it("computes holderCommitment as persistentHash of the padded tag and the secret", () => {
    const expected = persistentHash(tuple([BYTES32, BYTES32]), [tag("twdiw-midnight:holder:v1"), filled(1)]);

    expect(holderCommitment(filled(1))).toEqual(expected);
  });

  it("computes attestationMessage as persistentHash of the tag, id, commitment, seed, expiry and type", () => {
    const expected = persistentHash(tuple([BYTES32, BYTES32, BYTES32, BYTES32, UINT64, BYTES32]), [
      tag("twdiw-midnight:attestation:v1"),
      filled(2),
      filled(3),
      filled(4),
      EXPIRY,
      filled(5)
    ]);

    expect(
      attestationMessage({
        deploymentId: filled(2),
        holderCommitment: filled(3),
        seed: filled(4),
        expiry: EXPIRY,
        credentialType: filled(5)
      })
    ).toEqual(expected);
  });

  it("computes nullifier as persistentHash of the padded tag, the deployment id, the seed and the app context", () => {
    const expected = persistentHash(tuple([BYTES32, BYTES32, BYTES32, BYTES32]), [
      tag("twdiw-midnight:nullifier:v2"),
      filled(2),
      filled(4),
      filled(6)
    ]);

    expect(nullifier(filled(2), filled(4), filled(6))).toEqual(expected);
  });

  it("computes presentationNonce as base64url SHA-256 of the length-prefixed tag, the commitment, the key, the id and the time", () => {
    const label = Buffer.from("twdiw-midnight:presentation-nonce:v2", "ascii");
    const time = Buffer.alloc(8);

    time.writeBigUInt64LE(EXPIRY);

    const expected = createHash("sha256")
      .update(Buffer.concat([Buffer.of(label.length), label, filled(3), filled(8), filled(2), time]))
      .digest("base64url");

    expect(PRESENTATION_NONCE_TAG).toBe("twdiw-midnight:presentation-nonce:v2");
    expect(presentationNonce(filled(3), filled(8), filled(2), EXPIRY)).toBe(expected);
  });

  it("computes deploymentDigest as SHA-256 of the length-prefixed tag and the JSON of the deployment", () => {
    const label = Buffer.from("twdiw-midnight:deployment:v1", "ascii");
    const json = Buffer.from(JSON.stringify(deploymentToJson(fixedDeployment())), "utf8");
    const expected = createHash("sha256")
      .update(Buffer.concat([Buffer.of(label.length), label, json]))
      .digest();

    expect(DEPLOYMENT_DIGEST_TAG).toBe("twdiw-midnight:deployment:v1");
    expect(deploymentDigest(fixedDeployment())).toEqual(new Uint8Array(expected));
  });
});
