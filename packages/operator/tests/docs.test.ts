/**
 * \file docs.test.ts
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

import { deploymentToJson, parseDeployment } from "@biglup/twdiw-midnight-core";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  clientIdOf,
  CONFIG_PATH_VARIABLE,
  ERROR_STATUS,
  generateRelayKey,
  HOST_VARIABLE,
  KEY_SHARE_VARIABLE,
  operatorConfigToJson,
  parseOperatorConfig,
  parseRelayConfig,
  parseRelaySigningKey,
  PORT_VARIABLE,
  RELAY_CONFIG_PATH_VARIABLE,
  RELAY_HOST_VARIABLE,
  RELAY_PORT_VARIABLE,
  RELAY_SIGNING_KEY_VARIABLE,
  SIGNING_SECRET_KEY_VARIABLE
} from "../src/index.js";
import { testDeployment } from "./harness.js";

/** The repository root, where the documents and the root package file are. */
const ROOT = new URL("../../../", import.meta.url);

/** The documents that describe the operator, the relay and the commands. */
const DOCUMENTS = [
  "README.md",
  "SECURITY.md",
  "docs/demo.md",
  "docs/deploying.md",
  "docs/integrating.md",
  "docs/local-network.md",
  "docs/operators.md",
  "docs/presentation-relay.md"
];

/** The environment variables the operator and the relay read. */
const VARIABLES = [
  CONFIG_PATH_VARIABLE,
  SIGNING_SECRET_KEY_VARIABLE,
  KEY_SHARE_VARIABLE,
  HOST_VARIABLE,
  PORT_VARIABLE,
  RELAY_CONFIG_PATH_VARIABLE,
  RELAY_SIGNING_KEY_VARIABLE,
  RELAY_HOST_VARIABLE,
  RELAY_PORT_VARIABLE,
  "TWDIW_DEPLOYER_SEED"
];

/**
 * Reads a document of the repository.
 *
 * @param path The path relative to the repository root.
 * @returns The text.
 */
function read(path: string): string {
  return readFileSync(new URL(path, ROOT), "utf8");
}

/**
 * Returns the JSON examples of a document that carry a tag in their fence, such as ```json relay-config.
 *
 * @param path The document.
 * @param tag The tag after the language.
 * @returns The parsed examples.
 */
function examples(path: string, tag: string): Record<string, unknown>[] {
  const pattern = new RegExp("```json " + tag + "\\n([\\s\\S]*?)\\n```", "g");

  return [...read(path).matchAll(pattern)].map((match) => JSON.parse(match[1] ?? "") as Record<string, unknown>);
}

/**
 * Replaces the placeholders of an example, the texts written between angle brackets, with the value of the same
 * member of a real configuration. Everything else stays as the document writes it.
 *
 * @param example The example from the document.
 * @param real The real value at the same place.
 * @returns The example with its placeholders filled.
 */
function fill(example: unknown, real: unknown): unknown {
  if (typeof example === "string" && /^<[^>]+>$/.test(example)) {
    return real;
  }

  if (Array.isArray(example)) {
    return example.map((entry: unknown, position) => fill(entry, (real as unknown[] | undefined)?.[position]));
  }

  if (typeof example === "object" && example !== null) {
    const record = real as Record<string, unknown> | undefined;

    return Object.fromEntries(Object.entries(example).map(([key, value]) => [key, fill(value, record?.[key])]));
  }

  return example;
}

/**
 * Returns the single example of a document with a tag.
 *
 * @param path The document.
 * @param tag The tag.
 * @returns The example.
 */
function only(path: string, tag: string): Record<string, unknown> {
  const [example, ...rest] = examples(path, tag);

  expect(example).toBeDefined();
  expect(rest).toHaveLength(0);

  return example as Record<string, unknown>;
}

describe("the example files in the documents", () => {
  const sample = only("docs/operators.md", "deployment");
  const generated = testDeployment(sample["count"] as number, sample["threshold"] as number);

  it("holds a deployment that parses", () => {
    const filled = fill(sample, deploymentToJson(generated.deployment));
    const deployment = parseDeployment(filled);

    expect(deployment.operators).toHaveLength(sample["count"] as number);
    expect(deployment.threshold).toBe(sample["threshold"]);
    expect(deployment.credentialType).toBe(sample["credentialType"]);
    expect(deployment.phoneClaim).toBe(sample["phoneClaim"]);
  });

  it("holds an operator configuration the validator accepts", () => {
    const example = only("docs/operators.md", "operator-config");
    const index = example["index"] as number;
    const own = generated.configs[index - 1];

    expect(own).toBeDefined();

    const real = operatorConfigToJson(own as NonNullable<typeof own>);
    const config = parseOperatorConfig(fill(example, real));

    expect(config.index).toBe(index);
    expect(config.port).toBe(example["port"]);
    expect(config.host).toBe(example["host"]);
    expect(config.clockSkewSeconds).toBe(example["clockSkewSeconds"]);
  });

  it("holds a relay configuration the validator accepts", () => {
    const key = generateRelayKey();
    const deployment = deploymentToJson(testDeployment(1, 1, clientIdOf(parseRelaySigningKey(key))).deployment);
    const example = only("docs/presentation-relay.md", "relay-config");
    const config = parseRelayConfig(fill(example, { signingKey: key, deployment }));

    expect(config.publicUrl).toBe(example["publicUrl"]);
    expect(config.port).toBe(example["port"]);
    expect(config.sessionLifetimeSeconds).toBe(example["sessionLifetimeSeconds"]);
    expect(config.clockSkewSeconds).toBe(example["clockSkewSeconds"]);
  });
});

describe("the names the documents use", () => {
  const documents = DOCUMENTS.map((path) => ({ path, text: read(path) }));

  it("lists every error code of the operator with its status", () => {
    const rows = [...read("docs/operators.md").matchAll(/^\| `([A-Z_]+)` \| (\d{3}) \|/gm)];

    expect(Object.fromEntries(rows.map((row) => [row[1], Number(row[2])]))).toEqual(ERROR_STATUS);
  });

  it("gives the relay's error codes the statuses the code uses", () => {
    const rows = [...read("docs/presentation-relay.md").matchAll(/^\| `([A-Z_]+)` \| (\d{3}) \|/gm)];

    expect(rows.length).toBeGreaterThan(0);

    for (const row of rows) {
      expect(ERROR_STATUS[row[1] as keyof typeof ERROR_STATUS]).toBe(Number(row[2]));
    }
  });

  it("names only environment variables the software reads", () => {
    for (const { text } of documents) {
      for (const match of text.matchAll(/TWDIW_[A-Z_]+/g)) {
        expect(VARIABLES).toContain(match[0]);
      }
    }

    for (const variable of VARIABLES) {
      expect(documents.some(({ text }) => text.includes(variable))).toBe(true);
    }
  });

  it("runs only npm scripts that exist", () => {
    const root = JSON.parse(read("package.json")) as { scripts: Record<string, string> };
    const demo = JSON.parse(read("packages/demo/package.json")) as { scripts: Record<string, string> };

    for (const { text } of documents) {
      for (const match of text.matchAll(/npm run ([a-z0-9:-]+)([^\n`]*)/g)) {
        const scripts = /(?:-w|--workspace) packages\/demo/.test(match[2] ?? "") ? demo.scripts : root.scripts;

        expect(Object.keys(scripts)).toContain(match[1]);
      }
    }
  });
});
