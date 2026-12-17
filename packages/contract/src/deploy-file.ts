/**
 * \file deploy-file.ts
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

import { ecMul, FIELD_MODULUS, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";

import type { ConstructorParameters } from "./deploy.js";
import { MAX_OPERATORS } from "./witnesses.js";

/** Hexadecimal digits, two per byte. */
const HEX = /^(?:[0-9a-fA-F]{2})*$/;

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
 * Decodes hexadecimal digits of an expected length.
 *
 * @param name The name used in the error message.
 * @param value The value.
 * @param length The number of bytes expected.
 * @returns The bytes.
 * @throws {Error} If the value is not hexadecimal text of that length.
 */
function hexBytes(name: string, value: unknown, length: number): Uint8Array {
  if (typeof value !== "string" || value.length !== length * 2 || !HEX.test(value)) {
    throw new Error(`${name} must be ${String(length)} bytes of hexadecimal digits`);
  }

  return new Uint8Array(Buffer.from(value, "hex"));
}

/**
 * Reads a little-endian unsigned integer.
 *
 * @param bytes The bytes, least significant first.
 * @returns The integer.
 */
function littleEndian(bytes: Uint8Array): bigint {
  return bytes.reduceRight((value, byte) => (value << 8n) | BigInt(byte), 0n);
}

/**
 * Checks whether a value is a point of the Jubjub prime-order subgroup. The runtime rejects off-curve and
 * small-order points when it decodes a point for ecMul.
 *
 * @param point The value to check.
 * @returns True if the point is in the subgroup.
 */
function isSubgroupPoint(point: JubjubPoint): boolean {
  if (point.x >= FIELD_MODULUS || point.y >= FIELD_MODULUS) {
    return false;
  }

  try {
    const same = ecMul(point, 1n);

    return same.x === point.x && same.y === point.y;
  } catch {
    return false;
  }
}

/**
 * Decodes an operator signing key: 64 bytes, the x and then the y coordinate, each least significant byte
 * first, which must be a point of the Jubjub prime-order subgroup.
 *
 * @param name The name used in the error message.
 * @param value The value.
 * @returns The point.
 * @throws {Error} If the value does not encode a subgroup point.
 */
function signingKey(name: string, value: unknown): JubjubPoint {
  const bytes = hexBytes(name, value, 64);
  const point = { x: littleEndian(bytes.subarray(0, 32)), y: littleEndian(bytes.subarray(32)) };

  if (!isSubgroupPoint(point)) {
    throw new Error(`${name} must be a point of the Jubjub prime-order subgroup`);
  }

  return point;
}

/**
 * Reads what the constructor needs from the public deployment file that keygen writes: the operator
 * signing keys in index order, the threshold, the accepted credential type and the deployment identifier.
 * Every operator and holder reads the same file, so the deployed contract matches what they expect.
 *
 * @param value The parsed JSON of the deployment file.
 * @returns The constructor parameters.
 * @throws {Error} If a member is missing or invalid.
 */
export function parseDeploymentFile(value: unknown): ConstructorParameters {
  const get = members(value, "Deployment");
  const operators = get("operators");

  if (!Array.isArray(operators)) {
    throw new Error("Deployment operators must be an array");
  }

  const count = integerInRange("Operator count", get("count"), 1, MAX_OPERATORS);

  if (operators.length !== count) {
    throw new Error("Operator count must equal the number of operators listed");
  }

  const keys = operators.map((entry, position) => {
    const name = `Operator ${String(position + 1)}`;
    const operator = members(entry, name);

    if (operator("index") !== position + 1) {
      throw new Error("Operators must be listed in index order starting from 1");
    }

    return signingKey(`${name} signing key`, operator("signingKey"));
  });
  const credentialType = get("credentialType");

  if (typeof credentialType !== "string" || credentialType.length === 0) {
    throw new Error("Credential type must be a non-empty string");
  }

  return {
    keys,
    threshold: integerInRange("Threshold", get("threshold"), 1, count),
    credentialType,
    deploymentId: hexBytes("Deployment id", get("deploymentId"), 32)
  };
}
