/**
 * \file requests.ts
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
import { type EncodedDleqProof, type EncodedSignature, hexToBytes } from "@biglup/twdiw-midnight-core";

import { OperatorError } from "./errors.js";
import { MAX_PRESENTATION_BYTES, type PresentationRequest } from "./verification.js";

/** One operator's PRF partial as JSON, as /v1/share returns it and /v1/sign takes it. */
export interface EncodedPartial {
  /** The operator index, starting from 1. */
  readonly index: number;
  /** The partial y_i = k_i * H1(phone number) as a hexadecimal point. */
  readonly partial: string;
  /** The proof that the partial was made with the share behind K_i. */
  readonly dleqProof: EncodedDleqProof;
}

/** The body of POST /v1/sign once parsed. */
export interface SignRequest extends PresentationRequest {
  /** The partials of at least t operators, the receiving operator included. */
  readonly partials: readonly EncodedPartial[];
}

/** What POST /v1/share answers once its answer is opened: the operator's partial. */
export type ShareResult = EncodedPartial;

/** What POST /v1/sign answers once its answer is opened. */
export interface SignResult {
  /** The index of the operator that signed. */
  readonly index: number;
  /** The signature over the attestation message. */
  readonly signature: EncodedSignature;
  /** The 32-byte seed as hexadecimal digits. */
  readonly seed: string;
  /** The attestation expiry in seconds since the Unix epoch. */
  readonly expiry: number;
}

/**
 * The answer of POST /v1/share and POST /v1/sign: the JSON of the result, encrypted to the holder's encryption
 * key with sealResponse. Only the operator index is in the clear.
 */
export interface SealedAnswer {
  /** The index of the operator that answered. */
  readonly index: number;
  /** The 32-byte ephemeral X25519 public key of the answer as hexadecimal digits. */
  readonly ephemeralKey: string;
  /** The ciphertext and its tag as hexadecimal digits. */
  readonly ciphertext: string;
}

/**
 * Reads a member of a request object.
 *
 * @param value The object.
 * @param name The name of the object, used as the reason of the refusal.
 * @returns A function that reads a member by name.
 * @throws {OperatorError} INVALID_REQUEST if the value is not an object.
 */
function members(value: unknown, name: string): (key: string) => unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new OperatorError("INVALID_REQUEST", name);
  }

  const record = value as Record<string, unknown>;

  return (key) => (Object.hasOwn(record, key) ? record[key] : undefined);
}

/**
 * Checks that a member is a string.
 *
 * @param name The member name, used as the reason of the refusal.
 * @param value The value.
 * @returns The string.
 * @throws {OperatorError} INVALID_REQUEST if the value is not a string.
 */
function requireString(name: string, value: unknown): string {
  if (typeof value !== "string") {
    throw new OperatorError("INVALID_REQUEST", name);
  }

  return value;
}

/** The members a presentation nonce is computed from, as POST /v1/sessions of the relay takes them. */
export type SessionRequest = Omit<PresentationRequest, "presentation">;

/**
 * Reads a member of 32 bytes written as hexadecimal digits.
 *
 * @param get Reads a member of the body by name.
 * @param name The member name, used as the reason of the refusal.
 * @returns The bytes.
 * @throws {OperatorError} INVALID_REQUEST if the member is missing or malformed.
 */
function requireBytes32(get: (key: string) => unknown, name: string): Uint8Array {
  try {
    return hexToBytes(name, requireString(name, get(name)), 32);
  } catch {
    throw new OperatorError("INVALID_REQUEST", name);
  }
}

/**
 * Parses the members the presentation nonce is computed from: a holder commitment and an X25519 encryption
 * key, each as 32 bytes of hexadecimal digits, and a request time as a whole number of seconds.
 *
 * @param body The JSON body.
 * @returns The holder commitment, the encryption key and the request time.
 * @throws {OperatorError} INVALID_REQUEST if the body is malformed.
 */
export function parseSessionRequest(body: unknown): SessionRequest {
  const get = members(body, "body");
  const timestamp = get("timestamp");
  const holderCommitment = requireBytes32(get, "holderCommitment");
  const encryptionKey = requireBytes32(get, "encryptionKey");

  if (typeof timestamp !== "number" || !Number.isSafeInteger(timestamp) || timestamp < 0) {
    throw new OperatorError("INVALID_REQUEST", "timestamp");
  }

  return { holderCommitment, encryptionKey, timestamp };
}

/**
 * Parses the body of POST /v1/share: a presentation and the members of {@link parseSessionRequest}.
 *
 * @param body The JSON body.
 * @returns The request.
 * @throws {OperatorError} INVALID_REQUEST or PAYLOAD_TOO_LARGE if the body is malformed.
 */
export function parseShareRequest(body: unknown): PresentationRequest {
  const presentation = requireString("presentation", members(body, "body")("presentation"));

  if (Buffer.byteLength(presentation, "utf8") > MAX_PRESENTATION_BYTES) {
    throw new OperatorError("PAYLOAD_TOO_LARGE", "presentation");
  }

  return { presentation, ...parseSessionRequest(body) };
}

/**
 * Parses one partial of a sign request. The point and proof are left encoded, so that a value that does not
 * decode is refused as an invalid partial rather than as a malformed request.
 *
 * @param value The JSON value.
 * @returns The partial.
 * @throws {OperatorError} INVALID_REQUEST if the partial is malformed.
 */
function parsePartial(value: unknown): EncodedPartial {
  const get = members(value, "partials");
  const index = get("index");
  const proof = members(get("dleqProof"), "partials");

  if (typeof index !== "number" || !Number.isSafeInteger(index)) {
    throw new OperatorError("INVALID_REQUEST", "partials");
  }

  return {
    index,
    partial: requireString("partials", get("partial")),
    dleqProof: {
      challenge: requireString("partials", proof("challenge")),
      response: requireString("partials", proof("response"))
    }
  };
}

/**
 * Parses the body of POST /v1/sign: the members of a share request and a list of partials.
 *
 * @param body The JSON body.
 * @returns The request.
 * @throws {OperatorError} INVALID_REQUEST or PAYLOAD_TOO_LARGE if the body is malformed.
 */
export function parseSignRequest(body: unknown): SignRequest {
  const request = parseShareRequest(body);
  const partials = members(body, "body")("partials");

  if (!Array.isArray(partials) || partials.length > 2 * MAX_OPERATORS) {
    throw new OperatorError("INVALID_REQUEST", "partials");
  }

  return { ...request, partials: partials.map(parsePartial) };
}
