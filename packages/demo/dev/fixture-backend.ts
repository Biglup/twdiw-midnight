/**
 * \file fixture-backend.ts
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

import { bytesToHex, deploymentDigest, deploymentToJson } from "@biglup/twdiw-midnight-core";
import {
  createPresentation,
  createStatusList,
  DEFAULT_CREDENTIAL_TYPE,
  DEFAULT_PHONE_CLAIM,
  issueCredential,
  statusListKeySet,
  statusListUrl,
  TEST_ISSUER_BASE,
  TEST_ISSUER_KEY
} from "@biglup/twdiw-midnight-fixtures";
import {
  clientIdOf,
  generateDeployment,
  generateRelayKey,
  Operator,
  parseRelayConfig,
  parseRelaySigningKey,
  Relay,
  type RunningServer,
  startOperatorServer,
  startRelayServer,
  type StatusFetcher
} from "@biglup/twdiw-midnight-operator";
import type { IncomingMessage, ServerResponse } from "node:http";

import { FIXTURE_OPERATOR_PATH, FIXTURE_PRESENTATION_PATH, FIXTURE_RELAY_PATH } from "../src/fixtures/endpoints.js";

/** The number of operators of the test deployment. */
export const FIXTURE_OPERATOR_COUNT = 3;

/** The threshold of the test deployment. */
export const FIXTURE_THRESHOLD = 2;

/** The attestation lifetime of the test deployment: 30 days. */
const LIFETIME_SECONDS = 30 * 86_400;

/** The address the relay tells wallets to reach it at. It is a loopback address, so no real wallet can use it. */
const RELAY_PUBLIC_URL = "http://127.0.0.1";

/** The largest request body the dev server forwards. */
const MAX_BODY_BYTES = 256 * 1024;

/** The in-process operators and relay the page talks to in fixture mode. */
export interface FixtureBackend {
  /** The services the dev server forwards to, by the path prefix the page uses. */
  readonly targets: ReadonlyMap<string, string>;
  /** The paths of the operators on the dev server, in index order. */
  readonly operatorPaths: readonly string[];
  /** The path of the relay on the dev server. */
  readonly relayPath: string;
  /** The digest of the test deployment as hexadecimal digits, the value the page pins. */
  readonly deploymentDigest: string;
  /**
   * Makes a presentation of a test phone number card for a request.
   *
   * @param nonce The nonce the presentation must carry.
   * @param audience The audience the presentation must be made for.
   * @returns The presentation JWT.
   */
  readonly presentationFor: (nonce: string, audience: string) => string;
  /**
   * Answers a request of the dev server when it is for the backend, and passes it on otherwise.
   *
   * @param request The request.
   * @param response The response.
   * @param next Passes the request on.
   */
  readonly handle: (request: IncomingMessage, response: ServerResponse, next: () => void) => void;
  /** Stops every service. */
  readonly close: () => Promise<void>;
}

/**
 * Serves the test issuer's key set and a status list with nothing revoked from memory, so the operators
 * never download anything.
 *
 * @returns The downloader to give the operators.
 */
function fixtureStatus(): StatusFetcher {
  return (url) => {
    if (url === TEST_ISSUER_BASE + "api/keys") {
      return Promise.resolve(statusListKeySet());
    }

    if (url === statusListUrl(DEFAULT_CREDENTIAL_TYPE)) {
      return Promise.resolve(createStatusList());
    }

    return Promise.reject(new Error("Not found"));
  };
}

/**
 * Reads a request body.
 *
 * @param request The request.
 * @returns The body text.
 * @throws {Error} If the body is larger than the dev server forwards.
 */
async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;

  for await (const chunk of request) {
    const buffer = chunk as Buffer;

    size += buffer.length;

    if (size > MAX_BODY_BYTES) {
      throw new Error("The request body is too large");
    }

    chunks.push(buffer);
  }

  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Starts in-process operators and a presentation relay for a new test deployment. The deployment is dealt in
 * memory with a generated relay key, accepts only the test issuer and is gone when the process ends; nothing
 * is written to disk and nothing is downloaded.
 *
 * @returns The running backend.
 */
