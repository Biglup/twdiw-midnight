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

/** The longest chain of causes searched for a WebAssembly trap. */
const MAX_CAUSE_DEPTH = 16;

/**
 * The class of the error a WebAssembly instance throws when it traps. The TypeScript library of the packages does
 * not declare WebAssembly, so the class is read from the global object.
 */
export const WasmRuntimeError = (
  globalThis as unknown as { readonly WebAssembly: { readonly RuntimeError: ErrorConstructor } }
).WebAssembly.RuntimeError;

/**
 * Tells whether an error is a WebAssembly trap, or was caused by one. A trap leaves the WebAssembly instance it
 * happened in corrupted, so every later call into it fails.
 *
 * @param error The error.
 * @returns Whether the error or one of its causes is a WebAssembly RuntimeError.
 */
export function isWasmTrap(error: unknown): boolean {
  let current = error;

  for (let depth = 0; depth < MAX_CAUSE_DEPTH; depth += 1) {
    if (current instanceof WasmRuntimeError) {
      return true;
    }

    if (!(current instanceof Error)) {
      return false;
    }

    current = current.cause;
  }

  return false;
}

/** The HTTP status of each error code the operator answers with. */
export const ERROR_STATUS = {
  INVALID_REQUEST: 400,
  NOT_FOUND: 404,
  SESSION_NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  SESSION_ANSWERED: 409,
  PAYLOAD_TOO_LARGE: 413,
  UNSUPPORTED_MEDIA_TYPE: 415,
  STALE_TIMESTAMP: 422,
  INVALID_PRESENTATION: 422,
  CREDENTIAL_COUNT: 422,
  ISSUER_NOT_ACCEPTED: 422,
  CREDENTIAL_TYPE_MISMATCH: 422,
  CREDENTIAL_STATUS_MISSING: 422,
  CREDENTIAL_STATUS_COUNT: 422,
  STATUS_LIST_ORIGIN: 422,
  CREDENTIAL_REVOKED: 422,
  CREDENTIAL_SUSPENDED: 422,
  STATUS_LIST_INVALID: 422,
  PHONE_NUMBER_MISSING: 422,
  PHONE_NUMBER_INVALID: 422,
  PARTIAL_UNKNOWN_INDEX: 422,
  PARTIAL_DUPLICATE: 422,
  PARTIAL_INVALID: 422,
  PARTIALS_BELOW_THRESHOLD: 422,
  OWN_PARTIAL_MISSING: 422,
  CLIENT_SESSION_LIMIT: 429,
  STATUS_UNAVAILABLE: 503,
  SESSION_LIMIT: 503,
  INTERNAL_ERROR: 500
} as const;

/** A code that tells a client why a request was refused. */
export type ErrorCode = keyof typeof ERROR_STATUS;

/**
 * A refusal the operator answers with. Its code and reason are fixed names, never text taken from the
 * request, so an error can be logged and returned without leaking a phone number or a presentation.
 */
export class OperatorError extends Error {
  /** Why the request was refused. */
  readonly code: ErrorCode;
  /** A finer cause, such as the result code of twdiw-verify, or undefined when the code says it all. */
  readonly reason: string | undefined;

  /**
   * Creates an error.
   *
   * @param code Why the request was refused.
   * @param reason A finer cause made of fixed names only.
   */
  constructor(code: ErrorCode, reason?: string) {
    super(reason === undefined ? code : `${code}: ${reason}`);
    this.name = "OperatorError";
    this.code = code;
    this.reason = reason;
  }

  /**
   * The HTTP status that goes with the code.
   *
   * @returns The status.
   */
  get status(): number {
    return ERROR_STATUS[this.code];
  }
}
