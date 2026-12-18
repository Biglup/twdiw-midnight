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

import { credentialTypeId, type HolderPrivateState, operatorSlots } from "@biglup/twdiw-midnight-contract";
import { TwdiwMidnightSimulator } from "@biglup/twdiw-midnight-contract/simulator";
import { bytesToHex, GENERATOR, hexToBytes, pointToHex, sealResponse } from "@biglup/twdiw-midnight-core";
import { createPresentation, type CredentialOptions, issueCredential } from "@biglup/twdiw-midnight-fixtures";
import type { GeneratedDeployment } from "@biglup/twdiw-midnight-operator";
import { AUDIENCE, NOW } from "@biglup/twdiw-midnight-operator/testing";

import {
  type Attestation,
  type Fetch,
  type Holder,
  type ProveProviders,
  type ProvingContract,
  witnessesFor
} from "../src/index.js";

/** The identifier the simulated contract handle reads its private state from. */
export const PRIVATE_STATE_ID = "holder";

/** The modulus of the field the Jubjub coordinates live in. */
const FIELD_MODULUS = 0x73eda753299d7d483339d80809a1d80553bda402fffe5bfeffffffff00000001n;

/** The generator plus the point of order two, as hexadecimal: on the curve, but with a small-order component. */
export const MIXED_POINT_HEX = pointToHex({ x: FIELD_MODULUS - GENERATOR.x, y: FIELD_MODULUS - GENERATOR.y });

/**
 * Makes a presentation of a fixture phone number card bound to a holder's nonce for a deployment.
 *
 * @param deployment The deployment.
 * @param holder The holder.
 * @param credential Options of the issued credential.
 * @returns The presentation JWT.
 */
export function presentationFor(
  deployment: GeneratedDeployment,
  holder: Holder,
  credential: CredentialOptions = {}
): string {
  return createPresentation({
    credentials: [issueCredential({ now: NOW, ...credential })],
    audience: AUDIENCE,
    nonce: holder.nonceFor(deployment.deployment.deploymentId, NOW),
    now: NOW
  });
}

/**
 * Reads the address a fetch call was made to.
 *
 * @param input The first argument of fetch.
 * @returns The address.
 */
function requestUrl(input: Parameters<Fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }

  return input instanceof URL ? input.href : input.url;
}

/** One change a test makes to the answers of the operators. */
export interface Tamper {
  /** The base address of the operator whose answers change. */
  readonly url: string;
  /** The route whose answers change, such as /v1/share. */
  readonly path: string;
  /** Rewrites the parsed JSON answer, opened first when it is sealed. */
  readonly change: (body: Record<string, unknown>) => Record<string, unknown>;
  /** The key a sealed answer is sealed to again after the change. Defaults to the holder's own key. */
  readonly recipientKey?: Uint8Array;
}

/** What the recording fetch needs to open and seal again the answers of /v1/share and /v1/sign. */
export interface ResponseKeys {
  /** The holder the answers are sealed to. */
  readonly holder: Holder;
  /** The identifier of the deployment the answers are bound to. */
  readonly deploymentId: Uint8Array;
}

/**
 * Rewrites an answer of an operator the way a dishonest operator could: a sealed answer is opened with the
 * holder's key, changed, and sealed again for the same context, to the holder's key or to another one.
 *
 * @param tamper The change.
 * @param body The parsed answer.
 * @param request The JSON body of the request.
 * @param keys The holder and the deployment, needed for a sealed answer.
 * @returns The changed answer.
 * @throws {Error} If the answer is sealed and no keys were given.
 */
function rewrite(
  tamper: Tamper,
  body: Record<string, unknown>,
  request: Record<string, unknown>,
  keys: ResponseKeys | undefined
): Record<string, unknown> {
  if (typeof body["ciphertext"] !== "string") {
    return tamper.change(body);
  }

  if (keys === undefined) {
    throw new Error("A sealed answer needs the response keys");
  }

  const route = tamper.path === "/v1/sign" ? "sign" : "share";
  const ciphertext = body["ciphertext"];
  const context = {
    deploymentId: keys.deploymentId,
    operatorIndex: Number(body["index"]),
    route,
    timestamp: BigInt(Number(request["timestamp"]))
  } as const;
  const plaintext = keys.holder.openResponse(
    {
      ephemeralKey: hexToBytes("Ephemeral key", String(body["ephemeralKey"]), 32),
      ciphertext: hexToBytes("Ciphertext", ciphertext, ciphertext.length / 2)
    },
    context
  );
  const changed = tamper.change(JSON.parse(new TextDecoder().decode(plaintext)) as Record<string, unknown>);
  const sealed = sealResponse({
    ...context,
    holderCommitment: keys.holder.holderCommitment,
    recipientKey: tamper.recipientKey ?? keys.holder.encryptionKey,
    plaintext: new TextEncoder().encode(JSON.stringify(changed))
  });

  return {
    index: body["index"],
    ephemeralKey: bytesToHex(sealed.ephemeralKey),
    ciphertext: bytesToHex(sealed.ciphertext)
  };
}

