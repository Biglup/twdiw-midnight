/**
 * \file cli.ts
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

import { bytesToHex, deploymentDigest, hexToBytes, parseDeployment } from "@biglup/twdiw-midnight-core";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";

import { CONFIG_PATH_VARIABLE, type Environment, loadOperatorConfig } from "./config.js";
import { DEALER_WARNING, generateDeployment, writeDeployment } from "./keygen.js";
import { Operator } from "./operator.js";
import { Relay } from "./relay.js";
import {
  clientIdOf,
  generateRelayKey,
  loadRelayConfig,
  parseRelaySigningKey,
  RELAY_CONFIG_PATH_VARIABLE,
  writeRelayKey
} from "./relay-config.js";
import { startRelayServer } from "./relay-server.js";
import {
  type FatalHandler,
  type Logger,
  type RunningServer,
  type ServerOptions,
  startOperatorServer
} from "./server.js";

/** The credential type keygen writes when none is given. */
export const DEFAULT_CREDENTIAL_TYPE = "MobilePhoneNumberCard";

/** The phone number claim keygen writes when none is given. */
export const DEFAULT_PHONE_CLAIM = "mobile_number";

/** The attestation lifetime, in seconds, keygen writes when none is given: 30 days. */
export const DEFAULT_LIFETIME_SECONDS = 30 * 86_400;

/** The port of operator 1 keygen writes when none is given. */
export const DEFAULT_BASE_PORT = 8081;

/** The exit code of a service that stopped on a fatal error. */
export const FATAL_EXIT_CODE = 1;

/** How long, in milliseconds, a service that stopped on a fatal error waits for open connections before it exits. */
export const FATAL_EXIT_GRACE_MS = 1000;

/** How to use the command line. */
export const USAGE = `Usage:
  twdiw-midnight-operator keygen --n <count> --t <threshold> --out <dir> --issuer <did> [--issuer <did> ...]
      --audience <client id> --status-keys <https url> [--credential-type <name>] [--phone-claim <name>]
      [--lifetime <seconds>] [--clock-skew <seconds>] [--base-port <port>] [--deployment-id <hex>]
  twdiw-midnight-operator digest --deployment <path>
  twdiw-midnight-operator start [--config <path>]
  twdiw-midnight-operator relay-key --out <path>
  twdiw-midnight-operator relay [--config <path>]

digest prints the digest of a public deployment file, the value clients pin the deployment with.
start reads the configuration from --config or from the file named by ${CONFIG_PATH_VARIABLE}.
relay-key writes a new relay signing key and prints its client_id, the audience to give keygen.
relay reads the relay configuration from --config or from the file named by ${RELAY_CONFIG_PATH_VARIABLE}.`;

/** Where the command line writes and what it reads from its environment. */
export interface CliContext {
  /** Writes to standard output. */
  readonly stdout: (text: string) => void;
  /** Writes to standard error. */
  readonly stderr: (text: string) => void;
  /** The environment variables. */
  readonly env: Environment;
  /** The directory relative paths are resolved against. */
  readonly cwd: string;
  /** Receives the service log. Defaults to JSON lines on standard output. */
  readonly log?: Logger;
  /** Ends the process with an exit code. Defaults to process.exit. */
  readonly exit?: (code: number) => void;
}

/**
 * Stops a service that can no longer answer: it stops accepting connections, waits up to
 * {@link FATAL_EXIT_GRACE_MS} for open ones to end, then exits the process with {@link FATAL_EXIT_CODE} so its
 * supervisor restarts it.
 *
 * @param running The service.
 * @param exit Ends the process.
 */
async function stopAndExit(running: RunningServer, exit: (code: number) => void): Promise<void> {
  await Promise.race([running.close().catch(() => undefined), delay(FATAL_EXIT_GRACE_MS, undefined, { ref: false })]);
  exit(FATAL_EXIT_CODE);
}

/**
 * Starts a service whose fatal handler stops it and exits the process.
 *
 * @param context The logger and the exit function.
 * @param startServer Starts the service with the given options.
 * @returns The running service.
 */
async function serve(
  context: CliContext,
  startServer: (options: ServerOptions) => Promise<RunningServer>
): Promise<RunningServer> {
  const exit = context.exit ?? ((code: number) => process.exit(code));
  const onFatal: FatalHandler = () => {
    void stopAndExit(running, exit);
  };
  const running = await startServer({ ...(context.log === undefined ? {} : { log: context.log }), onFatal });

  return running;
}

/**
 * Parses a whole number given on the command line.
 *
 * @param name The option name, used in the error message.
 * @param text The option value.
 * @returns The number.
 * @throws {Error} If the value is not a whole number.
 */
function wholeNumber(name: string, text: string): number {
  if (!/^\d{1,15}$/.test(text)) {
    throw new Error(`--${name} must be a whole number`);
  }

  return Number(text);
}

/**
 * Reads a required string option.
 *
 * @param values The parsed options.
 * @param name The option name.
 * @returns The value.
 * @throws {Error} If the option is missing.
 */
function required(values: Readonly<Record<string, unknown>>, name: string): string {
  const value = values[name];

  if (typeof value !== "string") {
    throw new Error(`--${name} is required`);
  }

  return value;
}

/**
 * Runs keygen: deals the keys, writes the files and prints their paths. The paths go to standard output and
 * the dealer warning to standard error; no key is ever printed.
 *
 * @param args The arguments after the command name.
 * @param context Where to write.
 */
