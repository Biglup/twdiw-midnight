/**
 * \file services.ts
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

import type { Attestation } from "@biglup/twdiw-midnight-client";

/** The request a wallet app answers, as a test presentation has to match it. */
export interface PresentationRequest {
  /** The nonce the presentation must carry. */
  readonly nonce: string;
  /** The audience the presentation must be made for. */
  readonly audience: string;
}

/** A verification in progress: the request shown to the wallet app and what follows its answer. */
export interface VerificationSession {
  /** The link the wallet app opens, shown as a QR code. */
  readonly link: string;
  /** Time, in seconds since the Unix epoch, at which the relay forgets the session. */
  readonly expiresAt: number;
  /**
   * Waits for the wallet app to answer the request.
   *
   * @returns The presentation JWT.
   */
  readonly waitForPresentation: () => Promise<string>;
  /**
   * Reads what a presentation has to carry to be accepted for this session.
   *
   * @returns The nonce and audience.
   */
  readonly describeRequest: () => Promise<PresentationRequest>;
  /**
   * Asks the operators for an attestation for the presentation and keeps it on the device.
   *
   * @param presentation The presentation JWT.
   * @returns The attestation.
   */
  readonly attest: (presentation: string) => Promise<Attestation>;
}

/** The result of joining the pre-sale. */
export interface JoinResult {
  /** The identifier of the transaction that recorded the nullifier. */
  readonly transactionId: string;
}

/** A wallet connected to the page. */
export interface ConnectedWallet {
  /** The name the wallet reports, shown to the holder. */
  readonly name: string;
  /**
   * Proves the attestation to the pre-sale contract in its app context.
   *
   * @param attestation The attestation.
   * @returns The transaction that recorded the nullifier.
   * @throws {Error} With the contract's message if the nullifier was already used.
   */
  readonly join: (attestation: Attestation) => Promise<JoinResult>;
}

/** What the page needs from the outside world. Tests give their own. */
export interface DemoServices {
  /**
   * Connects to the wallet the holder chooses.
   *
   * @returns The connected wallet.
   */
  readonly connectWallet: () => Promise<ConnectedWallet>;
  /**
   * Opens a verification session at the relay.
   *
   * @param signal Stops opening the session or waiting for the wallet.
   * @returns The session.
   */
  readonly beginVerification: (signal: AbortSignal) => Promise<VerificationSession>;
  /**
   * Reads the attestation kept on the device, if one is kept and still valid for a proof.
   *
   * @returns The attestation, or undefined.
   */
  readonly restoreAttestation: () => Promise<Attestation | undefined>;
  /** The current time in seconds since the Unix epoch. */
  readonly now: () => number;
}
