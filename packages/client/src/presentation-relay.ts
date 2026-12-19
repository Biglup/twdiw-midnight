/**
 * \file presentation-relay.ts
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

import { bytesToHex } from "@biglup/twdiw-midnight-core";

import { ClientError, OperatorFault } from "./errors.js";
import type { Holder } from "./holder.js";
import { callOperator, type Fetch } from "./wire.js";

/** How long, in milliseconds, the client waits between two polls of the relay by default. */
export const DEFAULT_POLL_INTERVAL_MS = 1000;

/** How long, in milliseconds, the client waits for the wallet by default: five minutes. */
export const DEFAULT_PRESENTATION_TIMEOUT_MS = 300_000;

/** Options of {@link startPresentation}. */
export interface StartPresentationOptions {
  /** The holder the presentation is bound to, by its commitment and encryption key. */
  readonly holder: Pick<Holder, "holderCommitment" | "encryptionKey">;
  /** The request time in seconds since the Unix epoch. Defaults to the system clock. */
  readonly timestamp?: number;
  /** The HTTP client. Defaults to the global fetch. */
  readonly fetch?: Fetch;
  /** Stops opening the session or waiting for the wallet. */
  readonly signal?: AbortSignal;
  /** Milliseconds between two polls. Defaults to {@link DEFAULT_POLL_INTERVAL_MS}. */
  readonly pollIntervalMs?: number;
  /** Milliseconds to wait for the wallet. Defaults to {@link DEFAULT_PRESENTATION_TIMEOUT_MS}. */
  readonly timeoutMs?: number;
}

/** A presentation session opened at the relay. */
export interface PresentationSession {
  /** The link the wallet opens: show it as a QR code, or open it as a deep link on the same device. */
  readonly link: string;
  /** The address of the request object the link points to. */
  readonly requestUri: string;
  /** The request time the nonce was computed with. Send the same time to the operators. */
  readonly timestamp: number;
  /**
   * Time, in seconds since the Unix epoch, at which the relay forgets the session unless the wallet opens the link
   * before. Once the wallet fetched the request object, the session lives for the relay's full session lifetime.
   */
  readonly expiresAt: number;
  /**
   * Polls the relay until the wallet posted its presentation, and returns it. The relay hands it over once.
   *
   * @returns The presentation JWT.
   * @throws {ClientError} PRESENTATION_TIMEOUT, PRESENTATION_EXPIRED, PRESENTATION_ABORTED or RELAY_FAILED.
   */
  readonly waitForPresentation: () => Promise<string>;
}

/** What the relay answers when a session is opened. */
interface OpenedSession {
  /** The identifier to poll with. */
  readonly sessionId: string;
  /** The wallet link. */
  readonly link: string;
  /** The address of the request object. */
  readonly requestUri: string;
  /** The expiry of the session. */
  readonly expiresAt: number;
}

/**
 * Reads a member of an answer object.
 *
 * @param answer The parsed JSON answer.
 * @param key The member name.
 * @returns The member value, or undefined if the answer is not an object or lacks the member.
 */