/** A fetch that records the addresses it was called with and can rewrite answers or fail. */
export interface RecordingFetch {
  /** The fetch to give the client. */
  readonly fetch: Fetch;
  /** The addresses requested, in order. */
  readonly requested: string[];
}

/**
 * Wraps the global fetch so tests can rewrite operator answers and simulate unreachable operators without
 * contacting anything but the operators running in this process.
 *
 * @param tampers The answers to rewrite.
 * @param unreachable Base addresses that fail as if nothing listened there.
 * @param hanging Full addresses whose calls never answer and fail only when aborted.
 * @param keys The holder and the deployment, needed to rewrite sealed answers.
 * @returns The fetch and the record of its calls.
 */
export function recordingFetch(
  tampers: readonly Tamper[] = [],
  unreachable: readonly string[] = [],
  hanging: readonly string[] = [],
  keys?: ResponseKeys
): RecordingFetch {
  const requested: string[] = [];
  const fetch: Fetch = async (input, init) => {
    const url = requestUrl(input);

    requested.push(url);

    if (unreachable.some((base) => url.startsWith(base))) {
      throw new TypeError("fetch failed");
    }

    if (hanging.includes(url)) {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new TypeError("aborted"));
        });
      });
    }

    const response = await globalThis.fetch(input, init);
    const tamper = tampers.find((candidate) => url === candidate.url + candidate.path);

    if (tamper === undefined) {
      return response;
    }

    const request = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    const body = rewrite(tamper, (await response.json()) as Record<string, unknown>, request, keys);

    return new Response(JSON.stringify(body), { status: response.status, headers: response.headers });
  };

  return { fetch, requested };
}

/** The contract simulator behind the interface proveForApp takes. */
export interface SimulatedContract {
  /** The contract handle. */
  readonly contract: ProvingContract;
  /** The providers the handle reads its private state from. */
  readonly providers: ProveProviders;
  /** The private states stored, by contract address and identifier. */
  readonly states: Map<string, HolderPrivateState>;
}

/**
 * Deploys the contract simulator for a deployment and exposes it as a deployed contract handle with an
 * in-memory private state provider, the way Midnight.js would on a network.
 *
 * @param deployment The deployment.
 * @param attestation The attestation used as the initial private state.
 * @returns The handle and its providers.
 */
export async function simulatedContract(
  deployment: GeneratedDeployment,
  attestation: Attestation
): Promise<SimulatedContract> {
  const simulator = await TwdiwMidnightSimulator.deploy(
    {
      keys: operatorSlots(deployment.deployment.operators.map((entry) => entry.signingKey)),
      count: BigInt(deployment.deployment.operators.length),
      threshold: BigInt(deployment.deployment.threshold),
      credentialType: credentialTypeId(deployment.deployment.credentialType),
      deploymentId: deployment.deployment.deploymentId
    },
    witnessesFor(attestation)
  );
  const states = new Map<string, HolderPrivateState>();
  let calls = 0;

  return {
    states,
    providers: {
      privateStateProvider: {
        forContract: (address) => ({
          set: (id, state) => {
            states.set(`${address}/${id}`, state);

            return Promise.resolve();
          }
        })
      }
    },
    contract: {
      contractAddress: simulator.address,
      callTx: {
        prove: async (appContext, binding, validUntil) => {
          const state = states.get(`${simulator.address}/${PRIVATE_STATE_ID}`);

          if (state === undefined) {
            throw new Error("No private state");
          }

          simulator.privateState = state;

          const { output } = await simulator.prove(appContext, binding, validUntil, NOW);

          calls += 1;

          return { public: { txId: `tx-${String(calls)}` }, private: { result: output } };
        }
      }
    }
  };
}
