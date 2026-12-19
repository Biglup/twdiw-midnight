/**
 * \file wire.test.ts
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

import { credentialTypeId } from "@biglup/twdiw-midnight-contract";
import {
  bytesToHex,
  dealPrfKey,
  deploymentToJson,
  encodeSignature,
  evaluatePartial,
  generateSigningKeyPair,
  pointToHex,
  sealResponse,
  SECONDS_PER_DAY,
  signAttestation
} from "@biglup/twdiw-midnight-core";
import { describe, expect, it } from "vitest";

import {
  callOperator,
  createHolder,
  encodePartial,
  type Fetch,
  OperatorFault,
  openSealedAnswer,
  parseInfo,
  parseShare,
  parseSign
} from "../src/index.js";
import { MIXED_POINT_HEX } from "./harness.js";

const DEAL = dealPrfKey(2, 2);
const DEPLOYMENT = deploymentToJson({
  deploymentId: new Uint8Array(32).fill(1),
  threshold: 2,
  credentialType: "MobilePhoneNumberCard",
  phoneClaim: "mobile_number",
  audience: "https://verifier.example",
  acceptedIssuers: ["did:key:issuer"],
  statusListKeys: "https://issuer.example/api/keys",
  lifetimeSeconds: 30 * SECONDS_PER_DAY,
  operators: DEAL.publicShares.map((publicShare, position) => ({
    index: position + 1,
    signingKey: generateSigningKeyPair().publicKey,
    publicShare
  }))
});

/**
 * Captures the fault a call throws.
 *
 * @param action The call.
 * @returns The fault.
 */
async function fault(action: () => unknown): Promise<OperatorFault> {
  try {
    await action();
  } catch (error) {
    if (error instanceof OperatorFault) {
      return error;
    }
  }

  throw new Error("Expected a fault");
}

/**
 * Creates a fetch that answers every call with the same response.
 *
 * @param answer Builds the response.
 * @param calls Receives the address and options of each call.
 * @returns The fetch.
 */
function answering(answer: () => Response, calls: unknown[] = []): Fetch {
  return (input, init) => {
    calls.push({ input, init });

    return Promise.resolve(answer());
  };
}

/**
 * Creates a fetch that never answers and fails only when its call is aborted.
 *
 * @returns The fetch.
 */
function never(): Fetch {
  return (_input, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => {
        reject(new TypeError("aborted"));
      });
    });
}

