/**
 * \file relay-config.ts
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

import { type Deployment, type DeploymentJson, parseDeployment, SECONDS_PER_DAY } from "@biglup/twdiw-midnight-core";
import {
  createECDH,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type JsonWebKey,
  type KeyObject
} from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

import { DEFAULT_CLOCK_SKEW_SECONDS, DEFAULT_HOST, type Environment } from "./config.js";

/** Port the relay listens on when none is configured. */
export const DEFAULT_RELAY_PORT = 8090;

/** How long, in seconds, a session lives when no lifetime is configured. */
export const DEFAULT_SESSION_LIFETIME_SECONDS = 300;

/** The longest session lifetime, in seconds, the relay accepts. */
export const MAX_SESSION_LIFETIME_SECONDS = 3600;

/**
 * How long, in seconds, a session lives before the wallet fetches its request object, when no idle time is
 * configured. It is shortened to the session lifetime when that is shorter.
 */
export const DEFAULT_SESSION_IDLE_SECONDS = 60;

/** How many sessions one client address may hold at once when no limit is configured. */
export const DEFAULT_MAX_SESSIONS_PER_CLIENT = 8;

/** The most sessions per client address a configuration may allow. */
export const MAX_SESSIONS_PER_CLIENT = 1024;

/** The verifier name shown in the wallet when none is configured. */
export const DEFAULT_CLIENT_NAME = "twdiw-midnight";

/** Environment variable that names the relay configuration file when the command line does not. */
export const RELAY_CONFIG_PATH_VARIABLE = "TWDIW_RELAY_CONFIG";

/** Environment variable that holds the relay signing key as JSON Web Key text, taking precedence over the file. */
export const RELAY_SIGNING_KEY_VARIABLE = "TWDIW_RELAY_SIGNING_KEY";

/** Environment variable that holds the relay listening address, taking precedence over the file. */
export const RELAY_HOST_VARIABLE = "TWDIW_RELAY_HOST";

/** Environment variable that holds the relay listening port, taking precedence over the file. */
export const RELAY_PORT_VARIABLE = "TWDIW_RELAY_PORT";

/** The multicodec prefix of a JSON Web Key public key, as the wallet writes it in a did:key. */
const JWK_MULTICODEC = Uint8Array.of(0xd1, 0xd6, 0x03);

/** The Bitcoin base58 alphabet used by did:key identifiers. */
const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

/** The host names a relay may be reached at over plain HTTP: the local machine only. */
const LOOPBACK_HOSTS = ["127.0.0.1", "localhost", "[::1]"];

/** A P-256 private key as a JSON Web Key, as the relay signing key is stored. */
export interface RelaySigningJwk {
  /** The key type, always elliptic curve. */
  readonly kty: "EC";
  /** The curve, always P-256. */
  readonly crv: "P-256";
  /** The x coordinate as base64url. */
  readonly x: string;
  /** The y coordinate as base64url. */
  readonly y: string;
  /** The private scalar as base64url. */
  readonly d: string;
}

/** Everything a presentation relay runs with. */
export interface RelayConfig {
  /** The P-256 key that signs request objects. */
  readonly signingKey: KeyObject;
  /** The client_id of the relay: the did:key of its signing key, and the audience of every presentation. */
  readonly clientId: string;
  /** The base address wallets reach the relay at, without a trailing slash, such as https://relay.example. */
  readonly publicUrl: string;
  /** The verifier name the wallet shows to the holder. */
  readonly clientName: string;
  /** The address of the terms the wallet links to, or the empty text. */
  readonly termsUri: string;
  /** How long, in seconds, a session lives from its creation. */
  readonly sessionLifetimeSeconds: number;
  /** How long, in seconds, a session lives from its creation while the wallet has not fetched its request object. */
  readonly sessionIdleSeconds: number;
  /** How many sessions one client address may hold at once. */
  readonly maxSessionsPerClient: number;
  /**
   * Whether the client address is the last entry of the X-Forwarded-For header rather than the address of the
   * connection. Only for a relay behind a reverse proxy that sets that header.
   */
  readonly trustProxy: boolean;
  /** How many seconds the request time may differ from the clock. */
  readonly clockSkewSeconds: number;
  /** The address to listen on. */
  readonly host: string;
  /** The port to listen on. */
  readonly port: number;
  /** The deployment whose presentations the relay carries. */
  readonly deployment: Deployment;
}

