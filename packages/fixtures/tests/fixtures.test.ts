/**
 * \file fixtures.test.ts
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

import { beforeAll, describe, expect, it } from "vitest";
import { checkStatusList, init, verifyCredential, verifyPresentation } from "@biglup/twdiw-verify";

import {
  createDisclosure,
  didFromJwk,
  createPresentation,
  createTestKey,
  createStatusList,
  issueCredential,
  STATUS_LIST_BYTES,
  statusListKeySet,
  toBase64Url,
  TEST_ISSUER_KEY
} from "../src/index.js";

const NOW = 1_781_000_000;
const AUDIENCE = "https://verifier.example/api/oidvp/response";
const NONCE = "n-0S6_WzA2Mj";
const SIGNATURE_ERROR = "TWDIW_ERROR_INVALID_SIGNATURE";

/**
 * Verifies a presentation for the test audience and nonce.
 *
 * @param presentation The presentation JWT.
 * @param overrides Request values that replace the test ones.
 * @returns The verification result.
 */
function verify(presentation: string, overrides: { audience?: string; nonce?: string } = {}) {
  return verifyPresentation(presentation, { audience: AUDIENCE, nonce: NONCE, now: NOW, ...overrides });
}

/**
 * Replaces the payload of a presentation JWT and keeps its original signature.
 *
 * @param presentation The presentation JWT.
 * @param change Edits the decoded payload.
 * @returns The presentation JWT with the edited payload.
 */
function rewritePayload(presentation: string, change: (payload: Record<string, unknown>) => void): string {
  const [header, body, signature] = presentation.split(".");
  const payload = JSON.parse(Buffer.from(body ?? "", "base64url").toString("utf8")) as Record<string, unknown>;

  change(payload);

  return [header, toBase64Url(JSON.stringify(payload)), signature].join(".");
}

/**
 * Presents a credential for the test audience and a nonce.
 *
 * @param credential The credential to present.
 * @param nonce The request nonce.
 * @returns The presentation JWT.
 */
function present(credential = issueCredential({ now: NOW }), nonce = NONCE): string {
  return createPresentation({ credentials: [credential], audience: AUDIENCE, nonce, now: NOW });
}

