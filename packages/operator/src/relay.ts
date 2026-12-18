/**
 * \file relay.ts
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

import { presentationNonce } from "@biglup/twdiw-midnight-core";
import { type Credential, init, verifyPresentation } from "@biglup/twdiw-verify";
import { randomBytes, sign } from "node:crypto";

import { isWasmTrap, OperatorError } from "./errors.js";
import type { RelayConfig } from "./relay-config.js";
import type { SessionRequest } from "./requests.js";
import { isAcceptedIssuer, MAX_PRESENTATION_BYTES } from "./verification.js";

/** The most sessions the relay holds at once. Further sessions are refused until some end. */
export const MAX_RELAY_SESSIONS = 16_384;

/** The media type of a request object. */
export const REQUEST_OBJECT_MEDIA_TYPE = "application/oauth-authz-req+jwt";

/** The address the wallet app opens to start a presentation. */
export const WALLET_AUTHORIZE_URL = "modadigitalwallet://authorize";

/** The path, under the public address, at which the wallet fetches a request object: the state follows it. */
export const REQUESTS_PATH = "/v1/requests/";

/** The path, under the public address, to which the wallet posts its answer. */
export const RESPONSES_PATH = "/v1/responses";

/** The answer the wallet takes as success after posting its presentation. */
export const WALLET_SUCCESS = { code: 0, message: "success" } as const;

/** The name of the use case the wallet shows to the holder. */
const SCENARIO = "Phone number check";

/** Why the presentation is asked for, as the wallet shows it to the holder. */
const PURPOSE = "Prove that you hold a valid phone number card, without revealing the number to apps";

/**
 * What the relay keeps for one session until it is collected or expires. The request object is not kept: it is
 * signed again from these values each time the wallet fetches it.
 */
interface Session {
  /** The identifier the holder client polls with. */
  readonly id: string;
  /** The state the wallet sends back. */
  readonly state: string;
  /** The nonce of the request object. */
  readonly nonce: string;
  /** The address of the client that opened the session. */
  readonly client: string;
  /** Time, in seconds since the Unix epoch, at which the lifetime of the session ends. */
  readonly endsAt: number;
  /**
   * Time, in seconds since the Unix epoch, at which the session is forgotten: the end of the idle time until the
   * wallet fetches the request object, then the end of the lifetime.
   */
  expiresAt: number;
  /** The presentation the wallet posted, once it did. */
  presentation: string | undefined;
}

/** What the relay depends on besides its configuration. */
export interface RelayOptions {
  /** Returns the current time in seconds since the Unix epoch. Defaults to the system clock. */
  readonly now?: () => number;
}

/** The answer of POST /v1/sessions. */
export interface SessionResponse {
  /** The identifier the holder client polls with. It is a secret of the holder: whoever has it gets the presentation. */
  readonly sessionId: string;
  /** The link the wallet opens, shown as a QR code or opened as a deep link. */
  readonly link: string;
  /** The address of the request object. */
  readonly requestUri: string;
  /** Time, in seconds since the Unix epoch, at which the session is forgotten. */
  readonly expiresAt: number;
}

/** The answer of GET /v1/sessions/:id. */
export type SessionStatus =
  | {
      /** The wallet has not posted a presentation yet. */
      readonly status: "pending";
      /** Time, in seconds since the Unix epoch, at which the session is forgotten. */
      readonly expiresAt: number;
    }
  | {
      /** The wallet posted its presentation, which is returned this once. */
      readonly status: "received";
      /** The presentation JWT. */
      readonly presentation: string;
    };

/** The fields of the form the wallet posts to the response address. */
export interface WalletResponse {
  /** The state of the request object. */
  readonly state: string;
  /** The presentation JWT. */
  readonly vpToken: string;
}

/**
 * Reads the current time from the system clock.
 *
 * @returns Seconds since the Unix epoch.
 */
