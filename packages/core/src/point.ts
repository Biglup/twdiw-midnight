/**
 * \file point.ts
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

import { isJubjubSubgroupPoint } from "@biglup/twdiw-midnight-contract";
import { ecMulGenerator, FIELD_MODULUS, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";

import { bigintToBytesLE, bytesToBigintLE, concatBytes } from "./bytes.js";

/** The generator of the Jubjub prime-order subgroup, the base of every public key. */
export const GENERATOR: JubjubPoint = ecMulGenerator(1n);

/**
 * Checks whether two points are the same.
 *
 * @param a The first point.
 * @param b The second point.
 * @returns True if both coordinates match.
 */
export function pointsEqual(a: JubjubPoint, b: JubjubPoint): boolean {
  return a.x === b.x && a.y === b.y;
}

/**
 * Checks whether a value is a point of the Jubjub prime-order subgroup other than the identity, the only
 * points a key, partial evaluation or signature announcement can be. Non-canonical coordinates, points off
 * the curve, points of small order and points with a small-order component are rejected. The check is pure
 * integer arithmetic and never calls the runtime, so every point that comes from outside must pass it before
 * it reaches a runtime curve operation.
 *
 * @param point The value to check.
 * @returns True if the point is a subgroup point other than the identity.
 */
export function isSubgroupPoint(point: JubjubPoint): boolean {
  return isJubjubSubgroupPoint(point);
}

/**
 * Checks that a value is a point of the Jubjub prime-order subgroup other than the identity, as
 * {@link isSubgroupPoint} defines it.
 *
 * @param name The name used in the error message.
 * @param point The value to check.
 * @returns The point.
 * @throws {Error} If the point is not in the subgroup.
 */
export function assertSubgroupPoint(name: string, point: JubjubPoint): JubjubPoint {
  if (!isSubgroupPoint(point)) {
    throw new Error(`${name} is not a point of the Jubjub prime-order subgroup`);
  }

  return point;
}

/**
 * Encodes a point as 64 bytes: the x coordinate and then the y coordinate, each 32 bytes, least significant
 * byte first.
 *
 * @param point The point.
 * @returns The encoded point.
 * @throws {Error} If a coordinate is not a field element.
 */
export function encodePoint(point: JubjubPoint): Uint8Array {
  if (point.x < 0n || point.x >= FIELD_MODULUS || point.y < 0n || point.y >= FIELD_MODULUS) {
    throw new Error("Point coordinates must be field elements");
  }

  return concatBytes(bigintToBytesLE(point.x, 32), bigintToBytesLE(point.y, 32));
}

/**
 * Decodes a point encoded by {@link encodePoint} and checks that it is in the prime-order subgroup and is not the
 * identity.
 *
 * @param bytes The encoded point.
 * @returns The point.
 * @throws {Error} If the input is not 64 bytes long or does not encode a subgroup point.
 */
export function decodePoint(bytes: Uint8Array): JubjubPoint {
  if (bytes.length !== 64) {
    throw new Error(`An encoded point must be 64 bytes, got ${String(bytes.length)}`);
  }

  return assertSubgroupPoint("Encoded point", {
    x: bytesToBigintLE(bytes.subarray(0, 32)),
    y: bytesToBigintLE(bytes.subarray(32))
  });
}