/** A relay configuration as JSON. The signing key may be left out and given by the environment. */
export interface RelayConfigJson {
  /** The signing key. */
  readonly signingKey?: RelaySigningJwk;
  /** The base address wallets reach the relay at. */
  readonly publicUrl: string;
  /** The verifier name. Defaults to {@link DEFAULT_CLIENT_NAME}. */
  readonly clientName?: string;
  /** The address of the terms. Defaults to the empty text. */
  readonly termsUri?: string;
  /** The session lifetime in seconds. Defaults to {@link DEFAULT_SESSION_LIFETIME_SECONDS}. */
  readonly sessionLifetimeSeconds?: number;
  /**
   * The lifetime in seconds of a session whose request object was not fetched, at most the session lifetime.
   * Defaults to {@link DEFAULT_SESSION_IDLE_SECONDS}, or to the session lifetime when that is shorter.
   */
  readonly sessionIdleSeconds?: number;
  /** The most sessions per client address. Defaults to {@link DEFAULT_MAX_SESSIONS_PER_CLIENT}. */
  readonly maxSessionsPerClient?: number;
  /** Whether to take the client address from X-Forwarded-For. Defaults to false. */
  readonly trustProxy?: boolean;
  /** The accepted clock skew in seconds. Defaults to {@link DEFAULT_CLOCK_SKEW_SECONDS}. */
  readonly clockSkewSeconds?: number;
  /** The address to listen on. Defaults to {@link DEFAULT_HOST}. */
  readonly host?: string;
  /** The port to listen on. Defaults to {@link DEFAULT_RELAY_PORT}. */
  readonly port?: number;
  /** The deployment. */
  readonly deployment: DeploymentJson;
}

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
 * Checks that a value is a string, empty or not.
 *
 * @param name The name used in the error message.
 * @param value The value.
 * @returns The string.
 * @throws {Error} If the value is not a string.
 */
