/**
 * \file credential.ts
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

import { createHash, randomBytes, randomUUID } from "node:crypto";

import { toBase64Url } from "./encoding.js";
import { createTestKey, signJwt, type TestKey } from "./keys.js";

/** The address under which the test issuer publishes its keys and status lists, a reserved example host. */
export const TEST_ISSUER_BASE = "https://issuer.example/";

/** The default name of the claim that holds the phone number. */
export const DEFAULT_PHONE_CLAIM = "mobile_number";

/** The default credential type of the synthetic phone number card. */
export const DEFAULT_CREDENTIAL_TYPE = "MobilePhoneNumberCard";

/** The default synthetic phone number, a fictitious value in the format of a Taiwanese mobile number. */
export const DEFAULT_PHONE_NUMBER = "0900000000";

/** The test-only key of the synthetic issuer. */
export const TEST_ISSUER_KEY = createTestKey("issuer");

/** The test-only key of the synthetic holder device. */
export const TEST_HOLDER_KEY = createTestKey("holder");

/** The test-only key that signs the synthetic status lists. */
export const TEST_STATUS_KEY = createTestKey("status list");

/** The identifier of the issuer key inside a key set. */
export const TEST_ISSUER_KEY_ID = "key-1";

/** The identifier of the status list key inside a key set. */
export const TEST_STATUS_KEY_ID = "key-2";

/**
 * Returns the address of a status list of a credential type.
 *
 * @param credentialType The credential type the list belongs to.
 * @param group The list group, such as `r0` for revocation.
 * @returns The status list address.
 */
export function statusListUrl(credentialType: string, group = "r0"): string {
  return TEST_ISSUER_BASE + "api/status-list/" + credentialType + "/" + group;
}

/**
 * Options of {@link issueCredential}. Every time is in seconds since the Unix epoch.
 */
export interface CredentialOptions {
  /** The key that signs the credential. Defaults to {@link TEST_ISSUER_KEY}. */
  readonly issuerKey?: TestKey;
  /** The key the credential is bound to. Defaults to {@link TEST_HOLDER_KEY}. */
  readonly holderKey?: TestKey;
  /** The name of the phone number claim. Defaults to {@link DEFAULT_PHONE_CLAIM}. */
  readonly claimName?: string;
  /** The phone number. Defaults to {@link DEFAULT_PHONE_NUMBER}. */
  readonly phoneNumber?: string;
  /** The credential type. Defaults to {@link DEFAULT_CREDENTIAL_TYPE}. */
  readonly credentialType?: string;
  /** The current time, used to derive the other times. Defaults to the system clock. */
  readonly now?: number;
  /** The time before which the credential is not valid. Defaults to `now - 60`. */
  readonly notBefore?: number;
  /** The expiry time. Defaults to one year after `notBefore`. */
  readonly expiresAt?: number;
  /** The position of the credential in its status list. Defaults to 7. */
  readonly statusIndex?: number;
  /** The status list group. Defaults to `r0`. */
  readonly statusGroup?: string;
  /** Whether to leave the phone number disclosure out, as a holder who withholds the claim. Defaults to false. */
  readonly withholdPhoneNumber?: boolean;
}

/**
 * Returns the current time in seconds.
 *
 * @returns Seconds since the Unix epoch.
 */
export function currentTime(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Builds a disclosure of one claim, the base64url of the JSON array of salt, name and value.
 *
 * @param name The claim name.
 * @param value The claim value.
 * @returns The disclosure text.
 */
export function createDisclosure(name: string, value: string): string {
  return toBase64Url(JSON.stringify([toBase64Url(randomBytes(16)), name, value]));
}

/**
 * Issues a synthetic mobile phone number card as an SD-JWT with the phone number as the only
 * selectively disclosable claim, in the layout the wallet issuer uses. The result ends with the
 * disclosure and a final tilde, as a wallet presents it, or with the final tilde alone when the
 * phone number is withheld.
 *
 * @param options What to issue. Everything has a default.
 * @returns The credential in SD-JWT compact form.
 */
export function issueCredential(options: CredentialOptions = {}): string {
  const issuerKey = options.issuerKey ?? TEST_ISSUER_KEY;
  const holderKey = options.holderKey ?? TEST_HOLDER_KEY;
  const credentialType = options.credentialType ?? DEFAULT_CREDENTIAL_TYPE;
  const notBefore = options.notBefore ?? (options.now ?? currentTime()) - 60;
  const expiresAt = options.expiresAt ?? notBefore + 365 * 24 * 60 * 60;
  const group = options.statusGroup ?? "r0";
  const statusIndex = String(options.statusIndex ?? 7);
  const url = statusListUrl(credentialType, group);
  const disclosure = createDisclosure(
    options.claimName ?? DEFAULT_PHONE_CLAIM,
    options.phoneNumber ?? DEFAULT_PHONE_NUMBER
  );
  const digest = toBase64Url(createHash("sha256").update(disclosure, "ascii").digest());
  const header = { jku: TEST_ISSUER_BASE + "api/keys", kid: TEST_ISSUER_KEY_ID, typ: "vc+sd-jwt", alg: "ES256" };
  const payload = {
    sub: holderKey.did,
    nbf: notBefore,
    iss: issuerKey.did,
    cnf: { jwk: holderKey.publicJwk },
    exp: expiresAt,
    vc: {
      "@context": ["https://www.w3.org/2018/credentials/v1"],
      type: ["VerifiableCredential", credentialType],
      credentialStatus: [
        {
          type: "StatusList2021Entry",
          id: url + "#" + statusIndex,
          statusListIndex: statusIndex,
          statusListCredential: url,
          statusPurpose: "revocation"
        }
      ],
      credentialSchema: { id: TEST_ISSUER_BASE + "api/schema/" + credentialType, type: "JsonSchema" },
      credentialSubject: { _sd: [digest], _sd_alg: "sha-256" }
    },
    nonce: toBase64Url(randomBytes(6)),
    jti: TEST_ISSUER_BASE + "api/credential/" + randomUUID()
  };

  return signJwt(issuerKey, header, payload) + "~" + (options.withholdPhoneNumber ? "" : disclosure + "~");
}
