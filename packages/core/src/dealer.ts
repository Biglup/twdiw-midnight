/**
 * \file dealer.ts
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
import { ecMulGenerator, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";

import { randomScalar } from "./scalar.js";
import { assertIntegerInRange, type SecretShare, splitSecret } from "./shamir.js";

/** The output of a trusted dealer: the operators' shares of the PRF key and the matching public values. */
export interface PrfKeyDeal {
  /** The number of operators whose partials are needed to evaluate the PRF. */
  readonly threshold: number;
  /** The secret share of each operator, in index order. Share i must reach operator i only. */
  readonly shares: readonly SecretShare[];
  /** The public share K_i = k_i * G of each operator, in index order. Partials are checked against these. */
  readonly publicShares: readonly JubjubPoint[];
  /** The public key K = k * G of the whole PRF key. */
  readonly publicKey: JubjubPoint;
}

/**
 * Generates a PRF key k and splits it among the operators with Shamir secret sharing over the Jubjub scalar
 * field, so that any threshold of them can evaluate the PRF and fewer cannot. Operator i receives k_i and
 * publishes K_i = k_i * G.
 *
 * This is a trusted dealer: whoever runs it sees k and could evaluate the PRF alone, which would let it
 * recover phone numbers from seeds by brute force. The dealer must hand out the shares over private channels
 * and then destroy k and every share it holds. A distributed key generation, where no party ever holds k,
 * replaces the dealer in a later version.
 *
 * @param count The number of operators n, from 1 to MAX_OPERATORS.
 * @param threshold The threshold t, from 1 to n.
 * @returns The shares and the public values.
 * @throws {Error} If the count or threshold is out of range.
 */
export function dealPrfKey(count: number, threshold: number): PrfKeyDeal {
  assertIntegerInRange("Operator count", count, 1, MAX_OPERATORS);
  assertIntegerInRange("Threshold", threshold, 1, count);

  const key = randomScalar();
  const shares = splitSecret(key, count, threshold);

  return {
    threshold,
    shares,
    publicShares: shares.map((share) => ecMulGenerator(share.value)),
    publicKey: ecMulGenerator(key)
  };
}
