/**
 * \file prf.test.ts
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

import { pureCircuits } from "@biglup/twdiw-midnight-contract";
import { ecMul, FIELD_MODULUS, type JubjubPoint } from "@midnight-ntwrk/compact-runtime";
import { describe, expect, it } from "vitest";

import {
  combinePartials,
  dealPrfKey,
  deriveSeed,
  evaluatePartial,
  hashPhoneNumber,
  lagrangeCoefficient,
  type PartialEvaluation,
  type PrfKeyDeal,
  reduceScalar,
  seedFromPartials,
  verifyPartial
} from "../src/index.js";

const PHONE_NUMBER = "0900000000";

/**
 * Recovers the PRF key of a deal from all its shares, which only a test may do.
 *
 * @param deal The deal.
 * @returns The PRF key k.
 */
function prfKeyOf(deal: PrfKeyDeal): bigint {
  const indices = deal.shares.map((share) => share.index);

  return deal.shares.reduce(
    (sum, share) => reduceScalar(sum + share.value * lagrangeCoefficient(share.index, indices)),
    0n
  );
}

/**
 * Lists every subset of a given size.
 *
 * @param items The items.
 * @param size The subset size.
 * @returns The subsets.
 */
function subsets<T>(items: readonly T[], size: number): T[][] {
  if (size === 0) {
    return [[]];
  }

  return items.flatMap((item, position) => subsets(items.slice(position + 1), size - 1).map((rest) => [item, ...rest]));
}

/**
 * Returns the public share of an index, failing the test if it is missing.
 *
 * @param deal The deal.
 * @param index The share index.
 * @returns The public share.
 */
function publicShareOf(deal: PrfKeyDeal, index: number): JubjubPoint {
  const publicShare = deal.publicShares[index - 1];

  if (publicShare === undefined) {
    throw new Error(`Missing public share ${String(index)}`);
  }

  return publicShare;
}

describe("evaluatePartial", () => {
  it("computes k_i * H1(phone number) under the share's index", () => {
    const deal = dealPrfKey(3, 2);
    const share = deal.shares[1];

    if (share === undefined) {
      throw new Error("Missing share");
    }

    const partial = evaluatePartial(share, PHONE_NUMBER);

    expect(partial.index).toBe(2);
    expect(partial.point).toEqual(ecMul(hashPhoneNumber(PHONE_NUMBER), share.value));
  });

  it("rejects a zero share and a malformed phone number", () => {
    expect(() => evaluatePartial({ index: 1, value: 0n }, PHONE_NUMBER)).toThrow("Key share must be a non-zero");
    expect(() => evaluatePartial({ index: 1, value: 1n }, "12345")).toThrow("Phone number must be");
  });
});

describe("verifyPartial", () => {
  const deal = dealPrfKey(3, 2);
  const partials = deal.shares.map((share) => evaluatePartial(share, PHONE_NUMBER));
  const [first, second] = partials as [PartialEvaluation, PartialEvaluation];

  it("accepts honest partials against their public shares", () => {
    for (const partial of partials) {
      expect(verifyPartial(publicShareOf(deal, partial.index), PHONE_NUMBER, partial)).toBe(true);
    }
  });

  it("rejects a partial computed with a wrong share", () => {
    const wrong = evaluatePartial({ index: 1, value: reduceScalar((deal.shares[0]?.value ?? 0n) + 1n) }, PHONE_NUMBER);

    expect(verifyPartial(publicShareOf(deal, 1), PHONE_NUMBER, wrong)).toBe(false);
  });

  it("rejects a wrong point, another operator's public share or another phone number", () => {
    expect(verifyPartial(publicShareOf(deal, 1), PHONE_NUMBER, { ...first, point: second.point })).toBe(false);
    expect(verifyPartial(publicShareOf(deal, 2), PHONE_NUMBER, first)).toBe(false);
    expect(verifyPartial(publicShareOf(deal, 1), "0900000001", first)).toBe(false);
  });

  it("rejects a tampered proof", () => {
    const proof = { ...first.proof, response: first.proof.response ^ 1n };

    expect(verifyPartial(publicShareOf(deal, 1), PHONE_NUMBER, { ...first, proof })).toBe(false);
  });
});

