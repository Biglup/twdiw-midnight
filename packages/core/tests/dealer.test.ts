/**
 * \file dealer.test.ts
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
import { ecAdd, ecMul, ecMulGenerator } from "@midnight-ntwrk/compact-runtime";
import { describe, expect, it } from "vitest";

import { dealPrfKey, lagrangeCoefficient } from "../src/index.js";

describe("dealPrfKey", () => {
  it("returns n shares, their public shares and the threshold", () => {
    const deal = dealPrfKey(5, 3);

    expect(deal.threshold).toBe(3);
    expect(deal.shares.map((share) => share.index)).toEqual([1, 2, 3, 4, 5]);
    expect(deal.publicShares).toEqual(deal.shares.map((share) => ecMulGenerator(share.value)));
  });

  it("publishes a public key that t public shares interpolate to", () => {
    const deal = dealPrfKey(4, 2);
    const indices = [2, 4];
    const combined = indices.reduce(
      (sum, index) => {
        const publicShare = deal.publicShares[index - 1];

        if (publicShare === undefined) {
          throw new Error("Missing public share");
        }

        return ecAdd(sum, ecMul(publicShare, lagrangeCoefficient(index, indices)));
      },
      { x: 0n, y: 1n }
    );

    expect(combined).toEqual(deal.publicKey);
  });

  it("draws a fresh key on every call", () => {
    expect(dealPrfKey(1, 1).publicKey).not.toEqual(dealPrfKey(1, 1).publicKey);
  });

  it("accepts 1 of 1 up to n of MAX_OPERATORS and rejects anything else", () => {
    expect(dealPrfKey(1, 1).shares).toHaveLength(1);
    expect(dealPrfKey(MAX_OPERATORS, MAX_OPERATORS).shares).toHaveLength(MAX_OPERATORS);
    expect(() => dealPrfKey(MAX_OPERATORS + 1, 1)).toThrow("Operator count must be an integer from 1 to 7");
    expect(() => dealPrfKey(0, 1)).toThrow("Operator count must be an integer");
    expect(() => dealPrfKey(3, 0)).toThrow("Threshold must be an integer from 1 to 3");
    expect(() => dealPrfKey(3, 4)).toThrow("Threshold must be an integer from 1 to 3");
  });
});
