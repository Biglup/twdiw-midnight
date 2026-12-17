/**
 * \file prf.ts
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

import { IDENTITY_POINT, pureCircuits } from "@biglup/twdiw-midnight-contract";
import { ecAdd, ecMul, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";

import { type DleqProof, proveDleq, verifyDleq } from "./dleq.js";
import { hashPhoneNumber } from "./phone.js";
import { assertSubgroupPoint } from "./point.js";
import { assertSecretScalar } from "./scalar.js";
import { lagrangeCoefficient, type SecretShare } from "./shamir.js";

/**
 * One operator's share of the PRF output for a phone number, y_i = k_i * H1(phone number), with a proof that
 * it used the share behind its public share K_i.
 *
 * In this version the evaluation is not oblivious: the operator sees the phone number, because it reads it
 * from the presentation it verifies. It must not store or log it.
 */
export interface PartialEvaluation {
  /** The operator's share index, starting from 1. */
  readonly index: number;
  /** The partial output y_i. */
  readonly point: JubjubPoint;
  /** The proof that log_G(K_i) = log_H1(y_i). */
  readonly proof: DleqProof;
}

/**
 * Evaluates an operator's share of the PRF on a phone number and proves it was computed with the share.
 *
 * @param share The operator's share of the PRF key.
 * @param phoneNumber The phone number in any accepted form.
 * @returns The partial evaluation.
 * @throws {Error} If the share is not a non-zero scalar or the phone number is not in an accepted form.
 */
export function evaluatePartial(share: SecretShare, phoneNumber: string): PartialEvaluation {
  const base = hashPhoneNumber(phoneNumber);
  const secret = assertSecretScalar("Key share", share.value);

  return { index: share.index, point: ecMul(base, secret), proof: proveDleq(secret, base) };
}

/**
 * Checks that a partial evaluation was computed on a phone number with the share behind a public share.
 *
 * @param publicShare The operator's public share K_i.
 * @param phoneNumber The phone number in any accepted form.
 * @param partial The partial evaluation.
 * @returns True if the proof is valid.
 * @throws {Error} If the phone number is not in an accepted form.
 */
export function verifyPartial(publicShare: JubjubPoint, phoneNumber: string, partial: PartialEvaluation): boolean {
  return verifyDleq(publicShare, hashPhoneNumber(phoneNumber), partial.point, partial.proof);
}

/**
 * Combines partial evaluations with Lagrange coefficients at zero: the sum of lambda_i * y_i. With at least
 * threshold partials from the same key this is the PRF output k * H1(phone number); the partials must be
 * verified first.
 *
 * @param partials The partials, with distinct indices.
 * @returns The combined point.
 * @throws {Error} If there are no partials, an index repeats or a point is not in the prime-order subgroup.
 */
export function combinePartials(partials: readonly Pick<PartialEvaluation, "index" | "point">[]): JubjubPoint {
  if (partials.length === 0) {
    throw new Error("At least one partial evaluation is needed");
  }

  const indices = partials.map((partial) => partial.index);

  return partials.reduce(
    (sum, partial) =>
      ecAdd(
        sum,
        ecMul(assertSubgroupPoint("Partial evaluation", partial.point), lagrangeCoefficient(partial.index, indices))
      ),
    IDENTITY_POINT
  );
}

/**
 * Derives the seed from the PRF output with the contract's deriveSeed circuit.
 *
 * @param point The PRF output k * H1(phone number).
 * @returns The 32-byte seed.
 */
export function deriveSeed(point: JubjubPoint): Uint8Array {
  return pureCircuits.deriveSeed(point);
}

/**
 * Verifies partial evaluations and derives the seed from them. Holders use it to obtain their seed, and each
 * operator uses it to check the other operators' partials before signing.
 *
 * @param publicShares The public shares K_i of all operators, in index order.
 * @param threshold The number of partials needed.
 * @param phoneNumber The phone number in any accepted form.
 * @param partials At least threshold partials with distinct indices.
 * @returns The 32-byte seed.
 * @throws {Error} If there are too few partials, an index is unknown or repeats, or a proof is invalid.
 */
export function seedFromPartials(
  publicShares: readonly JubjubPoint[],
  threshold: number,
  phoneNumber: string,
  partials: readonly PartialEvaluation[]
): Uint8Array {
  if (partials.length < threshold) {
    throw new Error(`Need ${String(threshold)} partial evaluations, got ${String(partials.length)}`);
  }

  for (const partial of partials) {
    const publicShare = publicShares[partial.index - 1];

    if (publicShare === undefined) {
      throw new Error(`Unknown share index ${String(partial.index)}`);
    }

    if (!verifyPartial(publicShare, phoneNumber, partial)) {
      throw new Error(`Invalid proof in the partial evaluation of share ${String(partial.index)}`);
    }
  }

  return deriveSeed(combinePartials(partials));
}
