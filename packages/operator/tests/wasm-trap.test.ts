/**
 * \file wasm-trap.test.ts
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

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type LogEntry,
  Operator,
  type RunningServer,
  startOperatorServer,
  startRelayServer,
  WASM_TRAP_CODE,
  WasmRuntimeError
} from "../src/index.js";
import {
  call,
  collectPartials,
  NOW,
  shareBody,
  simulateWallet,
  StatusFixtures,
  startTestRelay,
  testDeployment,
  testHolder,
  type TestRelay
} from "./harness.js";

/** The failures the mocked library calls throw, set by each test. Undefined lets the call through. */
const failures = vi.hoisted(() => ({
  verifyPresentation: undefined as Error | undefined,
  hexToPoint: undefined as Error | undefined
}));

vi.mock("@biglup/twdiw-verify", async (importOriginal) => {
  const original = await importOriginal<typeof import("@biglup/twdiw-verify")>();

  return {
    ...original,
    verifyPresentation: (...args: Parameters<typeof original.verifyPresentation>) => {
      if (failures.verifyPresentation !== undefined) {
        throw failures.verifyPresentation;
      }

      return original.verifyPresentation(...args);
    }
  };
});

vi.mock("@biglup/twdiw-midnight-core", async (importOriginal) => {
  const original = await importOriginal<typeof import("@biglup/twdiw-midnight-core")>();

  return {
    ...original,
    hexToPoint: (...args: Parameters<typeof original.hexToPoint>) => {
      if (failures.hexToPoint !== undefined && args[0] === "Partial") {
        throw failures.hexToPoint;
      }

      return original.hexToPoint(...args);
    }
  };
});

/** The log line of a WebAssembly trap. */
const FATAL_ENTRY: LogEntry = { event: "fatal", code: WASM_TRAP_CODE };

/**
 * Creates the trap a corrupted WebAssembly instance throws.
 *
 * @returns The trap.
 */
function trap(): Error {
  return new WasmRuntimeError("unreachable");
}

beforeEach(() => {
  failures.verifyPresentation = undefined;
  failures.hexToPoint = undefined;
});

describe("operator service on a trap inside a refusal mapping", () => {
  const deployment = testDeployment(2, 2);
  const logs: LogEntry[] = [];
  const onFatal = vi.fn();
  let server: RunningServer;
  let peer: RunningServer;

  beforeEach(async () => {
    const [config, peerConfig] = deployment.configs;

    if (config === undefined || peerConfig === undefined) {
      throw new Error("No configuration");
    }

    const status = new StatusFixtures();

    logs.length = 0;
    onFatal.mockReset();
    server = await startOperatorServer(await Operator.create(config, { fetchStatus: status.fetch, now: () => NOW }), {
      port: 0,
      log: (entry) => logs.push(entry),
      onFatal
    });
    peer = await startOperatorServer(await Operator.create(peerConfig, { fetchStatus: status.fetch, now: () => NOW }), {
      port: 0,
      log: () => undefined
    });
  });

  afterEach(async () => {
    await Promise.all([server.close(), peer.close()]);
  });

  it("does not turn a trap in twdiw-verify into INVALID_REQUEST", async () => {
    failures.verifyPresentation = trap();

    const answer = await call(server, "/v1/share", shareBody(testHolder(deployment)));

    expect(answer.status).toBe(500);
    expect(answer.body["error"]).toBe("INTERNAL_ERROR");
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(logs.at(-1)).toEqual(FATAL_ENTRY);
  });

  it("still refuses an ordinary failure of twdiw-verify as INVALID_REQUEST", async () => {
    failures.verifyPresentation = new Error("ordinary");

    const answer = await call(server, "/v1/share", shareBody(testHolder(deployment)));

    expect(answer.status).toBe(400);
    expect(answer.body).toMatchObject({ error: "INVALID_REQUEST", reason: "presentation" });
    expect(onFatal).not.toHaveBeenCalled();
  });

  it("does not turn a trap while decoding a partial into PARTIAL_INVALID", async () => {
    const holder = testHolder(deployment);
    const partials = await collectPartials([server, peer], holder);

    failures.hexToPoint = trap();

    const answer = await call(server, "/v1/sign", { ...shareBody(holder), partials });

    expect(answer.status).toBe(500);
    expect(answer.body["error"]).toBe("INTERNAL_ERROR");
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(logs.at(-1)).toEqual(FATAL_ENTRY);
  });

  it("still refuses an ordinary failure while decoding a partial as PARTIAL_INVALID", async () => {
    const holder = testHolder(deployment);
    const partials = await collectPartials([server, peer], holder);

    failures.hexToPoint = new Error("ordinary");

    const answer = await call(server, "/v1/sign", { ...shareBody(holder), partials });

    expect(answer.status).toBe(422);
    expect(answer.body).toMatchObject({ error: "PARTIAL_INVALID", reason: "2" });
    expect(onFatal).not.toHaveBeenCalled();
  });
});

describe("relay service on a trap inside a refusal mapping", () => {
  const logs: LogEntry[] = [];
  const onFatal = vi.fn();
  let relay: TestRelay;
  let server: RunningServer;

  beforeEach(async () => {
    logs.length = 0;
    onFatal.mockReset();
    relay = await startTestRelay();
    server = await startRelayServer(relay.relay, { port: 0, log: (entry) => logs.push(entry), onFatal });
  });

  afterEach(async () => {
    await Promise.all([server.close(), relay.server.close()]);
  });

  /**
   * Opens a session at the relay and returns the wallet link.
   *
   * @returns The link.
   */
  async function openLink(): Promise<string> {
    const answer = await call(server, "/v1/sessions", {
      holderCommitment: "00".repeat(32),
      encryptionKey: "09".repeat(32),
      timestamp: NOW
    });

    return String(answer.body["link"]);
  }

  it("does not turn a trap in twdiw-verify into INVALID_PRESENTATION", async () => {
    const link = await openLink();

    failures.verifyPresentation = trap();

    const run = await simulateWallet(server, link);

    expect(run.status).toBe(500);
    expect(run.body["error"]).toBe("INTERNAL_ERROR");
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(logs.at(-1)).toEqual(FATAL_ENTRY);
  });

  it("still refuses an ordinary failure of twdiw-verify as INVALID_PRESENTATION", async () => {
    const link = await openLink();

    failures.verifyPresentation = new Error("ordinary");

    const run = await simulateWallet(server, link);

    expect(run.status).toBe(422);
    expect(run.body["error"]).toBe("INVALID_PRESENTATION");
    expect(onFatal).not.toHaveBeenCalled();
  });
});
