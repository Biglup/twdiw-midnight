/**
 * \file wire.ts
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

import { credentialTypeId, type JubjubSchnorrSignature } from "@biglup/twdiw-midnight-contract";
import {
  bytesToHex,
  decodeDleqProof,
  decodeSignature,
  type Deployment,
  type EncodedDleqProof,
  type EncodedSignature,
  encodeDleqProof,
  hexToBytes,
  hexToPoint,
  type PartialEvaluation,
  parseDeployment,
  pointToHex,
  type SealedResponse
} from "@biglup/twdiw-midnight-core";

import { OperatorFault } from "./errors.js";

/** Sends HTTP requests. The global fetch by default; tests and apps may give their own. */
export type Fetch = typeof globalThis.fetch;

/** How long, in milliseconds, a call to an operator may take before it is given up on. */
export const DEFAULT_OPERATOR_TIMEOUT_MS = 15_000;

/** What an operator says about itself in GET /v1/info. */
export interface OperatorInfo {
  /** The operator's own index, starting from 1. */
  readonly index: number;
  /** The deployment the operator belongs to. */
  readonly deployment: Deployment;
}

/** What an operator signed in POST /v1/sign. */
export interface SignAnswer {
  /** The index of the operator that signed. */
  readonly index: number;
  /** The signature over the attestation message. */
  readonly signature: JubjubSchnorrSignature;
  /** The 32-byte seed the operator derived. */
  readonly seed: Uint8Array;
  /** The attestation expiry in seconds since the Unix epoch. */
  readonly expiry: bigint;
}

/** The members of a share or sign request that come from the holder. */
export interface PresentationBody {
  /** The presentation JWT. */
  readonly presentation: string;
  /** The holder commitment as hexadecimal digits. */
  readonly holderCommitment: string;
  /** The holder's X25519 encryption key as hexadecimal digits. */
  readonly encryptionKey: string;
  /** The request time in seconds since the Unix epoch. */
  readonly timestamp: number;
}

/** One PRF partial as JSON, as POST /v1/sign takes it. */
export interface EncodedPartial {
  /** The operator index. */
  readonly index: number;
  /** The partial as a hexadecimal point. */
  readonly partial: string;
  /** The proof of the partial. */
  readonly dleqProof: EncodedDleqProof;
}

/**
 * Reads the members of an answer object.
 *
 * @param value The parsed JSON answer.
 * @returns A function that reads a member by name.
 * @throws {OperatorFault} INVALID_ANSWER if the value is not an object.
 */
function members(value: unknown): (key: string) => unknown {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new OperatorFault("INVALID_ANSWER");
  }

  const record = value as Record<string, unknown>;

  return (key) => (Object.hasOwn(record, key) ? record[key] : undefined);
}

/**
 * Checks that a member is a positive whole number.
 *
 * @param value The value.
 * @returns The number.
 * @throws {OperatorFault} INVALID_ANSWER if the value is not a positive safe integer.
 */
function positiveInteger(value: unknown): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    throw new OperatorFault("INVALID_ANSWER");
  }

  return value;
}

/**
 * Checks that a member is a string.
 *
 * @param value The value.
 * @returns The string.
 * @throws {OperatorFault} INVALID_ANSWER if the value is not a string.
 */
function text(value: unknown): string {
  if (typeof value !== "string") {
    throw new OperatorFault("INVALID_ANSWER");
  }

  return value;
}

/**
 * Runs a decoder of untrusted input, turning any error into an invalid answer.
 *
 * @param decode The decoder.
 * @returns What the decoder returned.
 * @throws {OperatorFault} INVALID_ANSWER if the decoder throws.
 */
function decoded<T>(decode: () => T): T {
  try {
    return decode();
  } catch (error) {
    throw error instanceof OperatorFault ? error : new OperatorFault("INVALID_ANSWER");
  }
}

/**
 * Calls an operator, or the presentation relay, and reads its JSON answer.
 *
 * @param fetch The HTTP client.
 * @param url The base address of the service.
 * @param path The path of the route.
 * @param body The JSON body of a POST, or undefined for a GET.
 * @param signal Aborts the call.
 * @param timeoutMs How long the call, answer included, may take. Defaults to {@link DEFAULT_OPERATOR_TIMEOUT_MS}.
 * @returns The parsed answer of a successful call.
 * @throws {OperatorFault} UNREACHABLE, TIMEOUT, INVALID_ANSWER or REFUSED with the service's error code, or with
 * the HTTP status when the refusal carries none.
 */