describe("fixtures accepted by twdiw-verify", () => {
  beforeAll(async () => {
    await init();
  });

  it("accepts a credential", () => {
    const result = verifyCredential(issueCredential({ now: NOW }), { now: NOW });

    expect(result.errorName).toBe("TWDIW_SUCCESS");
    expect(result.credential()?.claims.map((claim) => [claim.name, claim.value])).toEqual([
      ["mobile_number", "0900000000"]
    ]);
  });

  it("accepts a presentation with the right audience, nonce and time", () => {
    const result = verifyPresentation(present(), { audience: AUDIENCE, nonce: NONCE, now: NOW });

    expect(result.errorName).toBe("TWDIW_SUCCESS");
    expect(result.presentation()?.credentials).toHaveLength(1);
  });

  it("uses the claim name, type, number and times it is given", () => {
    const credential = issueCredential({
      claimName: "phone",
      phoneNumber: "0900000001",
      credentialType: "OtherCard",
      notBefore: NOW - 100,
      expiresAt: NOW + 100
    });
    const verified = verifyCredential(credential, { now: NOW }).credential();

    expect(verified?.claims.map((claim) => [claim.name, claim.value])).toEqual([["phone", "0900000001"]]);
    expect(verified?.types).toContain("OtherCard");
    expect(verified?.notBefore).toBe(BigInt(NOW - 100));
    expect(verified?.expiresAt).toBe(BigInt(NOW + 100));
  });

  it("rejects a different nonce", () => {
    const result = verify(present(), { nonce: "other" });

    expect(result.valid).toBe(false);
    expect(result.errorName).toBe("TWDIW_ERROR_NONCE_MISMATCH");
  });

  it("rejects a different audience", () => {
    const result = verify(present(), { audience: "https://other.example" });

    expect(result.valid).toBe(false);
    expect(result.errorName).toBe("TWDIW_ERROR_AUDIENCE_MISMATCH");
  });

  it("rejects a tampered disclosure", () => {
    const credential = issueCredential({ now: NOW });
    const parts = credential.split("~");
    const forged = createDisclosure("mobile_number", "0900000002");
    const result = verify(present([parts[0], forged, ""].join("~")));

    expect(result.valid).toBe(false);
    expect(result.errorName).toBe("TWDIW_ERROR_ELEMENT_NOT_FOUND");
  });

  it("rejects a tampered signature", () => {
    const presentation = present();
    const [header, body, signature] = presentation.split(".");
    const bytes = Buffer.from(signature ?? "", "base64url");

    bytes[32] = (bytes[32] ?? 0) ^ 0x01;

    const result = verify([header, body, toBase64Url(bytes)].join("."));

    expect(result.valid).toBe(false);
    expect(result.errorName).toBe(SIGNATURE_ERROR);
  });

  it("rejects a tampered issuer signature under a valid holder signature", () => {
    const [jwt, ...rest] = issueCredential({ now: NOW }).split("~");
    const [header, body, signature] = (jwt ?? "").split(".");
    const bytes = Buffer.from(signature ?? "", "base64url");

    bytes[32] = (bytes[32] ?? 0) ^ 0x01;

    const forged = [[header, body, toBase64Url(bytes)].join("."), ...rest].join("~");
    const result = verify(present(forged));

    expect(result.valid).toBe(false);
    expect(result.errorName).toBe(SIGNATURE_ERROR);
  });

  it("rejects a nonce rewritten inside the signed payload", () => {
    const rewritten = rewritePayload(present(), (payload) => {
      payload["nonce"] = "forged-nonce";
    });
    const result = verify(rewritten, { nonce: "forged-nonce" });

    expect(result.valid).toBe(false);
    expect(result.errorName).toBe(SIGNATURE_ERROR);
  });

  it("leaves trust in the issuer key to the caller", () => {
    const other = createTestKey("other");
    const credential = issueCredential({ now: NOW, issuerKey: other });
    const verified = verifyCredential(credential, { now: NOW });

    expect(verified.valid).toBe(true);
    expect(verified.credential()?.issuer).toBe(other.did);
    expect(verified.credential()?.issuer).not.toBe(TEST_ISSUER_KEY.did);
    expect(verify(present(credential)).valid).toBe(true);
  });

  it("rejects an expired credential", () => {
    const credential = issueCredential({ notBefore: NOW - 1000, expiresAt: NOW - 10 });

    expect(verifyCredential(credential, { now: NOW }).errorName).toBe("TWDIW_ERROR_EXPIRED");
    expect(verify(present(credential)).errorName).toBe("TWDIW_ERROR_EXPIRED");
  });

  it("rejects an expired presentation", () => {
    const presentation = createPresentation({
      credentials: [issueCredential({ now: NOW })],
      audience: AUDIENCE,
      nonce: NONCE,
      notBefore: NOW - 1000,
      expiresAt: NOW - 10
    });
    const result = verify(presentation);

    expect(result.valid).toBe(false);
    expect(result.errorName).toBe("TWDIW_ERROR_EXPIRED");
  });

  it("accepts a stale presentation because freshness is left to the caller", () => {
    const stale = NOW - 10_000;
    const presentation = createPresentation({
      credentials: [issueCredential({ now: NOW })],
      audience: AUDIENCE,
      nonce: NONCE,
      notBefore: stale
    });
    const result = verify(presentation);

    expect(result.errorName).toBe("TWDIW_SUCCESS");
    expect(result.presentation()?.notBefore).toBe(BigInt(stale));
  });

  it("rejects a presentation signed by a key other than the holder of the credential", () => {
    const presentation = createPresentation({
      credentials: [issueCredential({ now: NOW })],
      audience: AUDIENCE,
      nonce: NONCE,
      now: NOW,
      holderKey: createTestKey("not the holder")
    });
    const result = verify(presentation);

    expect(result.valid).toBe(false);
    expect(result.errorName).toBe("TWDIW_ERROR_HOLDER_MISMATCH");
  });

  it("accepts a credential that withholds the phone number", () => {
    const credential = issueCredential({ now: NOW, withholdPhoneNumber: true });
    const result = verify(present(credential));

    expect(result.errorName).toBe("TWDIW_SUCCESS");
    expect(result.presentation()?.credentials[0]?.claims).toEqual([]);
  });

  it("reports a valid and a revoked status list entry", () => {
    const credential = verifyCredential(issueCredential({ now: NOW, statusIndex: 7 }), { now: NOW }).credential();
    const entry = credential?.status[0];

    expect(entry).toBeDefined();

    const check = (revokedIndexes: number[]) =>
      checkStatusList({
        list: createStatusList({ revokedIndexes, now: NOW }),
        key: statusListKeySet(),
        statusList: entry?.list ?? "",
        statusIndex: entry?.index ?? "",
        statusPurpose: entry?.purpose ?? "",
        now: NOW
      });
    const active = check([0, 8]);
    const revoked = check([7]);

    expect(active.errorName).toBe("TWDIW_SUCCESS");
    expect(active.valid).toBe(true);
    expect(active.set).toBe(false);
    expect(revoked.errorName).toBe("TWDIW_SUCCESS");
    expect(revoked.valid).toBe(true);
    expect(revoked.set).toBe(true);
  });

  it("rejects a revoked index that is negative, fractional or beyond the list", () => {
    expect(() => createStatusList({ revokedIndexes: [-1], now: NOW })).toThrow(RangeError);
    expect(() => createStatusList({ revokedIndexes: [1.5], now: NOW })).toThrow(RangeError);
    expect(() => createStatusList({ revokedIndexes: [STATUS_LIST_BYTES * 8], now: NOW })).toThrow(RangeError);
    expect(() => createStatusList({ revokedIndexes: [0, STATUS_LIST_BYTES * 8 - 1], now: NOW })).not.toThrow();
  });

  it("derives the did:key of the published test issuer key", () => {
    const jwk = {
      kty: "EC",
      crv: "P-256",
      x: "5WXZHCPBxgN7N-ufG_8LU02GOmragCwQ8fJqz3gJxvo",
      y: "iBSKD36e5joQt09PzJvUkeLQ-9lYaMJ_GwGNmSR-K7c"
    } as const;

    expect(didFromJwk(jwk)).toBe(
      "did:key:z2dmzD81cofDbrjLsXScDFqT6iCfQHgtRVeAGhFH5fwZcg6pz67nEw9nkrja5bf11SXWMVuLVj9YoiWBZ1RUogbvLLMDyzwG7Eh53at3WwqiRAcQpTsMYUjxpiEXMmSXMk9nkbUJxYVGUUhnaTPg5Wy6JaT8aPLDDMQzJMM7jzdpwGmkU4"
    );
  });
});
