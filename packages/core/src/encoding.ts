/**
 * \file encoding.ts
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

import type { JubjubSchnorrSignature } from "@biglup/twdiw-midnight-contract";
import type { JubjubPoint } from "@midnight-ntwrk/compact-runtime";

import type { DleqProof } from "./dleq.js";
import { decodePoint, encodePoint } from "./point.js";
import { decodeScalar, encodeScalar } from "./scalar.js";

/** Lowercase or uppercase hexadecimal digits, two per byte. */
const HEX = /^(?:[0-9a-fA-F]{2})*$/;

/** A DLEQ proof as JSON: the challenge and the response as hexadecimal scalars. */
export interface EncodedDleqProof {
  /** The Fiat-Shamir challenge. */
  readonly challenge: string;
  /** The response. */
  readonly response: string;
}

/** A Schnorr signature as JSON: the announcement as a hexadecimal point and the response as a hexadecimal scalar. */
export interface EncodedSignature {
  /** The announcement R. */
  readonly announcement: string;
  /** The response s. */
  readonly response: string;
}

/**
 * Encodes bytes as lowercase hexadecimal digits.
 *
 * @param bytes The bytes.
 * @returns The hexadecimal text.
 */
export function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Decodes hexadecimal digits of an expected length.
 *
 * @param name The name used in the error message.
 * @param text The hexadecimal text.
 * @param length The number of bytes expected.
 * @returns The bytes.
 * @throws {Error} If the text is not hexadecimal or has the wrong length.
 */
export function hexToBytes(name: string, text: string, length: number): Uint8Array {
  if (!HEX.test(text) || text.length !== 2 * length) {
    throw new Error(`${name} must be ${String(length)} bytes as hexadecimal digits`);
  }

  return Uint8Array.from({ length }, (_, index) => parseInt(text.slice(2 * index, 2 * index + 2), 16));
}

/**
 * Encodes a scalar as the hexadecimal digits of its 32-byte little-endian form.
 *
 * @param value The scalar.
 * @returns The hexadecimal text.
 */
export function scalarToHex(value: bigint): string {
  return bytesToHex(encodeScalar(value));
}

/**
 * Decodes a scalar from the hexadecimal digits of its 32-byte little-endian form.
 *
 * @param name The name used in the error message.
 * @param text The hexadecimal text.
 * @returns The scalar.
 * @throws {Error} If the text is not a canonical encoded scalar.
 */
export function hexToScalar(name: string, text: string): bigint {
  try {
    return decodeScalar(hexToBytes(name, text, 32));
  } catch {
    throw new Error(`${name} must be a Jubjub scalar as 32 bytes of hexadecimal digits`);
  }
}

/**
 * Encodes a point as the hexadecimal digits of its 64-byte form, x then y, each little-endian.
 *
 * @param point The point.
 * @returns The hexadecimal text.
 */
export function pointToHex(point: JubjubPoint): string {
  return bytesToHex(encodePoint(point));
}

/**
 * Decodes a point of the Jubjub prime-order subgroup from the hexadecimal digits of its 64-byte form.
 *
 * @param name The name used in the error message.
 * @param text The hexadecimal text.
 * @returns The point.
 * @throws {Error} If the text does not encode a point of the subgroup.
 */
export function hexToPoint(name: string, text: string): JubjubPoint {
  try {
    return decodePoint(hexToBytes(name, text, 64));
  } catch {
    throw new Error(`${name} must be a point of the Jubjub prime-order subgroup as 64 bytes of hexadecimal digits`);
  }
}

/**
 * Encodes a DLEQ proof for JSON.
 *
 * @param proof The proof.
 * @returns The encoded proof.
 */
export function encodeDleqProof(proof: DleqProof): EncodedDleqProof {
  return { challenge: scalarToHex(proof.challenge), response: scalarToHex(proof.response) };
}

/**
 * Decodes a DLEQ proof from JSON.
 *
 * @param proof The encoded proof.
 * @returns The proof.
 * @throws {Error} If a member is not a valid encoding.
 */
export function decodeDleqProof(proof: EncodedDleqProof): DleqProof {
  return {
    challenge: hexToScalar("Proof challenge", proof.challenge),
    response: hexToScalar("Proof response", proof.response)
  };
}

/**
 * Encodes a Schnorr signature for JSON.
 *
 * @param signature The signature.
 * @returns The encoded signature.
 */
export function encodeSignature(signature: JubjubSchnorrSignature): EncodedSignature {
  return { announcement: pointToHex(signature.announcement), response: scalarToHex(signature.response) };
}

/**
 * Decodes a Schnorr signature from JSON.
 *
 * @param signature The encoded signature.
 * @returns The signature.
 * @throws {Error} If a member is not a valid encoding.
 */
export function decodeSignature(signature: EncodedSignature): JubjubSchnorrSignature {
  return {
    announcement: hexToPoint("Signature announcement", signature.announcement),
    response: hexToScalar("Signature response", signature.response)
  };
}
