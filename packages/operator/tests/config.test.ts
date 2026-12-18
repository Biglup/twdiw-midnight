/**
 * \file config.test.ts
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

import { scalarToHex } from "@biglup/twdiw-midnight-core";
import { describe, expect, it } from "vitest";

import {
  DEFAULT_CLOCK_SKEW_SECONDS,
  DEFAULT_HOST,
  DEFAULT_PORT,
  HOST_VARIABLE,
  KEY_SHARE_VARIABLE,
  type OperatorConfigJson,
  operatorConfigToJson,
  parseOperatorConfig,
  PORT_VARIABLE,
  SIGNING_SECRET_KEY_VARIABLE
} from "../src/index.js";
import { testDeployment } from "./harness.js";

const generated = testDeployment(3, 2);

/**
 * Returns the configuration of an operator as JSON, failing the test if it is missing.
 *
 * @param index The operator index.
 * @returns The JSON configuration.
 */
function configJson(index: number): OperatorConfigJson {
  const config = generated.configs[index - 1];

  if (config === undefined) {
    throw new Error(`No operator ${String(index)}`);
  }

  return operatorConfigToJson(config);
}

/**
 * Returns a copy of a configuration with changed deployment members.
 *
 * @param change The members to replace.
 * @returns The JSON configuration.
 */
function withDeployment(change: Record<string, unknown>): unknown {
  const json = configJson(1);

  return { ...json, deployment: { ...json.deployment, ...change } };
}

describe("parseOperatorConfig", () => {
  it("reads back what it writes", () => {
    const config = parseOperatorConfig(configJson(2));

    expect(config).toEqual(generated.configs[1]);
  });

  it("applies the defaults", () => {
    const json: Record<string, unknown> = { ...configJson(1) };

    delete json["clockSkewSeconds"];
    delete json["host"];
    delete json["port"];

    const config = parseOperatorConfig(json);

    expect(config.clockSkewSeconds).toBe(DEFAULT_CLOCK_SKEW_SECONDS);
    expect(config.host).toBe(DEFAULT_HOST);
    expect(config.port).toBe(DEFAULT_PORT);
  });

  it("takes the secrets, address and port from the environment", () => {
    const { signingSecretKey, keyShare, ...json } = configJson(1);
    const config = parseOperatorConfig(json, {
      [SIGNING_SECRET_KEY_VARIABLE]: signingSecretKey,
      [KEY_SHARE_VARIABLE]: keyShare,
      [HOST_VARIABLE]: "0.0.0.0",
      [PORT_VARIABLE]: "9000"
    });

    expect(config.signingSecretKey).toBe(generated.configs[0]?.signingSecretKey);
    expect(config.host).toBe("0.0.0.0");
    expect(config.port).toBe(9000);
    expect(() => parseOperatorConfig(json)).toThrow("Signing secret key must be a non-empty string");
  });

  it("refuses secrets that do not match the deployment, without repeating them", () => {
    const own = configJson(1);
    const other = configJson(2);

    for (const json of [
      { ...own, signingSecretKey: other.signingSecretKey },
      { ...own, keyShare: other.keyShare }
    ]) {
      let message = "";

      try {
        parseOperatorConfig(json);
      } catch (error) {
        message = (error as Error).message;
      }

      expect(message).toMatch(/does not match/);
      expect(message).not.toContain(other.signingSecretKey);
      expect(message).not.toContain(other.keyShare);
    }
  });

  it("refuses a secret that is not a canonical scalar", () => {
    expect(() => parseOperatorConfig({ ...configJson(1), keyShare: "ff".repeat(32) })).toThrow(
      "Key share must be a Jubjub scalar"
    );
    expect(() => parseOperatorConfig({ ...configJson(1), keyShare: scalarToHex(0n) })).toThrow("non-zero");
  });

  it("refuses an index outside the deployment", () => {
    expect(() => parseOperatorConfig({ ...configJson(1), index: 4 })).toThrow("Operator index");
  });

  it("refuses invalid deployments", () => {
    const json = configJson(1);
    const [first, second, third] = json.deployment.operators;

    expect(() => parseOperatorConfig(withDeployment({ threshold: 4 }))).toThrow("Threshold");
    expect(() => parseOperatorConfig(withDeployment({ threshold: 0 }))).toThrow("Threshold");
    expect(() => parseOperatorConfig(withDeployment({ count: 2 }))).toThrow("Operator count");
    expect(() => parseOperatorConfig(withDeployment({ deploymentId: "00" }))).toThrow("Deployment id");
    expect(() => parseOperatorConfig(withDeployment({ acceptedIssuers: [] }))).toThrow("Accepted issuers");
    expect(() => parseOperatorConfig(withDeployment({ audience: "" }))).toThrow("Audience");
    expect(() => parseOperatorConfig(withDeployment({ statusListKeys: "http://issuer.example/api/keys" }))).toThrow(
      "HTTPS"
    );
    expect(() => parseOperatorConfig(withDeployment({ operators: [second, first, third] }))).toThrow("index order");
    expect(() =>
      parseOperatorConfig(withDeployment({ operators: [first, { ...second, signingKey: first?.signingKey }, third] }))
    ).toThrow("distinct");
    expect(() =>
      parseOperatorConfig(withDeployment({ operators: [first, { ...second, publicShare: "00".repeat(64) }, third] }))
    ).toThrow("public share");
  });

  it("requires a lifetime longer than one day plus the clock skew", () => {
    expect(() => parseOperatorConfig(withDeployment({ lifetimeSeconds: 86_400 }))).toThrow("Lifetime");
    expect(() =>
      parseOperatorConfig({ ...(withDeployment({ lifetimeSeconds: 86_400 + 300 }) as object), clockSkewSeconds: 300 })
    ).toThrow("one day plus the clock skew");
    expect(
      parseOperatorConfig({ ...(withDeployment({ lifetimeSeconds: 86_400 + 301 }) as object), clockSkewSeconds: 300 })
        .deployment.lifetimeSeconds
    ).toBe(86_701);
  });

  it("refuses a value that is not an object", () => {
    expect(() => parseOperatorConfig([])).toThrow("Operator configuration must be a JSON object");
  });
});
