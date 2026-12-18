/**
 * \file keygen.test.ts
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

import { bytesToHex, deploymentDigest, nullifier, parseDeployment, scalarToHex } from "@biglup/twdiw-midnight-core";
import { TEST_ISSUER_KEY } from "@biglup/twdiw-midnight-fixtures";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  CONFIG_PATH_VARIABLE,
  type CliContext,
  DEALER_WARNING,
  DEPLOYMENT_FILE,
  type GeneratedDeployment,
  type LogEntry,
  loadOperatorConfig,
  operatorFileName,
  PORT_VARIABLE,
  runCli
} from "../src/index.js";
import {
  APP_CONTEXT,
  attest,
  AUDIENCE,
  call,
  proveWithContract,
  startOperators,
  STATUS_KEYS_URL,
  StatusFixtures,
  testHolder
} from "./harness.js";

/** What a command line run wrote. */
interface Captured {
  readonly stdout: string[];
  readonly stderr: string[];
  readonly logs: LogEntry[];
  readonly context: CliContext;
}

/**
 * Creates a command line context that records what is written.
 *
 * @param env The environment variables.
 * @param cwd The directory relative paths are resolved against.
 * @returns The context and the records.
 */
function capture(env: Record<string, string> = {}, cwd: string = process.cwd()): Captured {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const logs: LogEntry[] = [];

  return {
    stdout,
    stderr,
    logs,
    context: {
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
      env,
      cwd,
      log: (entry) => logs.push(entry)
    }
  };
}

/**
 * Builds the arguments of a keygen run for the fixture issuer.
 *
 * @param out The output directory.
 * @param count The number of operators.
 * @param threshold The threshold.
 * @returns The arguments.
 */
function keygenArgs(out: string, count: number, threshold: number): string[] {
  return [
    "keygen",
    "--n",
    String(count),
    "--t",
    String(threshold),
    "--out",
    out,
    "--issuer",
    TEST_ISSUER_KEY.did,
    "--audience",
    AUDIENCE,
    "--status-keys",
    STATUS_KEYS_URL
  ];
}

