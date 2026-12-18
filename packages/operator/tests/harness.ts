/**
 * \file harness.ts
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

import { credentialTypeId, MAX_OPERATORS, operatorSlots, proofTimeBound } from "@biglup/twdiw-midnight-contract";
import { TwdiwMidnightSimulator } from "@biglup/twdiw-midnight-contract/simulator";
import {
  bytesToHex,
  decodeSignature,
  deploymentToJson,
  type EncryptionKeyPair,
  generateEncryptionKeyPair,
  generateHolderSecret,
  hexToBytes,
  holderCommitment,
  openResponse,
  presentationNonce,
  type ResponseRoute
} from "@biglup/twdiw-midnight-core";
import {
  createPresentation,
  type CredentialOptions,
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
  type GeneratedDeployment,
  generateDeployment,
  generateRelayKey,
  type LogEntry,
  Operator,
  type OperatorConfig,
  parseRelayConfig,
  parseRelaySigningKey,
  Relay,
  type RelaySigningJwk,
  type RunningServer,
  type ShareResult,
  type SignResult,
  startOperatorServer,
  startRelayServer,
  type StatusFetcher
} from "../src/index.js";

/** The fixed time of every test, in seconds since the Unix epoch. */
export const NOW = 1_800_000_000;

/** The audience of the test deployment. */
export const AUDIENCE = "https://verifier.example/api/oidvp/response";

/** The address of the trusted status list key set of the test issuer. */
export const STATUS_KEYS_URL = TEST_ISSUER_BASE + "api/keys";

/** The attestation lifetime of the test deployment: 30 days. */
export const LIFETIME_SECONDS = 30 * 86_400;

/** The app context of test proofs. */
export const APP_CONTEXT = new TextEncoder().encode("faucet-2027-week-12".padEnd(32, "\0"));

/** The binding of the claimant the tests prove with. */
export const BINDING = new Uint8Array(32).fill(5);

/**
 * Generates a test deployment that accepts the fixture issuer.
 *
 * @param count The number of operators n.
 * @param threshold The threshold t.
 * @param audience The audience of the deployment.
 * @returns The deployment and the operator configurations.
 */
export function testDeployment(count: number, threshold: number, audience: string = AUDIENCE): GeneratedDeployment {
  return generateDeployment({
    count,
    threshold,
    acceptedIssuers: [TEST_ISSUER_KEY.did],
    audience,
    statusListKeys: STATUS_KEYS_URL,
    credentialType: DEFAULT_CREDENTIAL_TYPE,
    phoneClaim: DEFAULT_PHONE_CLAIM,
    lifetimeSeconds: LIFETIME_SECONDS,
    basePort: 0
  });
}

/** Serves the fixture issuer's status list and key set from memory. */
export class StatusFixtures {
  /** The status list indexes that are revoked. */
  revokedIndexes: number[] = [];
  /** The group the served status list says it is, so a list for another address can be served. */
  listGroup = "r0";
  /** Whether every download fails, as when the issuer cannot be reached. */
  unavailable = false;
  /** The addresses that were requested, in order. */
  readonly requested: string[] = [];

  /** The downloader to give the operators. */
  readonly fetch: StatusFetcher = (url) => {
    this.requested.push(url);

    if (this.unavailable) {
      return Promise.reject(new Error("Unreachable"));
    }

    if (url === STATUS_KEYS_URL) {
      return Promise.resolve(statusListKeySet());
    }

    if (url === statusListUrl(DEFAULT_CREDENTIAL_TYPE)) {
      return Promise.resolve(
        createStatusList({ revokedIndexes: this.revokedIndexes, group: this.listGroup, now: NOW })
      );
    }

    return Promise.reject(new Error("Not found"));
  };
}

/** Operators running in this process, each with its own HTTP service. */
export interface RunningOperators {
  /** The services in index order. */
  readonly servers: readonly RunningServer[];
  /** The log lines of every operator. */
  readonly logs: LogEntry[];
  /** Stops every service. */
  readonly close: () => Promise<void>;
}

/**
 * Starts one HTTP service per configuration on a free local port, with the fixed clock and the in-memory
 * status fixtures.
 *
 * @param configs The operator configurations.
 * @param status The status fixtures.
 * @returns The running operators.
 */
