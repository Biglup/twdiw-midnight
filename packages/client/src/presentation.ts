/**
 * \file presentation.ts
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

import { normalizePhoneNumber } from "@biglup/twdiw-midnight-core";

import { ClientError } from "./errors.js";

/**
 * Decodes base64url text, with or without padding, into the UTF-8 text it holds.
 *
 * @param text The base64url text.
 * @returns The decoded text.
 */
function decodeBase64UrlText(text: string): string {
  const base64 = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), "="));

  return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

/**
 * Reads a member of the payload of a presentation JWT.
 *
 * @param presentation The presentation JWT.
 * @param name The member name.
 * @returns The member value, or undefined if the payload is not an object or lacks the member.
 * @throws {Error} If the payload is not base64url JSON.
 */
function payloadMember(presentation: string, name: string): unknown {
  const payload: unknown = JSON.parse(decodeBase64UrlText(presentation.split(".")[1] ?? ""));

  return typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>)[name] : undefined;
}

/**
 * Lists the credentials of a presentation JWT, each in SD-JWT compact form.
 *
 * @param presentation The presentation JWT.
 * @returns The credentials.
 */
function presentedCredentials(presentation: string): string[] {
  const vp = payloadMember(presentation, "vp");
  const credentials: unknown =
    typeof vp === "object" && vp !== null ? (vp as Record<string, unknown>)["verifiableCredential"] : null;

  return Array.isArray(credentials) ? credentials.filter((entry): entry is string => typeof entry === "string") : [];
}

/**
 * Reads the value of a disclosed claim from the disclosures of an SD-JWT.
 *
 * @param credential The SD-JWT in compact form.
 * @param claimName The name of the claim.
 * @returns The value, or undefined if no disclosure names the claim with a text value.
 */
function disclosedClaim(credential: string, claimName: string): string | undefined {
  for (const disclosure of credential.split("~").slice(1)) {
    if (disclosure.length === 0 || disclosure.includes(".")) {
      continue;
    }

    const entry: unknown = JSON.parse(decodeBase64UrlText(disclosure));

    if (Array.isArray(entry) && entry.length === 3 && entry[1] === claimName && typeof entry[2] === "string") {
      return entry[2];
    }
  }

  return undefined;
}

/**
 * Reads the phone number the holder's own presentation discloses, in its canonical form. The holder needs it
 * to check the operators' PRF proofs, which are made on the hash of the number. It stays on the device and
 * is never put in an error. The signatures are not checked here: the operators verify the presentation.
 *
 * @param presentation The presentation JWT the wallet made.
 * @param claimName The name of the claim that holds the phone number.
 * @returns The canonical phone number.
 * @throws {ClientError} PHONE_NUMBER_UNREADABLE if no credential discloses a valid phone number.
 */
export function presentedPhoneNumber(presentation: string, claimName: string): string {
  try {
    for (const credential of presentedCredentials(presentation)) {
      const value = disclosedClaim(credential, claimName);

      if (value !== undefined) {
        return normalizePhoneNumber(value);
      }
    }
  } catch {
    throw new ClientError("PHONE_NUMBER_UNREADABLE", "The presentation does not disclose a valid phone number");
  }

  throw new ClientError("PHONE_NUMBER_UNREADABLE", "The presentation does not disclose a phone number");
}

/**
 * Checks that the holder's own presentation carries the nonce the holder expects, the one of its commitment,
 * encryption key, deployment and request time. A relay that does not follow the protocol could put another
 * commitment or key in the request it signs, so that the operators' answers go to it; the check stops the
 * holder from sending such a presentation to any operator. The signatures are not checked here: the
 * operators verify the presentation.
 *
 * @param presentation The presentation JWT the wallet made.
 * @param nonce The nonce the holder computed.
 * @throws {ClientError} PRESENTATION_NOT_BOUND if the presentation carries another nonce or cannot be read.
 */
export function assertPresentationNonce(presentation: string, nonce: string): void {
  let presented: unknown;

  try {
    presented = payloadMember(presentation, "nonce");
  } catch {
    presented = undefined;
  }

  if (presented !== nonce) {
    throw new ClientError("PRESENTATION_NOT_BOUND", "The presentation is not bound to this holder");
  }
}
