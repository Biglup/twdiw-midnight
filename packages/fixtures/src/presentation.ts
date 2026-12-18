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

import { randomUUID } from "node:crypto";

import { currentTime, TEST_HOLDER_KEY } from "./credential.js";
import { signJwt, type TestKey } from "./keys.js";

/**
 * Options of {@link createPresentation}. Every time is in seconds since the Unix epoch.
 */
export interface PresentationOptions {
  /** The credentials to present, each in SD-JWT compact form. */
  readonly credentials: readonly string[];
  /** The audience of the request, the verifier address. */
  readonly audience: string;
  /** The nonce of the request. */
  readonly nonce: string;
  /** The key that signs the presentation. Defaults to {@link TEST_HOLDER_KEY}. */
  readonly holderKey?: TestKey;
  /** The current time, used to derive the other times. Defaults to the system clock. */
  readonly now?: number;
  /** The time before which the presentation is not valid. Defaults to `now - 60`. */
  readonly notBefore?: number;
  /** The expiry time. Defaults to 30 days after `notBefore`. */
  readonly expiresAt?: number;
}

/**
 * Wraps credentials in a presentation JWT signed by the holder device key, the way the wallet
 * answers a verifier request. The audience and the nonce are those of the request, and they are
 * the only link between the presentation and that request.
 *
 * @param options The credentials and the request values.
 * @returns The presentation JWT.
 */
export function createPresentation(options: PresentationOptions): string {
  const holderKey = options.holderKey ?? TEST_HOLDER_KEY;
  const notBefore = options.notBefore ?? (options.now ?? currentTime()) - 60;
  const expiresAt = options.expiresAt ?? notBefore + 30 * 24 * 60 * 60;
  const header = { typ: "JWT", alg: "ES256", jwk: holderKey.publicJwk };
  const payload = {
    sub: holderKey.did,
    aud: options.audience,
    iss: holderKey.did,
    nbf: notBefore,
    vp: {
      context: ["https://www.w3.org/2018/credentials/v1"],
      type: ["VerifiablePresentation"],
      verifiableCredential: options.credentials
    },
    exp: expiresAt,
    nonce: options.nonce,
    jti: "https://wallet.example/vp/api/presentation/" + randomUUID()
  };

  return signJwt(holderKey, header, payload);
}