export async function startOperators(
  configs: readonly OperatorConfig[],
  status: StatusFixtures
): Promise<RunningOperators> {
  const logs: LogEntry[] = [];
  const servers = await Promise.all(
    configs.map(async (config) =>
      startOperatorServer(await Operator.create(config, { fetchStatus: status.fetch, now: () => NOW }), {
        port: 0,
        log: (entry) => logs.push(entry)
      })
    )
  );

  return {
    servers,
    logs,
    close: async () => {
      await Promise.all(servers.map((server) => server.close()));
    }
  };
}

/** A holder ready to ask for an attestation. */
export interface TestHolder {
  /** The identifier of the deployment the holder asks. */
  readonly deploymentId: Uint8Array;
  /** The holder secret. */
  readonly holderSecret: Uint8Array;
  /** The holder commitment. */
  readonly holderCommitment: Uint8Array;
  /** The key pair the operators encrypt their answers to. */
  readonly encryptionKeys: EncryptionKeyPair;
  /** The presentation bound to the commitment. */
  readonly presentation: string;
  /** The request time. */
  readonly timestamp: number;
}

/** What can be changed in a test holder's request. */
export interface HolderOptions {
  /** Options of the issued credential. */
  readonly credential?: CredentialOptions;
  /** The audience the presentation is made for. Defaults to {@link AUDIENCE}. */
  readonly audience?: string;
  /**
   * The nonce of the presentation. Defaults to the nonce of the holder commitment, encryption key and request
   * time.
   */
  readonly nonce?: string;
  /** The request time. Defaults to {@link NOW}. */
  readonly timestamp?: number;
  /** The key pair the operators encrypt their answers to. Defaults to a fresh one. */
  readonly encryptionKeys?: EncryptionKeyPair;
  /** How many copies of the credential the presentation carries. Defaults to 1. */
  readonly credentialCount?: number;
}

/**
 * Creates a holder and a presentation of a fixture phone number card bound to its commitment and encryption key.
 *
 * @param deployment The deployment.
 * @param options What to change from a valid request.
 * @returns The holder.
 */
export function testHolder(deployment: GeneratedDeployment, options: HolderOptions = {}): TestHolder {
  const { deploymentId } = deployment.deployment;
  const holderSecret = generateHolderSecret();
  const commitment = holderCommitment(holderSecret);
  const encryptionKeys = options.encryptionKeys ?? generateEncryptionKeyPair();
  const timestamp = options.timestamp ?? NOW;
  const nonce =
    options.nonce ?? presentationNonce(commitment, encryptionKeys.publicKey, deploymentId, BigInt(timestamp));
  const presentation = createPresentation({
    credentials: Array.from({ length: options.credentialCount ?? 1 }, () =>
      issueCredential({ now: NOW, ...options.credential })
    ),
    audience: options.audience ?? AUDIENCE,
    nonce,
    now: NOW
  });

  return { deploymentId, holderSecret, holderCommitment: commitment, encryptionKeys, presentation, timestamp };
}

/**
 * Builds the body of a share request for a holder.
 *
 * @param holder The holder.
 * @returns The JSON body.
 */
export function shareBody(holder: TestHolder): Record<string, unknown> {
  return {
    presentation: holder.presentation,
    holderCommitment: bytesToHex(holder.holderCommitment),
    encryptionKey: bytesToHex(holder.encryptionKeys.publicKey),
    timestamp: holder.timestamp
  };
}

/**
 * Opens a sealed answer of /v1/share or /v1/sign with the holder's secret key, for the operator index the
 * answer names in the clear.
 *
 * @param holder The holder the answer is encrypted to.
 * @param route The route that answered.
 * @param body The parsed answer.
 * @returns The parsed plaintext.
 * @throws {Error} If the answer does not open.
 */
export function openAnswer(holder: TestHolder, route: ResponseRoute, body: Record<string, unknown>): unknown {
  const plaintext = openResponse({
    deploymentId: holder.deploymentId,
    operatorIndex: Number(body["index"]),
    route,
    holderCommitment: holder.holderCommitment,
    timestamp: BigInt(holder.timestamp),
    ephemeralKey: hexToBytes("Ephemeral key", String(body["ephemeralKey"]), 32),
    ciphertext: hexToBytes("Ciphertext", String(body["ciphertext"]), String(body["ciphertext"]).length / 2),
    secretKey: holder.encryptionKeys.secretKey
  });

  return JSON.parse(new TextDecoder().decode(plaintext));
}

