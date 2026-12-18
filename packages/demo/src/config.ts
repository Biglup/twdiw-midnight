/**
 * \file config.ts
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

/** Where the page reads its settings from: the VITE_ variables of the build or dev server. */
export type DemoEnvironment = Readonly<Record<string, string | undefined>>;

/** The name of the app context the pre-sale uses when none is configured. */
export const DEFAULT_APP_CONTEXT_NAME = "show-2027-03-presale";

/** The identifier the contract handle reads its private state from when none is configured. */
export const DEFAULT_PRIVATE_STATE_ID = "twdiw-midnight-demo";

/** The Midnight networks the page can connect to. */
export const NETWORKS = ["undeployed", "preview", "preprod", "mainnet"] as const;

/** A Midnight network name. */
export type DemoNetwork = (typeof NETWORKS)[number];

/** Everything the page needs to run, read once from the environment. */
export interface DemoConfig {
  /** The Midnight network the wallet must be connected to. */
  readonly network: DemoNetwork;
  /** The address of the deployed contract as hexadecimal digits. */
  readonly contractAddress: string;
  /** The base addresses of the operators of the deployment. */
  readonly operatorUrls: readonly string[];
  /** The digest of the published deployment as 64 hexadecimal digits, the deployment the page trusts. */
  readonly deploymentDigest: string;
  /** The base address of the presentation relay. */
  readonly relayUrl: string;
  /** The base address that serves the compiled circuit keys of the contract. */
  readonly zkConfigUrl: string;
  /** The name of the app context of the pre-sale, as published by the app. */
  readonly appContextName: string;
  /** The identifier the contract handle reads its private state from. */
  readonly privateStateId: string;
}

/**
 * Reads a required variable.
 *
 * @param environment The environment.
 * @param name The variable name.
 * @returns The trimmed value.
 * @throws {Error} If the variable is missing or empty.
 */
function required(environment: DemoEnvironment, name: string): string {
  const value = environment[name]?.trim();

  if (value === undefined || value.length === 0) {
    throw new Error(`${name} is required`);
  }

  return value;
}

/**
 * Turns an address into an absolute HTTP or HTTPS address without a trailing slash. An address that starts
 * with a slash is taken relative to the origin the page is served from.
 *
 * @param name The variable name, used in the error message.
 * @param value The address.
 * @param origin The origin of the page.
 * @returns The absolute address.
 * @throws {Error} If the address is not an HTTP or HTTPS address.
 */
function absoluteAddress(name: string, value: string, origin: string): string {
  let url: URL;

  try {
    url = new URL(value, origin);
  } catch {
    throw new Error(`${name} must be an address, got "${value}"`);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error(`${name} must be an HTTP or HTTPS address, got "${value}"`);
  }

  return url.href.replace(/\/+$/, "");
}

/**
 * Reads and validates the configuration of the page. Every member comes from a VITE_ variable, set in the
 * shell or the npm script; no file is read.
 *
 * @param environment The environment variables, as import.meta.env holds them.
 * @param origin The origin of the page, which addresses starting with a slash are relative to.
 * @returns The configuration.
 * @throws {Error} Naming the variable, if one is missing or invalid.
 */
export function parseDemoConfig(environment: DemoEnvironment, origin: string): DemoConfig {
  const network = required(environment, "VITE_NETWORK");
  const contractAddress = required(environment, "VITE_CONTRACT_ADDRESS");
  const deploymentDigest = required(environment, "VITE_DEPLOYMENT_DIGEST");
  const operators = required(environment, "VITE_OPERATOR_URLS")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (!NETWORKS.includes(network as DemoNetwork)) {
    throw new Error(`VITE_NETWORK must be one of ${NETWORKS.join(", ")}, got "${network}"`);
  }

  if (!/^[0-9a-f]{64,}$/i.test(contractAddress)) {
    throw new Error("VITE_CONTRACT_ADDRESS must be hexadecimal digits");
  }

  if (!/^[0-9a-f]{64}$/i.test(deploymentDigest)) {
    throw new Error("VITE_DEPLOYMENT_DIGEST must be 64 hexadecimal digits");
  }

  if (operators.length === 0) {
    throw new Error("VITE_OPERATOR_URLS must list at least one operator");
  }

  return {
    network: network as DemoNetwork,
    contractAddress,
    operatorUrls: operators.map((entry) => absoluteAddress("VITE_OPERATOR_URLS", entry, origin)),
    deploymentDigest,
    relayUrl: absoluteAddress("VITE_RELAY_URL", required(environment, "VITE_RELAY_URL"), origin),
    zkConfigUrl: absoluteAddress("VITE_ZK_CONFIG_URL", required(environment, "VITE_ZK_CONFIG_URL"), origin),
    appContextName: environment["VITE_APP_CONTEXT"]?.trim() || DEFAULT_APP_CONTEXT_NAME,
    privateStateId: environment["VITE_PRIVATE_STATE_ID"]?.trim() || DEFAULT_PRIVATE_STATE_ID
  };
}
