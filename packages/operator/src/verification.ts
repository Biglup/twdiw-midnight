/**
 * \file verification.ts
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

import { type Deployment, normalizePhoneNumber, presentationNonce } from "@biglup/twdiw-midnight-core";
import { type Credential, type PresentationResult, verifyPresentation } from "@biglup/twdiw-verify";

import type { OperatorConfig } from "./config.js";
import { isWasmTrap, OperatorError } from "./errors.js";
import { checkCredentialStatus, type StatusFetcher } from "./status.js";

/** The longest presentation, in bytes of UTF-8, the operator verifies. */
export const MAX_PRESENTATION_BYTES = 64 * 1024;

/** What a request asks the operator to verify. */
export interface PresentationRequest {
  /** The presentation JWT the wallet made. */
  readonly presentation: string;
  /** The 32-byte holder commitment the presentation nonce is bound to. */
  readonly holderCommitment: Uint8Array;
  /** The holder's 32-byte X25519 public key, bound into the nonce, that the answer is encrypted to. */
  readonly encryptionKey: Uint8Array;
  /** The time of the request in seconds since the Unix epoch, also bound into the nonce. */
  readonly timestamp: number;
}

/**
 * Tells whether a credential comes from one of the deployment's accepted issuers.
 *
 * @param credential The verified credential.
 * @param deployment The deployment.
 * @returns True if the issuer of the credential is accepted.
 */
export function isAcceptedIssuer(credential: Credential, deployment: Deployment): boolean {
  return deployment.acceptedIssuers.includes(credential.issuer);
}

/**
 * Runs twdiw-verify on a presentation, turning a misuse error into a refusal.
 *
 * @param presentation The presentation JWT.
 * @param config The operator configuration.
 * @param nonce The expected nonce.
 * @param now The current time in seconds since the Unix epoch.
 * @returns The verification result.
 * @throws {OperatorError} INVALID_REQUEST if the library refuses the input as malformed.
 * @throws {Error} A WebAssembly trap, unchanged, so the service treats it as fatal.
 */
function runVerifier(presentation: string, config: OperatorConfig, nonce: string, now: number): PresentationResult {
  try {
    return verifyPresentation(presentation, {
      audience: config.deployment.audience,
      nonce,
      now,
      clockSkew: config.clockSkewSeconds,
      maxInputLength: MAX_PRESENTATION_BYTES
    });
  } catch (error) {
    if (isWasmTrap(error)) {
      throw error;
    }

    throw new OperatorError("INVALID_REQUEST", "presentation");
  }
}

/**
 * Verifies a phone number card presentation for a holder commitment and returns the canonical phone number.
 * The request time must be within the clock skew of the operator's clock, the presentation must verify with
 * the deployment audience and the nonce of (holder commitment, encryption key, deployment id, request time), so
 * a caller that sends another encryption key than the one the wallet signed is refused, it must carry
 * exactly one credential, from an accepted issuer, of the accepted type, disclosing a phone number, and every
 * status entry of that credential must be clear. The phone number is never put in an error.
 *
 * @param request The presentation, the holder commitment, the encryption key and the request time.
 * @param config The operator configuration.
 * @param fetcher The status list downloader.
 * @param now The current time in seconds since the Unix epoch.
 * @returns The phone number in its canonical form.
 * @throws {OperatorError} If any check fails.
 */
export async function verifyPhoneNumberCard(
  request: PresentationRequest,
  config: OperatorConfig,
  fetcher: StatusFetcher,
  now: number
): Promise<string> {
  const { deployment } = config;

  if (Math.abs(now - request.timestamp) > config.clockSkewSeconds) {
    throw new OperatorError("STALE_TIMESTAMP");
  }

  const nonce = presentationNonce(
    request.holderCommitment,
    request.encryptionKey,
    deployment.deploymentId,
    BigInt(request.timestamp)
  );
  const result = runVerifier(request.presentation, config, nonce, now);
  const credentials = result.presentation()?.credentials;

  if (!result.valid || credentials === undefined) {
    throw new OperatorError("INVALID_PRESENTATION", result.errorName);
  }

  const [credential] = credentials;

  if (credential === undefined || credentials.length !== 1) {
    throw new OperatorError("CREDENTIAL_COUNT");
  }

  if (!isAcceptedIssuer(credential, deployment)) {
    throw new OperatorError("ISSUER_NOT_ACCEPTED");
  }

  if (!credential.types.includes(deployment.credentialType)) {
    throw new OperatorError("CREDENTIAL_TYPE_MISMATCH");
  }

  const claim = credential.claims.find((candidate) => candidate.name === deployment.phoneClaim);

  if (typeof claim?.value !== "string") {
    throw new OperatorError("PHONE_NUMBER_MISSING");
  }

  let phoneNumber: string;

  try {
    phoneNumber = normalizePhoneNumber(claim.value);
  } catch {
    throw new OperatorError("PHONE_NUMBER_INVALID");
  }

  await checkCredentialStatus(credential, fetcher, deployment.statusListKeys, now, config.clockSkewSeconds);

  return phoneNumber;
}
