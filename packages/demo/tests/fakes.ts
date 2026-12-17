/**
 * \file fakes.ts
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

import { type Attestation, ClientError } from "@biglup/twdiw-midnight-client";

import type { ConnectedWallet, DemoServices, VerificationSession } from "../src/services.js";

/** The time of every test, in seconds since the Unix epoch. */
export const NOW = 1_800_000_000;

/** The expiry of the fake attestation: 30 days after {@link NOW}. */
export const EXPIRY = NOW + 30 * 86_400;

/**
 * Makes an attestation that only has what the page reads from it.
 *
 * @returns The attestation.
 */
export function fakeAttestation(): Attestation {
  return {
    deploymentId: new Uint8Array(32),
    holderSecret: new Uint8Array(32),
    seed: new Uint8Array(32),
    expiry: BigInt(EXPIRY),
    signatures: []
  };
}

/** A verification session whose answers a test controls. */
export interface FakeSession extends VerificationSession {
  /** Gives the presentation the wallet app would post. */
  readonly answer: (presentation: string) => void;
  /** Makes the wait fail as when the holder aborts it. */
  readonly abort: () => void;
  /** The presentations the page asked to turn into attestations. */
  readonly attested: string[];
}

/**
 * Makes a verification session that waits until a test answers or aborts it.
 *
 * @returns The session.
 */
export function fakeSession(): FakeSession {
  let answer: (presentation: string) => void = () => undefined;
  let abort: () => void = () => undefined;
  const attested: string[] = [];
  const waiting = new Promise<string>((resolve, reject) => {
    answer = resolve;
    abort = () => {
      reject(new ClientError("PRESENTATION_ABORTED", "aborted"));
    };
  });

  return {
    link: "modadigitalwallet://authorize?client_id=x",
    expiresAt: NOW + 300,
    waitForPresentation: () => waiting,
    describeRequest: () => Promise.resolve({ nonce: "nonce", audience: "audience" }),
    attest: (presentation) => {
      attested.push(presentation);

      return Promise.resolve(fakeAttestation());
    },
    answer,
    abort,
    attested
  };
}

/**
 * Makes services that succeed, with parts a test can replace.
 *
 * @param overrides The parts to replace.
 * @returns The services.
 */
export function fakeServices(overrides: Partial<DemoServices> = {}): DemoServices {
  const wallet: ConnectedWallet = { name: "Lace", join: () => Promise.resolve({ transactionId: "tx-1" }) };

  return {
    connectWallet: () => Promise.resolve(wallet),
    beginVerification: () => Promise.resolve(fakeSession()),
    restoreAttestation: () => Promise.resolve(undefined),
    now: () => NOW,
    ...overrides
  };
}
