/**
 * \file errors.test.ts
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

import { ClientError } from "@biglup/twdiw-midnight-client";
import { describe, expect, it } from "vitest";

import { classifyError, DemoError, NULLIFIER_USED_MESSAGE } from "../src/errors.js";
import { LANGUAGES, MESSAGES } from "../src/i18n.js";

/**
 * Makes an error the way a DApp connector wallet throws it: a plain error with a type and a code.
 *
 * @param code The connector error code.
 * @returns The error.
 */
function connectorError(code: string): Error {
  return Object.assign(new Error("wallet"), { type: "DAppConnectorAPIError", code, reason: "reason" });
}

describe("classifyError", () => {
  it("keeps the code of the page's own errors", () => {
    expect(classifyError(new DemoError("WALLET_MISSING", "none"))).toBe("WALLET_MISSING");
  });

  it.each([
    "NOT_ENOUGH_OPERATORS",
    "DEPLOYMENT_MISMATCH",
    "PHONE_NUMBER_UNREADABLE",
    "RELAY_FAILED",
    "PRESENTATION_TIMEOUT",
    "PRESENTATION_EXPIRED",
    "PRESENTATION_NOT_BOUND",
    "ATTESTATION_EXPIRED"
  ] as const)("keeps the client code %s", (code) => {
    expect(classifyError(new ClientError(code, "text"))).toBe(code);
  });

  it.each(LANGUAGES)("explains a presentation not bound to the holder in its own words in %s", (language) => {
    const { failures } = MESSAGES[language];

    expect(failures.PRESENTATION_NOT_BOUND).not.toBe("");
    expect(failures.PRESENTATION_NOT_BOUND).not.toBe(failures.UNKNOWN);
  });

  it("does not show codes that need no text of their own", () => {
    expect(classifyError(new ClientError("STORAGE_UNAVAILABLE", "text"))).toBe("UNKNOWN");
  });

  it("tells a refusal by the holder from another wallet failure", () => {
    expect(classifyError(connectorError("Rejected"))).toBe("WALLET_REJECTED");
    expect(classifyError(connectorError("PermissionRejected"))).toBe("WALLET_REJECTED");
    expect(classifyError(connectorError("InternalError"))).toBe("WALLET_FAILED");
  });

  it("classifies a failed Midnight.js provider as a wallet failure", () => {
    const failed = Object.assign(new Error("provider failed"), { code: "MIDNIGHT_JS_C_PROVIDER_FAILED" });

    expect(classifyError(failed)).toBe("WALLET_FAILED");
  });

  it("recognises a reused nullifier by the contract's message, however it is wrapped", () => {
    expect(classifyError(new Error(NULLIFIER_USED_MESSAGE))).toBe("ALREADY_REGISTERED");
    expect(classifyError(new Error(`Transaction failed: ${NULLIFIER_USED_MESSAGE} (assert)`))).toBe(
      "ALREADY_REGISTERED"
    );
  });

  it("classifies anything else as unknown", () => {
    expect(classifyError(new Error("boom"))).toBe("UNKNOWN");
    expect(classifyError("text")).toBe("UNKNOWN");
    expect(classifyError(null)).toBe("UNKNOWN");
  });
});
