/**
 * \file deploy.test.ts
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

import { FIELD_MODULUS, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type ConstructorParameters, LOCAL_DEV_SEED, LOCAL_NETWORK, type NetworkEndpoints } from "../src/deploy.js";
import { DEPLOYER_SEED_VARIABLE, runDeployCli, USAGE } from "../src/deploy-cli.js";
import { parseDeploymentFile } from "../src/deploy-file.js";
import { generateOperatorKeyPair } from "../src/simulator.js";

const DEPLOYMENT_ID = "ab".repeat(32);
const KEYS = Array.from({ length: 3 }, () => generateOperatorKeyPair().publicKey);

/**
 * Encodes a point the way keygen writes it: x then y, 32 bytes each, least significant byte first.
 *
 * @param point The point.
 * @returns The hexadecimal text.
 */
function pointHex(point: JubjubPoint): string {
  const coordinate = (value: bigint): string =>
    Buffer.from(Array.from({ length: 32 }, (_, position) => Number((value >> BigInt(8 * position)) & 0xffn))).toString(
      "hex"
    );

  return coordinate(point.x) + coordinate(point.y);
}

/**
 * Builds a public deployment file as keygen writes it.
 *
 * @param keys The operator signing keys.
 * @param threshold The threshold.
 * @returns The JSON value.
 */
function deploymentFile(keys: readonly JubjubPoint[] = KEYS, threshold = 2): Record<string, unknown> {
  return {
    deploymentId: DEPLOYMENT_ID,
    count: keys.length,
    threshold,
    credentialType: "MobilePhoneNumberCard",
    phoneClaim: "mobile_number",
    audience: "https://verifier.example/api/oidvp/response",
    acceptedIssuers: ["did:key:issuer"],
    statusListKeys: "https://issuer.example/api/keys",
    lifetimeSeconds: 30 * 86_400,
    operators: keys.map((key, position) => ({ index: position + 1, signingKey: pointHex(key), publicShare: "00" }))
  };
}

describe("parseDeploymentFile", () => {
  it("reads the operator keys, threshold, credential type and deployment id", () => {
    expect(parseDeploymentFile(deploymentFile())).toEqual({
      keys: KEYS,
      threshold: 2,
      credentialType: "MobilePhoneNumberCard",
      deploymentId: new Uint8Array(32).fill(0xab)
    });
  });

  it("refuses a value that is not an object", () => {
    expect(() => parseDeploymentFile([])).toThrow("Deployment must be a JSON object");
  });

  it("refuses an operator count that does not match the list or exceeds the slots", () => {
    expect(() => parseDeploymentFile({ ...deploymentFile(), count: 2 })).toThrow("must equal the number");
    expect(() => parseDeploymentFile({ ...deploymentFile(), count: 8 })).toThrow("from 1 to 7");
    expect(() => parseDeploymentFile({ ...deploymentFile(), operators: {} })).toThrow("must be an array");
  });

  it("refuses a threshold outside 1 to n", () => {
    expect(() => parseDeploymentFile(deploymentFile(KEYS, 0))).toThrow("Threshold must be an integer from 1 to 3");
    expect(() => parseDeploymentFile(deploymentFile(KEYS, 4))).toThrow("Threshold must be an integer from 1 to 3");
  });

  it("refuses operators out of index order", () => {
    const file = deploymentFile();
    const operators = file["operators"] as Record<string, unknown>[];

    expect(() => parseDeploymentFile({ ...file, operators: [...operators].reverse() })).toThrow("index order");
  });

  it("refuses a signing key that is not a subgroup point", () => {
    const file = deploymentFile();
    const operators = file["operators"] as Record<string, unknown>[];
    const key = KEYS[0] ?? { x: 0n, y: 1n };
    const short = [{ ...operators[0], signingKey: "00" }, ...operators.slice(1)];

    for (const point of [
      { x: 1n, y: 1n },
      { x: 0n, y: 1n },
      { x: 0n, y: FIELD_MODULUS - 1n },
      { x: FIELD_MODULUS - key.x, y: FIELD_MODULUS - key.y }
    ]) {
      const changed = [{ ...operators[0], signingKey: pointHex(point) }, ...operators.slice(1)];

      expect(() => parseDeploymentFile({ ...file, operators: changed })).toThrow(
        "Operator 1 signing key must be a point of the Jubjub prime-order subgroup"
      );
    }

    expect(() => parseDeploymentFile({ ...file, operators: short })).toThrow(
      "Operator 1 signing key must be 64 bytes of hexadecimal digits"
    );
  });

  it("refuses a malformed deployment id or credential type", () => {
    expect(() => parseDeploymentFile({ ...deploymentFile(), deploymentId: "ab" })).toThrow(
      "Deployment id must be 32 bytes"
    );
    expect(() => parseDeploymentFile({ ...deploymentFile(), credentialType: "" })).toThrow(
      "Credential type must be a non-empty string"
    );
  });
});

