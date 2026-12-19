/**
 * \file presentation-relay.test.ts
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

import { bytesToHex, deploymentDigest } from "@biglup/twdiw-midnight-core";
import {
  jwtPayload,
  localAddress,
  NOW,
  RELAY_IDLE_SECONDS,
  RELAY_LIFETIME_SECONDS,
  simulateWallet,
  startOperators,
  startTestRelay,
  StatusFixtures,
  type TestRelay
} from "@biglup/twdiw-midnight-operator/testing";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  ClientError,
  createHolder,
  type Fetch,
  type PresentationSession,
  requestAttestation,
  startPresentation
} from "../src/index.js";
import { recordingFetch } from "./harness.js";

/**
 * Captures the client error an asynchronous call fails with.
 *
 * @param action The call.
 * @returns The error.
 */
async function failure(action: () => Promise<unknown>): Promise<ClientError> {
  try {
    await action();
  } catch (error) {
    if (error instanceof ClientError) {
      return error;
    }
  }

  throw new Error("Expected a client error");
}

describe("startPresentation", () => {
  let relay: TestRelay;

  beforeEach(async () => {
    relay = await startTestRelay();
  });

  afterEach(async () => {
    await relay.server.close();
  });

  /**
   * Opens a session for a new holder with short polling times.
   *
   * @param options Options to change.
   * @returns The session and its holder.
   */
  async function open(
    options: { fetch?: Fetch; signal?: AbortSignal; timeoutMs?: number } = {}
  ): Promise<{ session: PresentationSession; holder: ReturnType<typeof createHolder> }> {
    const holder = createHolder();
    const session = await startPresentation(relay.server.url, {
      holder,
      timestamp: NOW,
      pollIntervalMs: 5,
      ...options
    });

    return { session, holder };
  }

  it("opens a session bound to the holder and returns the presentation the wallet posts", async () => {
    const recording = recordingFetch();
    const { session, holder } = await open({ fetch: recording.fetch });
    const waiting = session.waitForPresentation();
    const wallet = await simulateWallet(relay.server, session.link);

    expect(session.timestamp).toBe(NOW);
    expect(session.expiresAt).toBe(NOW + RELAY_IDLE_SECONDS);
    expect(session.link.startsWith("modadigitalwallet://authorize?")).toBe(true);
    expect(jwtPayload(wallet.requestObject)["nonce"]).toBe(
      holder.nonceFor(relay.deployment.deployment.deploymentId, NOW)
    );
    expect(await waiting).toBe(wallet.presentation);
    expect(recording.requested[0]).toBe(relay.server.url + "/v1/sessions");
    expect(recording.requested.slice(1).every((url) => url.startsWith(relay.server.url + "/v1/sessions/"))).toBe(true);
  });

  it("gives a presentation the operators attest for the same holder and request time", async () => {
    const operators = await startOperators(relay.deployment.configs, new StatusFixtures());

    try {
      const { session, holder } = await open();
      const waiting = session.waitForPresentation();

      await simulateWallet(relay.server, session.link);

      const attestation = await requestAttestation({
        operators: operators.servers.map((server) => server.url),
        expectedDeployment: bytesToHex(deploymentDigest(relay.deployment.deployment)),
        holder,
        presentation: await waiting,
        timestamp: session.timestamp
      });

      expect(attestation.signatures.filter((signature) => signature !== undefined)).toHaveLength(1);
    } finally {
      await operators.close();
    }
  });

  it("gives up when the wallet does not answer in time", async () => {
    const { session } = await open({ timeoutMs: 30 });

    expect((await failure(() => session.waitForPresentation())).code).toBe("PRESENTATION_TIMEOUT");
  });

  it("stops when the signal aborts", async () => {
    const controller = new AbortController();
    const { session } = await open({ signal: controller.signal, timeoutMs: 10_000 });
    const waiting = failure(() => session.waitForPresentation());

    controller.abort();

    expect((await waiting).code).toBe("PRESENTATION_ABORTED");
    expect(
      (await failure(() => startPresentation(relay.server.url, { holder: createHolder(), signal: controller.signal })))
        .code
    ).toBe("PRESENTATION_ABORTED");
  });

  it("reports a session the relay forgot", async () => {
    const { session } = await open();

    await fetch(localAddress(relay.server, session.requestUri));
    relay.clock.now += RELAY_LIFETIME_SECONDS;

    expect((await failure(() => session.waitForPresentation())).code).toBe("PRESENTATION_EXPIRED");
  });

  it("reports a session the wallet did not open within the idle time", async () => {
    const { session } = await open();

    relay.clock.now += RELAY_IDLE_SECONDS;

    expect((await failure(() => session.waitForPresentation())).code).toBe("PRESENTATION_EXPIRED");
  });

  it("reports a relay that refuses, cannot be reached or answers with garbage", async () => {
    const holder = createHolder();
    const unreachable: Fetch = () => Promise.reject(new TypeError("fetch failed"));
    const garbage: Fetch = () => Promise.resolve(Response.json({ sessionId: 1 }));
    const stale = await failure(() => startPresentation(relay.server.url, { holder, timestamp: NOW - 3600 }));

    expect(stale.code).toBe("RELAY_FAILED");
    expect(stale.message).toContain("STALE_TIMESTAMP");
    expect((await failure(() => startPresentation(relay.server.url, { holder, fetch: unreachable }))).code).toBe(
      "RELAY_FAILED"
    );
    expect((await failure(() => startPresentation(relay.server.url, { holder, fetch: garbage }))).code).toBe(
      "RELAY_FAILED"
    );
  });
});
