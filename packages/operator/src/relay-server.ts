/**
 * \file relay-server.ts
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
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { isIPv6 } from "node:net";

import { OperatorError } from "./errors.js";
import {
  parseWalletResponse,
  Relay,
  REQUEST_OBJECT_MEDIA_TYPE,
  REQUESTS_PATH,
  RESPONSES_PATH,
  WALLET_SUCCESS
} from "./relay.js";
import { parseSessionRequest } from "./requests.js";
import {
  type FailureReporter,
  type FatalHandler,
  fatalReporter,
  listen,
  type Logger,
  logToStdout,
  readBody,
  readJsonBody,
  type RunningServer,
  sendJson,
  type ServerOptions,
  SUCCESS_CODE
} from "./server.js";

/** The path at which the holder client opens a session. */
export const SESSIONS_PATH = "/v1/sessions";

/** The form of identifiers taken from a path: base64url text of a sensible length. */
const PATH_PARAMETER = /^[A-Za-z0-9_-]{1,128}$/;

/** An IPv4 address in dotted form. */
const DOTTED_IPV4 = /^\d{1,3}(?:\.\d{1,3}){3}$/;

/** An IPv6 address in brackets, with or without a port, as a forwarded entry may carry it. */
const BRACKETED_IPV6 = /^\[([^\]]+)\](?::\d+)?$/;

/** An IPv4 address followed by a port, as a forwarded entry may carry it. */
const IPV4_WITH_PORT = /^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/;

/** The value of the sixth group of an IPv4 address written as an IPv6 address. */
const IPV4_MAPPED_GROUP = 0xffff;

/** The number of 16-bit groups of an IPv6 address. */
const IPV6_GROUPS = 8;

/** The number of 16-bit groups of an IPv6 address that make the /64 prefix a client is counted by. */
const IPV6_PREFIX_GROUPS = 4;

/** The client address used when the connection no longer has one. */
const UNKNOWN_CLIENT = "unknown";

/** What a route answers with: JSON, or a request object for the wallet. */
type RelayAnswer = { readonly json: unknown } | { readonly requestObject: string };

/** A route of the relay. */
interface RelayRoute {
  /** The route as it is logged. A parameter is written as :name and is never logged. */
  readonly name: string;
  /** The exact path, or the prefix the parameter follows. */
  readonly path: string;
  /** Whether the path ends with a parameter. */
  readonly hasParameter: boolean;
  /** The only method the route accepts. */
  readonly method: "GET" | "POST";
  /** Answers a request. */
  readonly handle: (relay: Relay, request: IncomingMessage, parameter: string) => Promise<RelayAnswer>;
}

/** The routes of the relay. */
const ROUTES: readonly RelayRoute[] = [
  {
    name: SESSIONS_PATH,
    path: SESSIONS_PATH,
    hasParameter: false,
    method: "POST",
    handle: async (relay, request) => ({
      json: relay.open(
        parseSessionRequest(await readJsonBody(request)),
        clientAddress(request, relay.config.trustProxy)
      )
    })
  },
  {
    name: SESSIONS_PATH + "/:id",
    path: SESSIONS_PATH + "/",
    hasParameter: true,
    method: "GET",
    handle: (relay, _request, id) => Promise.resolve({ json: relay.collect(id) })
  },
  {
    name: REQUESTS_PATH + ":state",
    path: REQUESTS_PATH,
    hasParameter: true,
    method: "GET",
    handle: (relay, _request, state) => Promise.resolve({ requestObject: relay.requestObject(state) })
  },
  {
    name: RESPONSES_PATH,
    path: RESPONSES_PATH,
    hasParameter: false,
    method: "POST",
    handle: async (relay, request) => {
      relay.receive(parseWalletResponse(await readBody(request, "application/x-www-form-urlencoded")));

      return { json: WALLET_SUCCESS };
    }
  }
];

/**
 * Reads the eight 16-bit groups of an IPv6 address, expanding :: and an IPv4 address written at its end.
 *
 * @param address A valid IPv6 address in lower case, without a zone.
 * @returns The groups.
 */
function ipv6Groups(address: string): number[] {
  const [head = "", tail] = address.split("::");
  const split = (text: string): number[] =>
    text.length === 0
      ? []
      : text.split(":").flatMap((part) => {
          if (!DOTTED_IPV4.test(part)) {
            return [Number.parseInt(part, 16)];
          }

          const [a = 0, b = 0, c = 0, d = 0] = part.split(".").map(Number);

          return [a * 256 + b, c * 256 + d];
        });
  const left = split(head);
  const right = tail === undefined ? [] : split(tail);

  return [...left, ...Array<number>(IPV6_GROUPS - left.length - right.length).fill(0), ...right];
}

/**
 * Turns a client address into the key its sessions are counted by. An IPv4 address stays as it is, an IPv4
 * address written as an IPv6 address is reduced to the IPv4 address, and any other IPv6 address is reduced to its
 * /64 prefix, since one subscriber usually holds a whole /64. Text that is not an address is only trimmed and put in
 * lower case.
 *
 * @param address The address.
 * @returns The key of the client.
 */
export function normalizeAddress(address: string): string {
  const text = address.trim().toLowerCase().replace(/%.*$/, "");

  if (!isIPv6(text)) {
    return text;
  }

  const groups = ipv6Groups(text);
  const [, , , , , marker, high = 0, low = 0] = groups;

  if (groups.slice(0, 5).every((group) => group === 0) && marker === IPV4_MAPPED_GROUP) {
    return [high >> 8, high & 255, low >> 8, low & 255].join(".");
  }

  return (
    groups
      .slice(0, IPV6_PREFIX_GROUPS)
      .map((group) => group.toString(16))
      .join(":") + "::/64"
  );
}

