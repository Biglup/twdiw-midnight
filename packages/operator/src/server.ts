/**
 * \file server.ts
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
import type { AddressInfo } from "node:net";

import { isWasmTrap, OperatorError } from "./errors.js";
import type { Operator } from "./operator.js";
import { parseShareRequest, parseSignRequest } from "./requests.js";

/** The largest request body, in bytes, the service reads. */
export const MAX_BODY_BYTES = 256 * 1024;

/**
 * How long, in milliseconds, a connection stays open after the answer to a request whose body was not read to its
 * end, so the client can read the answer before the connection is torn down.
 */
export const CLOSE_LINGER_MS = 1000;

/** The requests whose body was refused for its length; their connection is closed after the answer. */
const refusedRequests = new WeakSet<IncomingMessage>();

/** The result code logged and returned for a request that succeeded. */
export const SUCCESS_CODE = "OK";

/** The code logged when a WebAssembly trap leaves the service unable to answer. */
export const WASM_TRAP_CODE = "WASM_TRAP";

/** One line of the service log. It holds fixed names and numbers only, never anything a request carried. */
export type LogEntry =
  | {
      /** A request was answered. */
      readonly event: "request";
      /** The identifier given to the request, also sent back in the x-request-id header. */
      readonly requestId: string;
      /** The route, or "unknown" for a path the service does not serve. */
      readonly route: string;
      /** The HTTP status of the answer. */
      readonly status: number;
      /** The result code: OK or an error code. */
      readonly code: string;
    }
  | {
      /** The service started listening. */
      readonly event: "listening";
      /** The operator index. */
      readonly index: number;
      /** The address the service listens on. */
      readonly url: string;
    }
  | {
      /** The presentation relay started listening. */
      readonly event: "relay-listening";
      /** The client_id wallets see, the did:key of the relay signing key. */
      readonly clientId: string;
      /** The address the relay listens on. */
      readonly url: string;
    }
  | {
      /** A failure left the service unable to answer and it must be restarted. */
      readonly event: "fatal";
      /** Why, as a fixed name. */
      readonly code: typeof WASM_TRAP_CODE;
    };

/** Receives the log lines of the service. */
export type Logger = (entry: LogEntry) => void;

/** Called once when a failure leaves the service unable to answer, so the service can be stopped and restarted. */
export type FatalHandler = () => void;

/** Receives the error a request ended with, refusals included, after the answer was sent and logged. */
export type FailureReporter = (error: unknown) => void;

/** A running service. */
export interface RunningServer {
  /** The base address of the service, such as http://127.0.0.1:8080. */
  readonly url: string;
  /** The underlying HTTP server. */
  readonly server: Server;
  /** Stops accepting connections and waits for open ones to end. */
  readonly close: () => Promise<void>;
}

/** How a service is started. */
export interface ServerOptions {
  /** Receives the log lines. Defaults to JSON lines on standard output. */
  readonly log?: Logger;
  /** Called once on the first WebAssembly trap. When it is not given, the trap is only logged. */
  readonly onFatal?: FatalHandler;
  /** The address to listen on, in place of the configured one. */
  readonly host?: string;
  /** The port to listen on, in place of the configured one. Port 0 picks a free one. */
  readonly port?: number;
}

/** A route of the service. */
interface Route {
  /** The only method the route accepts. */
  readonly method: "GET" | "POST";
  /** Answers a request with the parsed JSON body, or undefined for a GET. */
  readonly handle: (operator: Operator, body: unknown) => unknown;
}

/** The routes the service serves, by path. */
const ROUTES: Readonly<Record<string, Route>> = {
  "/v1/info": { method: "GET", handle: (operator) => operator.info() },
  "/v1/share": { method: "POST", handle: (operator, body) => operator.share(parseShareRequest(body)) },
  "/v1/sign": { method: "POST", handle: (operator, body) => operator.sign(parseSignRequest(body)) }
};

