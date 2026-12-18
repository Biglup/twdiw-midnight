/**
 * \file controller.ts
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

import { classifyError } from "./errors.js";
import type { FlowAction } from "./flow.js";
import type { ConnectedWallet, DemoServices, PresentationRequest, VerificationSession } from "./services.js";

/** Runs the steps of the page against its services and reports each change as an action. */
export class DemoController {
  private readonly services: DemoServices;
  private readonly dispatch: (action: FlowAction) => void;
  private wallet: ConnectedWallet | undefined;
  private attestation: Attestation | undefined;
  private session: VerificationSession | undefined;
  private waiting: AbortController | undefined;
  private generation = 0;

  /**
   * Creates a controller.
   *
   * @param services What the page needs from the outside world.
   * @param dispatch Receives every change of the page state.
   */
  constructor(services: DemoServices, dispatch: (action: FlowAction) => void) {
    this.services = services;
    this.dispatch = dispatch;
  }

  /**
   * Shows an attestation kept from an earlier visit as a finished verification. A restore that finishes after
   * a verification started or the controller was cancelled changes nothing, so it never replaces a newer state.
   */
  async restore(): Promise<void> {
    const generation = this.generation;

    try {
      const attestation = await this.services.restoreAttestation();

      if (attestation !== undefined && this.generation === generation) {
        this.attestation = attestation;
        this.dispatch({ type: "verify-done", validUntil: Number(attestation.expiry) });
      }
    } catch {
      if (this.generation === generation) {
        this.attestation = undefined;
      }
    }
  }

  /**
   * Connects to the wallet.
   */
  async connect(): Promise<void> {
    this.dispatch({ type: "wallet-connecting" });

    try {
      this.wallet = await this.services.connectWallet();
      this.dispatch({ type: "wallet-connected", name: this.wallet.name });
    } catch (error) {
      this.dispatch({ type: "wallet-failed", failure: classifyError(error) });
    }
  }

  /**
   * Opens a session at the relay, waits for the wallet app to answer it, and asks the operators for an
   * attestation. Starting again replaces an earlier wait.
   */
  async verify(): Promise<void> {
    this.generation += 1;
    this.waiting?.abort();

    const waiting = new AbortController();

    this.waiting = waiting;
    this.session = undefined;
    this.dispatch({ type: "verify-starting" });

    try {
      const session = await this.services.beginVerification(waiting.signal);

      this.session = session;
      this.dispatch({ type: "verify-waiting", link: session.link, expiresAt: session.expiresAt });
      await this.finish(session, await session.waitForPresentation());
    } catch (error) {
      if (this.waiting === waiting) {
        this.dispatch(
          this.isCancellation(error)
            ? { type: "verify-cancelled" }
            : { type: "verify-failed", failure: classifyError(error) }
        );
      }
    }
  }

  /**
   * Answers the current session with a presentation the page was given, instead of waiting for the wallet app.
   *
   * @param presentation The presentation JWT.
   */
  async usePresentation(presentation: string): Promise<void> {
    const session = this.session;

    if (session === undefined) {
      return;
    }

    this.waiting?.abort();

    const waiting = new AbortController();

    this.waiting = waiting;

    try {
      await this.finish(session, presentation);
    } catch (error) {
      if (this.waiting === waiting) {
        this.dispatch({ type: "verify-failed", failure: classifyError(error) });
      }
    }
  }

  /**
   * Reads what a presentation has to carry to answer the current session.
   *
   * @returns The nonce and audience, or undefined if no session is open.
   */
  async describeRequest(): Promise<PresentationRequest | undefined> {
    return this.session?.describeRequest();
  }

  /**
   * Proves the attestation to the pre-sale contract. A refusal because the nullifier was used shows as an
   * outcome of its own. If the attestation has expired, verification starts over.
   */
  async join(): Promise<void> {
    const { attestation, wallet } = this;

    if (attestation === undefined || wallet === undefined) {
      return;
    }

    this.dispatch({ type: "join-proving" });

    try {
      const result = await wallet.join(attestation);

      this.dispatch({ type: "join-done", transactionId: result.transactionId });
    } catch (error) {
      const failure = classifyError(error);

      this.dispatch(failure === "ALREADY_REGISTERED" ? { type: "join-already" } : { type: "join-failed", failure });

      if (failure === "ATTESTATION_EXPIRED") {
        this.attestation = undefined;
        this.dispatch({ type: "verify-expired" });
      }
    }
  }

  /**
   * Stops waiting for the wallet app and drops a restore that has not finished yet.
   */
  cancel(): void {
    this.generation += 1;
    this.waiting?.abort();
  }

  /**
   * Turns a presentation into an attestation and reports it.
   *
   * @param session The session the presentation answers.
   * @param presentation The presentation JWT.
   */
  private async finish(session: VerificationSession, presentation: string): Promise<void> {
    this.dispatch({ type: "verify-attesting" });
    this.attestation = await session.attest(presentation);
    this.dispatch({ type: "verify-done", validUntil: Number(this.attestation.expiry) });
  }

  /**
   * Tells whether an error only means the wait was stopped on purpose.
   *
   * @param error The thrown value.
   * @returns True if the holder or the page stopped the wait.
   */
  private isCancellation(error: unknown): boolean {
    return error instanceof ClientError && error.code === "PRESENTATION_ABORTED";
  }
}
