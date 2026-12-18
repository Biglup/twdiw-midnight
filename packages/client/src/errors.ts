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

/** Why an operator was skipped while obtaining an attestation. */
export type OperatorFailureReason =
  | "UNREACHABLE"
  | "TIMEOUT"
  | "INVALID_ANSWER"
  | "REFUSED"
  | "DEPLOYMENT_MISMATCH"
  | "UNEXPECTED_DEPLOYMENT"
  | "INDEX_MISMATCH"
  | "INVALID_PROOF"
  | "SEED_MISMATCH"
  | "EXPIRY_MISMATCH"
  | "INVALID_SIGNATURE";

/** The step of the attestation flow an operator failed at. */
export type OperatorStage = "info" | "share" | "sign";

/** One operator that was skipped, and why. It never holds anything the presentation carried. */
export interface OperatorFailure {
  /** The base address of the operator. */
  readonly url: string;
  /** The step it failed at. */
  readonly stage: OperatorStage;
  /** Why it was skipped. */
  readonly reason: OperatorFailureReason;
  /** The error code the operator answered with, when it refused the request. */
  readonly error?: string;
}

/** A code that tells why the holder client gave up. */
export type ClientErrorCode =
  | "DEPLOYMENT_MISMATCH"
  | "NOT_ENOUGH_OPERATORS"
  | "PHONE_NUMBER_UNREADABLE"
  | "ATTESTATION_EXPIRED"
  | "INVALID_ATTESTATION"
  | "STORAGE_UNAVAILABLE"
  | "RELAY_FAILED"
  | "PRESENTATION_EXPIRED"
  | "PRESENTATION_TIMEOUT"
  | "PRESENTATION_ABORTED"
  | "PRESENTATION_NOT_BOUND";

/**
 * An error of the holder client. Its message is made of fixed text, never of a phone number or a
 * presentation, and it lists the operators that were skipped on the way.
 */
export class ClientError extends Error {
  /** Why the client gave up. */
  readonly code: ClientErrorCode;
  /** The operators that were skipped before giving up. */
  readonly failures: readonly OperatorFailure[];

  /**
   * Creates an error.
   *
   * @param code Why the client gave up.
   * @param message A description made of fixed text.
   * @param failures The operators that were skipped.
   */
  constructor(code: ClientErrorCode, message: string, failures: readonly OperatorFailure[] = []) {
    super(`${code}: ${message}`);
    this.name = "ClientError";
    this.code = code;
    this.failures = failures;
  }
}

/** A failure of one operator call, turned into an {@link OperatorFailure} by the caller that knows the stage. */
export class OperatorFault extends Error {
  /** Why the operator is skipped. */
  readonly reason: OperatorFailureReason;
  /** The error code the operator answered with, when it refused the request. */
  readonly error: string | undefined;

  /**
   * Creates a fault.
   *
   * @param reason Why the operator is skipped.
   * @param error The error code the operator answered with.
   */
  constructor(reason: OperatorFailureReason, error?: string) {
    super(error === undefined ? reason : `${reason}: ${error}`);
    this.name = "OperatorFault";
    this.reason = reason;
    this.error = error;
  }
}
