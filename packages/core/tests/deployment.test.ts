/**
 * \file deployment.test.ts
 *
 * uthor angel.castillo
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

import { describe, expect, it } from "vitest";

import {
  attestationExpiry,
  bytesToHex,
  dealPrfKey,
  type Deployment,
  deploymentDigest,
  type DeploymentJson,
  deploymentToJson,
  generateSigningKeyPair,
  type OperatorEntry,
  parseDeployment,
  pointToHex,
  SECONDS_PER_DAY
} from "../src/index.js";

/**
 * Creates a valid deployment of three operators with threshold two.
 *
 * @returns The deployment.
 */
function sampleDeployment(): Deployment {
  const deal = dealPrfKey(3, 2);

  return {
    deploymentId: new Uint8Array(32).fill(9),
    threshold: 2,
    credentialType: "MobilePhoneNumberCard",
    phoneClaim: "mobile_number",
    audience: "https://verifier.example/api/oidvp/response",
    acceptedIssuers: ["did:key:issuer"],
    statusListKeys: "https://issuer.example/api/keys",
    lifetimeSeconds: 30 * SECONDS_PER_DAY,
    operators: deal.publicShares.map((publicShare, position) => ({
      index: position + 1,
      signingKey: generateSigningKeyPair().publicKey,
      publicShare
    }))
  };
}

/**
 * Writes a sample deployment as JSON with some members changed.
 *
 * @param change The members to replace.
 * @returns The JSON value.
 */
function withChange(change: Record<string, unknown>): unknown {
  return { ...deploymentToJson(sampleDeployment()), ...change };
}

describe("parseDeployment", () => {
  it("reads back what deploymentToJson writes", () => {
    const deployment = sampleDeployment();
    const json: DeploymentJson = deploymentToJson(deployment);

    expect(json.count).toBe(3);
    expect(json.deploymentId).toBe(bytesToHex(deployment.deploymentId));
    expect(parseDeployment(JSON.parse(JSON.stringify(json)))).toEqual(deployment);
  });

  it("refuses members that are missing, invalid or do not agree", () => {
    const json = deploymentToJson(sampleDeployment());
    const [first, second] = json.operators;

    expect(() => parseDeployment(null)).toThrow("Deployment must be a JSON object");
    expect(() => parseDeployment(withChange({ operators: "none" }))).toThrow("must be an array");
    expect(() => parseDeployment(withChange({ count: 2 }))).toThrow("Operator count must equal");
    expect(() => parseDeployment(withChange({ threshold: 4 }))).toThrow("Threshold");
    expect(() => parseDeployment(withChange({ acceptedIssuers: [] }))).toThrow("Accepted issuers");
    expect(() => parseDeployment(withChange({ statusListKeys: "http://issuer.example/keys" }))).toThrow("HTTPS");
    expect(() => parseDeployment(withChange({ lifetimeSeconds: SECONDS_PER_DAY }))).toThrow("Lifetime seconds");
    expect(() => parseDeployment(withChange({ deploymentId: "00" }))).toThrow("Deployment id");
    expect(() => parseDeployment(withChange({ operators: [second, first, json.operators[2]] }))).toThrow("index order");
    expect(() =>
      parseDeployment(
        withChange({ operators: json.operators.map((entry) => ({ ...entry, signingKey: first?.signingKey })) })
      )
    ).toThrow("distinct");
    expect(() =>
      parseDeployment(
        withChange({
          operators: [
            { ...first, publicShare: pointToHex({ x: 0n, y: 1n }).replace(/^00/, "01") },
            second,
            json.operators[2]
          ]
        })
      )
    ).toThrow("public share");
  });
});

describe("deploymentDigest", () => {
  it("is the same for a deployment read back from its JSON", () => {
    const deployment = sampleDeployment();

    expect(deploymentDigest(parseDeployment(JSON.parse(JSON.stringify(deploymentToJson(deployment)))))).toEqual(
      deploymentDigest(deployment)
    );
  });

  it("changes when any member changes", () => {
    const deployment = sampleDeployment();
    const reference = bytesToHex(deploymentDigest(deployment));
    const [first, second, third] = deployment.operators as [OperatorEntry, OperatorEntry, OperatorEntry];
    const changed: Deployment[] = [
      { ...deployment, deploymentId: new Uint8Array(32).fill(8) },
      { ...deployment, threshold: 3 },
      { ...deployment, credentialType: "OtherCard" },
      { ...deployment, phoneClaim: "other_claim" },
      { ...deployment, audience: "https://other.example" },
      { ...deployment, acceptedIssuers: ["did:key:other"] },
      { ...deployment, statusListKeys: "https://other.example/api/keys" },
      { ...deployment, lifetimeSeconds: deployment.lifetimeSeconds + 1 },
      { ...deployment, operators: deployment.operators.slice(0, 2) },
      {
        ...deployment,
        operators: [{ ...first, signingKey: generateSigningKeyPair().publicKey }, second, third]
      },
      {
        ...deployment,
        operators: [first, second, { ...third, publicShare: first.publicShare }]
      }
    ];

    for (const other of changed) {
      expect(bytesToHex(deploymentDigest(other))).not.toBe(reference);
    }
  });
});

describe("attestationExpiry", () => {
  it("rounds the request time plus the lifetime down to a whole day", () => {
    expect(attestationExpiry(86_400 * 10 + 5, 86_400 * 2)).toBe(86_400 * 12);
    expect(attestationExpiry(86_400 * 10 - 1, 86_400 * 2)).toBe(86_400 * 11);
  });

  it("is later than the request time plus the clock skew when the lifetime exceeds one day plus the skew", () => {
    for (const timestamp of [1_800_000_000, 1_800_000_001, 1_800_086_399]) {
      expect(attestationExpiry(timestamp, 86_400 + 301)).toBeGreaterThan(timestamp + 300);
    }
  });
});