export async function startFixtureBackend(): Promise<FixtureBackend> {
  const relayKey = generateRelayKey();
  const clientId = clientIdOf(parseRelaySigningKey(relayKey));
  const generated = generateDeployment({
    count: FIXTURE_OPERATOR_COUNT,
    threshold: FIXTURE_THRESHOLD,
    acceptedIssuers: [TEST_ISSUER_KEY.did],
    audience: clientId,
    statusListKeys: TEST_ISSUER_BASE + "api/keys",
    credentialType: DEFAULT_CREDENTIAL_TYPE,
    phoneClaim: DEFAULT_PHONE_CLAIM,
    lifetimeSeconds: LIFETIME_SECONDS,
    basePort: 0
  });
  const quiet = (): void => undefined;
  const operators = await Promise.all(
    generated.configs.map(async (config) =>
      startOperatorServer(await Operator.create(config, { fetchStatus: fixtureStatus() }), {
        port: 0,
        log: quiet
      })
    )
  );
  const relay = await startRelayServer(
    await Relay.create(
      parseRelayConfig({
        signingKey: relayKey,
        publicUrl: RELAY_PUBLIC_URL,
        deployment: deploymentToJson(generated.deployment)
      })
    ),
    { port: 0, log: quiet }
  );
  const operatorPaths = operators.map((_, position) => `${FIXTURE_OPERATOR_PATH}/${String(position + 1)}`);
  const targets = new Map<string, string>([
    [FIXTURE_RELAY_PATH, relay.url],
    ...operators.map((server, position): [string, string] => [operatorPaths[position] ?? "", server.url])
  ]);
  const presentationFor = (nonce: string, audience: string): string =>
    createPresentation({ credentials: [issueCredential()], audience, nonce });
  const running: readonly RunningServer[] = [...operators, relay];

  return {
    targets,
    operatorPaths,
    relayPath: FIXTURE_RELAY_PATH,
    deploymentDigest: bytesToHex(deploymentDigest(generated.deployment)),
    presentationFor,
    handle: (request, response, next) => {
      void forward(targets, request, response, next, presentationFor);
    },
    close: async () => {
      await Promise.all(running.map((server) => server.close()));
    }
  };
}

/**
 * Answers one request of the dev server: a test presentation for a nonce and audience, or the forwarding of a
 * request to the relay or an operator, which are not reachable from the browser directly.
 *
 * @param targets The services by path prefix.
 * @param request The request.
 * @param response The response.
 * @param next Passes the request on when it is not for the backend.
 * @param presentationFor Makes a test presentation.
 */
async function forward(
  targets: ReadonlyMap<string, string>,
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
  presentationFor: (nonce: string, audience: string) => string
): Promise<void> {
  const path = request.url ?? "";
  const prefix = [...targets.keys()].find((candidate) => path === candidate || path.startsWith(candidate + "/"));

  if (prefix === undefined && path !== FIXTURE_PRESENTATION_PATH) {
    next();

    return;
  }

  try {
    const body = request.method === "POST" ? await readBody(request) : undefined;

    if (prefix === undefined) {
      const { nonce, audience } = JSON.parse(body ?? "") as { nonce: string; audience: string };

      response.setHeader("content-type", "text/plain");
      response.end(presentationFor(nonce, audience));

      return;
    }

    const answer = await fetch((targets.get(prefix) ?? "") + path.slice(prefix.length), {
      method: request.method ?? "GET",
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body })
    });

    response.statusCode = answer.status;
    response.setHeader("content-type", answer.headers.get("content-type") ?? "application/json");
    response.end(await answer.text());
  } catch {
    response.statusCode = 502;
    response.end();
  }
}
