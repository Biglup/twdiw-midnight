/**
 * \file jubjub.ts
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

import { FIELD_MODULUS, JUBJUB_SCALAR_MODULUS, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";

/** A point in extended twisted Edwards coordinates (X : Y : Z : T), with x = X / Z, y = Y / Z and T = X * Y / Z. */
interface ExtendedPoint {
  readonly x: bigint;
  readonly y: bigint;
  readonly z: bigint;
  readonly t: bigint;
}

/**
 * Reduces an integer modulo the field modulus, so negative values wrap around.
 *
 * @param value The integer.
 * @returns The field element in the range [0, modulus).
 */
function mod(value: bigint): bigint {
  const result = value % FIELD_MODULUS;

  return result < 0n ? result + FIELD_MODULUS : result;
}

/**
 * Raises a field element to a power by square and multiply.
 *
 * @param base The field element.
 * @param exponent The non-negative exponent.
 * @returns base^exponent modulo the field modulus.
 */
function power(base: bigint, exponent: bigint): bigint {
  let result = 1n;
  let square = mod(base);

  for (let rest = exponent; rest > 0n; rest >>= 1n) {
    if ((rest & 1n) === 1n) {
      result = (result * square) % FIELD_MODULUS;
    }

    square = (square * square) % FIELD_MODULUS;
  }

  return result;
}

/** The Jubjub curve constant d = -10240 / 10241 of -x^2 + y^2 = 1 + d * x^2 * y^2. */
const CURVE_D = mod(-10240n * power(10241n, FIELD_MODULUS - 2n));

/** Twice the curve constant, used by the addition formulas. */
const CURVE_2D = mod(2n * CURVE_D);

/**
 * Adds two points with the complete a = -1 extended coordinates formulas, which hold for every pair of curve
 * points, doubling included.
 *
 * @param p The first point.
 * @param q The second point.
 * @returns The sum.
 */
function add(p: ExtendedPoint, q: ExtendedPoint): ExtendedPoint {
  const a = mod((p.y - p.x) * (q.y - q.x));
  const b = mod((p.y + p.x) * (q.y + q.x));
  const c = mod(p.t * CURVE_2D * q.t);
  const d = mod(2n * p.z * q.z);
  const e = b - a;
  const f = d - c;
  const g = d + c;
  const h = b + a;

  return { x: mod(e * f), y: mod(g * h), z: mod(f * g), t: mod(e * h) };
}

/**
 * Doubles a point with the a = -1 extended coordinates doubling formulas.
 *
 * @param p The point.
 * @returns Twice the point.
 */
function double(p: ExtendedPoint): ExtendedPoint {
  const a = mod(p.x * p.x);
  const b = mod(p.y * p.y);
  const c = mod(2n * p.z * p.z);
  const e = mod((p.x + p.y) * (p.x + p.y) - a - b);
  const g = b - a;
  const f = g - c;
  const h = -a - b;

  return { x: mod(e * f), y: mod(g * h), z: mod(f * g), t: mod(e * h) };
}

/**
 * Multiplies a point by a non-negative scalar, most significant bit first.
 *
 * @param point The point.
 * @param scalar The scalar.
 * @returns scalar * point.
 */
function multiply(point: ExtendedPoint, scalar: bigint): ExtendedPoint {
  let result: ExtendedPoint = { x: 0n, y: 1n, z: 1n, t: 0n };

  for (let bit = BigInt(scalar.toString(2).length - 1); bit >= 0n; bit--) {
    result = double(result);

    if (((scalar >> bit) & 1n) === 1n) {
      result = add(result, point);
    }
  }

  return result;
}

/**
 * Checks whether coordinates satisfy the Jubjub curve equation -x^2 + y^2 = 1 + d * x^2 * y^2.
 *
 * @param point The point, with coordinates already in the field.
 * @returns True if the point is on the curve.
 */
function isOnCurve(point: JubjubPoint): boolean {
  const xx = (point.x * point.x) % FIELD_MODULUS;
  const yy = (point.y * point.y) % FIELD_MODULUS;

  return mod(yy - xx) === mod(1n + CURVE_D * ((xx * yy) % FIELD_MODULUS));
}

/**
 * Checks whether a value is a point of the Jubjub prime-order subgroup other than the identity, in pure
 * integer arithmetic. The coordinates must be canonical field elements, the point must be on the curve and
 * the subgroup order times the point must be the identity, so points of small order and points with a
 * small-order component are rejected. No key, partial evaluation or signature announcement is ever the
 * identity, so it is rejected too. Nothing here calls into the runtime, so a hostile point can be checked
 * before any runtime curve operation sees it.
 *
 * @param point The value to check.
 * @returns True if the point is a subgroup point other than the identity.
 */
export function isJubjubSubgroupPoint(point: JubjubPoint): boolean {
  const { x, y } = point;

  if (typeof x !== "bigint" || typeof y !== "bigint" || x < 0n || x >= FIELD_MODULUS || y < 0n || y >= FIELD_MODULUS) {
    return false;
  }

  if ((x === 0n && y === 1n) || !isOnCurve(point)) {
    return false;
  }

  const product = multiply({ x, y, z: 1n, t: (x * y) % FIELD_MODULUS }, JUBJUB_SCALAR_MODULUS);

  return product.x === 0n && product.y === product.z;
}
