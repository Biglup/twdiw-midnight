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

import {
  type Deployment,
  hexToScalar,
  parseDeployment,
  pointsEqual,
  scalarToHex,
  SECONDS_PER_DAY,
  signingPublicKey,
  deploymentToJson,
  type DeploymentJson
} from "@biglup/twdiw-midnight-core";
import { ecMulGenerator } from "@midnight-ntwrk/compact-runtime";
import { readFile } from "node:fs/promises";

/** Clock skew, in seconds, accepted when none is configured. */
export const DEFAULT_CLOCK_SKEW_SECONDS = 300;

/** Address the service listens on when none is configured. Only the local machine can reach it. */
export const DEFAULT_HOST = "127.0.0.1";

/** Port the service listens on when none is configured. */
export const DEFAULT_PORT = 8080;

/** Environment variable that names the configuration file when the command line does not. */
export const CONFIG_PATH_VARIABLE = "TWDIW_OPERATOR_CONFIG";

/** Environment variable that holds the signing secret key, taking precedence over the file. */
export const SIGNING_SECRET_KEY_VARIABLE = "TWDIW_OPERATOR_SIGNING_SECRET_KEY";

/** Environment variable that holds the PRF key share, taking precedence over the file. */
export const KEY_SHARE_VARIABLE = "TWDIW_OPERATOR_KEY_SHARE";

/** Environment variable that holds the listening address, taking precedence over the file. */
export const HOST_VARIABLE = "TWDIW_OPERATOR_HOST";

/** Environment variable that holds the listening port, taking precedence over the file. */
export const PORT_VARIABLE = "TWDIW_OPERATOR_PORT";

/** Everything one operator runs with. */
export interface OperatorConfig {
  /** The operator's own index, starting from 1. */
  readonly index: number;
  /** The operator's Jubjub Schnorr secret key. */
  readonly signingSecretKey: bigint;
  /** The operator's share k_i of the PRF key. */
  readonly keyShare: bigint;
  /** How many seconds the request time and the credential times may differ from the clock. */
  readonly clockSkewSeconds: number;
  /** The address to listen on. */
  readonly host: string;
  /** The port to listen on. */
  readonly port: number;
  /** The deployment the operator belongs to. */
  readonly deployment: Deployment;
}

/** An operator configuration as JSON. The secret members may be left out and given by the environment. */
export interface OperatorConfigJson {
  /** The operator's own index, starting from 1. */
  readonly index: number;
  /** The signing secret key as a hexadecimal scalar. */
  readonly signingSecretKey?: string;
  /** The PRF key share as a hexadecimal scalar. */
  readonly keyShare?: string;
  /** The accepted clock skew in seconds. Defaults to {@link DEFAULT_CLOCK_SKEW_SECONDS}. */
  readonly clockSkewSeconds?: number;
  /** The address to listen on. Defaults to {@link DEFAULT_HOST}. */
  readonly host?: string;
  /** The port to listen on. Defaults to {@link DEFAULT_PORT}. */
  readonly port?: number;
  /** The deployment the operator belongs to. */
  readonly deployment: DeploymentJson;
}

/** The environment variables a configuration reads. */
export type Environment = Readonly<Record<string, string | undefined>>;

/**
 * Reads a member of a JSON object, failing if the value is not an object.
 *
 * @param value The object.
 * @param name The name of the object, used in error messages.
 * @returns A function that reads a member by name.
 * @throws {Error} If the value is not an object.
 */
function members(value: unknown, name: string): (key: string) => unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${name} must be a JSON object`);
  }

  const record = value as Record<string, unknown>;

  return (key) => (Object.hasOwn(record, key) ? record[key] : undefined);
}

/**
 * Checks that a value is a non-empty string.
 *
 * @param name The name used in the error message.
 * @param value The value.
 * @returns The string.
 * @throws {Error} If the value is not a non-empty string.
 */
function nonEmptyString(name: string, value: unknown): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`${name} must be a non-empty string`);
  }

  return value;
}

/**
 * Checks that a value is an integer in a range.
 *
 * @param name The name used in the error message.
 * @param value The value.
 * @param min The smallest accepted value.
 * @param max The largest accepted value.
 * @returns The integer.
 * @throws {Error} If the value is not an integer in the range.
 */
function integerInRange(name: string, value: unknown, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer from ${String(min)} to ${String(max)}`);
  }

  return value;
}

