/**
 * \file operator.test.ts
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
  attestationExpiry,
  attestationMessage,
  bytesToHex,
  decodeSignature,
  generateEncryptionKeyPair,
  generateHolderSecret,
  holderCommitment,
  nullifier,
  pointToHex,
  presentationNonce,
  scalarToHex,
  verifyAttestationSignature
} from "@biglup/twdiw-midnight-core";
import {
  createTestKey,
  DEFAULT_CREDENTIAL_TYPE,
  signJwt,
  statusListKeySet,
  statusListUrl,
  TEST_ISSUER_BASE,
  TEST_ISSUER_KEY,
  TEST_STATUS_KEY,
  TEST_STATUS_KEY_ID,
  toBase64Url
} from "@biglup/twdiw-midnight-fixtures";
import type { Credential } from "@biglup/twdiw-verify";
import { connect } from "node:net";
import { gzipSync } from "node:zlib";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  checkCredentialStatus,
  fetchStatusText,
  MAX_BODY_BYTES,
  MAX_STATUS_ANSWER_BYTES,
  MAX_STATUS_ENTRIES,
  OperatorError,
  type RunningServer
} from "../src/index.js";
import {
  APP_CONTEXT,
  attest,
  AUDIENCE,
  call,
  collectPartials,
  LIFETIME_SECONDS,
  NOW,
  openAnswer,
  STATUS_KEYS_URL,
  proveWithContract,
  type RunningOperators,
  shareBody,
  startOperators,
  StatusFixtures,
  testDeployment,
  testHolder
} from "./harness.js";

const deployment = testDeployment(3, 2);
const status = new StatusFixtures();
let operators: RunningOperators;

/**
 * Returns the service of an operator, failing the test if it is missing.
 *
 * @param index The operator index.
 * @returns The service.
 */
function operator(index: number) {
  const server = operators.servers[index - 1];

  if (server === undefined) {
    throw new Error(`No operator ${String(index)}`);
  }

  return server;
}

/** What an upload that may never end received. */
interface Upload {
  /** The HTTP status of the answer. */
  readonly status: number;
  /** The parsed answer. */
  readonly body: Record<string, unknown>;
  /** How many body bytes were written before the answer came. */
  readonly written: number;
}

/** The most body bytes an upload writes before it gives up waiting for an answer. */
const UPLOAD_LIMIT = 64 * MAX_BODY_BYTES;

/**
 * Posts a JSON body in chunks of 16 KiB over a plain socket and keeps writing until the service answers, without
 * ever ending the body. The answer is read while writing, as a client does that sends a long body, and the upload
 * ends when the service closes the connection.
 *
 * @param server The operator service.
 * @param path The path.
 * @param framing Whether the body is sent with a Content-Length far above the limit or in chunks.
 * @returns What the upload received.
 */
function uploadUntilAnswered(server: RunningServer, path: string, framing: "length" | "chunked"): Promise<Upload> {
  return new Promise((resolve, reject) => {
    const url = new URL(server.url);
    const chunk = Buffer.alloc(16 * 1024, "a");
    const frame = framing === "chunked" ? Buffer.concat([Buffer.from("4000\r\n"), chunk, Buffer.from("\r\n")]) : chunk;
    const received: Buffer[] = [];
    let written = 0;
    const socket = connect(Number(url.port), url.hostname);

    /** Writes one chunk at a time, letting the answer be read in between, until the service answers. */
    const write = (): void => {
      if (received.length === 0 && written < UPLOAD_LIMIT && !socket.destroyed) {
        written += chunk.length;
        socket.write(frame, () => setImmediate(write));
      }
    };

    socket.on("data", (data: Buffer) => received.push(data));
    socket.on("error", () => undefined);
    socket.on("close", () => {
      const text = Buffer.concat(received).toString("utf8");
      const head = text.split("\r\n\r\n")[0] ?? "";

      if (received.length === 0) {
        reject(new Error("The service closed the connection without answering"));

        return;
      }

      resolve({
        status: Number(head.split(" ")[1]),
        body: JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)) as Record<string, unknown>,
        written
      });
    });
    socket.write(
      `POST ${path} HTTP/1.1\r\nhost: ${url.host}\r\ncontent-type: application/json\r\n` +
        (framing === "chunked" ? "transfer-encoding: chunked" : `content-length: ${String(UPLOAD_LIMIT)}`) +
        "\r\n\r\n"
    );
    write();
  });
}