/**
 * Takes the address out of a forwarded entry, dropping the brackets around an IPv6 address and the port a proxy
 * may add, so that a client is counted the same from every source port.
 *
 * @param entry The entry of the X-Forwarded-For header, trimmed.
 * @returns The address.
 */
function forwardedAddress(entry: string): string {
  return BRACKETED_IPV6.exec(entry)?.[1] ?? IPV4_WITH_PORT.exec(entry)?.[1] ?? entry;
}

/**
 * Finds the address of the client that sent a request. It is the address of the connection, or, when the relay
 * trusts a reverse proxy, the last entry of the X-Forwarded-For header: the address the proxy saw, without brackets
 * or port. Earlier entries are written by the client and never read. Without the header, the address of the
 * connection is used.
 *
 * @param request The request.
 * @param trustProxy Whether the relay runs behind a reverse proxy that sets X-Forwarded-For.
 * @returns The key the client's sessions are counted by, see {@link normalizeAddress}.
 */
export function clientAddress(request: IncomingMessage, trustProxy: boolean): string {
  const forwarded = trustProxy ? request.headers["x-forwarded-for"] : undefined;
  const last = (Array.isArray(forwarded) ? forwarded.join(",") : (forwarded ?? "")).split(",").at(-1)?.trim() ?? "";
  const address = last.length > 0 ? forwardedAddress(last) : (request.socket.remoteAddress ?? UNKNOWN_CLIENT);

  return normalizeAddress(address);
}

/**
 * Finds the route of a path and its parameter.
 *
 * @param path The path of the request.
 * @returns The route and its parameter, or undefined if no route serves the path.
 */
function findRoute(path: string): { route: RelayRoute; parameter: string } | undefined {
  for (const route of ROUTES) {
    if (!route.hasParameter && path === route.path) {
      return { route, parameter: "" };
    }

    if (route.hasParameter && path.startsWith(route.path) && PATH_PARAMETER.test(path.slice(route.path.length))) {
      return { route, parameter: path.slice(route.path.length) };
    }
  }

  return undefined;
}

/**
 * Sends a request object.
 *
 * @param response The response.
 * @param requestId The request identifier.
 * @param requestObject The signed request object.
 */
function sendRequestObject(response: ServerResponse, requestId: string, requestObject: string): void {
  response.writeHead(200, {
    "content-type": REQUEST_OBJECT_MEDIA_TYPE,
    "cache-control": "no-store",
    "x-request-id": requestId
  });
  response.end(requestObject);
}

/**
 * Answers one request and logs its route and result code. Session identifiers and states are part of the
 * path but are never logged.
 *
 * @param relay The relay.
 * @param log The logger.
 * @param report Receives the error a request ended with, after it is answered and logged.
 * @param request The request.
 * @param response The response.
 */
async function handleRequest(
  relay: Relay,
  log: Logger,
  report: FailureReporter,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const requestId = randomUUID();
  const found = findRoute(new URL(request.url ?? "/", "http://localhost").pathname);
  let status = 200;
  let code = SUCCESS_CODE;
  let failure: unknown;

  try {
    if (found === undefined) {
      throw new OperatorError("NOT_FOUND");
    }

    if (request.method !== found.route.method) {
      throw new OperatorError("METHOD_NOT_ALLOWED");
    }

    const answer = await found.route.handle(relay, request, found.parameter);

    if ("requestObject" in answer) {
      sendRequestObject(response, requestId, answer.requestObject);
    } else {
      sendJson(response, status, requestId, answer.json);
    }
  } catch (error) {
    const refusal = error instanceof OperatorError ? error : new OperatorError("INTERNAL_ERROR");
    const allow: Record<string, string> =
      refusal.code === "METHOD_NOT_ALLOWED" && found !== undefined ? { allow: found.route.method } : {};

    failure = error;

    status = refusal.status;
    code = refusal.code;
    sendJson(
      response,
      status,
      requestId,
      { requestId, error: refusal.code, ...(refusal.reason === undefined ? {} : { reason: refusal.reason }) },
      allow
    );
  }

  log({ event: "request", requestId, route: found?.route.name ?? "unknown", status, code });
  report(failure);
}

/**
 * Creates the HTTP service of a presentation relay. Its routes are POST /v1/sessions and
 * GET /v1/sessions/:id for the holder client, and GET /v1/requests/:state and POST /v1/responses for the
 * wallet. Nothing a request carries is logged: each request is logged with an identifier, its route
 * pattern, its status and its result code only. A request that ends with a WebAssembly trap is answered with
 * INTERNAL_ERROR like any unexpected failure, then the trap is logged and the fatal handler is called once.
 *
 * @param relay The relay.
 * @param log Receives the log lines. Defaults to {@link logToStdout}.
 * @param onFatal Called once on the first WebAssembly trap. When it is not given, the trap is only logged.
 * @returns The server, not yet listening.
 */
export function createRelayServer(relay: Relay, log: Logger = logToStdout, onFatal?: FatalHandler): Server {
  const report = fatalReporter(log, onFatal);

  return createServer((request, response) => {
    void handleRequest(relay, log, report, request, response);
  });
}

/**
 * Starts the HTTP service of a relay on the address and port of its configuration, or on those given.
 *
 * @param relay The relay.
 * @param options The logger, the fatal handler and an address and port that replace the configured ones. Port 0
 * picks a free one.
 * @returns The running service.
 */
export async function startRelayServer(relay: Relay, options: ServerOptions = {}): Promise<RunningServer> {
  const log = options.log ?? logToStdout;
  const running = await listen(
    createRelayServer(relay, log, options.onFatal),
    options.host ?? relay.config.host,
    options.port ?? relay.config.port
  );

  log({ event: "relay-listening", clientId: relay.config.clientId, url: running.url });

  return running;
}