function string(name: string, value: unknown): string {
  if (typeof value !== "string") {
    throw new Error(`${name} must be a string`);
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
 * Checks that a value is a boolean.
 *
 * @param name The name used in the error message.
 * @param value The value.
 * @returns The boolean.
 * @throws {Error} If the value is not a boolean.
 */
function boolean(name: string, value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw new Error(`${name} must be true or false`);
  }

  return value;
}

/**
 * Encodes bytes as base58 with the Bitcoin alphabet.
 *
 * @param data The bytes.
 * @returns The base58 text.
 */
function toBase58(data: Uint8Array): string {
  let value = BigInt("0x" + Buffer.from(data).toString("hex"));
  let text = "";

  while (value > 0n) {
    text = BASE58_ALPHABET.charAt(Number(value % 58n)) + text;
    value /= 58n;
  }

  const zeros = data.findIndex((byte) => byte !== 0);

  return "1".repeat(zeros < 0 ? data.length : zeros) + text;
}

/**
 * Computes the client_id of a key: the did:key that embeds its public key as compact JSON Web Key text, in
 * the form the wallet builds and resolves.
 *
 * @param key The private or public P-256 key.
 * @returns The identifier.
 */
export function clientIdOf(key: KeyObject): string {
  const { x, y } = createPublicKey(key).export({ format: "jwk" });
  const text = Buffer.from(JSON.stringify({ kty: "EC", crv: "P-256", x, y }), "utf8");

  return "did:key:z" + toBase58(Buffer.concat([JWK_MULTICODEC, text]));
}

/**
 * Generates a new relay signing key.
 *
 * @returns The private key as a JSON Web Key.
 */
export function generateRelayKey(): RelaySigningJwk {
  const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const { x, y, d } = privateKey.export({ format: "jwk" });

  return { kty: "EC", crv: "P-256", x: x ?? "", y: y ?? "", d: d ?? "" };
}

/**
 * Reads a relay signing key. The message of an error never repeats the key.
 *
 * @param value The key as a JSON object, or as JSON text when it comes from the environment.
 * @returns The key.
 * @throws {Error} If the value is not a P-256 private key whose public half matches its x and y.
 */
export function parseRelaySigningKey(value: unknown): KeyObject {
  const failure = new Error("Relay signing key must be a P-256 private key as a JSON Web Key");
  let key: KeyObject;
  let jwk: Record<string, unknown>;

  try {
    jwk = (typeof value === "string" ? JSON.parse(value) : value) as Record<string, unknown>;

    const get = members(jwk, "Relay signing key");
    const [x, y, d] = [get("x"), get("y"), get("d")];

    if (get("kty") !== "EC" || get("crv") !== "P-256" || ![x, y, d].every((part) => typeof part === "string")) {
      throw failure;
    }

    key = createPrivateKey({ key: { kty: "EC", crv: "P-256", x, y, d } as JsonWebKey, format: "jwk" });
  } catch {
    throw failure;
  }

  const ecdh = createECDH("prime256v1");

  ecdh.setPrivateKey(Buffer.from(String(jwk["d"]), "base64url"));

  const point = ecdh.getPublicKey();

  if (
    point.subarray(1, 33).toString("base64url") !== jwk["x"] ||
    point.subarray(33, 65).toString("base64url") !== jwk["y"]
  ) {
    throw new Error("Relay signing key x and y do not match its private part");
  }

  return key;
}

/**
 * Checks the base address wallets reach the relay at. It must be HTTPS, or plain HTTP on the local machine
 * for tests, with no path, query or fragment.
 *
 * @param value The address.
 * @returns The address without a trailing slash.
 * @throws {Error} If the address is not acceptable.
 */
function parsePublicUrl(value: unknown): string {
  let url: URL;

  try {
    url = new URL(string("Public URL", value));
  } catch {
    throw new Error("Public URL must be an absolute address");
  }

  const local = url.protocol === "http:" && LOOPBACK_HOSTS.includes(url.hostname);

  if ((url.protocol !== "https:" && !local) || url.pathname !== "/" || url.search !== "" || url.hash !== "") {
    throw new Error("Public URL must be an HTTPS origin, such as https://relay.example");
  }

  return url.origin;
}

/**
 * Validates a relay configuration. The signing key, the address and the port are taken from the
 * environment when it sets them, and from the configuration otherwise. The deployment audience must be the
 * client_id of the signing key, since the wallet makes the client_id of the request the audience of the
 * presentation and the operators accept only the deployment audience.
 *
 * @param value The JSON value.
 * @param environment The environment variables.
 * @returns The configuration.
 * @throws {Error} If a member is missing or invalid, or the members do not agree.
 */
export function parseRelayConfig(value: unknown, environment: Environment = {}): RelayConfig {
  const get = members(value, "Relay configuration");
  const deployment = parseDeployment(get("deployment"));
  const signingKey = parseRelaySigningKey(environment[RELAY_SIGNING_KEY_VARIABLE] ?? get("signingKey"));
  const clientId = clientIdOf(signingKey);
  const portText = environment[RELAY_PORT_VARIABLE];
  const host = string("Host", environment[RELAY_HOST_VARIABLE] ?? get("host") ?? DEFAULT_HOST);
  const sessionLifetimeSeconds = integerInRange(
    "Session lifetime seconds",
    get("sessionLifetimeSeconds") ?? DEFAULT_SESSION_LIFETIME_SECONDS,
    1,
    MAX_SESSION_LIFETIME_SECONDS
  );

  if (deployment.audience !== clientId) {
    throw new Error("Deployment audience must be the client_id of the relay signing key");
  }

  if (host.length === 0) {
    throw new Error("Host must be a non-empty string");
  }

  return {
    signingKey,
    clientId,
    publicUrl: parsePublicUrl(get("publicUrl")),
    clientName: string("Client name", get("clientName") ?? DEFAULT_CLIENT_NAME),
    termsUri: string("Terms URI", get("termsUri") ?? ""),
    sessionLifetimeSeconds,
    sessionIdleSeconds: integerInRange(
      "Session idle seconds",
      get("sessionIdleSeconds") ?? Math.min(DEFAULT_SESSION_IDLE_SECONDS, sessionLifetimeSeconds),
      1,
      sessionLifetimeSeconds
    ),
    maxSessionsPerClient: integerInRange(
      "Max sessions per client",
      get("maxSessionsPerClient") ?? DEFAULT_MAX_SESSIONS_PER_CLIENT,
      1,
      MAX_SESSIONS_PER_CLIENT
    ),
    trustProxy: boolean("Trust proxy", get("trustProxy") ?? false),
    clockSkewSeconds: integerInRange(
      "Clock skew seconds",
      get("clockSkewSeconds") ?? DEFAULT_CLOCK_SKEW_SECONDS,
      0,
      SECONDS_PER_DAY
    ),
    host,
    port: integerInRange(
      "Port",
      portText === undefined ? (get("port") ?? DEFAULT_RELAY_PORT) : Number(portText),
      0,
      65_535
    ),
    deployment
  };
}

/**
 * Reads and validates a relay configuration file.
 *
 * @param path The path of the JSON file.
 * @param environment The environment variables.
 * @returns The configuration.
 * @throws {Error} If the file cannot be read, is not JSON or is not a valid configuration.
 */
export async function loadRelayConfig(path: string, environment: Environment = {}): Promise<RelayConfig> {
  let value: unknown;

  try {
    value = JSON.parse(await readFile(path, "utf8"));
  } catch {
    throw new Error("Configuration file cannot be read as JSON");
  }

  return parseRelayConfig(value, environment);
}

/**
 * Writes a relay signing key to a file readable by the owner only. An existing file is never overwritten.
 *
 * @param path The path of the file.
 * @param key The key.
 * @throws {Error} If the file exists or cannot be written.
 */
export async function writeRelayKey(path: string, key: RelaySigningJwk): Promise<void> {
  await writeFile(path, JSON.stringify(key, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