describe("keygen", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "twdiw-midnight-keygen-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("writes configurations that start operators which interoperate", async () => {
    const out = join(directory, "deployment");
    const run = capture();

    await expect(runCli(keygenArgs(out, 4, 3), run.context)).resolves.toBeUndefined();

    const paths = [DEPLOYMENT_FILE, ...[1, 2, 3, 4].map(operatorFileName)].map((name) => join(out, name));

    expect(run.stdout.join("")).toBe(paths.map((path) => path + "\n").join(""));
    expect(run.stderr.join("")).toBe(DEALER_WARNING + "\n");

    const configs = await Promise.all(paths.slice(1).map((path) => loadOperatorConfig(path)));
    const deployment = parseDeployment(JSON.parse(await readFile(paths[0] ?? "", "utf8")));
    const generated: GeneratedDeployment = { deployment, configs };
    const status = new StatusFixtures();
    const operators = await startOperators(configs, status);

    try {
      const [, second, third, fourth] = operators.servers;

      if (second === undefined || third === undefined || fourth === undefined) {
        throw new Error("Operators did not start");
      }

      const holder = testHolder(generated);
      const signed = await attest([second, third, fourth], holder);
      const seed = new Uint8Array(Buffer.from(signed[0]?.seed ?? "", "hex"));

      expect(new Set(signed.map((answer) => answer.expiry)).size).toBe(1);
      expect(await proveWithContract(generated, holder, signed)).toEqual(
        nullifier(deployment.deploymentId, seed, APP_CONTEXT)
      );
    } finally {
      await operators.close();
    }

    for (const config of configs) {
      const text = run.stdout.join("") + run.stderr.join("");

      expect(text).not.toContain(scalarToHex(config.signingSecretKey));
      expect(text).not.toContain(scalarToHex(config.keyShare));
    }

    expect((await stat(paths[1] ?? "")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(await readFile(paths[0] ?? "", "utf8"))).not.toHaveProperty("operators.0.keyShare");
  });

  it("never overwrites existing files", async () => {
    await runCli(keygenArgs(directory, 2, 2), capture().context);

    const before = await readFile(join(directory, operatorFileName(1)), "utf8");

    await expect(runCli(keygenArgs(directory, 2, 2), capture().context)).rejects.toThrow();
    expect(await readFile(join(directory, operatorFileName(1)), "utf8")).toBe(before);
  });

  it("writes nothing when any of its files already exists", async () => {
    await writeFile(join(directory, operatorFileName(2)), "kept\n");

    await expect(runCli(keygenArgs(directory, 3, 2), capture().context)).rejects.toThrow(operatorFileName(2));
    expect(await readdir(directory)).toEqual([operatorFileName(2)]);
    expect(await readFile(join(directory, operatorFileName(2)), "utf8")).toBe("kept\n");
  });

  it("refuses a threshold above the number of operators and missing options", async () => {
    await expect(runCli(keygenArgs(directory, 2, 3), capture().context)).rejects.toThrow("Threshold");
    await expect(runCli(["keygen", "--n", "2", "--t", "2"], capture().context)).rejects.toThrow("--audience");
    await expect(runCli(keygenArgs(directory, 8, 2), capture().context)).rejects.toThrow("Operator count");
  });

  it("starts an operator from a configuration file", async () => {
    await runCli(keygenArgs(directory, 1, 1), capture().context);

    const run = capture({ [PORT_VARIABLE]: "0" });
    const running = await runCli(["start", "--config", join(directory, operatorFileName(1))], run.context);

    if (running === undefined) {
      throw new Error("The service did not start");
    }

    try {
      const answer = await call(running, "/v1/info");

      expect(answer.status).toBe(200);
      expect(answer.body["index"]).toBe(1);
      expect(run.logs[0]).toMatchObject({ event: "listening", index: 1, url: running.url });
    } finally {
      await running.close();
    }
  });

  it("resolves a relative output path against the working directory", async () => {
    const relative = capture({}, directory);

    await runCli(keygenArgs("relative-out", 1, 1), relative.context);

    const expected = [DEPLOYMENT_FILE, operatorFileName(1)].map((name) => join(directory, "relative-out", name));

    expect(relative.stdout.join("")).toBe(expected.map((path) => path + "\n").join(""));
    await expect(stat(expected[1] ?? "")).resolves.toBeDefined();
  });

  it("leaves an absolute output path unchanged", async () => {
    const absolute = capture({}, join(directory, "elsewhere"));

    await runCli(keygenArgs(join(directory, "absolute-out"), 1, 1), absolute.context);
    await expect(stat(join(directory, "absolute-out", DEPLOYMENT_FILE))).resolves.toBeDefined();
    await expect(stat(join(directory, "elsewhere"))).rejects.toThrow();
  });

  it("starts from a relative configuration option resolved against the working directory", async () => {
    await runCli(keygenArgs("relative-out", 1, 1), capture({}, directory).context);

    const run = capture({ [PORT_VARIABLE]: "0" }, directory);
    const running = await runCli(["start", "--config", join("relative-out", operatorFileName(1))], run.context);

    if (running === undefined) {
      throw new Error("The service did not start");
    }

    await running.close();
    expect(run.logs[0]).toMatchObject({ event: "listening", index: 1 });
  });

  it("starts from a relative configuration path in the environment resolved against the working directory", async () => {
    await runCli(keygenArgs("relative-out", 1, 1), capture({}, directory).context);

    const run = capture(
      { [CONFIG_PATH_VARIABLE]: join("relative-out", operatorFileName(1)), [PORT_VARIABLE]: "0" },
      directory
    );
    const running = await runCli(["start"], run.context);

    if (running === undefined) {
      throw new Error("The service did not start");
    }

    await running.close();
    expect(run.logs[0]).toMatchObject({ event: "listening", index: 1 });
  });

  it("refuses an unknown command or a missing configuration", async () => {
    await expect(runCli(["help"], capture().context)).rejects.toThrow("Usage");
    await expect(runCli(["start"], capture().context)).rejects.toThrow("--config");
  });
});

describe("digest", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "twdiw-midnight-digest-"));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it("prints the digest of the deployment file keygen wrote as one line of hexadecimal digits", async () => {
    await runCli(keygenArgs(directory, 3, 2), capture().context);

    const deployment = parseDeployment(JSON.parse(await readFile(join(directory, DEPLOYMENT_FILE), "utf8")));
    const run = capture({}, directory);

    await expect(runCli(["digest", "--deployment", DEPLOYMENT_FILE], run.context)).resolves.toBeUndefined();
    expect(run.stdout).toEqual([bytesToHex(deploymentDigest(deployment)) + "\n"]);
    expect(run.stdout[0]).toMatch(/^[0-9a-f]{64}\n$/);
    expect(run.stderr).toEqual([]);
  });

  it("refuses a missing option or an invalid deployment file", async () => {
    const path = join(directory, DEPLOYMENT_FILE);

    await writeFile(path, JSON.stringify({ count: 1 }));

    await expect(runCli(["digest"], capture().context)).rejects.toThrow("--deployment is required");
    await expect(runCli(["digest", "--deployment", path], capture().context)).rejects.toThrow("operators");
  });
});