/**
 * Validates an operator configuration. The signing secret key, the key share, the address and the port are
 * taken from the environment when it sets them, and from the configuration otherwise. The secrets must match
 * the operator's public values in the deployment, and the lifetime must exceed one day plus the clock skew,
 * so an attestation is never expired when it is issued. Error messages name the member at fault and never
 * repeat a secret.
 *
 * @param value The JSON value.
 * @param environment The environment variables.
 * @returns The configuration.
 * @throws {Error} If a member is missing or invalid, or the members do not agree.
 */
export function parseOperatorConfig(value: unknown, environment: Environment = {}): OperatorConfig {
  const get = members(value, "Operator configuration");
  const deployment = parseDeployment(get("deployment"));
  const index = integerInRange("Operator index", get("index"), 1, deployment.operators.length);
  const entry = deployment.operators[index - 1];
  const signingSecretKey = hexToScalar(
    "Signing secret key",
    nonEmptyString("Signing secret key", environment[SIGNING_SECRET_KEY_VARIABLE] ?? get("signingSecretKey"))
  );
  const keyShare = hexToScalar(
    "Key share",
    nonEmptyString("Key share", environment[KEY_SHARE_VARIABLE] ?? get("keyShare"))
  );
  const clockSkewSeconds = integerInRange(
    "Clock skew seconds",
    get("clockSkewSeconds") ?? DEFAULT_CLOCK_SKEW_SECONDS,
    0,
    SECONDS_PER_DAY
  );
  const portText = environment[PORT_VARIABLE];

  if (entry === undefined || signingSecretKey === 0n || keyShare === 0n) {
    throw new Error("Signing secret key and key share must be non-zero");
  }

  if (!pointsEqual(signingPublicKey(signingSecretKey), entry.signingKey)) {
    throw new Error("Signing secret key does not match the operator's signing key in the deployment");
  }

  if (!pointsEqual(ecMulGenerator(keyShare), entry.publicShare)) {
    throw new Error("Key share does not match the operator's public share in the deployment");
  }

  if (deployment.lifetimeSeconds <= SECONDS_PER_DAY + clockSkewSeconds) {
    throw new Error("Lifetime seconds must exceed one day plus the clock skew");
  }

  return {
    index,
    signingSecretKey,
    keyShare,
    clockSkewSeconds,
    host: nonEmptyString("Host", environment[HOST_VARIABLE] ?? get("host") ?? DEFAULT_HOST),
    port: integerInRange("Port", portText === undefined ? (get("port") ?? DEFAULT_PORT) : Number(portText), 0, 65_535),
    deployment
  };
}

/**
 * Reads and validates an operator configuration file.
 *
 * @param path The path of the JSON file.
 * @param environment The environment variables.
 * @returns The configuration.
 * @throws {Error} If the file cannot be read, is not JSON or is not a valid configuration.
 */
export async function loadOperatorConfig(path: string, environment: Environment = {}): Promise<OperatorConfig> {
  let value: unknown;

  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error("Configuration file cannot be read as JSON");
  }

  return parseOperatorConfig(value, environment);
}

/**
 * Writes an operator configuration as JSON, secrets included.
 *
 * @param config The configuration.
 * @returns The JSON value.
 */
export function operatorConfigToJson(config: OperatorConfig): OperatorConfigJson {
  return {
    index: config.index,
    signingSecretKey: scalarToHex(config.signingSecretKey),
    keyShare: scalarToHex(config.keyShare),
    clockSkewSeconds: config.clockSkewSeconds,
    host: config.host,
    port: config.port,
    deployment: deploymentToJson(config.deployment)
  };
}