export async function callOperator(
  fetch: Fetch,
  url: string,
  path: string,
  body?: unknown,
  signal?: AbortSignal,
  timeoutMs: number = DEFAULT_OPERATOR_TIMEOUT_MS
): Promise<unknown> {
  let response: Response;
  let answer: unknown;
  const timeout = AbortSignal.timeout(timeoutMs);
  const limit = signal === undefined ? timeout : AbortSignal.any([signal, timeout]);
  const timedOut = (): boolean => timeout.aborted && signal?.aborted !== true;

  try {
    response = await fetch(url.replace(/\/+$/, "") + path, {
      ...(body === undefined
        ? { method: "GET" }
        : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
      signal: limit
    });
  } catch {
    throw new OperatorFault(timedOut() ? "TIMEOUT" : "UNREACHABLE");
  }

  try {
    answer = await response.json();
  } catch {
    if (timedOut()) {
      throw new OperatorFault("TIMEOUT");
    }

    throw response.ok ? new OperatorFault("INVALID_ANSWER") : new OperatorFault("REFUSED", String(response.status));
  }

  if (!response.ok) {
    const error = members(answer)("error");

    throw new OperatorFault("REFUSED", typeof error === "string" ? error : String(response.status));
  }

  return answer;
}

/**
 * Reads the answer of GET /v1/info. The credential type identifier must match the credential type.
 *
 * @param answer The parsed JSON answer.
 * @returns The operator index and deployment.
 * @throws {OperatorFault} INVALID_ANSWER if the answer is malformed.
 */
export function parseInfo(answer: unknown): OperatorInfo {
  const get = members(answer);
  const index = positiveInteger(get("index"));
  const deployment = decoded(() => parseDeployment(get("deployment")));
  const typeId = text(get("credentialTypeId"));

  if (typeId.toLowerCase() !== bytesToHex(credentialTypeId(deployment.credentialType))) {
    throw new OperatorFault("INVALID_ANSWER");
  }

  return { index, deployment };
}

/**
 * Reads a sealed answer of POST /v1/share or POST /v1/sign, {index, ephemeralKey, ciphertext}, and opens it.
 *
 * @param answer The parsed JSON answer.
 * @param index The index of the operator that was asked.
 * @param open Decrypts the sealed response with the holder's key, for the expected context.
 * @returns The parsed JSON of the plaintext.
 * @throws {OperatorFault} INDEX_MISMATCH if the answer names another operator, INVALID_ANSWER if it is malformed
 * or does not open.
 */
export function openSealedAnswer(
  answer: unknown,
  index: number,
  open: (sealed: SealedResponse) => Uint8Array
): unknown {
  const get = members(answer);

  if (positiveInteger(get("index")) !== index) {
    throw new OperatorFault("INDEX_MISMATCH");
  }

  const ephemeralKey = decoded(() => hexToBytes("Ephemeral key", text(get("ephemeralKey")), 32));
  const encoded = text(get("ciphertext"));
  const ciphertext = decoded(() => hexToBytes("Ciphertext", encoded, encoded.length / 2));

  return decoded(() => JSON.parse(new TextDecoder().decode(open({ ephemeralKey, ciphertext }))) as unknown);
}

/**
 * Reads the opened answer of POST /v1/share.
 *
 * @param answer The parsed JSON answer.
 * @returns The decoded partial. Its proof is not checked here.
 * @throws {OperatorFault} INVALID_ANSWER if the answer is malformed.
 */
export function parseShare(answer: unknown): PartialEvaluation {
  const get = members(answer);
  const proof = members(get("dleqProof"));

  return {
    index: positiveInteger(get("index")),
    point: decoded(() => hexToPoint("Partial", text(get("partial")))),
    proof: decoded(() => decodeDleqProof({ challenge: text(proof("challenge")), response: text(proof("response")) }))
  };
}

/**
 * Reads the opened answer of POST /v1/sign.
 *
 * @param answer The parsed JSON answer.
 * @returns The decoded signature, seed and expiry. The signature is not checked here.
 * @throws {OperatorFault} INVALID_ANSWER if the answer is malformed.
 */
export function parseSign(answer: unknown): SignAnswer {
  const get = members(answer);
  const signature = members(get("signature"));
  const expiry = get("expiry");
  const encoded: EncodedSignature = {
    announcement: text(signature("announcement")),
    response: text(signature("response"))
  };

  if (typeof expiry !== "number" || !Number.isSafeInteger(expiry) || expiry < 0) {
    throw new OperatorFault("INVALID_ANSWER");
  }

  return {
    index: positiveInteger(get("index")),
    signature: decoded(() => decodeSignature(encoded)),
    seed: decoded(() => hexToBytes("Seed", text(get("seed")), 32)),
    expiry: BigInt(expiry)
  };
}

/**
 * Encodes a partial for a sign request.
 *
 * @param partial The partial.
 * @returns The JSON value.
 */
export function encodePartial(partial: PartialEvaluation): EncodedPartial {
  return { index: partial.index, partial: pointToHex(partial.point), dleqProof: encodeDleqProof(partial.proof) };
}
