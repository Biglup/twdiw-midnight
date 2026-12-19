/**
 * \file attestation.test.ts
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

import { credentialTypeId, pureCircuits } from "@biglup/twdiw-midnight-contract";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  type AttestationClaims,
  attestationMessage,
  generateEncryptionKeyPair,
  generateHolderSecret,
  holderCommitment,
  nullifier,
  PRESENTATION_NONCE_TAG,
  presentationNonce
} from "../src/index.js";

const SECRET = generateHolderSecret();
const CLAIMS: AttestationClaims = {
  deploymentId: generateHolderSecret(),
  holderCommitment: holderCommitment(SECRET),
  seed: generateHolderSecret(),
  expiry: 1_800_000_000n,
  credentialType: credentialTypeId("MobilePhoneNumberCard")
};

describe("generateHolderSecret", () => {
  it("returns 32 fresh random bytes", () => {
    const secret = generateHolderSecret();

    expect(secret).toBeInstanceOf(Uint8Array);
    expect(secret.length).toBe(32);
    expect(generateHolderSecret()).not.toEqual(secret);
  });
});

describe("holderCommitment", () => {
  it("matches the contract's circuit", () => {
    expect(holderCommitment(SECRET)).toEqual(pureCircuits.holderCommitment(SECRET));
  });

  it("rejects a secret that is not 32 bytes long", () => {
    expect(() => holderCommitment(new Uint8Array(31))).toThrow();
  });
});

describe("attestationMessage", () => {
  it("matches the contract's circuit", () => {
    expect(attestationMessage(CLAIMS)).toEqual(
      pureCircuits.attestationMessage(
        CLAIMS.deploymentId,
        CLAIMS.holderCommitment,
        CLAIMS.seed,
        CLAIMS.expiry,
        CLAIMS.credentialType
      )
    );
  });

  it("changes with every claim", () => {
    const message = Buffer.from(attestationMessage(CLAIMS)).toString("hex");
    const variants: AttestationClaims[] = [
      { ...CLAIMS, deploymentId: generateHolderSecret() },
      { ...CLAIMS, holderCommitment: generateHolderSecret() },
      { ...CLAIMS, seed: generateHolderSecret() },
      { ...CLAIMS, expiry: CLAIMS.expiry + 1n },
      { ...CLAIMS, credentialType: credentialTypeId("OtherCard") }
    ];

    for (const variant of variants) {
      expect(Buffer.from(attestationMessage(variant)).toString("hex")).not.toBe(message);
    }
  });
});

describe("nullifier", () => {
  const appContext = new TextEncoder().encode("show-2027-03-presale".padEnd(32, "\0"));

  it("matches the contract's circuit", () => {
    expect(nullifier(CLAIMS.deploymentId, CLAIMS.seed, appContext)).toEqual(
      pureCircuits.nullifier(CLAIMS.deploymentId, CLAIMS.seed, appContext)
    );
  });

  it("differs between deployments, app contexts and seeds", () => {
    const value = nullifier(CLAIMS.deploymentId, CLAIMS.seed, appContext);

    expect(nullifier(generateHolderSecret(), CLAIMS.seed, appContext)).not.toEqual(value);
    expect(nullifier(CLAIMS.deploymentId, CLAIMS.seed, generateHolderSecret())).not.toEqual(value);
    expect(nullifier(CLAIMS.deploymentId, generateHolderSecret(), appContext)).not.toEqual(value);
  });
});

describe("presentationNonce", () => {
  const KEY = generateEncryptionKeyPair().publicKey;

  it("is the base64url SHA-256 of the tag, the commitment, the encryption key, the deployment id and the timestamp", () => {
    const label = Buffer.from(PRESENTATION_NONCE_TAG, "utf8");
    const timestamp = Buffer.alloc(8);

    timestamp.writeBigUInt64LE(1_800_000_000n);

    const expected = createHash("sha256")
      .update(
        Buffer.concat([Buffer.of(label.length), label, CLAIMS.holderCommitment, KEY, CLAIMS.deploymentId, timestamp])
      )
      .digest("base64url");

    expect(presentationNonce(CLAIMS.holderCommitment, KEY, CLAIMS.deploymentId, 1_800_000_000n)).toBe(expected);
  });

  it("is deterministic and changes with every input", () => {
    const nonce = presentationNonce(CLAIMS.holderCommitment, KEY, CLAIMS.deploymentId, 1_800_000_000n);

    expect(presentationNonce(CLAIMS.holderCommitment, KEY, CLAIMS.deploymentId, 1_800_000_000n)).toBe(nonce);
    expect(presentationNonce(generateHolderSecret(), KEY, CLAIMS.deploymentId, 1_800_000_000n)).not.toBe(nonce);
    expect(
      presentationNonce(
        CLAIMS.holderCommitment,
        generateEncryptionKeyPair().publicKey,
        CLAIMS.deploymentId,
        1_800_000_000n
      )
    ).not.toBe(nonce);
    expect(presentationNonce(CLAIMS.holderCommitment, KEY, generateHolderSecret(), 1_800_000_000n)).not.toBe(nonce);
    expect(presentationNonce(CLAIMS.holderCommitment, KEY, CLAIMS.deploymentId, 1_800_000_001n)).not.toBe(nonce);
  });

  it("uses the URL alphabet without padding", () => {
    expect(presentationNonce(CLAIMS.holderCommitment, KEY, CLAIMS.deploymentId, 0n)).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("rejects inputs of the wrong size", () => {
    expect(() => presentationNonce(new Uint8Array(31), KEY, CLAIMS.deploymentId, 0n)).toThrow(
      "Holder commitment must be 32 bytes, got 31"
    );
    expect(() => presentationNonce(CLAIMS.holderCommitment, new Uint8Array(16), CLAIMS.deploymentId, 0n)).toThrow(
      "Encryption key must be 32 bytes, got 16"
    );
    expect(() => presentationNonce(CLAIMS.holderCommitment, KEY, new Uint8Array(33), 0n)).toThrow(
      "Deployment id must be 32 bytes, got 33"
    );
    expect(() => presentationNonce(CLAIMS.holderCommitment, KEY, CLAIMS.deploymentId, -1n)).toThrow("does not fit");
    expect(() => presentationNonce(CLAIMS.holderCommitment, KEY, CLAIMS.deploymentId, 1n << 64n)).toThrow(
      "does not fit"
    );
  });
});
