/**
 * \file relay.test.ts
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
  bytesToHex,
  type EncryptionKeyPair,
  generateEncryptionKeyPair,
  generateHolderSecret,
  hexToBytes,
  holderCommitment,
  openResponse,
  presentationNonce
} from "@biglup/twdiw-midnight-core";
import { createTestKey, DEFAULT_PHONE_CLAIM, didFromJwk } from "@biglup/twdiw-midnight-fixtures";
import { createPublicKey, verify } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  clientAddress,
  DEFAULT_MAX_SESSIONS_PER_CLIENT,
  MAX_RELAY_SESSIONS,
  normalizeAddress,
  OperatorError,
  type RunningServer,
  type SessionRequest,
  startRelayServer
} from "../src/index.js";
import {
  call,
  jwtPayload,
  localAddress,
  NOW,
  RELAY_IDLE_SECONDS,
  RELAY_LIFETIME_SECONDS,
  RELAY_PUBLIC_URL,
  simulateWallet,
  startOperators,
  startTestRelay,
  StatusFixtures,
  type TestRelay
} from "./harness.js";

const PHONE_NUMBER = "0987654321";

/** A holder of the tests: a commitment, an encryption key pair and the body that opens a session for them. */
interface SessionHolder {
  /** The holder commitment. */
  readonly commitment: Uint8Array;
  /** The key pair the operators encrypt their answers to. */
  readonly encryptionKeys: EncryptionKeyPair;
  /** The body of POST /v1/sessions. */
  readonly body: { holderCommitment: string; encryptionKey: string; timestamp: number };
}

/**
 * Creates a holder with a fresh commitment and encryption key pair.
 *
 * @returns The holder.
 */
function newHolder(): SessionHolder {
  const commitment = holderCommitment(generateHolderSecret());
  const encryptionKeys = generateEncryptionKeyPair();

  return {
    commitment,
    encryptionKeys,
    body: {
      holderCommitment: bytesToHex(commitment),
      encryptionKey: bytesToHex(encryptionKeys.publicKey),
      timestamp: NOW
    }
  };
}

/**
 * Opens a session and returns its answer, failing the test if the relay refuses.
 *
 * @param server The relay service.
 * @param holder The holder.
 * @returns The session identifier and the wallet link.
 */
async function openSession(server: RunningServer, holder: SessionHolder): Promise<{ sessionId: string; link: string }> {
  const answer = await call(server, "/v1/sessions", holder.body);

  if (answer.status !== 200) {
    throw new Error(`Session refused with ${String(answer.body["error"])}`);
  }

  return { sessionId: String(answer.body["sessionId"]), link: String(answer.body["link"]) };
}

/**
 * Makes the request that opens a session for a holder, as the relay reads it.
 *
 * @param holder The holder.
 * @returns The request.
 */
function sessionRequest(holder: SessionHolder): SessionRequest {
  return { holderCommitment: holder.commitment, encryptionKey: holder.encryptionKeys.publicKey, timestamp: NOW };
}

/**
 * Opens a session with an X-Forwarded-For header.
 *
 * @param server The relay service.
 * @param forwardedFor The value of the header.
 * @returns The HTTP status and the parsed answer.
 */