function member(answer: unknown, key: string): unknown {
  if (typeof answer !== "object" || answer === null || Array.isArray(answer)) {
    return undefined;
  }

  const record = answer as Record<string, unknown>;

  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/**
 * Reads the answer of POST /v1/sessions.
 *
 * @param answer The parsed JSON answer.
 * @returns The session.
 * @throws {OperatorFault} INVALID_ANSWER if the answer is malformed.
 */
function parseOpenedSession(answer: unknown): OpenedSession {
  const [sessionId, link, requestUri, expiresAt] = ["sessionId", "link", "requestUri", "expiresAt"].map((key) =>
    member(answer, key)
  );

  if (
    typeof sessionId !== "string" ||
    sessionId.length === 0 ||
    typeof link !== "string" ||
    typeof requestUri !== "string" ||
    typeof expiresAt !== "number" ||
    !Number.isSafeInteger(expiresAt)
  ) {
    throw new OperatorFault("INVALID_ANSWER");
  }

  return { sessionId, link, requestUri, expiresAt };
}

/**
 * Reads the answer of GET /v1/sessions/:id.
 *
 * @param answer The parsed JSON answer.
 * @returns The presentation, or undefined while the wallet has not answered.
 * @throws {OperatorFault} INVALID_ANSWER if the answer is malformed.
 */
function parsePoll(answer: unknown): string | undefined {
  const status = member(answer, "status");
  const presentation = member(answer, "presentation");

  if (status === "pending") {
    return undefined;
  }

  if (status !== "received" || typeof presentation !== "string" || presentation.length === 0) {
    throw new OperatorFault("INVALID_ANSWER");
  }

  return presentation;
}

/**
 * Makes the error of an aborted wait.
 *
 * @returns The error.
 */
function aborted(): ClientError {
  return new ClientError("PRESENTATION_ABORTED", "Waiting for the wallet was aborted");
}

/**
 * Runs a call to the relay, turning its failures into client errors.
 *
 * @param signal The abort signal of the caller.
 * @param call The call.
 * @returns What the call returned.
 * @throws {ClientError} PRESENTATION_ABORTED, PRESENTATION_EXPIRED or RELAY_FAILED.
 */
async function relayCall<T>(signal: AbortSignal | undefined, call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    if (signal?.aborted === true) {
      throw aborted();
    }

    const fault = error instanceof OperatorFault ? error : new OperatorFault("INVALID_ANSWER");

    if (fault.reason === "REFUSED" && fault.error === "SESSION_NOT_FOUND") {
      throw new ClientError("PRESENTATION_EXPIRED", "The relay no longer holds the session");
    }

    throw new ClientError("RELAY_FAILED", `The relay could not be used (${fault.message})`);
  }
}

/**
 * Waits for a time, or until the signal aborts.
 *
 * @param milliseconds The time to wait.
 * @param signal The abort signal.
 * @returns A promise that resolves when the time is over.
 */
function sleep(milliseconds: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted === true) {
      reject(aborted());

      return;
    }

    const onAbort = (): void => {
      clearTimeout(timer);
      reject(aborted());
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, milliseconds);

    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Opens a presentation session at a relay for the holder. The relay answers with a link to an OID4VP request
 * whose nonce binds the presentation to the holder commitment, the holder's encryption key and the request
 * time; the app shows it as a QR code or opens it as a deep link, and then waits for the presentation with
 * {@link PresentationSession.waitForPresentation}, which polls the relay until the wallet answered, the time
 * runs out or the signal aborts. The presentation goes to the operators with the same holder and request
 * time. The function works in browsers and in Node.js alike.
 *
 * @param relayUrl The base address of the relay.
 * @param options The holder, the request time, the HTTP client, the abort signal and the polling times.
 * @returns The session.
 * @throws {ClientError} RELAY_FAILED if the relay refuses or cannot be reached, PRESENTATION_ABORTED if the
 * signal aborts.
 */
export async function startPresentation(
  relayUrl: string,
  options: StartPresentationOptions
): Promise<PresentationSession> {
  const fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const { signal } = options;
  const timestamp = options.timestamp ?? Math.floor(Date.now() / 1000);
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_PRESENTATION_TIMEOUT_MS;

  if (signal?.aborted === true) {
    throw aborted();
  }

  const session = await relayCall(signal, async () =>
    parseOpenedSession(
      await callOperator(
        fetch,
        relayUrl,
        "/v1/sessions",
        {
          holderCommitment: bytesToHex(options.holder.holderCommitment),
          encryptionKey: bytesToHex(options.holder.encryptionKey),
          timestamp
        },
        signal
      )
    )
  );
  const path = "/v1/sessions/" + encodeURIComponent(session.sessionId);

  return {
    link: session.link,
    requestUri: session.requestUri,
    timestamp,
    expiresAt: session.expiresAt,
    waitForPresentation: async () => {
      const deadline = Date.now() + timeoutMs;

      for (;;) {
        if (signal?.aborted === true) {
          throw aborted();
        }

        const presentation = await relayCall(signal, async () =>
          parsePoll(await callOperator(fetch, relayUrl, path, undefined, signal))
        );

        if (presentation !== undefined) {
          return presentation;
        }

        const wait = Math.min(pollIntervalMs, deadline - Date.now());

        if (wait <= 0) {
          throw new ClientError("PRESENTATION_TIMEOUT", "The wallet did not answer in time");
        }

        await sleep(wait, signal);
      }
    }
  };
}
