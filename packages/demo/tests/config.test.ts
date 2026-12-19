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

import { describe, expect, it } from "vitest";

import { DEFAULT_APP_CONTEXT_NAME, DEFAULT_PRIVATE_STATE_ID, parseDemoConfig } from "../src/config.js";

const ORIGIN = "http://localhost:5173";
const ADDRESS = "ab".repeat(32);
const DIGEST = "cd".repeat(32);

/** A complete environment. */
const VALID = {
  VITE_NETWORK: "preprod",
  VITE_CONTRACT_ADDRESS: ADDRESS,
  VITE_OPERATOR_URLS: "https://one.example/, https://two.example",
  VITE_DEPLOYMENT_DIGEST: DIGEST,
  VITE_RELAY_URL: "https://relay.example/",
  VITE_ZK_CONFIG_URL: "https://keys.example/presale"
};

describe("parseDemoConfig", () => {
  it("reads every member and applies the defaults", () => {
    expect(parseDemoConfig(VALID, ORIGIN)).toEqual({
      network: "preprod",
      contractAddress: ADDRESS,
      operatorUrls: ["https://one.example", "https://two.example"],
      deploymentDigest: DIGEST,
      relayUrl: "https://relay.example",
      zkConfigUrl: "https://keys.example/presale",
      appContextName: DEFAULT_APP_CONTEXT_NAME,
      privateStateId: DEFAULT_PRIVATE_STATE_ID
    });
  });

  it("uses the app context and private state identifier it is given", () => {
    const config = parseDemoConfig(
      { ...VALID, VITE_APP_CONTEXT: "show-2027-04", VITE_PRIVATE_STATE_ID: "other" },
      ORIGIN
    );

    expect(config.appContextName).toBe("show-2027-04");
    expect(config.privateStateId).toBe("other");
  });

  it("resolves addresses that start with a slash against the origin of the page", () => {
    const config = parseDemoConfig({ ...VALID, VITE_OPERATOR_URLS: "/op/1,/op/2", VITE_RELAY_URL: "/relay" }, ORIGIN);

    expect(config.operatorUrls).toEqual([`${ORIGIN}/op/1`, `${ORIGIN}/op/2`]);
    expect(config.relayUrl).toBe(`${ORIGIN}/relay`);
  });

  it.each([
    "VITE_NETWORK",
    "VITE_CONTRACT_ADDRESS",
    "VITE_OPERATOR_URLS",
    "VITE_DEPLOYMENT_DIGEST",
    "VITE_RELAY_URL",
    "VITE_ZK_CONFIG_URL"
  ])("names %s when it is missing", (name) => {
    expect(() => parseDemoConfig({ ...VALID, [name]: undefined }, ORIGIN)).toThrow(`${name} is required`);
    expect(() => parseDemoConfig({ ...VALID, [name]: "  " }, ORIGIN)).toThrow(`${name} is required`);
  });

  it("rejects an unknown network", () => {
    expect(() => parseDemoConfig({ ...VALID, VITE_NETWORK: "devnet" }, ORIGIN)).toThrow("VITE_NETWORK must be one of");
  });

  it("rejects a contract address that is not hexadecimal", () => {
    expect(() => parseDemoConfig({ ...VALID, VITE_CONTRACT_ADDRESS: "xyz" }, ORIGIN)).toThrow(
      "VITE_CONTRACT_ADDRESS must be hexadecimal digits"
    );
  });

  it("trims the deployment digest and accepts uppercase digits", () => {
    expect(
      parseDemoConfig({ ...VALID, VITE_DEPLOYMENT_DIGEST: ` ${DIGEST.toUpperCase()} ` }, ORIGIN).deploymentDigest
    ).toBe(DIGEST.toUpperCase());
  });

  it.each([
    ["31 bytes", DIGEST.slice(2)],
    ["33 bytes", DIGEST + "cd"],
    ["a 0x prefix", `0x${DIGEST.slice(2)}`],
    ["a non-hexadecimal digit", `${DIGEST.slice(1)}g`]
  ])("rejects a deployment digest with %s", (_, digest) => {
    expect(() => parseDemoConfig({ ...VALID, VITE_DEPLOYMENT_DIGEST: digest }, ORIGIN)).toThrow(
      "VITE_DEPLOYMENT_DIGEST must be 64 hexadecimal digits"
    );
  });

  it("rejects an empty operator list", () => {
    expect(() => parseDemoConfig({ ...VALID, VITE_OPERATOR_URLS: " , " }, ORIGIN)).toThrow("at least one operator");
  });

  it("rejects addresses that are not HTTP or HTTPS", () => {
    expect(() => parseDemoConfig({ ...VALID, VITE_RELAY_URL: "ftp://relay.example" }, ORIGIN)).toThrow(
      "VITE_RELAY_URL must be an HTTP or HTTPS address"
    );
    expect(() => parseDemoConfig({ ...VALID, VITE_RELAY_URL: "http://" }, ORIGIN)).toThrow("must be an address");
  });
});
