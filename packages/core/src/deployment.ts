/**
 * \file deployment.ts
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

import { MAX_OPERATORS } from "@biglup/twdiw-midnight-contract";
import type { JubjubPoint } from "@midnight-ntwrk/compact-runtime";
import { sha256 } from "@noble/hashes/sha2.js";

import { concatBytes } from "./bytes.js";
import { bytesToHex, hexToBytes, hexToPoint, pointToHex } from "./encoding.js";

/** Seconds in a day, the granularity of attestation expiries. */
export const SECONDS_PER_DAY = 86_400;

/** Domain tag of the deployment digest. */
export const DEPLOYMENT_DIGEST_TAG = "twdiw-midnight:deployment:v1";

/** The public values of one operator of a deployment. */
export interface OperatorEntry {
  /** The operator index, starting from 1. It is also its contract slot plus one and its PRF share index. */
  readonly index: number;
  /** The Jubjub Schnorr public key the contract lists for the operator. */
  readonly signingKey: JubjubPoint;
  /** The public share K_i = k_i * G of the operator's PRF key share. */
  readonly publicShare: JubjubPoint;
}

/** What every operator of a deployment agrees on. None of it is secret. */
export interface Deployment {
  /** The 32-byte identifier of the deployment, as the contract stores it. */
  readonly deploymentId: Uint8Array;
  /** The number t of operators that must take part. */
  readonly threshold: number;
  /** The accepted credential type name. */
  readonly credentialType: string;
  /** The name of the claim that holds the phone number. */
  readonly phoneClaim: string;
  /** The audience every presentation must be made for. */
  readonly audience: string;
  /** The DIDs of the accepted issuers. */
  readonly acceptedIssuers: readonly string[];
  /** The HTTPS address of the key set the status lists must be signed with. */
  readonly statusListKeys: string;
  /** How long an attestation lasts, in seconds, before its expiry is rounded down to a whole day. */
  readonly lifetimeSeconds: number;
  /** The operators in index order. Their number is n. */
  readonly operators: readonly OperatorEntry[];
}

/** The public values of one operator as JSON. */
export interface OperatorEntryJson {
  /** The operator index, starting from 1. */
  readonly index: number;
  /** The signing public key as a hexadecimal point. */
  readonly signingKey: string;
  /** The public share K_i as a hexadecimal point. */
  readonly publicShare: string;
}

