/**
 * \file fatal.test.ts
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

import { TEST_ISSUER_KEY } from "@biglup/twdiw-midnight-fixtures";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  FATAL_EXIT_CODE,
  isWasmTrap,
  type LogEntry,
  Operator,
  operatorFileName,
  PORT_VARIABLE,
  Relay,
  runCli,
  type RunningServer,
  startOperatorServer,
  startRelayServer,
  WASM_TRAP_CODE,
  WasmRuntimeError
} from "../src/index.js";
import {
  AUDIENCE,
  call,
  NOW,
  STATUS_KEYS_URL,
  StatusFixtures,
  startTestRelay,
  testDeployment,
  type TestRelay
} from "./harness.js";

/** The log line of a WebAssembly trap. */
const FATAL_ENTRY: LogEntry = { event: "fatal", code: WASM_TRAP_CODE };

/**
 * Starts the service of a single test operator with a fatal handler.
 *
 * @param onFatal The fatal handler.
 * @param logs Receives the log lines.
 * @returns The running service.
 */
async function startOperator(onFatal: () => void, logs: LogEntry[]): Promise<RunningServer> {
  const [config] = testDeployment(1, 1).configs;

  if (config === undefined) {
    throw new Error("No configuration");
  }

  const operator = await Operator.create(config, { fetchStatus: new StatusFixtures().fetch, now: () => NOW });

  return startOperatorServer(operator, { port: 0, log: (entry) => logs.push(entry), onFatal });
}

describe("isWasmTrap", () => {
  it("finds a WebAssembly RuntimeError in the error or its causes", () => {
    const trap = new WasmRuntimeError("unreachable");

    expect(isWasmTrap(trap)).toBe(true);
    expect(isWasmTrap(new Error("outer", { cause: new Error("inner", { cause: trap }) }))).toBe(true);
    expect(isWasmTrap(new Error("ordinary"))).toBe(false);
    expect(isWasmTrap(new Error("ordinary", { cause: "text" }))).toBe(false);
    expect(isWasmTrap(undefined)).toBe(false);
  });

  it("stops at a cause chain that loops", () => {
    const error = new Error("loop");

    error.cause = error;
    expect(isWasmTrap(error)).toBe(false);
  });
});

describe("operator service on a WebAssembly trap", () => {
  const logs: LogEntry[] = [];
  const onFatal = vi.fn();
  let server: RunningServer;

  beforeEach(async () => {
    logs.length = 0;
    onFatal.mockReset();
    server = await startOperator(onFatal, logs);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await server.close();
  });

  it("answers 500, logs a fixed line and calls the fatal handler once", async () => {
    vi.spyOn(Operator.prototype, "info").mockImplementation(() => {
      throw new WasmRuntimeError("unreachable");
    });

    const first = await call(server, "/v1/info");
    const second = await call(server, "/v1/info");

    expect(first.status).toBe(500);
    expect(first.body).toEqual({ requestId: first.requestId, error: "INTERNAL_ERROR" });
    expect(second.status).toBe(500);
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(logs.filter((entry) => entry.event === "fatal")).toEqual([FATAL_ENTRY]);
    expect(logs.at(-1)).toMatchObject({ event: "request", status: 500, code: "INTERNAL_ERROR" });
  });

  it("treats an error caused by a trap as a trap", async () => {
    vi.spyOn(Operator.prototype, "info").mockImplementation(() => {
      throw new Error("wrapped", { cause: new WasmRuntimeError("unreachable") });
    });

    expect((await call(server, "/v1/info")).status).toBe(500);
    expect(onFatal).toHaveBeenCalledTimes(1);
  });

  it("does not call the fatal handler on an ordinary error", async () => {
    vi.spyOn(Operator.prototype, "info").mockImplementation(() => {
      throw new Error("ordinary");
    });

    const answer = await call(server, "/v1/info");

    expect(answer.status).toBe(500);
    expect(answer.body["error"]).toBe("INTERNAL_ERROR");
    expect((await call(server, "/v1/unknown")).status).toBe(404);
    expect(onFatal).not.toHaveBeenCalled();
    expect(logs.some((entry) => entry.event === "fatal")).toBe(false);
  });
});

describe("relay service on a WebAssembly trap", () => {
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
    vi.restoreAllMocks();
    await Promise.all([server.close(), relay.server.close()]);
  });

  it("answers 500, logs a fixed line and calls the fatal handler once", async () => {
    vi.spyOn(Relay.prototype, "collect").mockImplementation(() => {
      throw new WasmRuntimeError("unreachable");
    });

    const first = await call(server, "/v1/sessions/session");
    const second = await call(server, "/v1/sessions/session");

    expect(first.status).toBe(500);
    expect(first.body["error"]).toBe("INTERNAL_ERROR");
    expect(second.status).toBe(500);
    expect(onFatal).toHaveBeenCalledTimes(1);
    expect(logs.filter((entry) => entry.event === "fatal")).toEqual([FATAL_ENTRY]);
  });

  it("does not call the fatal handler on an ordinary error", async () => {
    vi.spyOn(Relay.prototype, "collect").mockImplementation(() => {
      throw new Error("ordinary");
    });

    expect((await call(server, "/v1/sessions/session")).status).toBe(500);
    expect((await call(server, "/v1/unknown")).status).toBe(404);
    expect(onFatal).not.toHaveBeenCalled();
  });
});

describe("command line on a WebAssembly trap", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "twdiw-midnight-fatal-"));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  it("stops accepting connections and exits with a non-zero code after logging a fixed line", async () => {
    const context = {
      stdout: () => undefined,
      stderr: () => undefined,
      cwd: directory
    };

    await runCli(
      [
        "keygen",
        "--n",
        "1",
        "--t",
        "1",
        "--out",
        directory,
        "--issuer",
        TEST_ISSUER_KEY.did,
        "--audience",
        AUDIENCE,
        "--status-keys",
        STATUS_KEYS_URL
      ],
      { ...context, env: {} }
    );

    const logs: LogEntry[] = [];
    const exit = vi.fn<(code: number) => void>();
    const exited = new Promise<void>((resolve) => {
      exit.mockImplementation(() => {
        resolve();
      });
    });
    const running = await runCli(["start", "--config", join(directory, operatorFileName(1))], {
      ...context,
      env: { [PORT_VARIABLE]: "0" },
      log: (entry) => logs.push(entry),
      exit
    });

    if (running === undefined) {
      throw new Error("The service did not start");
    }

    vi.spyOn(Operator.prototype, "info").mockImplementation(() => {
      throw new WasmRuntimeError("unreachable");
    });

    expect((await call(running, "/v1/info")).status).toBe(500);
    await exited;
    expect(exit).toHaveBeenCalledExactlyOnceWith(FATAL_EXIT_CODE);
    expect(FATAL_EXIT_CODE).not.toBe(0);
    expect(running.server.listening).toBe(false);
    expect(logs.map((entry) => entry.event)).toEqual(["listening", "request", "fatal"]);
    expect(logs.at(-1)).toEqual(FATAL_ENTRY);
  });
});
