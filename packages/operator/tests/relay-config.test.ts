/**
 * \file relay-config.test.ts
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

import { deploymentToJson } from "@biglup/twdiw-midnight-core";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  clientIdOf,
  DEFAULT_CLIENT_NAME,
  DEFAULT_HOST,
  DEFAULT_MAX_SESSIONS_PER_CLIENT,
  DEFAULT_RELAY_PORT,
  DEFAULT_SESSION_IDLE_SECONDS,
  DEFAULT_SESSION_LIFETIME_SECONDS,
  generateRelayKey,
  type LogEntry,
  parseRelayConfig,
  parseRelaySigningKey,
  RELAY_CONFIG_PATH_VARIABLE,
  RELAY_HOST_VARIABLE,
  RELAY_PORT_VARIABLE,
  RELAY_SIGNING_KEY_VARIABLE,
  runCli
} from "../src/index.js";
import { call, testDeployment } from "./harness.js";

const KEY = generateRelayKey();
const CLIENT_ID = clientIdOf(parseRelaySigningKey(KEY));
const DEPLOYMENT = deploymentToJson(testDeployment(1, 1, CLIENT_ID).deployment);

/**
 * Builds a relay configuration with changed members.
 *
 * @param change The members to replace.
 * @returns The JSON configuration.
 */
function relayJson(change: Record<string, unknown> = {}): Record<string, unknown> {
  return { signingKey: KEY, publicUrl: "https://relay.example", deployment: DEPLOYMENT, ...change };
}

/**
 * Captures the message of an error a call throws.
 *
 * @param action The call.
 * @returns The message.
 */
function message(action: () => unknown): string {
  try {
    action();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }

  throw new Error("Expected an error");
}

describe("parseRelayConfig", () => {
  it("applies the defaults and derives the client_id from the key", () => {
    const config = parseRelayConfig(relayJson({ publicUrl: "https://relay.example/" }));

    expect(config).toMatchObject({
      clientId: CLIENT_ID,
      publicUrl: "https://relay.example",
      clientName: DEFAULT_CLIENT_NAME,
      termsUri: "",
      sessionLifetimeSeconds: DEFAULT_SESSION_LIFETIME_SECONDS,
      sessionIdleSeconds: DEFAULT_SESSION_IDLE_SECONDS,
      maxSessionsPerClient: DEFAULT_MAX_SESSIONS_PER_CLIENT,
      trustProxy: false,
      host: DEFAULT_HOST,
      port: DEFAULT_RELAY_PORT
    });
    expect(CLIENT_ID).toMatch(/^did:key:z[1-9A-HJ-NP-Za-km-z]+$/);
  });

  it("takes the signing key, address and port from the environment", () => {
    const config = parseRelayConfig(relayJson({ signingKey: undefined }), {
      [RELAY_SIGNING_KEY_VARIABLE]: JSON.stringify(KEY),
      [RELAY_HOST_VARIABLE]: "0.0.0.0",
      [RELAY_PORT_VARIABLE]: "9000"
    });

    expect(config).toMatchObject({ clientId: CLIENT_ID, host: "0.0.0.0", port: 9000 });
  });

  it("requires the deployment audience to be the client_id of the key", () => {
    const other = deploymentToJson(testDeployment(1, 1).deployment);

    expect(message(() => parseRelayConfig(relayJson({ deployment: other })))).toContain("client_id");
  });

  it("refuses a key that is not a matching P-256 private key, without repeating it", () => {
    const other = generateRelayKey();

    for (const signingKey of [
      { ...KEY, x: other.x, y: other.y },
      { ...KEY, crv: "P-384" },
      { kty: "EC", crv: "P-256", x: KEY.x, y: KEY.y },
      "not a key",
      undefined
    ]) {
      const text = message(() => parseRelayConfig(relayJson({ signingKey })));

      expect(text).toContain("Relay signing key");
      expect(text).not.toContain(KEY.d);
    }
  });

  it("refuses a public address that is not an HTTPS origin", () => {
    for (const publicUrl of [
      "http://relay.example",
      "https://relay.example/path",
      "https://relay.example/?a=1",
      "relay.example",
      42
    ]) {
      expect(message(() => parseRelayConfig(relayJson({ publicUrl })))).toContain("Public URL");
    }

    expect(parseRelayConfig(relayJson({ publicUrl: "http://127.0.0.1:8090" })).publicUrl).toBe("http://127.0.0.1:8090");
  });

  it("refuses a session lifetime out of range", () => {
    for (const sessionLifetimeSeconds of [0, 3601, 1.5, "300"]) {
      expect(message(() => parseRelayConfig(relayJson({ sessionLifetimeSeconds })))).toContain("Session lifetime");
    }
  });

  it("reads the session limits and the proxy setting", () => {
    const config = parseRelayConfig(
      relayJson({ sessionLifetimeSeconds: 600, sessionIdleSeconds: 90, maxSessionsPerClient: 2, trustProxy: true })
    );

    expect(config).toMatchObject({ sessionIdleSeconds: 90, maxSessionsPerClient: 2, trustProxy: true });
    expect(parseRelayConfig(relayJson({ sessionLifetimeSeconds: 20 })).sessionIdleSeconds).toBe(20);
  });

  it("refuses an idle time longer than the session lifetime or out of range", () => {
    for (const sessionIdleSeconds of [0, 301, 1.5, "60"]) {
      expect(message(() => parseRelayConfig(relayJson({ sessionIdleSeconds })))).toContain("Session idle");
    }
  });

  it("refuses a per-client limit out of range and a proxy setting that is not a boolean", () => {
    for (const maxSessionsPerClient of [0, 1025, 2.5, "8"]) {
      expect(message(() => parseRelayConfig(relayJson({ maxSessionsPerClient })))).toContain("Max sessions");
    }

    for (const trustProxy of ["true", 1, "yes"]) {
      expect(message(() => parseRelayConfig(relayJson({ trustProxy })))).toContain("Trust proxy");
    }
  });
});