describe("combinePartials", () => {
  it("gives k * H1(phone number) for every subset of t of n partials", () => {
    const deal = dealPrfKey(5, 3);
    const expected = ecMul(hashPhoneNumber(PHONE_NUMBER), prfKeyOf(deal));
    const partials = deal.shares.map((share) => evaluatePartial(share, PHONE_NUMBER));

    for (const subset of subsets(partials, 3)) {
      expect(combinePartials(subset)).toEqual(expected);
    }
  });

  it("gives the same point from more than t partials", () => {
    const deal = dealPrfKey(4, 2);
    const partials = deal.shares.map((share) => evaluatePartial(share, PHONE_NUMBER));

    expect(combinePartials(partials)).toEqual(combinePartials(partials.slice(1, 3)));
  });

  it("does not give k * H1(phone number) from t - 1 partials", () => {
    const deal = dealPrfKey(5, 3);
    const expected = ecMul(hashPhoneNumber(PHONE_NUMBER), prfKeyOf(deal));
    const partials = deal.shares.map((share) => evaluatePartial(share, PHONE_NUMBER));

    for (const subset of subsets(partials, 2)) {
      expect(combinePartials(subset)).not.toEqual(expected);
    }
  });

  it("rejects no partials, repeated indices and points outside the subgroup", () => {
    const [partial] = dealPrfKey(2, 2).shares.map((share) => evaluatePartial(share, PHONE_NUMBER));

    if (partial === undefined) {
      throw new Error("Missing partial");
    }

    expect(() => combinePartials([])).toThrow("At least one partial evaluation is needed");
    expect(() => combinePartials([partial, partial])).toThrow("Share indices must be distinct");
    expect(() => combinePartials([{ index: 1, point: { x: 0n, y: FIELD_MODULUS - 1n } }])).toThrow(
      "Partial evaluation is not a point"
    );
  });
});

describe("deriveSeed", () => {
  it("matches the contract's circuit", () => {
    const point = hashPhoneNumber(PHONE_NUMBER);

    expect(deriveSeed(point)).toEqual(pureCircuits.deriveSeed(point));
  });
});

describe("seedFromPartials", () => {
  const deal = dealPrfKey(3, 2);
  const partials = deal.shares.map((share) => evaluatePartial(share, PHONE_NUMBER));
  const expected = deriveSeed(ecMul(hashPhoneNumber(PHONE_NUMBER), prfKeyOf(deal)));

  it("derives the seed of k * H1(phone number) from any t verified partials", () => {
    for (const subset of subsets(partials, 2)) {
      expect(seedFromPartials(deal.publicShares, deal.threshold, PHONE_NUMBER, subset)).toEqual(expected);
    }
  });

  it("gives different seeds to different phone numbers and different keys", () => {
    const otherNumber = deal.shares.map((share) => evaluatePartial(share, "0900000001"));
    const otherDeal = dealPrfKey(3, 2);
    const otherKey = otherDeal.shares.map((share) => evaluatePartial(share, PHONE_NUMBER));

    expect(seedFromPartials(deal.publicShares, 2, "0900000001", otherNumber)).not.toEqual(expected);
    expect(seedFromPartials(otherDeal.publicShares, 2, PHONE_NUMBER, otherKey)).not.toEqual(expected);
  });

  it("rejects fewer than t partials", () => {
    expect(() => seedFromPartials(deal.publicShares, 2, PHONE_NUMBER, partials.slice(0, 1))).toThrow(
      "Need 2 partial evaluations, got 1"
    );
  });

  it("rejects an unknown index and an invalid proof", () => {
    const [first, second] = partials as [PartialEvaluation, PartialEvaluation];

    expect(() => seedFromPartials(deal.publicShares, 2, PHONE_NUMBER, [first, { ...second, index: 4 }])).toThrow(
      "Unknown share index 4"
    );
    expect(() =>
      seedFromPartials(deal.publicShares, 2, PHONE_NUMBER, [first, { ...second, point: first.point }])
    ).toThrow("Invalid proof in the partial evaluation of share 2");
  });
});