/** An answer of an operator. */
export interface Answer {
  /** The HTTP status. */
  readonly status: number;
  /** The body text. */
  readonly text: string;
  /** The parsed JSON body. */
  readonly body: Record<string, unknown>;
  /** The x-request-id header. */
  readonly requestId: string | null;
}

/**
 * Sends a request to an operator on the local machine.
 *
 * @param server The operator service.
 * @param path The path.
 * @param body The JSON body, or undefined for a GET.
 * @returns The answer.
 */
export async function call(server: RunningServer, path: string, body?: unknown): Promise<Answer> {
  const response = await fetch(
    server.url + path,
    body === undefined
      ? {}
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
  );
  const text = await response.text();

  return {
    status: response.status,
    text,
    body: JSON.parse(text) as Record<string, unknown>,
    requestId: response.headers.get("x-request-id")
  };
}

/**
 * Collects the partials of the given operators for a holder and opens them.
 *
 * @param servers The operator services.
 * @param holder The holder.
 * @returns The partials, in the order of the services.
 */
export async function collectPartials(
  servers: readonly RunningServer[],
  holder: TestHolder
): Promise<Record<string, unknown>[]> {
  return Promise.all(
    servers.map(async (server) => {
      const answer = await call(server, "/v1/share", shareBody(holder));

      if (answer.status !== 200) {
        throw new Error(`Share failed with ${String(answer.body["error"])}`);
      }

      return openAnswer(holder, "share", answer.body) as ShareResult & Record<string, unknown>;
    })
  );
}

/**
 * Runs the whole attestation flow for a holder with the given operators: every one returns its partial, and
 * every one signs with all the partials.
 *
 * @param servers The operator services that take part.
 * @param holder The holder.
 * @returns The opened answers of /v1/sign, in the order of the services.
 */
export async function attest(servers: readonly RunningServer[], holder: TestHolder): Promise<SignResult[]> {
  const partials = await collectPartials(servers, holder);

  return Promise.all(
    servers.map(async (server) => {
      const answer = await call(server, "/v1/sign", { ...shareBody(holder), partials });

      if (answer.status !== 200) {
        throw new Error(`Sign failed with ${String(answer.body["error"])}`);
      }

      return openAnswer(holder, "sign", answer.body) as SignResult;
    })
  );
}

/**
 * Deploys the contract simulator for a deployment and proves with the attestation the operators signed.
 *
 * @param deployment The deployment.
 * @param holder The holder.
 * @param signed The opened answers of /v1/sign of at least t operators.
 * @returns The disclosed nullifier.
 */
export async function proveWithContract(
  deployment: GeneratedDeployment,
  holder: TestHolder,
  signed: readonly SignResult[]
): Promise<Uint8Array> {
  const [first] = signed;

  if (first === undefined) {
    throw new Error("No signatures");
  }

  const signatures = Array.from({ length: MAX_OPERATORS }, (_, slot) => {
    const answer = signed.find((candidate) => candidate.index === slot + 1);

    return answer === undefined ? undefined : decodeSignature(answer.signature);
  });
  const simulator = await TwdiwMidnightSimulator.deploy(
    {
      keys: operatorSlots(deployment.deployment.operators.map((entry) => entry.signingKey)),
      count: BigInt(deployment.deployment.operators.length),
      threshold: BigInt(deployment.deployment.threshold),
      credentialType: credentialTypeId(deployment.deployment.credentialType),
      deploymentId: deployment.deployment.deploymentId
    },
    {
      holderSecret: holder.holderSecret,
      seed: new Uint8Array(Buffer.from(first.seed, "hex")),
      expiry: BigInt(first.expiry),
      signatures
    }
  );
  const { output } = await simulator.prove(APP_CONTEXT, BINDING, proofTimeBound(BigInt(NOW)), NOW);

  return output.nullifier;
}

/** The address wallets reach the test relay at. Tests send its requests to the local service instead. */
export const RELAY_PUBLIC_URL = "https://relay.example";

/** The session lifetime of the test relay, in seconds. */
export const RELAY_LIFETIME_SECONDS = 120;

/** How long, in seconds, a session of the test relay lives before the wallet fetches its request object. */
export const RELAY_IDLE_SECONDS = 30;