/**
 * Sends two GET requests to an unknown path one after the other on one keep-alive connection.
 *
 * @param server The operator service.
 * @returns The HTTP status of each answer, in order.
 */
function getTwiceOnOneConnection(server: RunningServer): Promise<number[]> {
  return new Promise((resolve, reject) => {
    const url = new URL(server.url);
    const request = `GET /v1/unknown HTTP/1.1\r\nhost: ${url.host}\r\nconnection: keep-alive\r\n\r\n`;
    const statuses: number[] = [];
    let text = "";
    const socket = connect(Number(url.port), url.hostname);

    socket.on("data", (data: Buffer) => {
      text += data.toString("utf8");

      for (;;) {
        const headEnd = text.indexOf("\r\n\r\n");

        if (headEnd < 0) {
          return;
        }

        const head = text.slice(0, headEnd);
        const length = /content-length: *(\d+)/i.exec(head)?.[1];
        const lastChunk = text.indexOf("\r\n0\r\n\r\n", headEnd);
        const end = length === undefined ? (lastChunk < 0 ? -1 : lastChunk + 7) : headEnd + 4 + Number(length);

        if (end < 0 || text.length < end) {
          return;
        }

        statuses.push(Number(head.split(" ")[1]));
        text = text.slice(end);

        if (statuses.length === 1) {
          socket.write(request);
        } else {
          socket.end();
          resolve(statuses);

          return;
        }
      }
    });
    socket.on("error", reject);
    socket.on("close", () => {
      if (statuses.length < 2) {
        reject(new Error("The service closed the connection before the second answer"));
      }
    });
    socket.write(request);
  });
}

/**
 * Flips one bit of the signature of a JWT.
 *
 * @param jwt The JWT.
 * @returns The JWT with a broken signature.
 */
function tamper(jwt: string): string {
  const [header, body, signature] = jwt.split(".");
  const bytes = Buffer.from(signature ?? "", "base64url");

  bytes[0] = (bytes[0] ?? 0) ^ 0x01;

  return [header, body, toBase64Url(bytes)].join(".");
}

