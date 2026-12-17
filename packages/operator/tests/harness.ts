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
import {
  bytesToHex,
  decodeSignature,
  generateHolderSecret,
  holderCommitment,
  presentationNonce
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

import { TwdiwMidnightSimulator } from "../../contract/tests/twdiw-midnight.simulator.js";
import {
  type GeneratedDeployment,
  generateDeployment,
  type LogEntry,
  Operator,
  type OperatorConfig,
  type RunningServer,
  type SignResponse,
  startOperatorServer,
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

/**
 * Generates a test deployment that accepts the fixture issuer.
 *
 * @param count The number of operators n.
 * @param threshold The threshold t.
 * @returns The deployment and the operator configurations.
 */
export function testDeployment(count: number, threshold: number): GeneratedDeployment {
  return generateDeployment({
    count,
    threshold,
    acceptedIssuers: [TEST_ISSUER_KEY.did],
    audience: AUDIENCE,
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
  /** The holder secret. */
  readonly holderSecret: Uint8Array;
  /** The holder commitment. */
  readonly holderCommitment: Uint8Array;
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
  /** The nonce of the presentation. Defaults to the nonce of the holder commitment and request time. */
  readonly nonce?: string;
  /** The request time. Defaults to {@link NOW}. */
  readonly timestamp?: number;
}

/**
 * Creates a holder and a presentation of a fixture phone number card bound to its commitment.
 *
 * @param deployment The deployment.
 * @param options What to change from a valid request.
 * @returns The holder.
 */
export function testHolder(deployment: GeneratedDeployment, options: HolderOptions = {}): TestHolder {
  const holderSecret = generateHolderSecret();
  const commitment = holderCommitment(holderSecret);
  const timestamp = options.timestamp ?? NOW;
  const nonce = options.nonce ?? presentationNonce(commitment, deployment.deployment.deploymentId, BigInt(timestamp));
  const presentation = createPresentation({
    credentials: [issueCredential({ now: NOW, ...options.credential })],
    audience: options.audience ?? AUDIENCE,
    nonce,
    now: NOW
  });

  return { holderSecret, holderCommitment: commitment, presentation, timestamp };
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
    timestamp: holder.timestamp
  };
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
 * Collects the partials of the given operators for a holder.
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

      return answer.body;
    })
  );
}

/**
 * Runs the whole attestation flow for a holder with the given operators: every one returns its partial, and
 * every one signs with all the partials.
 *
 * @param servers The operator services that take part.
 * @param holder The holder.
 * @returns The answers of /v1/sign, in the order of the services.
 */
export async function attest(servers: readonly RunningServer[], holder: TestHolder): Promise<SignResponse[]> {
  const partials = await collectPartials(servers, holder);

  return Promise.all(
    servers.map(async (server) => {
      const answer = await call(server, "/v1/sign", { ...shareBody(holder), partials });

      if (answer.status !== 200) {
        throw new Error(`Sign failed with ${String(answer.body["error"])}`);
      }

      return answer.body as unknown as SignResponse;
    })
  );
}

/**
 * Deploys the contract simulator for a deployment and proves with the attestation the operators signed.
 *
 * @param deployment The deployment.
 * @param holder The holder.
 * @param signed The answers of /v1/sign of at least t operators.
 * @returns The disclosed nullifier.
 */
export async function proveWithContract(
  deployment: GeneratedDeployment,
  holder: TestHolder,
  signed: readonly SignResponse[]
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
  const { output } = await simulator.prove(APP_CONTEXT, proofTimeBound(BigInt(NOW)), NOW);

  return output.nullifier;
}
