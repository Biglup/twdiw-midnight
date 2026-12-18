/**
 * \file status-list.ts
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

import { gzipSync } from "node:zlib";

import {
  currentTime,
  statusListUrl,
  DEFAULT_CREDENTIAL_TYPE,
  TEST_ISSUER_KEY,
  TEST_ISSUER_KEY_ID,
  TEST_ISSUER_BASE,
  TEST_STATUS_KEY,
  TEST_STATUS_KEY_ID
} from "./credential.js";
import { signJwt } from "./keys.js";

/** The number of bytes of the bit string of a status list. */
export const STATUS_LIST_BYTES = 16 * 1024;

/**
 * Options of {@link createStatusList}. Every time is in seconds since the Unix epoch.
 */
export interface StatusListOptions {
  /** The indexes of the revoked credentials. Defaults to none. */
  readonly revokedIndexes?: readonly number[];
  /** The credential type the list belongs to. Defaults to {@link DEFAULT_CREDENTIAL_TYPE}. */
  readonly credentialType?: string;
  /** The list group. Defaults to `r0`. */
  readonly group?: string;
  /** The current time, used to derive the other times. Defaults to the system clock. */
  readonly now?: number;
  /** The time before which the list is not valid. Defaults to `now - 3600`. */
  readonly notBefore?: number;
  /** The expiry time. Defaults to one day after `notBefore`. */
  readonly expiresAt?: number;
}

/**
 * Creates a revocation status list signed by the test-only status list key. The bit of an index
 * is set when that credential is revoked, counting from the most significant bit of the first byte.
 *
 * @param options The revoked indexes and the list address.
 * @returns The status list JWT.
 * @throws RangeError If a revoked index is negative, not an integer or beyond the last bit of the list.
 */
export function createStatusList(options: StatusListOptions = {}): string {
  const bits = Buffer.alloc(STATUS_LIST_BYTES);

  for (const index of options.revokedIndexes ?? []) {
    if (!Number.isInteger(index) || index < 0 || index >= STATUS_LIST_BYTES * 8) {
      throw new RangeError(`Status list index ${String(index)} is outside 0 to ${String(STATUS_LIST_BYTES * 8 - 1)}.`);
    }

    bits[Math.floor(index / 8)] = (bits[Math.floor(index / 8)] ?? 0) | (0x80 >> (index % 8));
  }

  const url = statusListUrl(options.credentialType ?? DEFAULT_CREDENTIAL_TYPE, options.group ?? "r0");
  const notBefore = options.notBefore ?? (options.now ?? currentTime()) - 60 * 60;
  const header = { jku: TEST_ISSUER_BASE + "api/keys", kid: TEST_STATUS_KEY_ID, typ: "JWT", alg: "ES256" };
  const payload = {
    iss: TEST_ISSUER_KEY.did,
    jti: url,
    sub: url + "#list",
    nbf: notBefore,
    exp: options.expiresAt ?? notBefore + 24 * 60 * 60,
    nonce: "E5F6G7H8",
    vc: {
      "@context": ["https://www.w3.org/2018/credentials/v1", "https://w3id.org/vc/status-list/2021/v1"],
      type: ["VerifiableCredential", "StatusList2021Credential"],
      credentialSubject: {
        type: "StatusList2021",
        statusPurpose: "revocation",
        encodedList: gzipSync(bits).toString("base64")
      }
    }
  };

  return signJwt(TEST_STATUS_KEY, header, payload);
}

/**
 * Returns the JSON text of the key set the test issuer publishes at `api/keys`, which a verifier
 * uses to check the test status lists. Like the issuer service, it holds the issuer key and the
 * status list key.
 *
 * @returns A JSON Web Key Set with the issuer key and the status list key.
 */
export function statusListKeySet(): string {
  return JSON.stringify({
    keys: [
      { kid: TEST_ISSUER_KEY_ID, ...TEST_ISSUER_KEY.publicJwk },
      { kid: TEST_STATUS_KEY_ID, ...TEST_STATUS_KEY.publicJwk }
    ]
  });
}
