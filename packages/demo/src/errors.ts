/**
 * \file errors.ts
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

/** The text the contract fails with when a nullifier was already recorded for the app context. */
export const NULLIFIER_USED_MESSAGE = "Nullifier already used";

/** The code of the error Midnight.js raises when one of its providers fails. */
const PROVIDER_FAILED_CODE = "MIDNIGHT_JS_C_PROVIDER_FAILED";

/** A reason the page gives for a failure. */
export type DemoErrorCode =
  | "WALLET_MISSING"
  | "WALLET_REJECTED"
  | "WALLET_FAILED"
  | "NETWORK_MISMATCH"
  | "NOT_ENOUGH_OPERATORS"
  | "DEPLOYMENT_MISMATCH"
  | "PHONE_NUMBER_UNREADABLE"
  | "RELAY_FAILED"
  | "PRESENTATION_TIMEOUT"
  | "PRESENTATION_EXPIRED"
  | "PRESENTATION_NOT_BOUND"
  | "ATTESTATION_EXPIRED"
  | "PROOF_FAILED"
  | "UNKNOWN";

/** What a failed step is classified as: a reason, or the outcome of a second attempt in the same app context. */
export type DemoFailure = DemoErrorCode | "ALREADY_REGISTERED";

/** An error of the page's own services, with a code the page can translate. */
export class DemoError extends Error {
  /** Why the step failed. */
  readonly code: DemoErrorCode;

  /**
   * Creates an error.
   *
   * @param code Why the step failed.
   * @param message A description made of fixed text.
   */
  constructor(code: DemoErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "DemoError";
    this.code = code;
  }
}

/**
 * Reads the code of a DApp connector error, which is a plain object with a type member rather than a class.
 *
 * @param error The thrown value.
 * @returns The connector error code, or undefined if the value is not a connector error.
 */
function connectorCode(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  const { type, code } = error as { type?: unknown; code?: unknown };

  return type === "DAppConnectorAPIError" && typeof code === "string" ? code : undefined;
}

/**
 * Tells whether a thrown value carries a given error code.
 *
 * @param error The thrown value.
 * @param code The code.
 * @returns True if the value has that code.
 */
function hasCode(error: unknown, code: string): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === code;
}

/**
 * Classifies a thrown value for display. A second proof in the same app context is not a failure of the page
 * but an outcome, so it has its own result.
 *
 * @param error The thrown value.
 * @returns The classification.
 */
export function classifyError(error: unknown): DemoFailure {
  if (error instanceof DemoError) {
    return error.code;
  }

  if (error instanceof ClientError) {
    switch (error.code) {
      case "NOT_ENOUGH_OPERATORS":
      case "DEPLOYMENT_MISMATCH":
      case "PHONE_NUMBER_UNREADABLE":
      case "RELAY_FAILED":
      case "PRESENTATION_TIMEOUT":
      case "PRESENTATION_EXPIRED":
      case "PRESENTATION_NOT_BOUND":
      case "ATTESTATION_EXPIRED":
        return error.code;
      default:
        return "UNKNOWN";
    }
  }

  const code = connectorCode(error);

  if (code === "Rejected" || code === "PermissionRejected") {
    return "WALLET_REJECTED";
  }

  if (code !== undefined) {
    return "WALLET_FAILED";
  }

  if (error instanceof Error && error.message.includes(NULLIFIER_USED_MESSAGE)) {
    return "ALREADY_REGISTERED";
  }

  if (hasCode(error, PROVIDER_FAILED_CODE)) {
    return "WALLET_FAILED";
  }

  return "UNKNOWN";
}
