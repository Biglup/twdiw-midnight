/**
 * \file phone.test.ts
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
import { describe, expect, it } from "vitest";

import {
  dealPrfKey,
  encodePhoneNumber,
  evaluatePartial,
  hashPhoneNumber,
  isSubgroupPoint,
  normalizePhoneNumber,
  seedFromPartials
} from "../src/index.js";

/** Every accepted way of writing the synthetic number 0912345678. */
const FORMS = [
  "0912345678",
  "0912-345-678",
  "0912 345 678",
  "+886912345678",
  "+886 912 345 678",
  "+886-912-345-678",
  "886912345678",
  "886 912345678"
];

describe("normalizePhoneNumber", () => {
  it("brings every accepted form to the local ten digits", () => {
    for (const form of FORMS) {
      expect(normalizePhoneNumber(form)).toBe("0912345678");
    }
  });

  it("rejects numbers that are not Taiwanese mobile numbers", () => {
    for (const input of [
      "",
      "091234567",
      "09123456789",
      "0212345678",
      "+886212345678",
      "+8860912345678",
      "+1 912 345 678",
      "0912.345.678",
      "(0912) 345 678",
      "\uff10\uff19\uff11\uff12\uff13\uff14\uff15\uff16\uff17\uff18"
    ]) {
      expect(() => normalizePhoneNumber(input)).toThrow("Phone number must be a Taiwanese mobile number");
    }
  });

  it("does not repeat the input in the error", () => {
    let message = "";

    try {
      normalizePhoneNumber("0812345678");
    } catch (error) {
      message = (error as Error).message;
    }

    expect(message).toContain("Phone number must be");
    expect(message).not.toContain("0812345678");
  });
});

describe("encodePhoneNumber", () => {
  it("is the UTF-8 canonical form padded with zeros to 32 bytes", () => {
    const expected = new Uint8Array(32);

    expected.set(new TextEncoder().encode("0912345678"));

    expect(encodePhoneNumber("+886 912 345 678")).toEqual(expected);
  });
});

describe("hashPhoneNumber", () => {
  it("matches the contract's circuit on the canonical encoding", () => {
    expect(hashPhoneNumber("0900000000")).toEqual(
      pureCircuits.hashPhoneNumber(new TextEncoder().encode("0900000000".padEnd(32, "\0")))
    );
  });

  it("returns a subgroup point that differs between numbers", () => {
    const point = hashPhoneNumber("0900000000");

    expect(isSubgroupPoint(point)).toBe(true);
    expect(hashPhoneNumber("0900000001")).not.toEqual(point);
  });

  it("gives the same point and the same seed for every form of one number", () => {
    const deal = dealPrfKey(3, 2);
    const reference = hashPhoneNumber("0912345678");
    const seeds = FORMS.map((form) => {
      expect(hashPhoneNumber(form)).toEqual(reference);

      return seedFromPartials(
        deal.publicShares,
        deal.threshold,
        "0912345678",
        deal.shares.slice(0, 2).map((share) => evaluatePartial(share, form))
      );
    });

    expect(new Set(seeds.map((seed) => Buffer.from(seed).toString("hex"))).size).toBe(1);
  });
});