/** A relay running in this process with a clock the test moves. */
export interface TestRelay {
  /** The signing key of the relay, generated for the test. */
  readonly key: RelaySigningJwk;
  /** The client_id of the relay, which is the deployment audience. */
  readonly clientId: string;
  /** The deployment whose audience is the relay. */
  readonly deployment: GeneratedDeployment;
  /** The relay. */
  readonly relay: Relay;
  /** The HTTP service of the relay. */
  readonly server: RunningServer;
  /** The log lines of the relay. */
  readonly logs: LogEntry[];
  /** The time the relay reads, in seconds since the Unix epoch. Starts at {@link NOW}. */
  readonly clock: { now: number };
}

/**
 * Starts a relay on a free local port, for a new deployment whose audience is the relay's client_id.
 *
 * @param count The number of operators n.
 * @param threshold The threshold t.
 * @param change Members of the relay configuration to add or replace.
 * @returns The relay.
 */
export async function startTestRelay(
  count = 1,
  threshold = 1,
  change: Record<string, unknown> = {}
): Promise<TestRelay> {
  const key = generateRelayKey();
  const clientId = clientIdOf(parseRelaySigningKey(key));
  const deployment = testDeployment(count, threshold, clientId);
  const clock = { now: NOW };
  const logs: LogEntry[] = [];
  const config = parseRelayConfig({
    signingKey: key,
    publicUrl: RELAY_PUBLIC_URL,
    sessionLifetimeSeconds: RELAY_LIFETIME_SECONDS,
    sessionIdleSeconds: RELAY_IDLE_SECONDS,
    deployment: deploymentToJson(deployment.deployment),
    ...change
  });
  const relay = await Relay.create(config, { now: () => clock.now });
  const server = await startRelayServer(relay, { port: 0, log: (entry) => logs.push(entry) });

  return { key, clientId, deployment, relay, server, logs, clock };
}

/**
 * Maps an address of the relay's public origin to the local service.
 *
 * @param server The relay service.
 * @param address An address under {@link RELAY_PUBLIC_URL}.
 * @returns The same path on the local service.
 */
export function localAddress(server: RunningServer, address: string): string {
  const url = new URL(address);

  if (url.origin !== RELAY_PUBLIC_URL) {
    throw new Error("Not an address of the relay");
  }

  return server.url + url.pathname;
}

/**
 * Decodes the payload of a JWT without checking it.
 *
 * @param jwt The JWT.
 * @returns The payload.
 */
export function jwtPayload(jwt: string): Record<string, unknown> {
  return JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
}

/** What the simulated wallet changes in its answer. */
export interface WalletOptions {
  /** Options of the issued credential. */
  readonly credential?: CredentialOptions;
  /** The audience to put in the presentation. Defaults to the client_id of the request. */
  readonly audience?: string;
  /** The nonce to put in the presentation. Defaults to the nonce of the request. */
  readonly nonce?: string;
}

/** What the simulated wallet did. */
export interface WalletRun {
  /** The request object it fetched. */
  readonly requestObject: string;
  /** The presentation it posted. */
  readonly presentation: string;
  /** The HTTP status of the answer to its post. */
  readonly status: number;
  /** The parsed answer to its post. */
  readonly body: Record<string, unknown>;
}

/**
 * Plays the wallet app: opens the link, fetches the request object, makes a presentation of a fixture phone
 * number card for its client_id and nonce, and posts it with direct_post to its response_uri, over loopback.
 *
 * @param server The relay service.
 * @param link The link the holder client shows.
 * @param options What to change in the answer.
 * @returns What the wallet did.
 */
export async function simulateWallet(
  server: RunningServer,
  link: string,
  options: WalletOptions = {}
): Promise<WalletRun> {
  const requestUri = new URL(link).searchParams.get("request_uri") ?? "";
  const requestObject = await (await fetch(localAddress(server, requestUri))).text();
  const request = jwtPayload(requestObject);
  const presentation = createPresentation({
    credentials: [issueCredential({ now: NOW, ...options.credential })],
    audience: options.audience ?? String(request["client_id"]),
    nonce: options.nonce ?? String(request["nonce"]),
    now: NOW
  });
  const form = new URLSearchParams({
    state: String(request["state"]),
    vp_token: presentation,
    presentation_submission: JSON.stringify({ id: "submission", definition_id: "definition", descriptor_map: [] })
  });
  const response = await fetch(localAddress(server, String(request["response_uri"])), {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: form.toString()
  });

  return {
    requestObject,
    presentation,
    status: response.status,
    body: (await response.json()) as Record<string, unknown>
  };
}