describe("runDeployCli", () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), "twdiw-midnight-deploy-"));
    await writeFile(join(directory, "deployment.json"), JSON.stringify(deploymentFile()));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  /** A deploy action that records its calls and answers with a fixed address. */
  function recordingDeploy(): {
    calls: { network: NetworkEndpoints; seed: string; parameters: ConstructorParameters }[];
    deploy: (network: NetworkEndpoints, seed: string, parameters: ConstructorParameters) => Promise<string>;
  } {
    const calls: { network: NetworkEndpoints; seed: string; parameters: ConstructorParameters }[] = [];

    return {
      calls,
      deploy: (network, seed, parameters) => {
        calls.push({ network, seed, parameters });

        return Promise.resolve("0200aa");
      }
    };
  }

  it("deploys the file relative to the working directory on the local network and prints the address", async () => {
    const recorder = recordingDeploy();
    const output: string[] = [];
    const address = await runDeployCli(["--deployment", "deployment.json"], {
      stdout: (text) => output.push(text),
      env: {},
      cwd: directory,
      deploy: recorder.deploy
    });

    expect(address).toBe("0200aa");
    expect(output).toEqual(["0200aa\n"]);
    expect(recorder.calls).toEqual([
      { network: LOCAL_NETWORK, seed: LOCAL_DEV_SEED, parameters: parseDeploymentFile(deploymentFile()) }
    ]);
  });

  it("uses the seed and the services given", async () => {
    const recorder = recordingDeploy();

    await runDeployCli(
      ["--deployment", join(directory, "deployment.json"), "--network-id", "other", "--proof-server", "http://p:1"],
      { stdout: () => undefined, env: { [DEPLOYER_SEED_VARIABLE]: "0a0b" }, cwd: "/", deploy: recorder.deploy }
    );

    expect(recorder.calls[0]?.seed).toBe("0a0b");
    expect(recorder.calls[0]?.network).toEqual({ ...LOCAL_NETWORK, networkId: "other", proofServer: "http://p:1" });
  });

  it("refuses to run without a deployment file, or without a seed away from the local network", async () => {
    const recorder = recordingDeploy();
    const context = { stdout: () => undefined, env: {}, cwd: directory, deploy: recorder.deploy };

    await expect(runDeployCli([], context)).rejects.toThrow(USAGE);
    await expect(runDeployCli(["--deployment", "deployment.json", "--network-id", "other"], context)).rejects.toThrow(
      `${DEPLOYER_SEED_VARIABLE} is required on network other`
    );
    await expect(
      runDeployCli(["--deployment", "deployment.json"], { ...context, env: { [DEPLOYER_SEED_VARIABLE]: "seed" } })
    ).rejects.toThrow("must be hexadecimal digits");
    await expect(runDeployCli(["--deployment", "missing.json"], context)).rejects.toThrow("ENOENT");
    expect(recorder.calls).toEqual([]);
  });
});