/**
 * Creates the function a service gives the errors its requests end with. The first WebAssembly trap is logged with a
 * fixed code and nothing about the request, then the fatal handler is called. Later traps and other errors are
 * ignored, since the request log already holds their result code.
 *
 * @param log The logger.
 * @param onFatal The fatal handler, or undefined to log only.
 * @returns The reporter.
 */
export function fatalReporter(log: Logger, onFatal: FatalHandler | undefined): FailureReporter {
  let reported = false;

  return (error) => {
    if (reported || !isWasmTrap(error)) {
      return;
    }

    reported = true;
    log({ event: "fatal", code: WASM_TRAP_CODE });
    onFatal?.();
  };
}

/**
 * Writes a log line as one line of JSON on standard output.
 *
 * @param entry The log line.
 */
export function logToStdout(entry: LogEntry): void {
  process.stdout.write(JSON.stringify({ time: new Date().toISOString(), ...entry }) + "\n");
}

/**
 * Reads a request body of a media type, up to {@link MAX_BODY_BYTES}. A body announced as longer is refused before
 * any of it is read, and a body that grows past the limit is refused as soon as it does, without reading the rest.
 *
 * @param request The request.
 * @param mediaType The only media type accepted, in lower case.
 * @returns The body as UTF-8 text.
 * @throws {OperatorError} If the body is too long or of another media type.
 */
export async function readBody(request: IncomingMessage, mediaType: string): Promise<string> {
  const type = request.headers["content-type"] ?? "";

  if (type.split(";")[0]?.trim().toLowerCase() !== mediaType) {
    request.resume();
    throw new OperatorError("UNSUPPORTED_MEDIA_TYPE");
  }

  if (Number(request.headers["content-length"] ?? "0") > MAX_BODY_BYTES) {
    refusedRequests.add(request);
    throw new OperatorError("PAYLOAD_TOO_LARGE");
  }

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let length = 0;

    /**
     * Keeps a chunk of the body, or stops reading once the body is too long.
     *
     * @param chunk The chunk.
     */
    const receive = (chunk: Buffer): void => {
      length += chunk.length;

      if (length > MAX_BODY_BYTES) {
        request.off("data", receive);
        request.pause();
        refusedRequests.add(request);
        reject(new OperatorError("PAYLOAD_TOO_LARGE"));

        return;
      }

      chunks.push(chunk);
    };

    request.on("data", receive);
    request.on("end", () => {
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", reject);
  });
}

/**
 * Reads a JSON request body, up to {@link MAX_BODY_BYTES}.
 *
 * @param request The request.
 * @returns The parsed body.
 * @throws {OperatorError} If the body is not JSON, too long or of another media type.
 */
export async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const text = await readBody(request, "application/json");

  try {
    return JSON.parse(text);
  } catch {
    throw new OperatorError("INVALID_REQUEST", "body");
  }
}

/**
 * Closes the connection of a request whose body was not read to its end once its answer is sent: the service stops
 * sending, then tears the connection down when the client closes its side or after {@link CLOSE_LINGER_MS}. Closing
 * at once would make the client's system discard the answer when it is still sending the body. The Connection
 * header is left as is on purpose, because setting it to close makes Node reset the socket before a client still
 * uploading reads the answer.
 *
 * @param response The response.
 */
function closeAfterAnswer(response: ServerResponse): void {
  const socket = response.socket;

  if (socket === null) {
    return;
  }

  response.once("finish", () => {
    const timer = setTimeout(() => socket.destroy(), CLOSE_LINGER_MS);

    timer.unref();
    socket.once("close", () => {
      clearTimeout(timer);
    });
    socket.once("end", () => socket.destroy());
    socket.end();
  });
}

/**
 * Sends a JSON answer. When the request body was refused for its length, the connection is closed after the answer,
 * so the rest of the body is never read.
 *
 * @param response The response.
 * @param status The HTTP status.
 * @param requestId The request identifier.
 * @param body The JSON body.
 * @param headers Extra headers.
 */