async function openForwarded(
  server: RunningServer,
  forwardedFor: string
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(server.url + "/v1/sessions", {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": forwardedFor },
    body: JSON.stringify(newHolder().body)
  });

  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/**
 * Posts a form to the response address of the relay.
 *
 * @param server The relay service.
 * @param form The form fields.
 * @param type The content type.
 * @returns The HTTP status and the parsed answer.
 */
async function postForm(
  server: RunningServer,
  form: Record<string, string>,
  type = "application/x-www-form-urlencoded"
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await fetch(server.url + "/v1/responses", {
    method: "POST",
    headers: { "content-type": type },
    body: new URLSearchParams(form).toString()
  });

  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

describe("presentation relay", () => {
  let relay: TestRelay;

  beforeEach(async () => {
    relay = await startTestRelay();
  });

  afterEach(async () => {
    await relay.server.close();
  });

  it("answers a session with a signed request for the phone number card only, bound to the holder's nonce", async () => {
    const holder = newHolder();
    const answer = await call(relay.server, "/v1/sessions", holder.body);
    const requestUri = String(answer.body["requestUri"]);

    expect(answer.status).toBe(200);
    expect(answer.body["expiresAt"]).toBe(NOW + RELAY_IDLE_SECONDS);
    expect(String(answer.body["sessionId"])).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(requestUri.startsWith(RELAY_PUBLIC_URL + "/v1/requests/")).toBe(true);
    expect(answer.body["link"]).toBe(
      "modadigitalwallet://authorize?client_id=" +
        encodeURIComponent(relay.clientId) +
        "&request_uri=" +
        encodeURIComponent(requestUri)
    );

    const response = await fetch(localAddress(relay.server, requestUri));
    const requestObject = await response.text();
    const [header = "", payload = "", signature = ""] = requestObject.split(".");
    const request = jwtPayload(requestObject);
    const publicKey = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: relay.key.x, y: relay.key.y },
      format: "jwk"
    });

    expect(response.headers.get("content-type")).toBe("application/oauth-authz-req+jwt");
    expect(JSON.parse(Buffer.from(header, "base64url").toString("utf8"))).toEqual({
      alg: "ES256",
      typ: "oauth-authz-req+jwt",
      kid: `${relay.clientId}#${relay.clientId.slice("did:key:".length)}`
    });
    expect(
      verify(
        "sha256",
        Buffer.from(`${header}.${payload}`, "ascii"),
        { key: publicKey, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature, "base64url")
      )
    ).toBe(true);
    expect(relay.clientId).toBe(didFromJwk({ kty: "EC", crv: "P-256", x: relay.key.x, y: relay.key.y }));
    expect(request).toMatchObject({
      response_type: "vp_token",
      response_mode: "direct_post",
      client_id: relay.deployment.deployment.audience,
      response_uri: RELAY_PUBLIC_URL + "/v1/responses",
      nonce: presentationNonce(
        holder.commitment,
        holder.encryptionKeys.publicKey,
        relay.deployment.deployment.deploymentId,
        BigInt(NOW)
      ),
      state: requestUri.slice((RELAY_PUBLIC_URL + "/v1/requests/").length),
      client_metadata: { vp_formats: { jwt_vc: { alg: ["ES256"] }, jwt_vp: { alg: ["ES256"] } } },
      iss: relay.clientId,
      aud: relay.clientId,
      exp: NOW + RELAY_LIFETIME_SECONDS
    });
    expect(request["presentation_definition"]).toMatchObject({
      id: "MobilePhoneNumberCard",
      input_descriptors: [
        {
          id: "MobilePhoneNumberCard_1",
          constraints: {
            fields: [
              { filter: { contains: { const: "MobilePhoneNumberCard" }, type: "array" }, path: ["$.type"] },
              { path: [`$.credentialSubject.${DEFAULT_PHONE_CLAIM}`] }
            ],
            limit_disclosure: "required"
          }
        }
      ]
    });
  });

  it("returns a presentation the wallet posts to the holder once, then deletes it", async () => {
    const session = await openSession(relay.server, newHolder());
    const pending = await call(relay.server, "/v1/sessions/" + session.sessionId);

    expect(pending.body).toEqual({ status: "pending", expiresAt: NOW + RELAY_IDLE_SECONDS });

    const wallet = await simulateWallet(relay.server, session.link);

    expect(wallet.status).toBe(200);
    expect(wallet.body).toEqual({ code: 0, message: "success" });

    const received = await call(relay.server, "/v1/sessions/" + session.sessionId);
    const again = await call(relay.server, "/v1/sessions/" + session.sessionId);

    expect(received.body).toEqual({ status: "received", presentation: wallet.presentation });
    expect(again.status).toBe(404);
    expect(again.body["error"]).toBe("SESSION_NOT_FOUND");
    expect(relay.relay.size).toBe(0);
    expect(
      (await fetch(localAddress(relay.server, new URL(session.link).searchParams.get("request_uri") ?? ""))).status
    ).toBe(404);
  });

  it("hands over a presentation the operators accept for the holder commitment and encryption key", async () => {
    const holder = newHolder();
    const operators = await startOperators(relay.deployment.configs, new StatusFixtures());

    try {
      const session = await openSession(relay.server, holder);

      await simulateWallet(relay.server, session.link);

      const received = await call(relay.server, "/v1/sessions/" + session.sessionId);
      const [operator] = operators.servers;

      if (operator === undefined) {
        throw new Error("No operator");
      }

      const share = await call(operator, "/v1/share", { ...holder.body, presentation: received.body["presentation"] });

      const opened = openResponse({
        deploymentId: relay.deployment.deployment.deploymentId,
        operatorIndex: 1,
        route: "share",
        holderCommitment: holder.commitment,
        timestamp: BigInt(NOW),
        ephemeralKey: hexToBytes("Ephemeral key", String(share.body["ephemeralKey"]), 32),
        ciphertext: Buffer.from(String(share.body["ciphertext"]), "hex"),
        secretKey: holder.encryptionKeys.secretKey
      });

      expect(share.status).toBe(200);
      expect(share.body["index"]).toBe(1);
      expect(JSON.parse(new TextDecoder().decode(opened))).toMatchObject({ index: 1 });
    } finally {
      await operators.close();
    }
  });

  it("refuses a second answer for a session the wallet answered", async () => {
    const session = await openSession(relay.server, newHolder());

    await simulateWallet(relay.server, session.link);

    const requestUri = new URL(session.link).searchParams.get("request_uri") ?? "";
    const refetch = await fetch(localAddress(relay.server, requestUri));
    const repost = await postForm(relay.server, {
      state: requestUri.slice((RELAY_PUBLIC_URL + "/v1/requests/").length),
      vp_token: "a.b.c",
      presentation_submission: "{}"
    });

    expect(refetch.status).toBe(409);
    expect(repost).toMatchObject({ status: 409, body: { error: "SESSION_ANSWERED" } });
  });

  it("refuses a presentation for another nonce or audience and keeps the session open", async () => {
    const session = await openSession(relay.server, newHolder());
    const otherNonce = await simulateWallet(relay.server, session.link, { nonce: "another-nonce" });
    const otherAudience = await simulateWallet(relay.server, session.link, { audience: "https://other.example" });
    const valid = await simulateWallet(relay.server, session.link);

    expect(otherNonce).toMatchObject({ status: 422, body: { error: "INVALID_PRESENTATION" } });
    expect(otherAudience).toMatchObject({ status: 422, body: { error: "INVALID_PRESENTATION" } });
    expect(valid.status).toBe(200);
  });

  it("refuses a presentation from an issuer the deployment does not accept and keeps the session open", async () => {
    const session = await openSession(relay.server, newHolder());
    const untrusted = await simulateWallet(relay.server, session.link, {
      credential: { issuerKey: createTestKey("other issuer") }
    });
    const pending = await call(relay.server, "/v1/sessions/" + session.sessionId);
    const valid = await simulateWallet(relay.server, session.link);

    expect(untrusted).toMatchObject({ status: 422, body: { error: "INVALID_PRESENTATION", reason: "issuer" } });
    expect(pending.body["status"]).toBe("pending");
    expect(valid.status).toBe(200);
  });

  it("signs the request object again each time the wallet fetches it", async () => {
    const session = await openSession(relay.server, newHolder());
    const address = localAddress(relay.server, new URL(session.link).searchParams.get("request_uri") ?? "");
    const first = await (await fetch(address)).text();

    relay.clock.now += 5;

    const second = await (await fetch(address)).text();
    const publicKey = createPublicKey({
      key: { kty: "EC", crv: "P-256", x: relay.key.x, y: relay.key.y },
      format: "jwk"
    });

    for (const requestObject of [first, second]) {
      const [header = "", payload = "", signature = ""] = requestObject.split(".");

      expect(
        verify(
          "sha256",
          Buffer.from(`${header}.${payload}`, "ascii"),
          { key: publicKey, dsaEncoding: "ieee-p1363" },
          Buffer.from(signature, "base64url")
        )
      ).toBe(true);
    }

    expect(jwtPayload(second)).toEqual(jwtPayload(first));
    expect(jwtPayload(first)["exp"]).toBe(NOW + RELAY_LIFETIME_SECONDS);
  });

  it("forgets a session whose request object the wallet did not fetch after the idle time", async () => {
    const idle = await openSession(relay.server, newHolder());
    const fetched = await openSession(relay.server, newHolder());

    await fetch(localAddress(relay.server, new URL(fetched.link).searchParams.get("request_uri") ?? ""));
    relay.clock.now += RELAY_IDLE_SECONDS - 1;

    expect((await call(relay.server, "/v1/sessions/" + idle.sessionId)).body).toEqual({
      status: "pending",
      expiresAt: NOW + RELAY_IDLE_SECONDS
    });
    expect((await call(relay.server, "/v1/sessions/" + fetched.sessionId)).body).toEqual({
      status: "pending",
      expiresAt: NOW + RELAY_LIFETIME_SECONDS
    });

    relay.clock.now += 1;

    expect((await call(relay.server, "/v1/sessions/" + idle.sessionId)).status).toBe(404);
    expect(
      (await fetch(localAddress(relay.server, new URL(idle.link).searchParams.get("request_uri") ?? ""))).status
    ).toBe(404);
    expect(relay.relay.size).toBe(1);

    const wallet = await simulateWallet(relay.server, fetched.link);
    const received = await call(relay.server, "/v1/sessions/" + fetched.sessionId);

    expect(received.body).toEqual({ status: "received", presentation: wallet.presentation });
  });

  it("forgets sessions after their lifetime, answered or not", async () => {
    const waiting = await openSession(relay.server, newHolder());
    const answered = await openSession(relay.server, newHolder());

    await fetch(localAddress(relay.server, new URL(waiting.link).searchParams.get("request_uri") ?? ""));
    await simulateWallet(relay.server, answered.link);
    relay.clock.now += RELAY_LIFETIME_SECONDS - 1;

    expect((await call(relay.server, "/v1/sessions/" + waiting.sessionId)).body["status"]).toBe("pending");

    relay.clock.now += 1;

    expect((await call(relay.server, "/v1/sessions/" + waiting.sessionId)).status).toBe(404);
    expect((await call(relay.server, "/v1/sessions/" + answered.sessionId)).status).toBe(404);
    expect(relay.relay.size).toBe(0);

    relay.clock.now = NOW;

    const wallet = await fetch(localAddress(relay.server, new URL(waiting.link).searchParams.get("request_uri") ?? ""));

    expect(wallet.status).toBe(404);
  });

  it("refuses a request time outside the clock skew", async () => {
    const holder = newHolder();
    const answer = await call(relay.server, "/v1/sessions", { ...holder.body, timestamp: NOW - 3600 });

    expect(answer.status).toBe(422);
    expect(answer.body["error"]).toBe("STALE_TIMESTAMP");
  });

  it("refuses new sessions while it holds the most it can", () => {
    const request = sessionRequest(newHolder());

    for (let count = 0; count < MAX_RELAY_SESSIONS; count += 1) {
      relay.relay.open(request, `10.${String(count >> 16)}.${String((count >> 8) & 255)}.${String(count & 255)}`);
    }

    expect(MAX_RELAY_SESSIONS).toBe(16_384);
    expect(() => relay.relay.open(request, "198.51.100.1")).toThrow(new OperatorError("SESSION_LIMIT"));

    relay.clock.now += RELAY_IDLE_SECONDS;

    expect(relay.relay.open(request, "198.51.100.1").sessionId).toHaveLength(43);
    expect(relay.relay.size).toBe(1);
  });

  it("refuses a client more sessions than its share while other clients still open theirs", () => {
    const request = sessionRequest(newHolder());

    for (let count = 0; count < DEFAULT_MAX_SESSIONS_PER_CLIENT; count += 1) {
      relay.relay.open(request, "198.51.100.1");
    }

    expect(() => relay.relay.open(request, "198.51.100.1")).toThrow(new OperatorError("CLIENT_SESSION_LIMIT"));
    expect(relay.relay.open(request, "198.51.100.2").sessionId).toHaveLength(43);

    relay.clock.now += RELAY_IDLE_SECONDS;

    expect(relay.relay.open(request, "198.51.100.1").sessionId).toHaveLength(43);
  });

  it("frees a client's place when its presentation is collected", async () => {
    const sessions = [];

    for (let count = 0; count < DEFAULT_MAX_SESSIONS_PER_CLIENT; count += 1) {
      sessions.push(await openSession(relay.server, newHolder()));
    }

    const refused = await call(relay.server, "/v1/sessions", newHolder().body);
    const [first] = sessions;

    expect(refused).toMatchObject({ status: 429, body: { error: "CLIENT_SESSION_LIMIT" } });

    if (first === undefined) {
      throw new Error("No session");
    }

    await simulateWallet(relay.server, first.link);
    await call(relay.server, "/v1/sessions/" + first.sessionId);

    expect((await call(relay.server, "/v1/sessions", newHolder().body)).status).toBe(200);
  });

  it("counts sessions by connection address and ignores X-Forwarded-For by default", async () => {
    for (let count = 0; count < DEFAULT_MAX_SESSIONS_PER_CLIENT; count += 1) {
      expect((await openForwarded(relay.server, `198.51.100.${String(count)}`)).status).toBe(200);
    }

    expect(await openForwarded(relay.server, "198.51.100.200")).toMatchObject({
      status: 429,
      body: { error: "CLIENT_SESSION_LIMIT" }
    });
  });

  it("counts sessions by the last X-Forwarded-For entry behind a trusted proxy", async () => {
    const proxied = await startTestRelay(1, 1, { trustProxy: true });

    try {
      for (let count = 0; count < DEFAULT_MAX_SESSIONS_PER_CLIENT; count += 1) {
        const forwarded = count % 2 === 0 ? `203.0.113.${String(count)}, 198.51.100.7` : "::ffff:198.51.100.7";

        expect((await openForwarded(proxied.server, forwarded)).status).toBe(200);
      }

      expect((await openForwarded(proxied.server, "203.0.113.99, 198.51.100.7")).status).toBe(429);
      expect((await openForwarded(proxied.server, "198.51.100.7:40001")).status).toBe(429);
      expect((await openForwarded(proxied.server, "198.51.100.7:40002")).status).toBe(429);
      expect((await openForwarded(proxied.server, "198.51.100.7, 198.51.100.8")).status).toBe(200);
      expect((await call(proxied.server, "/v1/sessions", newHolder().body)).status).toBe(200);
    } finally {
      await proxied.server.close();
    }
  });

  it("counts IPv6 clients by their /64 prefix", () => {
    const request = sessionRequest(newHolder());

    for (let count = 0; count < DEFAULT_MAX_SESSIONS_PER_CLIENT; count += 1) {
      relay.relay.open(request, normalizeAddress(`2001:db8:1:2:${String(count)}::${String(count + 1)}`));
    }

    expect(() => relay.relay.open(request, normalizeAddress("2001:db8:1:2:ffff::1"))).toThrow(
      new OperatorError("CLIENT_SESSION_LIMIT")
    );
    expect(relay.relay.open(request, normalizeAddress("2001:db8:1:3::1")).sessionId).toHaveLength(43);
  });

  it("writes client addresses in one form", () => {
    const request = (forwardedFor: string | undefined, remoteAddress: string | undefined): IncomingMessage =>
      ({
        headers: forwardedFor === undefined ? {} : { "x-forwarded-for": forwardedFor },
        socket: { remoteAddress }
      }) as unknown as IncomingMessage;

    expect(normalizeAddress("::FFFF:192.0.2.1")).toBe("192.0.2.1");
    expect(normalizeAddress("2001:DB8::1")).toBe("2001:db8:0:0::/64");
    expect(normalizeAddress("2001:0db8:0001:0002:0003:0004:0005:0006")).toBe("2001:db8:1:2::/64");
    expect(normalizeAddress("fe80::1%eth0")).toBe("fe80:0:0:0::/64");
    expect(normalizeAddress("64:ff9b::192.0.2.1")).toBe("64:ff9b:0:0::/64");
    expect(normalizeAddress("::1")).toBe("0:0:0:0::/64");
    expect(normalizeAddress("192.0.2.1")).toBe("192.0.2.1");
    expect(normalizeAddress("::ffff:c000:201")).toBe("192.0.2.1");
    expect(normalizeAddress("0:0:0:0:0:ffff:192.0.2.1")).toBe("192.0.2.1");
    expect(normalizeAddress("::fffe:c000:201")).toBe("0:0:0:0::/64");
    expect(clientAddress(request("192.0.2.9", "::ffff:192.0.2.1"), false)).toBe("192.0.2.1");
    expect(clientAddress(request("192.0.2.8,  192.0.2.9 ", "192.0.2.1"), true)).toBe("192.0.2.9");
    expect(clientAddress(request(undefined, "192.0.2.1"), true)).toBe("192.0.2.1");
    expect(clientAddress(request("192.0.2.9:51234", "192.0.2.1"), true)).toBe("192.0.2.9");
    expect(clientAddress(request("[2001:db8:1:2::9]", "192.0.2.1"), true)).toBe("2001:db8:1:2::/64");
    expect(clientAddress(request("192.0.2.8, [2001:db8:1:2::9]:443", "192.0.2.1"), true)).toBe("2001:db8:1:2::/64");
    expect(clientAddress(request("[::ffff:192.0.2.9]:80", "192.0.2.1"), true)).toBe("192.0.2.9");
    expect(clientAddress(request(undefined, undefined), false)).toBe("unknown");
  });

  describe("refuses malformed requests", () => {
    it("with a missing member or a malformed commitment", async () => {
      const missing = await call(relay.server, "/v1/sessions", { timestamp: NOW });
      const short = await call(relay.server, "/v1/sessions", { holderCommitment: "00", timestamp: NOW });

      expect(missing.body).toMatchObject({ error: "INVALID_REQUEST", reason: "holderCommitment" });
      expect(short.body).toMatchObject({ error: "INVALID_REQUEST", reason: "holderCommitment" });
    });

    it("without an encryption key or with a malformed one", async () => {
      const { holderCommitment: commitment } = newHolder().body;
      const missing = await call(relay.server, "/v1/sessions", { holderCommitment: commitment, timestamp: NOW });
      const short = await call(relay.server, "/v1/sessions", {
        holderCommitment: commitment,
        encryptionKey: "00".repeat(31),
        timestamp: NOW
      });

      expect(missing).toMatchObject({ status: 400, body: { error: "INVALID_REQUEST", reason: "encryptionKey" } });
      expect(short).toMatchObject({ status: 400, body: { error: "INVALID_REQUEST", reason: "encryptionKey" } });
      expect(relay.relay.size).toBe(0);
    });

    it("with a form that lacks a field or repeats one", async () => {
      const lacking = await postForm(relay.server, { state: "state", vp_token: "a.b.c" });
      const body = "state=a&state=b&vp_token=a.b.c&presentation_submission=%7B%7D";
      const repeated = await fetch(relay.server.url + "/v1/responses", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body
      });

      expect(lacking).toMatchObject({ status: 400, body: { error: "INVALID_REQUEST", reason: "form" } });
      expect(repeated.status).toBe(400);
    });

    it("with a form for an unknown state or of another media type", async () => {
      const form = { state: "unknown", vp_token: "a.b.c", presentation_submission: "{}" };

      expect(await postForm(relay.server, form)).toMatchObject({ status: 404, body: { error: "SESSION_NOT_FOUND" } });
      expect((await postForm(relay.server, form, "text/plain")).status).toBe(415);
    });

    it("with a presentation that is too large", async () => {
      const form = { state: "state", vp_token: "a".repeat(100 * 1024), presentation_submission: "{}" };

      expect((await postForm(relay.server, form)).status).toBe(413);
    });

    it("to an unknown path or with the wrong method", async () => {
      const missing = await call(relay.server, "/v1/sessions/a/b");
      const wrongMethod = await fetch(relay.server.url + "/v1/responses");

      expect(missing.status).toBe(404);
      expect(missing.body["error"]).toBe("NOT_FOUND");
      expect(wrongMethod.status).toBe(405);
      expect(wrongMethod.headers.get("allow")).toBe("POST");
    });
  });
});