describe("operator service", () => {
  beforeAll(async () => {
    operators = await startOperators(deployment.configs, status);
  });

  afterAll(async () => {
    await operators.close();
  });

  it("describes its public configuration without secrets", async () => {
    const config = deployment.configs[1];
    const answer = await call(operator(2), "/v1/info");

    expect(answer.status).toBe(200);
    expect(answer.body).toMatchObject({
      index: 2,
      credentialTypeId: bytesToHex(credentialTypeId(DEFAULT_CREDENTIAL_TYPE)),
      deployment: {
        count: 3,
        threshold: 2,
        audience: AUDIENCE,
        deploymentId: bytesToHex(deployment.deployment.deploymentId)
      }
    });
    expect(answer.text).toContain(pointToHex(deployment.deployment.operators[2]?.publicShare ?? { x: 0n, y: 1n }));
    expect(answer.text).not.toContain(scalarToHex(config?.signingSecretKey ?? 1n));
    expect(answer.text).not.toContain(scalarToHex(config?.keyShare ?? 1n));
  });

  it("attests with t of n operators and the contract accepts the signatures", async () => {
    const holder = testHolder(deployment);
    const signed = await attest([operator(1), operator(3)], holder);
    const expiry = attestationExpiry(NOW, LIFETIME_SECONDS);

    expect(signed.map((answer) => answer.index)).toEqual([1, 3]);
    expect(signed.map((answer) => answer.expiry)).toEqual([expiry, expiry]);
    expect(new Set(signed.map((answer) => answer.seed)).size).toBe(1);

    const nullifierOut = await proveWithContract(deployment, holder, signed);
    const seed = new Uint8Array(Buffer.from(signed[0]?.seed ?? "", "hex"));

    expect(nullifierOut).toEqual(nullifier(deployment.deployment.deploymentId, seed, APP_CONTEXT));
  });

  it("gives the same seed for the same phone number from any set of operators", async () => {
    const first = await attest([operator(1), operator(2)], testHolder(deployment));
    const second = await attest([operator(2), operator(3)], testHolder(deployment));

    expect(second[0]?.seed).toBe(first[0]?.seed);
  });

  it("gives a different seed to a different phone number", async () => {
    const first = await attest([operator(1), operator(2)], testHolder(deployment));
    const second = await attest(
      [operator(1), operator(2)],
      testHolder(deployment, { credential: { phoneNumber: "0900000001" } })
    );

    expect(second[0]?.seed).not.toBe(first[0]?.seed);
  });

  it("normalizes the phone number before hashing it", async () => {
    const local = await attest([operator(1), operator(2)], testHolder(deployment));
    const international = await attest(
      [operator(1), operator(2)],
      testHolder(deployment, { credential: { phoneNumber: "+886 900 000 000" } })
    );

    expect(international[0]?.seed).toBe(local[0]?.seed);
  });

  it("signs the message of the deployment, holder, seed, expiry and credential type", async () => {
    const holder = testHolder(deployment);
    const [answer] = await attest([operator(2), operator(3)], holder);

    expect(answer).toBeDefined();

    const message = attestationMessage({
      deploymentId: deployment.deployment.deploymentId,
      holderCommitment: holder.holderCommitment,
      seed: new Uint8Array(Buffer.from(answer?.seed ?? "", "hex")),
      expiry: BigInt(answer?.expiry ?? 0),
      credentialType: credentialTypeId(DEFAULT_CREDENTIAL_TYPE)
    });
    const signingKey = deployment.deployment.operators[1]?.signingKey ?? { x: 0n, y: 1n };

    expect(
      verifyAttestationSignature(
        signingKey,
        message,
        decodeSignature(answer?.signature ?? { announcement: "", response: "" })
      )
    ).toBe(true);
  });

  describe("encrypts its answers to the holder's key", () => {
    it("answers /v1/share with the index in the clear and the partial only inside the ciphertext", async () => {
      const holder = testHolder(deployment);
      const answer = await call(operator(2), "/v1/share", shareBody(holder));
      const opened = openAnswer(holder, "share", answer.body) as { partial: string; dleqProof: { challenge: string } };

      expect(answer.status).toBe(200);
      expect(Object.keys(answer.body).sort()).toEqual(["ciphertext", "ephemeralKey", "index"]);
      expect(answer.body["index"]).toBe(2);
      expect(answer.body["ephemeralKey"]).toMatch(/^[0-9a-f]{64}$/);
      expect(answer.body["ciphertext"]).toMatch(/^[0-9a-f]+$/);
      expect(opened).toMatchObject({ index: 2 });
      expect(answer.text).not.toContain(opened.partial);
      expect(answer.text).not.toContain(opened.dleqProof.challenge);
    });

    it("answers /v1/sign without the seed or the signature in the clear", async () => {
      const holder = testHolder(deployment);
      const partials = await collectPartials([operator(1), operator(2)], holder);
      const answer = await call(operator(1), "/v1/sign", { ...shareBody(holder), partials });
      const opened = openAnswer(holder, "sign", answer.body) as {
        seed: string;
        signature: { announcement: string; response: string };
      };

      expect(answer.status).toBe(200);
      expect(Object.keys(answer.body).sort()).toEqual(["ciphertext", "ephemeralKey", "index"]);
      expect(opened.seed).toMatch(/^[0-9a-f]{64}$/);
      expect(answer.text).not.toContain(opened.seed);
      expect(answer.text).not.toContain(opened.signature.announcement);
      expect(answer.text).not.toContain(opened.signature.response);
    });

    it("cannot be read without the holder's secret key", async () => {
      const holder = testHolder(deployment);
      const answer = await call(operator(1), "/v1/share", shareBody(holder));
      const thief = {
        ...holder,
        encryptionKeys: { ...holder.encryptionKeys, secretKey: generateEncryptionKeyPair().secretKey }
      };

      expect(answer.status).toBe(200);
      expect(() => openAnswer(thief, "share", answer.body)).toThrow("The response cannot be opened");
      expect(() => openAnswer(holder, "sign", answer.body)).toThrow("The response cannot be opened");
    });

    it("refuses a request without an encryption key", async () => {
      const body = shareBody(testHolder(deployment));

      delete body["encryptionKey"];

      const answer = await call(operator(1), "/v1/share", body);

      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({ error: "INVALID_REQUEST", reason: "encryptionKey" });
    });

    it("refuses an encryption key of low order even when the nonce commits to it", async () => {
      const lowOrder = new Uint8Array(32);

      lowOrder[0] = 1;

      const holder = testHolder(deployment, { encryptionKeys: { secretKey: new Uint8Array(32), publicKey: lowOrder } });
      const partials = await collectPartials([operator(1), operator(2)], testHolder(deployment));

      for (const path of ["/v1/share", "/v1/sign"]) {
        const answer = await call(operator(1), path, { ...shareBody(holder), partials });

        expect(answer.status).toBe(400);
        expect(answer.body).toMatchObject({ error: "INVALID_REQUEST", reason: "encryptionKey" });
      }
    });
  });

  describe("refuses a presentation", () => {
    const cases: [string, () => Record<string, unknown>, string, string?][] = [
      [
        "from an issuer that is not accepted",
        () => shareBody(testHolder(deployment, { credential: { issuerKey: createTestKey("other issuer") } })),
        "ISSUER_NOT_ACCEPTED"
      ],
      [
        "of another credential type",
        () => shareBody(testHolder(deployment, { credential: { credentialType: "OtherCard" } })),
        "CREDENTIAL_TYPE_MISMATCH"
      ],
      [
        "with an expired credential",
        () => shareBody(testHolder(deployment, { credential: { notBefore: NOW - 100_000, expiresAt: NOW - 10_000 } })),
        "INVALID_PRESENTATION",
        "TWDIW_ERROR_EXPIRED"
      ],
      [
        "made for another audience",
        () => shareBody(testHolder(deployment, { audience: "https://other.example/api/oidvp/response" })),
        "INVALID_PRESENTATION",
        "TWDIW_ERROR_AUDIENCE_MISMATCH"
      ],
      [
        "with the nonce of another holder commitment",
        () =>
          shareBody(
            testHolder(deployment, {
              nonce: presentationNonce(
                holderCommitment(generateHolderSecret()),
                generateEncryptionKeyPair().publicKey,
                deployment.deployment.deploymentId,
                BigInt(NOW)
              )
            })
          ),
        "INVALID_PRESENTATION",
        "TWDIW_ERROR_NONCE_MISMATCH"
      ],
      [
        "sent with another encryption key than the one its nonce commits to",
        () => ({
          ...shareBody(testHolder(deployment)),
          encryptionKey: bytesToHex(generateEncryptionKeyPair().publicKey)
        }),
        "INVALID_PRESENTATION",
        "TWDIW_ERROR_NONCE_MISMATCH"
      ],
      [
        "with the nonce of another request time",
        () => ({ ...shareBody(testHolder(deployment)), timestamp: NOW + 1 }),
        "INVALID_PRESENTATION",
        "TWDIW_ERROR_NONCE_MISMATCH"
      ],
      [
        "with a request time outside the clock skew",
        () => shareBody(testHolder(deployment, { timestamp: NOW - 3600 })),
        "STALE_TIMESTAMP"
      ],
      [
        "with a request time too far in the future",
        () => shareBody(testHolder(deployment, { timestamp: NOW + 3600 })),
        "STALE_TIMESTAMP"
      ],
      [
        "that carries two credentials",
        () => shareBody(testHolder(deployment, { credentialCount: 2 })),
        "CREDENTIAL_COUNT"
      ],
      [
        "with a tampered signature",
        () => {
          const holder = testHolder(deployment);

          return { ...shareBody(holder), presentation: tamper(holder.presentation) };
        },
        "INVALID_PRESENTATION",
        "TWDIW_ERROR_INVALID_SIGNATURE"
      ],
      [
        "that withholds the phone number",
        () => shareBody(testHolder(deployment, { credential: { withholdPhoneNumber: true } })),
        "PHONE_NUMBER_MISSING"
      ],
      [
        "whose phone number is not a Taiwanese mobile number",
        () => shareBody(testHolder(deployment, { credential: { phoneNumber: "0212345678" } })),
        "PHONE_NUMBER_INVALID"
      ],
      [
        "with a phone claim under another name",
        () => shareBody(testHolder(deployment, { credential: { claimName: "phone" } })),
        "PHONE_NUMBER_MISSING"
      ]
    ];

    for (const [name, body, code, reason] of cases) {
      it(name, async () => {
        for (const path of ["/v1/share", "/v1/sign"]) {
          const answer = await call(operator(1), path, { partials: [], ...body() });

          expect(answer.status).toBe(422);
          expect(answer.body["error"]).toBe(code);
          expect(answer.body["reason"]).toBe(reason);
          expect(answer.body["requestId"]).toBe(answer.requestId);
        }
      });
    }

    it("whose credential is revoked", async () => {
      status.revokedIndexes = [7];

      try {
        const answer = await call(operator(1), "/v1/share", shareBody(testHolder(deployment)));

        expect(answer.status).toBe(422);
        expect(answer.body["error"]).toBe("CREDENTIAL_REVOKED");
      } finally {
        status.revokedIndexes = [];
      }
    });

    it("when the status list cannot be downloaded", async () => {
      status.unavailable = true;

      try {
        const answer = await call(operator(1), "/v1/share", shareBody(testHolder(deployment)));

        expect(answer.status).toBe(503);
        expect(answer.body["error"]).toBe("STATUS_UNAVAILABLE");
      } finally {
        status.unavailable = false;
      }
    });

    it("whose status list is for another address", async () => {
      status.listGroup = "r1";

      try {
        const answer = await call(operator(1), "/v1/share", shareBody(testHolder(deployment)));

        expect(answer.status).toBe(422);
        expect(answer.body["error"]).toBe("STATUS_LIST_INVALID");
        expect(answer.body["reason"]).toMatch(/^TWDIW_ERROR_/);
      } finally {
        status.listGroup = "r0";
      }
    });
  });

  describe("checks the partials before signing", () => {
    /**
     * Asks operator 1 to sign with changed partials.
     *
     * @param change Edits the partials of operators 1 and 2.
     * @returns The answer.
     */
    async function signWith(change: (partials: Record<string, unknown>[]) => unknown[]) {
      const holder = testHolder(deployment);
      const partials = await collectPartials([operator(1), operator(2)], holder);

      return call(operator(1), "/v1/sign", { ...shareBody(holder), partials: change(partials) });
    }

    it("refuses fewer than t partials", async () => {
      const answer = await signWith((partials) => partials.slice(0, 1));

      expect(answer.body["error"]).toBe("PARTIALS_BELOW_THRESHOLD");
    });

    it("refuses a repeated partial", async () => {
      const answer = await signWith(([first]) => [first, first]);

      expect(answer.body["error"]).toBe("PARTIAL_DUPLICATE");
    });

    it("refuses a partial with an unknown index", async () => {
      const answer = await signWith(([first, second]) => [first, { ...second, index: 4 }]);

      expect(answer.body["error"]).toBe("PARTIAL_UNKNOWN_INDEX");
    });

    it("refuses partials without its own", async () => {
      const holder = testHolder(deployment);
      const partials = await collectPartials([operator(2), operator(3)], holder);
      const answer = await call(operator(1), "/v1/sign", { ...shareBody(holder), partials });

      expect(answer.body["error"]).toBe("OWN_PARTIAL_MISSING");
    });

    it("refuses a partial whose proof does not match", async () => {
      const answer = await signWith(([first, second]) => [
        first,
        { ...second, dleqProof: (first as { dleqProof: unknown }).dleqProof }
      ]);

      expect(answer.status).toBe(422);
      expect(answer.body).toMatchObject({ error: "PARTIAL_INVALID", reason: "2" });
    });

    it("refuses a partial claimed under another operator's index", async () => {
      const answer = await signWith(([first, second]) => [first, { ...second, index: 3 }]);

      expect(answer.body).toMatchObject({ error: "PARTIAL_INVALID", reason: "3" });
    });

    it("refuses a partial computed on another phone number", async () => {
      const other = testHolder(deployment, { credential: { phoneNumber: "0900000001" } });
      const [, foreign] = await collectPartials([operator(1), operator(2)], other);
      const answer = await signWith(([first]) => [first, foreign]);

      expect(answer.body).toMatchObject({ error: "PARTIAL_INVALID", reason: "2" });
    });

    it("refuses a partial that is not a curve point", async () => {
      const answer = await signWith(([first, second]) => [first, { ...second, partial: "ff".repeat(64) }]);

      expect(answer.body).toMatchObject({ error: "PARTIAL_INVALID", reason: "2" });
    });

    it("combines its own partial in place of the one submitted under its index", async () => {
      const other = testHolder(deployment, { credential: { phoneNumber: "0900000001" } });
      const [foreign] = await collectPartials([operator(1)], other);
      const [honest] = await attest([operator(1), operator(2)], testHolder(deployment));
      const holder = testHolder(deployment);
      const [, second] = await collectPartials([operator(1), operator(2)], holder);
      const answer = await call(operator(1), "/v1/sign", { ...shareBody(holder), partials: [foreign, second] });

      expect(answer.status).toBe(200);
      expect(openAnswer(holder, "sign", answer.body)).toMatchObject({ seed: honest?.seed });
    });

    it("refuses a malformed partial", async () => {
      const answer = await signWith(([first]) => [first, { index: 2 }]);

      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({ error: "INVALID_REQUEST", reason: "partials" });
    });
  });

  describe("refuses malformed requests", () => {
    it("with a missing member", async () => {
      const answer = await call(operator(1), "/v1/share", { presentation: "x", timestamp: NOW });

      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({ error: "INVALID_REQUEST", reason: "holderCommitment" });
    });

    it("with a request time that is not a whole number", async () => {
      const answer = await call(operator(1), "/v1/share", { ...shareBody(testHolder(deployment)), timestamp: "1" });

      expect(answer.body).toMatchObject({ error: "INVALID_REQUEST", reason: "timestamp" });
    });

    it("with a body that is not JSON", async () => {
      const response = await fetch(operator(1).url + "/v1/share", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{"
      });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ error: "INVALID_REQUEST", reason: "body" });
    });

    it("with another media type", async () => {
      const response = await fetch(operator(1).url + "/v1/share", { method: "POST", body: "{}" });

      expect(response.status).toBe(415);
    });

    it("with a body that is too large", async () => {
      const response = await fetch(operator(1).url + "/v1/share", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ presentation: "a".repeat(300 * 1024) })
      });

      expect(response.status).toBe(413);
    });

    it("with a declared length that is too large, before reading the body", async () => {
      const upload = await uploadUntilAnswered(operator(1), "/v1/share", "length");

      expect(upload.status).toBe(413);
      expect(upload.body["error"]).toBe("PAYLOAD_TOO_LARGE");
      expect(upload.written).toBeLessThan(UPLOAD_LIMIT);
    });

    it("with a chunked body that never ends, as soon as it is too large", async () => {
      const upload = await uploadUntilAnswered(operator(1), "/v1/sign", "chunked");

      expect(upload.status).toBe(413);
      expect(upload.body["error"]).toBe("PAYLOAD_TOO_LARGE");
      expect(upload.written).toBeLessThan(UPLOAD_LIMIT);
      expect((await call(operator(1), "/v1/info")).status).toBe(200);
    });

    it("with a presentation that is too large", async () => {
      const answer = await call(operator(1), "/v1/share", {
        ...shareBody(testHolder(deployment)),
        presentation: "a".repeat(100 * 1024)
      });

      expect(answer.status).toBe(413);
    });

    it("to an unknown path or with the wrong method", async () => {
      const missing = await call(operator(1), "/v1/unknown");
      const wrongMethod = await fetch(operator(1).url + "/v1/share");

      expect(missing.status).toBe(404);
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.get("allow")).toBe("POST");
    });

    it("to an unknown path, keeping the connection open for the next request", async () => {
      expect(await getTwiceOnOneConnection(operator(1))).toEqual([404, 404]);
    });
  });
});