describe("callOperator", () => {
  it("sends GET and JSON POST requests to the route under the base address", async () => {
    const calls: unknown[] = [];
    const fetch = answering(() => Response.json({ ok: true }), calls);

    expect(await callOperator(fetch, "http://127.0.0.1:1/", "/v1/info")).toEqual({ ok: true });
    expect(await callOperator(fetch, "http://127.0.0.1:1", "/v1/share", { a: 1 })).toEqual({ ok: true });
    expect(calls).toEqual([
      { input: "http://127.0.0.1:1/v1/info", init: { method: "GET", signal: expect.any(AbortSignal) as AbortSignal } },
      {
        input: "http://127.0.0.1:1/v1/share",
        init: {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"a":1}',
          signal: expect.any(AbortSignal) as AbortSignal
        }
      }
    ]);
  });

  it("turns failures into faults", async () => {
    const unreachable: Fetch = () => Promise.reject(new TypeError("fetch failed"));
    const refused = answering(() => Response.json({ requestId: "x", error: "STALE_TIMESTAMP" }, { status: 422 }));
    const bare = answering(() => Response.json({}, { status: 503 }));
    const garbage = answering(() => new Response("<html>", { status: 200 }));

    expect((await fault(() => callOperator(unreachable, "http://a", "/v1/info"))).reason).toBe("UNREACHABLE");
    expect(await fault(() => callOperator(refused, "http://a", "/v1/info"))).toMatchObject({
      reason: "REFUSED",
      error: "STALE_TIMESTAMP"
    });
    expect((await fault(() => callOperator(bare, "http://a", "/v1/info"))).error).toBe("503");
    expect((await fault(() => callOperator(garbage, "http://a", "/v1/info"))).reason).toBe("INVALID_ANSWER");
  });

  it("keeps the HTTP status of a refusal whose body is not JSON", async () => {
    const gateway = answering(() => new Response("<html>Bad Gateway</html>", { status: 502 }));

    expect(await fault(() => callOperator(gateway, "http://a", "/v1/info"))).toMatchObject({
      reason: "REFUSED",
      error: "502"
    });
  });

  it("gives up on an operator that never answers", async () => {
    const hanging = never();

    expect((await fault(() => callOperator(hanging, "http://a", "/v1/info", undefined, undefined, 20))).reason).toBe(
      "TIMEOUT"
    );
  });

  it("gives up on an operator that stops while sending its answer", async () => {
    const stalled: Fetch = (_input, init) =>
      Promise.resolve(
        new Response(
          new ReadableStream({
            start(controller) {
              init?.signal?.addEventListener("abort", () => {
                controller.error(new Error("aborted"));
              });
            }
          })
        )
      );

    expect((await fault(() => callOperator(stalled, "http://a", "/v1/info", undefined, undefined, 20))).reason).toBe(
      "TIMEOUT"
    );
  });

  it("reports a call the caller aborted as unreachable, not as a timeout", async () => {
    const controller = new AbortController();
    const pending = fault(() => callOperator(never(), "http://a", "/v1/info", undefined, controller.signal, 5000));

    controller.abort();

    expect((await pending).reason).toBe("UNREACHABLE");
  });
});

describe("parseInfo", () => {
  const info = {
    index: 2,
    clockSkewSeconds: 300,
    credentialTypeId: bytesToHex(credentialTypeId("MobilePhoneNumberCard")),
    deployment: DEPLOYMENT
  };

  it("reads the index and the deployment", () => {
    const parsed = parseInfo(info);

    expect(parsed.index).toBe(2);
    expect(deploymentToJson(parsed.deployment)).toEqual(DEPLOYMENT);
  });

  it("refuses a malformed answer", async () => {
    for (const answer of [
      null,
      [],
      { ...info, index: 0 },
      { ...info, credentialTypeId: "00".repeat(32) },
      { ...info, deployment: { ...DEPLOYMENT, threshold: 3 } }
    ]) {
      expect((await fault(() => parseInfo(answer))).reason).toBe("INVALID_ANSWER");
    }
  });

  it("refuses a deployment whose keys have a small-order component", async () => {
    const [first, ...others] = DEPLOYMENT.operators;

    for (const changed of [
      { ...first, signingKey: MIXED_POINT_HEX },
      { ...first, publicShare: MIXED_POINT_HEX }
    ]) {
      const answer = { ...info, deployment: { ...DEPLOYMENT, operators: [changed, ...others] } };

      expect((await fault(() => parseInfo(answer))).reason).toBe("INVALID_ANSWER");
    }
  });
});

describe("parseShare and encodePartial", () => {
  it("round-trip a partial", () => {
    const partial = evaluatePartial(DEAL.shares[0] ?? { index: 1, value: 1n }, "0900000000");

    expect(parseShare(JSON.parse(JSON.stringify(encodePartial(partial))))).toEqual(partial);
  });

  it("refuses a malformed partial", async () => {
    const encoded = encodePartial(evaluatePartial(DEAL.shares[0] ?? { index: 1, value: 1n }, "0900000000"));

    for (const answer of [
      { ...encoded, partial: "00" },
      { ...encoded, index: "1" },
      { ...encoded, dleqProof: null },
      { ...encoded, dleqProof: { challenge: "ff".repeat(32), response: encoded.dleqProof.response } }
    ]) {
      expect((await fault(() => parseShare(answer))).reason).toBe("INVALID_ANSWER");
    }
  });

  it("refuses a partial with a small-order component and keeps working afterwards", async () => {
    const share = DEAL.shares[0] ?? { index: 1, value: 1n };
    const encoded = encodePartial(evaluatePartial(share, "0900000000"));

    for (let i = 0; i < 100; i++) {
      expect((await fault(() => parseShare({ ...encoded, partial: MIXED_POINT_HEX }))).reason).toBe("INVALID_ANSWER");
    }

    expect(parseShare(encoded)).toEqual(evaluatePartial(share, "0900000000"));
  });
});