function systemTime(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * Makes a random identifier of 32 bytes as base64url.
 *
 * @returns The identifier.
 */
function randomId(): string {
  return randomBytes(32).toString("base64url");
}

/**
 * Percent-encodes a value for a link: every byte other than a letter, a digit, -, ., _ and ~ is escaped.
 *
 * @param text The value.
 * @returns The encoded value.
 */
function quote(text: string): string {
  return encodeURIComponent(text).replace(
    /[!'()*]/g,
    (character) => "%" + character.charCodeAt(0).toString(16).toUpperCase()
  );
}

/**
 * Parses the form the wallet posts: state, vp_token and presentation_submission, each exactly once, with a
 * state and a vp_token that are not empty. The presentation submission is not read.
 *
 * @param body The body as text.
 * @returns The state and the presentation.
 * @throws {OperatorError} INVALID_REQUEST if the form is malformed, PAYLOAD_TOO_LARGE if the presentation is.
 */
export function parseWalletResponse(body: string): WalletResponse {
  const form = new URLSearchParams(body);
  const state = form.get("state") ?? "";
  const vpToken = form.get("vp_token") ?? "";
  const once = ["state", "vp_token", "presentation_submission"].every((name) => form.getAll(name).length === 1);

  if (!once || state.length === 0 || vpToken.length === 0) {
    throw new OperatorError("INVALID_REQUEST", "form");
  }

  if (Buffer.byteLength(vpToken, "utf8") > MAX_PRESENTATION_BYTES) {
    throw new OperatorError("PAYLOAD_TOO_LARGE", "vp_token");
  }

  return { state, vpToken };
}

/**
 * Carries a presentation from the wallet app to the holder client. The holder client opens a session for its holder
 * commitment, encryption key and request time; the relay answers with a link to a signed OID4VP request object whose
 * nonce is the presentation nonce of those values, so the presentation the wallet makes is bound to the holder and
 * the operators encrypt their answers to the holder's key. The wallet posts the presentation back with direct_post,
 * and the holder client collects it once. Sessions live in memory only, for a short lifetime, and a presentation is
 * deleted when it is collected. A session the wallet has not fetched yet lives for the shorter idle time only, and
 * one client address can hold a limited number of sessions. The relay checks that a posted presentation verifies for
 * the session's nonce and audience and that its credentials come from accepted issuers, so that only such a
 * presentation can fill the session, but it reads no claim from it: the operators verify it in full.
 */
export class Relay {
  /** The validated configuration the relay runs with. */
  readonly config: RelayConfig;
  private readonly now: () => number;
  private readonly sessions = new Map<string, Session>();
  private readonly sessionIds = new Map<string, string>();
  private readonly unfetched = new Map<string, Session>();
  private readonly clientCounts = new Map<string, number>();

  /**
   * Creates a relay. Use {@link Relay.create}, which also loads the verifier.
   *
   * @param config The validated configuration.
   * @param options The clock.
   */
  private constructor(config: RelayConfig, options: RelayOptions) {
    this.config = config;
    this.now = options.now ?? systemTime;
  }

  /**
   * Loads the twdiw-verify module and creates a relay.
   *
   * @param config The validated configuration.
   * @param options The clock.
   * @returns The relay.
   */
  static async create(config: RelayConfig, options: RelayOptions = {}): Promise<Relay> {
    await init();

    return new Relay(config, options);
  }

  /**
   * The number of sessions held, expired ones included until they are next swept.
   *
   * @returns The count.
   */
  get size(): number {
    return this.sessions.size;
  }

  /**
   * Opens a session for a holder commitment, encryption key and request time. The session expires after the idle
   * time unless the wallet fetches its request object before.
   *
   * @param request The holder commitment, the holder's encryption key and the request time.
   * @param client The address of the client that asks.
   * @returns The session identifier, the wallet link and the expiry.
   * @throws {OperatorError} STALE_TIMESTAMP if the request time is outside the clock skew, SESSION_LIMIT if
   * too many sessions are open, CLIENT_SESSION_LIMIT if the client holds as many sessions as it may.
   */
  open(request: SessionRequest, client: string): SessionResponse {
    const now = this.now();
    const { config } = this;

    if (Math.abs(now - request.timestamp) > config.clockSkewSeconds) {
      throw new OperatorError("STALE_TIMESTAMP");
    }

    this.sweep(now);

    if (this.sessions.size >= MAX_RELAY_SESSIONS) {
      throw new OperatorError("SESSION_LIMIT");
    }

    const held = this.clientCounts.get(client) ?? 0;

    if (held >= config.maxSessionsPerClient) {
      throw new OperatorError("CLIENT_SESSION_LIMIT");
    }

    const id = randomId();
    const state = randomId();
    const nonce = presentationNonce(
      request.holderCommitment,
      request.encryptionKey,
      config.deployment.deploymentId,
      BigInt(request.timestamp)
    );
    const expiresAt = now + config.sessionIdleSeconds;
    const requestUri = config.publicUrl + REQUESTS_PATH + state;
    const session: Session = {
      id,
      state,
      nonce,
      client,
      endsAt: now + config.sessionLifetimeSeconds,
      expiresAt,
      presentation: undefined
    };

    this.sessions.set(id, session);
    this.sessionIds.set(state, id);
    this.unfetched.set(id, session);
    this.clientCounts.set(client, held + 1);

    return {
      sessionId: id,
      link: `${WALLET_AUTHORIZE_URL}?client_id=${quote(config.clientId)}&request_uri=${quote(requestUri)}`,
      requestUri,
      expiresAt
    };
  }

  /**
   * Signs the request object of a session for the wallet. From then on the session lives for its full lifetime.
   *
   * @param state The state named in the request address.
   * @returns The signed request object.
   * @throws {OperatorError} SESSION_NOT_FOUND if the state is unknown or expired, SESSION_ANSWERED if the
   * wallet already answered it.
   */
  requestObject(state: string): string {
    const session = this.answerable(state);

    this.unfetched.delete(session.id);
    session.expiresAt = session.endsAt;

    return this.signRequestObject(session.state, session.nonce, session.endsAt);
  }

  /**
   * Takes the presentation the wallet posted. A presentation that does not verify for the session's nonce
   * and audience, or that carries a credential from an issuer the deployment does not accept, is refused,
   * and the session can still be answered.
   *
   * @param response The state and the presentation.
   * @throws {OperatorError} SESSION_NOT_FOUND, SESSION_ANSWERED or INVALID_PRESENTATION.
   * @throws {Error} A WebAssembly trap, unchanged, so the service treats it as fatal.
   */
  receive(response: WalletResponse): void {
    const session = this.answerable(response.state);
    const { config } = this;
    let credentials: readonly Credential[] | undefined;

    try {
      const result = verifyPresentation(response.vpToken, {
        audience: config.clientId,
        nonce: session.nonce,
        now: this.now(),
        clockSkew: config.clockSkewSeconds,
        maxInputLength: MAX_PRESENTATION_BYTES
      });

      credentials = result.valid ? result.presentation()?.credentials : undefined;
    } catch (error) {
      if (isWasmTrap(error)) {
        throw error;
      }

      credentials = undefined;
    }

    if (credentials === undefined) {
      throw new OperatorError("INVALID_PRESENTATION");
    }

    if (!credentials.every((credential) => isAcceptedIssuer(credential, config.deployment))) {
      throw new OperatorError("INVALID_PRESENTATION", "issuer");
    }

    session.presentation = response.vpToken;
  }

  /**
   * Tells the holder client whether the wallet answered. A received presentation is returned once and the
   * session is deleted with it.
   *
   * @param id The session identifier.
   * @returns The status of the session.
   * @throws {OperatorError} SESSION_NOT_FOUND if the session is unknown, expired or already collected.
   */
  collect(id: string): SessionStatus {
    const session = this.live(this.sessions.get(id));

    if (session === undefined) {
      throw new OperatorError("SESSION_NOT_FOUND");
    }

    if (session.presentation === undefined) {
      return { status: "pending", expiresAt: session.expiresAt };
    }

    this.delete(session);

    return { status: "received", presentation: session.presentation };
  }

  /**
   * Finds the session of a state that the wallet has not answered yet.
   *
   * @param state The state.
   * @returns The session.
   * @throws {OperatorError} SESSION_NOT_FOUND or SESSION_ANSWERED.
   */
  private answerable(state: string): Session {
    const id = this.sessionIds.get(state);
    const session = this.live(id === undefined ? undefined : this.sessions.get(id));

    if (session === undefined) {
      throw new OperatorError("SESSION_NOT_FOUND");
    }

    if (session.presentation !== undefined) {
      throw new OperatorError("SESSION_ANSWERED");
    }

    return session;
  }

  /**
   * Sweeps the expired sessions and tells whether a session is still held.
   *
   * @param session The session, or undefined.
   * @returns The session, or undefined if it was not given or has expired.
   */
  private live(session: Session | undefined): Session | undefined {
    const now = this.now();

    this.sweep(now);

    if (session === undefined || session.expiresAt <= now) {
      return undefined;
    }

    return session;
  }

  /**
   * Forgets the sessions whose idle time or lifetime is over. Both maps are in the order sessions were opened,
   * which is also the order of their idle and lifetime ends, so each walk stops at the first session still held.
   *
   * @param now The current time in seconds since the Unix epoch.
   */
  private sweep(now: number): void {
    for (const queue of [this.unfetched, this.sessions]) {
      for (const session of queue.values()) {
        if (session.expiresAt > now) {
          break;
        }

        this.delete(session);
      }
    }
  }

  /**
   * Forgets a session and frees its place in the count of its client.
   *
   * @param session The session.
   */
  private delete(session: Session): void {
    if (!this.sessions.delete(session.id)) {
      return;
    }

    const held = (this.clientCounts.get(session.client) ?? 1) - 1;

    this.sessionIds.delete(session.state);
    this.unfetched.delete(session.id);

    if (held === 0) {
      this.clientCounts.delete(session.client);
    } else {
      this.clientCounts.set(session.client, held);
    }
  }

  /**
   * Builds and signs the OID4VP request object of a session. It asks for one credential of the deployment's
   * type that discloses the phone number claim and nothing else, to be posted back with direct_post.
   *
   * @param state The state of the session.
   * @param nonce The presentation nonce of the session.
   * @param expiresAt The expiry of the session.
   * @returns The request object as a compact JWS signed with ES256.
   */
  private signRequestObject(state: string, nonce: string, expiresAt: number): string {
    const { clientId, clientName, termsUri, publicUrl, deployment, signingKey } = this.config;
    const { credentialType, phoneClaim } = deployment;
    const header = {
      alg: "ES256",
      typ: "oauth-authz-req+jwt",
      kid: `${clientId}#${clientId.slice("did:key:".length)}`
    };
    const payload = {
      response_type: "vp_token",
      response_mode: "direct_post",
      client_id: clientId,
      response_uri: publicUrl + RESPONSES_PATH,
      nonce,
      state,
      presentation_definition: {
        id: credentialType,
        purpose: JSON.stringify({ client: clientName, terms_uri: termsUri, scenario: SCENARIO, purpose: PURPOSE }),
        submission_requirements: [{ name: SCENARIO, rule: "all", from: "Group_1" }],
        input_descriptors: [
          {
            id: `${credentialType}_1`,
            name: JSON.stringify({ org_tw_name: clientName, vc_name: credentialType }),
            group: ["Group_1"],
            constraints: {
              fields: [
                { filter: { contains: { const: credentialType }, type: "array" }, path: ["$.type"] },
                { path: [`$.credentialSubject.${phoneClaim}`] }
              ],
              limit_disclosure: "required"
            }
          }
        ]
      },
      client_metadata: { vp_formats: { jwt_vc: { alg: ["ES256"] }, jwt_vp: { alg: ["ES256"] } } },
      iss: clientId,
      aud: clientId,
      exp: expiresAt
    };
    const encode = (value: object): string => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
    const input = `${encode(header)}.${encode(payload)}`;
    const signature = sign("sha256", Buffer.from(input, "ascii"), { key: signingKey, dsaEncoding: "ieee-p1363" });

    return `${input}.${signature.toString("base64url")}`;
  }
}
