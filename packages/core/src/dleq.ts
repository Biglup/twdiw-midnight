/**
 * \file dleq.ts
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

import { ecAdd, ecMul, ecMulGenerator, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";

import { assertSubgroupPoint, encodePoint, GENERATOR, isSubgroupPoint } from "./point.js";
import { assertSecretScalar, encodeScalar, hashToScalar, isScalar, SCALAR_ORDER } from "./scalar.js";

/** Domain tag of the deterministic DLEQ nonce. */
export const DLEQ_NONCE_TAG = "twdiw-midnight:dleq-nonce:v1";

/** Domain tag of the DLEQ Fiat-Shamir challenge. */
export const DLEQ_CHALLENGE_TAG = "twdiw-midnight:dleq-challenge:v1";

/**
 * A non-interactive Chaum-Pedersen proof that two points have the same discrete logarithm: log_G(publicKey)
 * = log_base(point).
 */
export interface DleqProof {
  /** The Fiat-Shamir challenge c. */
  readonly challenge: bigint;
  /** The response z = r + c * secret mod order. */
  readonly response: bigint;
}

/**
 * Computes the Fiat-Shamir challenge: SHA-256(len(tag) || tag || G || base || publicKey || point || A || B)
 * mod order, with the tag {@link DLEQ_CHALLENGE_TAG} and every point encoded by encodePoint.
 *
 * @param base The second base.
 * @param publicKey The secret times the generator.
 * @param point The secret times the second base.
 * @param commitmentG The nonce times the generator.
 * @param commitmentBase The nonce times the second base.
 * @returns The challenge.
 */
function dleqChallenge(
  base: JubjubPoint,
  publicKey: JubjubPoint,
  point: JubjubPoint,
  commitmentG: JubjubPoint,
  commitmentBase: JubjubPoint
): bigint {
  return hashToScalar(
    "sha256",
    DLEQ_CHALLENGE_TAG,
    ...[GENERATOR, base, publicKey, point, commitmentG, commitmentBase].map(encodePoint)
  );
}

/**
 * Proves that publicKey = secret * G and point = secret * base share the secret, without revealing it. The
 * nonce is deterministic: r = SHA-512(len(tag) || tag || secret || base) mod order, with the tag
 * {@link DLEQ_NONCE_TAG}, the secret as 32 bytes least significant byte first and the base encoded by
 * encodePoint. The statement is fixed by the secret and the base, so a nonce is never reused across
 * statements.
 *
 * @param secret The non-zero secret scalar.
 * @param base The second base, a subgroup point.
 * @returns The proof.
 * @throws {Error} If the secret is not a non-zero scalar or the base is not a subgroup point.
 */
export function proveDleq(secret: bigint, base: JubjubPoint): DleqProof {
  assertSecretScalar("Secret", secret);
  assertSubgroupPoint("Base", base);

  const nonce = hashToScalar("sha512", DLEQ_NONCE_TAG, encodeScalar(secret), encodePoint(base));

  if (nonce === 0n) {
    throw new Error("Derived a zero nonce");
  }

  const challenge = dleqChallenge(
    base,
    ecMulGenerator(secret),
    ecMul(base, secret),
    ecMulGenerator(nonce),
    ecMul(base, nonce)
  );

  return { challenge, response: (nonce + challenge * secret) % SCALAR_ORDER };
}

/**
 * Verifies a proof that log_G(publicKey) = log_base(point). It recomputes A = z * G - c * publicKey and
 * B = z * base - c * point and accepts if the challenge over them matches. Points outside the prime-order
 * subgroup and non-canonical scalars are rejected.
 *
 * @param publicKey The secret times the generator.
 * @param base The second base.
 * @param point The secret times the second base.
 * @param proof The proof.
 * @returns True if the proof is valid.
 */
export function verifyDleq(publicKey: JubjubPoint, base: JubjubPoint, point: JubjubPoint, proof: DleqProof): boolean {
  if (
    !isScalar(proof.challenge) ||
    !isScalar(proof.response) ||
    ![publicKey, base, point].every((value) => isSubgroupPoint(value))
  ) {
    return false;
  }

  const negated = (SCALAR_ORDER - proof.challenge) % SCALAR_ORDER;
  const commitmentG = ecAdd(ecMulGenerator(proof.response), ecMul(publicKey, negated));
  const commitmentBase = ecAdd(ecMul(base, proof.response), ecMul(point, negated));

  return dleqChallenge(base, publicKey, point, commitmentG, commitmentBase) === proof.challenge;
}