describe("parseSign", () => {
  const signature = signAttestation(7n, new Uint8Array(32).fill(1));
  const answer = { index: 1, signature: encodeSignature(signature), seed: "0a".repeat(32), expiry: 1_802_563_200 };

  it("reads the signature, seed and expiry", () => {
    expect(parseSign(answer)).toEqual({
      index: 1,
      signature,
      seed: new Uint8Array(32).fill(10),
      expiry: 1_802_563_200n
    });
  });

  it("refuses a malformed answer", async () => {
    for (const changed of [
      { ...answer, expiry: -1 },
      { ...answer, expiry: "1" },
      { ...answer, seed: "0a" },
      { ...answer, signature: { announcement: pointToHex({ x: 0n, y: 1n }) } },
      { ...answer, signature: { ...answer.signature, announcement: "01".repeat(64) } }
    ]) {
      expect((await fault(() => parseSign(changed))).reason).toBe("INVALID_ANSWER");
    }
  });
});

describe("openSealedAnswer", () => {
  const holder = createHolder();
  const context = {
    deploymentId: new Uint8Array(32).fill(1),
    operatorIndex: 2,
    route: "sign",
    timestamp: 1_800_000_000n
  } as const;
  const sealed = sealResponse({
    ...context,
    holderCommitment: holder.holderCommitment,
    recipientKey: holder.encryptionKey,
    plaintext: new TextEncoder().encode('{"index":2}')
  });
  const answer = { index: 2, ephemeralKey: bytesToHex(sealed.ephemeralKey), ciphertext: bytesToHex(sealed.ciphertext) };
  const open = (value: Parameters<typeof holder.openResponse>[0]) => holder.openResponse(value, context);

  it("opens the answer with the holder's key", () => {
    expect(openSealedAnswer(answer, 2, open)).toEqual({ index: 2 });
  });

  it("refuses an answer that names another operator in the clear", async () => {
    expect((await fault(() => openSealedAnswer(answer, 3, open))).reason).toBe("INDEX_MISMATCH");
  });

  it("refuses a malformed answer or one that does not open", async () => {
    const flipped = Uint8Array.from(sealed.ciphertext);

    flipped[0] = (flipped[0] ?? 0) ^ 0x01;

    for (const changed of [
      null,
      { ...answer, ephemeralKey: "00" },
      { ...answer, ciphertext: "abc" },
      { ...answer, ciphertext: 1 },
      { ...answer, ciphertext: bytesToHex(flipped) },
      { ...answer, ephemeralKey: bytesToHex(createHolder().encryptionKey) }
    ]) {
      expect((await fault(() => openSealedAnswer(changed, 2, open))).reason).toBe("INVALID_ANSWER");
    }

    expect(
      (await fault(() => openSealedAnswer(answer, 2, (value) => createHolder().openResponse(value, context)))).reason
    ).toBe("INVALID_ANSWER");
  });

  it("refuses a plaintext that is not JSON", async () => {
    const text = sealResponse({
      ...context,
      holderCommitment: holder.holderCommitment,
      recipientKey: holder.encryptionKey,
      plaintext: new TextEncoder().encode("{")
    });
    const garbled = { index: 2, ephemeralKey: bytesToHex(text.ephemeralKey), ciphertext: bytesToHex(text.ciphertext) };

    expect((await fault(() => openSealedAnswer(garbled, 2, open))).reason).toBe("INVALID_ANSWER");
  });
});