async function keygen(args: readonly string[], context: CliContext): Promise<void> {
  const { values } = parseArgs({
    args: [...args],
    strict: true,
    options: {
      n: { type: "string" },
      t: { type: "string" },
      out: { type: "string" },
      issuer: { type: "string", multiple: true },
      audience: { type: "string" },
      "status-keys": { type: "string" },
      "credential-type": { type: "string", default: DEFAULT_CREDENTIAL_TYPE },
      "phone-claim": { type: "string", default: DEFAULT_PHONE_CLAIM },
      lifetime: { type: "string", default: String(DEFAULT_LIFETIME_SECONDS) },
      "clock-skew": { type: "string" },
      "base-port": { type: "string", default: String(DEFAULT_BASE_PORT) },
      "deployment-id": { type: "string" }
    }
  });
  const clockSkew = values["clock-skew"];
  const deploymentId = values["deployment-id"];
  const generated = generateDeployment({
    count: wholeNumber("n", required(values, "n")),
    threshold: wholeNumber("t", required(values, "t")),
    acceptedIssuers: values.issuer ?? [],
    audience: required(values, "audience"),
    statusListKeys: required(values, "status-keys"),
    credentialType: values["credential-type"],
    phoneClaim: values["phone-claim"],
    lifetimeSeconds: wholeNumber("lifetime", values.lifetime),
    basePort: wholeNumber("base-port", values["base-port"]),
    ...(clockSkew === undefined ? {} : { clockSkewSeconds: wholeNumber("clock-skew", clockSkew) }),
    ...(deploymentId === undefined ? {} : { deploymentId: hexToBytes("--deployment-id", deploymentId, 32) })
  });
  const paths = await writeDeployment(resolve(context.cwd, required(values, "out")), generated);

  context.stderr(DEALER_WARNING + "\n");

  for (const path of paths) {
    context.stdout(path + "\n");
  }
}

/**
 * Runs digest: reads and validates a public deployment file and prints its digest as hexadecimal digits.
 *
 * @param args The arguments after the command name.
 * @param context Where to write.
 */
async function digest(args: readonly string[], context: CliContext): Promise<void> {
  const { values } = parseArgs({ args: [...args], strict: true, options: { deployment: { type: "string" } } });
  const path = resolve(context.cwd, required(values, "deployment"));
  const deployment = parseDeployment(JSON.parse(await readFile(path, "utf8")));

  context.stdout(bytesToHex(deploymentDigest(deployment)) + "\n");
}

/**
 * Runs start: loads and validates the configuration and starts the service.
 *
 * @param args The arguments after the command name.
 * @param context The environment and the logger.
 * @returns The running service.
 */
async function start(args: readonly string[], context: CliContext): Promise<RunningServer> {
  const { values } = parseArgs({ args: [...args], strict: true, options: { config: { type: "string" } } });
  const path = values.config ?? context.env[CONFIG_PATH_VARIABLE];

  if (path === undefined) {
    throw new Error(`--config or ${CONFIG_PATH_VARIABLE} is required`);
  }

  const operator = await Operator.create(await loadOperatorConfig(resolve(context.cwd, path), context.env));

  return serve(context, (options) => startOperatorServer(operator, options));
}

/**
 * Runs relay-key: writes a new relay signing key to a file readable by the owner only and prints its
 * client_id. The key itself is never printed.
 *
 * @param args The arguments after the command name.
 * @param context Where to write.
 */
async function relayKey(args: readonly string[], context: CliContext): Promise<void> {
  const { values } = parseArgs({ args: [...args], strict: true, options: { out: { type: "string" } } });
  const key = generateRelayKey();

  await writeRelayKey(resolve(context.cwd, required(values, "out")), key);
  context.stdout(clientIdOf(parseRelaySigningKey(key)) + "\n");
}

/**
 * Runs relay: loads and validates the relay configuration and starts the relay.
 *
 * @param args The arguments after the command name.
 * @param context The environment and the logger.
 * @returns The running relay.
 */
async function relay(args: readonly string[], context: CliContext): Promise<RunningServer> {
  const { values } = parseArgs({ args: [...args], strict: true, options: { config: { type: "string" } } });
  const path = values.config ?? context.env[RELAY_CONFIG_PATH_VARIABLE];

  if (path === undefined) {
    throw new Error(`--config or ${RELAY_CONFIG_PATH_VARIABLE} is required`);
  }

  const running = await Relay.create(await loadRelayConfig(resolve(context.cwd, path), context.env));

  return serve(context, (options) => startRelayServer(running, options));
}

/**
 * Runs the command line.
 *
 * @param argv The arguments, without the program name.
 * @param context Where to write and the environment.
 * @returns The running service for start and relay, undefined for keygen, digest and relay-key.
 * @throws {Error} If the command or an option is invalid.
 */
export async function runCli(argv: readonly string[], context: CliContext): Promise<RunningServer | undefined> {
  const [command, ...args] = argv;

  switch (command) {
    case "keygen":
      await keygen(args, context);

      return undefined;
    case "digest":
      await digest(args, context);

      return undefined;
    case "start":
      return start(args, context);
    case "relay-key":
      await relayKey(args, context);

      return undefined;
    case "relay":
      return relay(args, context);
    default:
      throw new Error(USAGE);
  }
}