describe("relay command line", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "twdiw-midnight-relay-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("writes a key readable by its owner only and prints its client_id", async () => {
    const path = join(directory, "relay-key.json");
    const stdout: string[] = [];
    const context = { stdout: (text: string) => stdout.push(text), stderr: () => undefined, env: {}, cwd: directory };

    await expect(runCli(["relay-key", "--out", path], context)).resolves.toBeUndefined();

    const key = JSON.parse(await readFile(path, "utf8")) as { d: string };

    expect(stdout.join("")).toBe(clientIdOf(parseRelaySigningKey(key)) + "\n");
    expect(stdout.join("")).not.toContain(key.d);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await expect(runCli(["relay-key", "--out", path], context)).rejects.toThrow();
  });

  it("writes a relative key path under the working directory", async () => {
    const context = { stdout: () => undefined, stderr: () => undefined, env: {}, cwd: directory };

    await runCli(["relay-key", "--out", "relative-key.json"], context);
    expect((await stat(join(directory, "relative-key.json"))).mode & 0o777).toBe(0o600);
  });

  it("leaves an absolute key path unchanged when the working directory is elsewhere", async () => {
    const elsewhere = join(directory, "elsewhere");
    const path = join(directory, "absolute-key.json");
    const context = { stdout: () => undefined, stderr: () => undefined, env: {}, cwd: elsewhere };

    await runCli(["relay-key", "--out", path], context);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    await expect(stat(elsewhere)).rejects.toThrow();
  });

  it.each(["option", "environment"])(
    "starts a relay from a relative configuration path given by %s",
    async (source) => {
      const logs: LogEntry[] = [];
      const env: Record<string, string> = { [RELAY_PORT_VARIABLE]: "0" };

      await writeFile(join(directory, "relay.json"), JSON.stringify(relayJson()));

      if (source === "environment") {
        env[RELAY_CONFIG_PATH_VARIABLE] = "relay.json";
      }

      const running = await runCli(source === "option" ? ["relay", "--config", "relay.json"] : ["relay"], {
        stdout: () => undefined,
        stderr: () => undefined,
        env,
        cwd: directory,
        log: (entry) => logs.push(entry)
      });

      if (running === undefined) {
        throw new Error("The relay did not start");
      }

      await running.close();
      expect(logs[0]).toMatchObject({ event: "relay-listening", clientId: CLIENT_ID });
    }
  );

  it("starts a relay from a configuration file", async () => {
    const path = join(directory, "relay.json");
    const logs: LogEntry[] = [];

    await writeFile(path, JSON.stringify(relayJson()));

    const running = await runCli(["relay"], {
      stdout: () => undefined,
      stderr: () => undefined,
      env: { [RELAY_CONFIG_PATH_VARIABLE]: path, [RELAY_PORT_VARIABLE]: "0" },
      cwd: directory,
      log: (entry) => logs.push(entry)
    });

    if (running === undefined) {
      throw new Error("The relay did not start");
    }

    try {
      const answer = await call(running, "/v1/sessions", {
        holderCommitment: "00".repeat(32),
        encryptionKey: "09".repeat(32),
        timestamp: Math.floor(Date.now() / 1000)
      });

      expect(answer.status).toBe(200);
      expect(String(answer.body["requestUri"])).toMatch(/^https:\/\/relay\.example\/v1\/requests\//);
      expect(logs[0]).toMatchObject({ event: "relay-listening", clientId: CLIENT_ID, url: running.url });
    } finally {
      await running.close();
    }
  });

  it("refuses to start without a configuration", async () => {
    const context = { stdout: () => undefined, stderr: () => undefined, env: {}, cwd: directory };

    await expect(runCli(["relay"], context)).rejects.toThrow("--config");
    await expect(runCli(["relay-key"], context)).rejects.toThrow("--out");
  });
});