export function sendJson(
  response: ServerResponse,
  status: number,
  requestId: string,
  body: unknown,
  headers: Record<string, string> = {}
): void {
  response.writeHead(status, {
    "content-type": "application/json",
    "cache-control": "no-store",
    "x-request-id": requestId,
    ...headers
  });

  if (refusedRequests.has(response.req)) {
    closeAfterAnswer(response);
  }

  response.end(JSON.stringify(body));
}

/**
 * Answers one request and logs its result code.
 *
 * @param operator The operator.
 * @param log The logger.
 * @param report Receives the error a request ended with, after it is answered and logged.
 * @param request The request.
 * @param response The response.
 */
async function handleRequest(
  operator: Operator,
  log: Logger,
  report: FailureReporter,
  request: IncomingMessage,
  response: ServerResponse
): Promise<void> {
  const requestId = randomUUID();
  const path = new URL(request.url ?? "/", "http://localhost").pathname;
  const route = Object.hasOwn(ROUTES, path) ? ROUTES[path] : undefined;
  const routeName = route === undefined ? "unknown" : path;
  let status = 200;
  let code = SUCCESS_CODE;
  let failure: unknown;

  try {
    if (route === undefined) {
      throw new OperatorError("NOT_FOUND");
    }

    if (request.method !== route.method) {
      throw new OperatorError("METHOD_NOT_ALLOWED");
    }

    const body = route.method === "POST" ? await readJsonBody(request) : undefined;

    sendJson(response, status, requestId, await route.handle(operator, body));
  } catch (error) {
    const refusal = error instanceof OperatorError ? error : new OperatorError("INTERNAL_ERROR");
    const allow: Record<string, string> =
      refusal.code === "METHOD_NOT_ALLOWED" && route !== undefined ? { allow: route.method } : {};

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

  log({ event: "request", requestId, route: routeName, status, code });
  report(failure);
}

/**
 * Creates the HTTP service of an operator. Its routes are GET /v1/info, POST /v1/share and POST /v1/sign.
 * Nothing a request carries is logged or written anywhere: each request is logged with an identifier, its
 * route, its status and its result code only. A request that ends with a WebAssembly trap is answered with
 * INTERNAL_ERROR like any unexpected failure, then the trap is logged and the fatal handler is called once.
 *
 * @param operator The operator.
 * @param log Receives the log lines. Defaults to {@link logToStdout}.
 * @param onFatal Called once on the first WebAssembly trap. When it is not given, the trap is only logged.
 * @returns The server, not yet listening.
 */
export function createOperatorServer(operator: Operator, log: Logger = logToStdout, onFatal?: FatalHandler): Server {
  const report = fatalReporter(log, onFatal);

  return createServer((request, response) => {
    void handleRequest(operator, log, report, request, response);
  });
}

/**
 * Makes a server listen on an address and port.
 *
 * @param server The server, not yet listening.
 * @param host The address to listen on.
 * @param port The port. Port 0 picks a free one.
 * @returns The running service.
 */
export async function listen(server: Server, host: string, port: number): Promise<RunningServer> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => {
      server.off("error", reject);
      resolve();
    });
  });

  const address = server.address() as AddressInfo;

  return {
    url: `http://${host.includes(":") ? `[${host}]` : host}:${String(address.port)}`,
    server,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error === undefined) {
            resolve();
          } else {
            reject(error);
          }
        });
        server.closeIdleConnections();
      })
  };
}

/**
 * Starts the HTTP service of an operator on the address and port of its configuration, or on those given.
 *
 * @param operator The operator.
 * @param options The logger, the fatal handler and an address and port that replace the configured ones. Port 0
 * picks a free one.
 * @returns The running service.
 */
export async function startOperatorServer(operator: Operator, options: ServerOptions = {}): Promise<RunningServer> {
  const log = options.log ?? logToStdout;
  const running = await listen(
    createOperatorServer(operator, log, options.onFatal),
    options.host ?? operator.config.host,
    options.port ?? operator.config.port
  );

  log({ event: "listening", index: operator.config.index, url: running.url });

  return running;
}
