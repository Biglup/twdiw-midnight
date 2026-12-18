/**
 * \file fixture-backend.test.ts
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

// @vitest-environment node
import { MemoryAttestationStore } from "@biglup/twdiw-midnight-client";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FIXTURE_OPERATOR_COUNT, type FixtureBackend, startFixtureBackend } from "../dev/fixture-backend.js";
import { parseDemoConfig } from "../src/config.js";
import { FIXTURE_PRESENTATION_PATH, FIXTURE_ZK_CONFIG_PATH } from "../src/fixtures/endpoints.js";
import { createVerificationServices } from "../src/verification.js";

let backend: FixtureBackend;
let server: Server;
let origin: string;

beforeAll(async () => {
  backend = await startFixtureBackend();
  server = createServer((request, response) => {
    backend.handle(request, response, () => {
      response.statusCode = 404;
      response.end();
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => {
    server.close(() => {
      resolve();
    });
  });
  await backend.close();
});

/**
 * Builds the configuration the dev server gives the page in fixture mode.
 *
 * @param digest The deployment digest the page pins. Defaults to the digest of the test deployment.
 * @returns The configuration.
 */
function pageConfig(digest: string = backend.deploymentDigest) {
  return parseDemoConfig(
    {
      VITE_NETWORK: "undeployed",
      VITE_CONTRACT_ADDRESS: "0".repeat(64),
      VITE_OPERATOR_URLS: backend.operatorPaths.join(","),
      VITE_DEPLOYMENT_DIGEST: digest,
      VITE_RELAY_URL: backend.relayPath,
      VITE_ZK_CONFIG_URL: FIXTURE_ZK_CONFIG_PATH
    },
    origin
  );
}

describe("fixture backend", () => {
  it("serves one path per operator and one for the relay", () => {
    expect(backend.operatorPaths).toHaveLength(FIXTURE_OPERATOR_COUNT);
    expect(backend.relayPath).toBe("/__fixtures/relay");
  });

  it("passes on requests that are not for it", async () => {
    expect((await fetch(origin + "/index.html")).status).toBe(404);
  });

  it("answers an operator's info request through the forwarding path", async () => {
    const answer = (await (await fetch(`${origin}${backend.operatorPaths[0] ?? ""}/v1/info`)).json()) as {
      index: number;
    };

    expect(answer.index).toBe(1);
  });

  it("makes a test presentation for a nonce and audience", async () => {
    const response = await fetch(origin + FIXTURE_PRESENTATION_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nonce: "n", audience: "a" })
    });
    const payload = JSON.parse(Buffer.from((await response.text()).split(".")[1] ?? "", "base64url").toString()) as {
      nonce: string;
      aud: string;
    };

    expect(payload).toMatchObject({ nonce: "n", aud: "a" });
  });

  it("refuses a malformed presentation request", async () => {
    const response = await fetch(origin + FIXTURE_PRESENTATION_PATH, { method: "POST", body: "not json" });

    expect(response.status).toBe(502);
  });

  it("lets the page verify without a wallet: session, test presentation, attestation, restore", async () => {
    const store = new MemoryAttestationStore();
    const now = Math.floor(Date.now() / 1000);
    const services = createVerificationServices(pageConfig(), { store, now: () => now });
    const session = await services.beginVerification(new AbortController().signal);

    expect(session.link.startsWith("modadigitalwallet://authorize?")).toBe(true);

    const { nonce, audience } = await session.describeRequest();
    const attestation = await session.attest(backend.presentationFor(nonce, audience));

    expect(attestation.expiry).toBeGreaterThan(BigInt(now));
    expect((await services.restoreAttestation())?.seed).toEqual(attestation.seed);
  });

  it("restores nothing once the attestation has expired", async () => {
    const store = new MemoryAttestationStore();
    const now = Math.floor(Date.now() / 1000);
    const session = await createVerificationServices(pageConfig(), { store, now: () => now }).beginVerification(
      new AbortController().signal
    );
    const { nonce, audience } = await session.describeRequest();

    await session.attest(backend.presentationFor(nonce, audience));

    const later = createVerificationServices(pageConfig(), { store, now: () => now + 365 * 86_400 });

    expect(await later.restoreAttestation()).toBeUndefined();
  });

  it("restores an attestation only while the proof time bound is within its expiry", async () => {
    const store = new MemoryAttestationStore();
    const now = Math.floor(Date.now() / 1000);
    const session = await createVerificationServices(pageConfig(), { store, now: () => now }).beginVerification(
      new AbortController().signal
    );
    const { nonce, audience } = await session.describeRequest();
    const { expiry } = await session.attest(backend.presentationFor(nonce, audience));
    const at = (time: bigint) => createVerificationServices(pageConfig(), { store, now: () => Number(time) });

    expect(await at(expiry - 8000n).restoreAttestation()).toBeDefined();
    expect(await at(expiry - 60n).restoreAttestation()).toBeUndefined();
  });

  it("trusts no operator when the page pins another deployment", async () => {
    const services = createVerificationServices(pageConfig("ff".repeat(32)), {
      store: new MemoryAttestationStore(),
      now: () => Math.floor(Date.now() / 1000)
    });

    await expect(services.restoreAttestation()).rejects.toThrow("No operator reported the expected deployment");
  });
});