/**
 * Signs a status list of the test issuer whose purpose is suspension.
 *
 * @param suspendedIndexes The indexes whose bit is set.
 * @returns The status list JWT.
 */
function suspensionList(suspendedIndexes: readonly number[]): string {
  const bits = Buffer.alloc(16 * 1024);

  for (const index of suspendedIndexes) {
    bits[Math.floor(index / 8)] = (bits[Math.floor(index / 8)] ?? 0) | (0x80 >> (index % 8));
  }

  const url = statusListUrl(DEFAULT_CREDENTIAL_TYPE, "s0");

  return signJwt(
    TEST_STATUS_KEY,
    { jku: TEST_ISSUER_BASE + "api/keys", kid: TEST_STATUS_KEY_ID, typ: "JWT", alg: "ES256" },
    {
      iss: TEST_ISSUER_KEY.did,
      jti: url,
      sub: url + "#list",
      nbf: NOW - 3600,
      exp: NOW + 82_800,
      nonce: "E5F6G7H8",
      vc: {
        "@context": ["https://www.w3.org/2018/credentials/v1", "https://w3id.org/vc/status-list/2021/v1"],
        type: ["VerifiableCredential", "StatusList2021Credential"],
        credentialSubject: {
          type: "StatusList2021",
          statusPurpose: "suspension",
          encodedList: gzipSync(bits).toString("base64")
        }
      }
    }
  );
}

