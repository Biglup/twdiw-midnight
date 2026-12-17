/**
 * \file phone.ts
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
import type { JubjubPoint } from "@midnight-ntwrk/compact-runtime";

/** A Taiwanese mobile number in the local form, 09 followed by eight digits. */
const LOCAL_FORM = /^09\d{8}$/;
/** A Taiwanese mobile number in the international form, 886 and 9 followed by eight digits, with or without a plus. */
const INTERNATIONAL_FORM = /^\+?886(9\d{8})$/;

/**
 * Brings a Taiwanese mobile number to its canonical form, the local ten digits 09XXXXXXXX. Spaces and hyphens
 * are ignored, and the international forms +8869XXXXXXXX and 8869XXXXXXXX are accepted. Every operator and
 * holder hashes the canonical form, so one number always gives one seed whatever form the credential uses.
 * The error never repeats the input, so a phone number cannot leak into logs.
 *
 * @param phoneNumber The phone number as written in the credential.
 * @returns The canonical form.
 * @throws {Error} If the input is not a Taiwanese mobile number in an accepted form.
 */
export function normalizePhoneNumber(phoneNumber: string): string {
  const compact = phoneNumber.replace(/[\s-]/g, "");

  if (LOCAL_FORM.test(compact)) {
    return compact;
  }

  const international = INTERNATIONAL_FORM.exec(compact);

  if (international?.[1] !== undefined) {
    return "0" + international[1];
  }

  throw new Error(
    "Phone number must be a Taiwanese mobile number in the form 09XXXXXXXX, +8869XXXXXXXX or 8869XXXXXXXX"
  );
}

/**
 * Encodes a phone number the way the contract hashes it: the UTF-8 text of its canonical form, padded with
 * zeros to 32 bytes.
 *
 * @param phoneNumber The phone number in any accepted form.
 * @returns The 32-byte encoding.
 * @throws {Error} If the phone number is not in an accepted form.
 */
export function encodePhoneNumber(phoneNumber: string): Uint8Array {
  const bytes = new Uint8Array(32);

  bytes.set(new TextEncoder().encode(normalizePhoneNumber(phoneNumber)));

  return bytes;
}

/**
 * Hashes a phone number to a point of the Jubjub prime-order subgroup with no known discrete logarithm (H1),
 * the input of the threshold PRF. It runs the contract's own hashPhoneNumber circuit.
 *
 * @param phoneNumber The phone number in any accepted form.
 * @returns The point.
 * @throws {Error} If the phone number is not in an accepted form.
 */
export function hashPhoneNumber(phoneNumber: string): JubjubPoint {
  return pureCircuits.hashPhoneNumber(encodePhoneNumber(phoneNumber));
}
