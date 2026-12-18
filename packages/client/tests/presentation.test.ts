/**
 * \file presentation.test.ts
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

import {
  createPresentation,
  DEFAULT_PHONE_CLAIM,
  DEFAULT_PHONE_NUMBER,
  issueCredential
} from "@biglup/twdiw-midnight-fixtures";
import { describe, expect, it } from "vitest";

import { ClientError, presentedPhoneNumber } from "../src/index.js";

/**
 * Makes a fixture presentation of the given credentials.
 *
 * @param credentials The credentials in SD-JWT compact form.
 * @returns The presentation JWT.
 */
function present(...credentials: string[]): string {
  return createPresentation({ credentials, audience: "https://verifier.example", nonce: "nonce", now: 1_800_000_000 });
}

/**
 * Captures the error code of a call that must fail with a client error.
 *
 * @param action The call.
 * @returns The error.
 */
function failure(action: () => unknown): ClientError {
  try {
    action();
  } catch (error) {
    if (error instanceof ClientError) {
      return error;
    }
  }

  throw new Error("Expected a client error");
}

describe("presentedPhoneNumber", () => {
  it("reads the disclosed phone number in its canonical form", () => {
    expect(presentedPhoneNumber(present(issueCredential()), DEFAULT_PHONE_CLAIM)).toBe(DEFAULT_PHONE_NUMBER);
    expect(
      presentedPhoneNumber(present(issueCredential({ phoneNumber: "+886 912-345-678" })), DEFAULT_PHONE_CLAIM)
    ).toBe("0912345678");
  });

  it("reads the claim the deployment names", () => {
    const presentation = present(issueCredential({ claimName: "phone" }));

    expect(presentedPhoneNumber(presentation, "phone")).toBe(DEFAULT_PHONE_NUMBER);
    expect(failure(() => presentedPhoneNumber(presentation, DEFAULT_PHONE_CLAIM)).code).toBe("PHONE_NUMBER_UNREADABLE");
  });

  it("refuses a presentation that withholds the number or is malformed, without repeating it", () => {
    const invalid = present(issueCredential({ phoneNumber: "0212345678" }));

    for (const presentation of [present(issueCredential({ withholdPhoneNumber: true })), invalid, "a.b.c", ""]) {
      const error = failure(() => presentedPhoneNumber(presentation, DEFAULT_PHONE_CLAIM));

      expect(error.code).toBe("PHONE_NUMBER_UNREADABLE");
      expect(error.message).not.toContain("0212345678");
    }
  });
});