describe("relay logs", () => {
  const written: string[] = [];

  beforeEach(() => {
    written.length = 0;

    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
        written.push(String(chunk));

        return true;
      });
    }

    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        written.push(args.map(String).join(" "));
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hold route patterns and result codes only, never a presentation, a session or a phone number", async () => {
    const relay = await startTestRelay();
    const holder = newHolder();
    const secrets: string[] = [PHONE_NUMBER, PHONE_NUMBER.slice(1)];

    try {
      const session = await openSession(relay.server, holder);
      const refused = await simulateWallet(relay.server, session.link, {
        nonce: "another-nonce",
        credential: { phoneNumber: PHONE_NUMBER }
      });
      const wallet = await simulateWallet(relay.server, session.link, { credential: { phoneNumber: PHONE_NUMBER } });
      const request = jwtPayload(wallet.requestObject);

      await call(relay.server, "/v1/sessions/" + session.sessionId);
      await call(relay.server, "/v1/sessions/" + session.sessionId);

      for (const presentation of [refused.presentation, wallet.presentation]) {
        secrets.push(presentation, ...presentation.split(/[.~]/).filter((piece) => piece.length >= 16));
      }

      secrets.push(session.sessionId, String(request["state"]), String(request["nonce"]), holder.body.holderCommitment);
    } finally {
      await relay.server.close();
    }

    const text = written.join("\n") + JSON.stringify(relay.logs);

    expect(relay.logs.flatMap((entry) => (entry.event === "request" ? [[entry.route, entry.code]] : []))).toEqual([
      ["/v1/sessions", "OK"],
      ["/v1/requests/:state", "OK"],
      ["/v1/responses", "INVALID_PRESENTATION"],
      ["/v1/requests/:state", "OK"],
      ["/v1/responses", "OK"],
      ["/v1/sessions/:id", "OK"],
      ["/v1/sessions/:id", "SESSION_NOT_FOUND"]
    ]);

    for (const secret of secrets) {
      expect(text).not.toContain(secret);
    }
  });

  it("are written as JSON lines on standard output by default", async () => {
    const relay = await startTestRelay();
    const server = await startRelayServer(relay.relay, { port: 0 });

    try {
      await call(server, "/v1/sessions", newHolder().body);
    } finally {
      await server.close();
      await relay.server.close();
    }

    const entries = written
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(entries.map((entry) => [entry["event"], entry["route"], entry["code"]])).toEqual([
      ["relay-listening", undefined, undefined],
      ["request", "/v1/sessions", "OK"]
    ]);
    expect(entries[0]?.["clientId"]).toBe(relay.clientId);
  });
});