/** A deployment as JSON, the content of the public deployment file. */
export interface DeploymentJson {
  /** The deployment identifier as 32 bytes of hexadecimal digits. */
  readonly deploymentId: string;
  /** The number n of operators. */
  readonly count: number;
  /** The number t of operators that must take part. */
  readonly threshold: number;
  /** The accepted credential type name. */
  readonly credentialType: string;
  /** The name of the claim that holds the phone number. */
  readonly phoneClaim: string;
  /** The audience every presentation must be made for. */
  readonly audience: string;
  /** The DIDs of the accepted issuers. */
  readonly acceptedIssuers: readonly string[];
  /** The HTTPS address of the key set the status lists must be signed with. */
  readonly statusListKeys: string;
  /** How long an attestation lasts, in seconds, before its expiry is rounded down to a whole day. */
  readonly lifetimeSeconds: number;
  /** The operators in index order. */
  readonly operators: readonly OperatorEntryJson[];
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
 * Checks that a value is an HTTPS address.
 *
 * @param name The name used in the error message.
 * @param value The value.
 * @returns The address.
 * @throws {Error} If the value is not an HTTPS address.
 */
function httpsUrl(name: string, value: unknown): string {
  const text = nonEmptyString(name, value);

  if (!URL.canParse(text) || new URL(text).protocol !== "https:") {
    throw new Error(`${name} must be an HTTPS address`);
  }

  return text;
}

/**
 * Validates the public values of one operator.
 *
 * @param value The JSON value.
 * @param position The position of the entry in the list, starting from 0.
 * @returns The operator entry.
 * @throws {Error} If a member is missing or invalid.
 */
function parseOperatorEntry(value: unknown, position: number): OperatorEntry {
  const name = `Operator ${String(position + 1)}`;
  const get = members(value, name);
  const index = integerInRange(`${name} index`, get("index"), 1, MAX_OPERATORS);

  if (index !== position + 1) {
    throw new Error(`Operators must be listed in index order starting from 1`);
  }

  return {
    index,
    signingKey: hexToPoint(`${name} signing key`, nonEmptyString(`${name} signing key`, get("signingKey"))),
    publicShare: hexToPoint(`${name} public share`, nonEmptyString(`${name} public share`, get("publicShare")))
  };
}

/**
 * Validates a deployment, the content of the public deployment file.
 *
 * @param value The JSON value.
 * @returns The deployment.
 * @throws {Error} If a member is missing or invalid, or the members do not agree.
 */
export function parseDeployment(value: unknown): Deployment {
  const get = members(value, "Deployment");
  const operatorList = get("operators");

  if (!Array.isArray(operatorList)) {
    throw new Error("Deployment operators must be an array");
  }

  const count = integerInRange("Operator count", get("count"), 1, MAX_OPERATORS);

  if (operatorList.length !== count) {
    throw new Error("Operator count must equal the number of operators listed");
  }

  const operators = operatorList.map((entry, position) => parseOperatorEntry(entry, position));
  const signingKeys = new Set(operators.map((entry) => pointToHex(entry.signingKey)));

  if (signingKeys.size !== operators.length) {
    throw new Error("Operator signing keys must be distinct");
  }

  const issuers = get("acceptedIssuers");

  if (!Array.isArray(issuers) || issuers.length === 0) {
    throw new Error("Accepted issuers must be a non-empty array");
  }

  const deploymentId = nonEmptyString("Deployment id", get("deploymentId"));

  return {
    deploymentId: hexToBytes("Deployment id", deploymentId, 32),
    threshold: integerInRange("Threshold", get("threshold"), 1, count),
    credentialType: nonEmptyString("Credential type", get("credentialType")),
    phoneClaim: nonEmptyString("Phone claim", get("phoneClaim")),
    audience: nonEmptyString("Audience", get("audience")),
    acceptedIssuers: issuers.map((issuer) => nonEmptyString("Accepted issuer", issuer)),
    statusListKeys: httpsUrl("Status list keys", get("statusListKeys")),
    lifetimeSeconds: integerInRange(
      "Lifetime seconds",
      get("lifetimeSeconds"),
      SECONDS_PER_DAY + 1,
      Number.MAX_SAFE_INTEGER
    ),
    operators
  };
}

/**
 * Writes a deployment as JSON. This is also the canonical form of a deployment: the members are always written in
 * the same order, the identifier and the points as lowercase hexadecimal digits, and n is the number of operators
 * listed, so two deployments with the same values give the same text under JSON.stringify.
 *
 * @param deployment The deployment.
 * @returns The JSON value.
 */
export function deploymentToJson(deployment: Deployment): DeploymentJson {
  return {
    deploymentId: bytesToHex(deployment.deploymentId),
    count: deployment.operators.length,
    threshold: deployment.threshold,
    credentialType: deployment.credentialType,
    phoneClaim: deployment.phoneClaim,
    audience: deployment.audience,
    acceptedIssuers: [...deployment.acceptedIssuers],
    statusListKeys: deployment.statusListKeys,
    lifetimeSeconds: deployment.lifetimeSeconds,
    operators: deployment.operators.map((entry) => ({
      index: entry.index,
      signingKey: pointToHex(entry.signingKey),
      publicShare: pointToHex(entry.publicShare)
    }))
  };
}

/**
 * Computes the digest that pins a whole public deployment, its identifier, threshold, settings and every operator's
 * signing key and public share: SHA-256(len(tag) || tag || canonical), with the tag {@link DEPLOYMENT_DIGEST_TAG},
 * its length in one byte, and the UTF-8 of JSON.stringify of {@link deploymentToJson}. The deployer publishes it,
 * and a client that is given it trusts only operators that report a deployment with the same digest.
 *
 * @param deployment The deployment.
 * @returns The 32-byte digest.
 */
export function deploymentDigest(deployment: Deployment): Uint8Array {
  const encoder = new TextEncoder();
  const label = encoder.encode(DEPLOYMENT_DIGEST_TAG);

  return sha256(
    concatBytes(Uint8Array.of(label.length), label, encoder.encode(JSON.stringify(deploymentToJson(deployment))))
  );
}

/**
 * Computes the expiry of an attestation: the request time plus the lifetime, rounded down to a whole day in
 * UTC. Every operator computes it from the same request time, which the presentation nonce binds, so the t
 * operators of one request sign the same message. Rounding to a day keeps the expiry from telling when within
 * that day the attestation was made.
 *
 * @param timestamp The validated request time in seconds since the Unix epoch.
 * @param lifetimeSeconds The attestation lifetime in seconds.
 * @returns The expiry in seconds since the Unix epoch.
 */
export function attestationExpiry(timestamp: number, lifetimeSeconds: number): number {
  return Math.floor((timestamp + lifetimeSeconds) / SECONDS_PER_DAY) * SECONDS_PER_DAY;
}