describe("credential status check", () => {
  const list = statusListUrl(DEFAULT_CREDENTIAL_TYPE, "s0");
  const requested: string[] = [];

  /**
   * Runs the status check for a credential with the given status entries against a list served from memory.
   *
   * @param entries The status entries of the credential.
   * @param suspended The indexes the served list marks as suspended.
   * @returns The error the check refuses with, or undefined if the credential is clear.
   */
  async function check(entries: Credential["status"], suspended: readonly number[] = []) {
    requested.length = 0;

    const fetcher = (url: string) => {
      requested.push(url);

      return url === STATUS_KEYS_URL
        ? Promise.resolve(statusListKeySet())
        : url === list
          ? Promise.resolve(suspensionList(suspended))
          : Promise.reject(new Error("Not found"));
    };

    try {
      await checkCredentialStatus({ status: entries } as unknown as Credential, fetcher, STATUS_KEYS_URL, NOW, 300);
    } catch (error) {
      if (error instanceof OperatorError) {
        return error;
      }

      throw error;
    }

    return undefined;
  }

  it("refuses a credential without any status entry", async () => {
    expect((await check([]))?.code).toBe("CREDENTIAL_STATUS_MISSING");
  });

  it("refuses a suspended credential", async () => {
    expect((await check([{ list, index: "7", purpose: "suspension" }], [7]))?.code).toBe("CREDENTIAL_SUSPENDED");
  });

  it("accepts a credential that is not suspended", async () => {
    expect(await check([{ list, index: "7", purpose: "suspension" }], [8])).toBeUndefined();
    expect(requested).toEqual([STATUS_KEYS_URL, list]);
  });

  it("refuses a credential with too many status entries before downloading anything", async () => {
    const entries = Array.from({ length: MAX_STATUS_ENTRIES + 1 }, (_, index) => ({
      list,
      index: String(index),
      purpose: "suspension"
    }));

    expect((await check(entries))?.code).toBe("CREDENTIAL_STATUS_COUNT");
    expect(requested).toEqual([]);
  });

  it("refuses a status list on another origin than the key set before downloading anything", async () => {
    for (const address of [
      "https://elsewhere.example/api/status-list/r0",
      "https://issuer.example:8443/api/status-list/r0",
      "http://issuer.example/api/status-list/r0",
      "https://user@issuer.example/api/status-list/r0",
      "https://user:secret@issuer.example/api/status-list/r0",
      "not an address"
    ]) {
      const entries = [
        { list, index: "7", purpose: "suspension" },
        { list: address, index: "7", purpose: "revocation" }
      ];

      expect((await check(entries))?.code).toBe("STATUS_LIST_ORIGIN");
      expect(requested).toEqual([]);
    }
  });
});

describe("status download", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the body of a short answer", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("list")));

    await expect(fetchStatusText(STATUS_KEYS_URL)).resolves.toBe("list");
  });

  it("refuses an address that is not HTTPS without downloading", async () => {
    const fetcher = vi.fn();

    vi.stubGlobal("fetch", fetcher);

    await expect(fetchStatusText("http://issuer.example/api/keys")).rejects.toThrow("HTTPS");
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("stops reading an answer that never ends once it is too long", async () => {
    let served = 0;
    let cancelled = false;
    const chunk = new Uint8Array(64 * 1024);
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        served += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel: () => {
        cancelled = true;
      }
    });

    vi.stubGlobal("fetch", () => Promise.resolve(new Response(body)));

    await expect(fetchStatusText(STATUS_KEYS_URL)).rejects.toThrow("too long");
    expect(cancelled).toBe(true);
    expect(served).toBeLessThanOrEqual(MAX_STATUS_ANSWER_BYTES + 3 * chunk.byteLength);
  });
});
