/**
 * \file attestation.ts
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

import { credentialTypeId, type JubjubSchnorrSignature } from "@biglup/twdiw-midnight-contract";
import {
  attestationExpiry,
  attestationMessage,
  bytesToHex,
  combinePartials,
  type Deployment,
  deploymentToJson,
  deriveSeed,
  hexToBytes,
  type PartialEvaluation,
  type ResponseRoute,
  verifyAttestationSignature,
  verifyPartial
} from "@biglup/twdiw-midnight-core";

import { ClientError, OperatorFault, type OperatorFailure, type OperatorStage } from "./errors.js";
import type { Holder } from "./holder.js";
import { assertPresentationNonce, presentedPhoneNumber } from "./presentation.js";
import {
  callOperator,
  encodePartial,
  type Fetch,
  openSealedAnswer,
  type OperatorInfo,
  parseInfo,
  parseShare,
  parseSign,
  type PresentationBody,
  type SignAnswer
} from "./wire.js";

/** What the holder keeps after t operators signed: everything the prove circuit needs. */
export interface Attestation {
  /** The 32-byte identifier of the deployment the attestation is for. */
  readonly deploymentId: Uint8Array;
  /** The 32-byte holder secret behind the signed commitment. */
  readonly holderSecret: Uint8Array;
  /** The 32-byte seed derived from the holder's phone number. */
  readonly seed: Uint8Array;
  /** Time, in seconds since the Unix epoch, after which the attestation is no longer accepted. */
  readonly expiry: bigint;
  /** The operator signatures by contract slot, the operator index minus one. Undefined where none was made. */
  readonly signatures: readonly (JubjubSchnorrSignature | undefined)[];
}

/** One operator of a deployment, reached at a base address. */
export interface OperatorEndpoint {
  /** The base address of the operator, such as https://attester.example. */
  readonly url: string;
  /** The operator's index in the deployment, starting from 1. */
  readonly index: number;
}

/** The operators that answered and the deployment they all report. */
export interface OperatorSet {
  /** The deployment every reachable operator reports. */
  readonly deployment: Deployment;
  /** The reachable operators, in the order their addresses were given. */
  readonly endpoints: readonly OperatorEndpoint[];
  /** The operators that could not be used. */
  readonly failures: readonly OperatorFailure[];
}

/** Options of {@link fetchOperatorSet}. */
export interface FetchOperatorSetOptions {
  /** The base addresses of the operators. */
  readonly operators: readonly string[];
  /** The HTTP client. Defaults to the global fetch. */
  readonly fetch?: Fetch;
  /** How long, in milliseconds, each call to an operator may take. Defaults to 15 seconds. */
  readonly timeoutMs?: number;
  /**
   * The identifier of the deployment the caller expects, as 32 bytes of hexadecimal digits. Operators that report
   * another deployment are skipped. Without it, the first operator that answers sets the deployment.
   */
  readonly expectedDeploymentId?: string;
}

/** Options of {@link requestAttestation}. */
export interface AttestationRequest extends FetchOperatorSetOptions {
  /** The holder the presentation is bound to. */
  readonly holder: Holder;
  /** The presentation JWT the wallet made for the nonce of the holder, deployment and request time. */
  readonly presentation: string;
  /** The request time in seconds since the Unix epoch, the one the nonce was computed with. */
  readonly timestamp: number;
  /** Called for each operator that is skipped, as it happens. */
  readonly onFailure?: (failure: OperatorFailure) => void;
}

/**
 * Turns an error of an operator call into a failure record.
 *
 * @param url The base address of the operator.
 * @param stage The step that failed.
 * @param error The error.
 * @returns The failure.
 */
function failureOf(url: string, stage: OperatorStage, error: unknown): OperatorFailure {
  const fault = error instanceof OperatorFault ? error : new OperatorFault("INVALID_ANSWER");

  return { url, stage, reason: fault.reason, ...(fault.error === undefined ? {} : { error: fault.error }) };
}

/**
 * Checks whether two byte strings are equal.
 *
 * @param a The first value.
 * @param b The second value.
 * @returns True if both hold the same bytes.
 */
function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, position) => byte === b[position]);
}

/**
 * Asks every operator for its public configuration and checks that they all report the same deployment, so
 * the published PRF public shares and signing keys used to check their answers are the deployment's own.
 * An operator that cannot be reached, answers with garbage or reports another deployment than the expected
 * one is skipped; when no deployment is expected, one that reports another deployment than the others stops
 * the flow, since the client cannot tell which side is right. Use it before the wallet request, to learn the
 * deployment identifier the presentation nonce needs.
 *
 * @param options The operator addresses, the HTTP client, the call timeout and the expected deployment.
 * @returns The shared deployment and the operators that reported it.
 * @throws {Error} If the expected deployment identifier is not 32 bytes of hexadecimal digits.
 * @throws {ClientError} DEPLOYMENT_MISMATCH if operators disagree, NOT_ENOUGH_OPERATORS if fewer than t answer.
 */
export async function fetchOperatorSet(options: FetchOperatorSetOptions): Promise<OperatorSet> {
  const expected =
    options.expectedDeploymentId === undefined
      ? undefined
      : hexToBytes("Expected deployment id", options.expectedDeploymentId, 32);
  const fetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  const failures: OperatorFailure[] = [];
  const answers = await Promise.all(
    options.operators.map(async (url) => {
      try {
        return {
          url,
          info: parseInfo(await callOperator(fetch, url, "/v1/info", undefined, undefined, options.timeoutMs))
        };
      } catch (error) {
        return { url, failure: failureOf(url, "info", error) };
      }
    })
  );
  const reachable: { url: string; info: OperatorInfo }[] = [];

  for (const answer of answers) {
    if ("failure" in answer) {
      failures.push(answer.failure);
    } else if (expected !== undefined && !bytesEqual(answer.info.deployment.deploymentId, expected)) {
      failures.push({ url: answer.url, stage: "info", reason: "UNEXPECTED_DEPLOYMENT" });
    } else {
      reachable.push(answer);
    }
  }

  const deployment = reachable[0]?.info.deployment;

  if (deployment === undefined) {
    const message =
      failures.length > 0 && failures.every((failure) => failure.reason === "UNEXPECTED_DEPLOYMENT")
        ? "No operator reported the expected deployment"
        : "No operator answered";

    throw new ClientError("NOT_ENOUGH_OPERATORS", message, failures);
  }

  const reference = JSON.stringify(deploymentToJson(deployment));
  const indices = new Set<number>();

  for (const { url, info } of reachable) {
    if (JSON.stringify(deploymentToJson(info.deployment)) !== reference) {
      throw new ClientError("DEPLOYMENT_MISMATCH", "Operators report different deployments", [
        ...failures,
        { url, stage: "info", reason: "DEPLOYMENT_MISMATCH" }
      ]);
    }

    if (info.index > deployment.operators.length || indices.has(info.index)) {
      throw new ClientError("DEPLOYMENT_MISMATCH", "Operators report conflicting indices", [
        ...failures,
        { url, stage: "info", reason: "INDEX_MISMATCH" }
      ]);
    }

    indices.add(info.index);
  }

  if (reachable.length < deployment.threshold) {
    throw new ClientError("NOT_ENOUGH_OPERATORS", "Fewer operators answered than the threshold", failures);
  }

  return {
    deployment,
    endpoints: reachable.map(({ url, info }) => ({ url, index: info.index })),
    failures
  };
}

/** The state of one attestation request while operators are asked in turn. */
class AttestationRun {
  /** The operators skipped so far. */
  readonly failures: OperatorFailure[];
  private readonly set: OperatorSet;
  private readonly request: AttestationRequest;
  private readonly fetch: Fetch;
  private readonly phoneNumber: string;
  private readonly partials = new Map<number, PartialEvaluation>();
  private readonly signatures = new Map<number, JubjubSchnorrSignature>();
  private readonly signTried = new Set<number>();
  private readonly waiting: OperatorEndpoint[];
  private readonly body: PresentationBody;
  private readonly expiry: bigint;

  /**
   * Prepares a request.
   *
   * @param set The operators and their deployment.
   * @param request The holder, presentation and request time.
   * @param fetch The HTTP client.
   * @param phoneNumber The phone number the presentation discloses, used to check the PRF proofs.
   */
  constructor(set: OperatorSet, request: AttestationRequest, fetch: Fetch, phoneNumber: string) {
    this.set = set;
    this.request = request;
    this.fetch = fetch;
    this.phoneNumber = phoneNumber;
    this.failures = [...set.failures];
    this.waiting = [...set.endpoints];
    this.body = {
      presentation: request.presentation,
      holderCommitment: bytesToHex(request.holder.holderCommitment),
      encryptionKey: bytesToHex(request.holder.encryptionKey),
      timestamp: request.timestamp
    };
    this.expiry = BigInt(attestationExpiry(request.timestamp, set.deployment.lifetimeSeconds));
  }

  /**
   * Records a skipped operator.
   *
   * @param failure Which operator was skipped, and why.
   */
  private fail(failure: OperatorFailure): void {
    this.failures.push(failure);
    this.request.onFailure?.(failure);
  }

  /**
   * Calls a route of an operator and opens its answer with the holder's encryption key, for the deployment,
   * the operator's index, the route, the holder commitment and the request time.
   *
   * @param endpoint The operator.
   * @param route The route.
   * @param body The JSON body.
   * @returns The parsed JSON of the opened answer.
   * @throws {OperatorFault} If the call fails, or the answer is malformed, names another operator or does not open.
   */
  private async callSealed(endpoint: OperatorEndpoint, route: ResponseRoute, body: object): Promise<unknown> {
    const answer = await callOperator(
      this.fetch,
      endpoint.url,
      `/v1/${route}`,
      body,
      undefined,
      this.request.timeoutMs
    );

    return openSealedAnswer(answer, endpoint.index, (sealed) =>
      this.request.holder.openResponse(sealed, {
        deploymentId: this.set.deployment.deploymentId,
        operatorIndex: endpoint.index,
        route,
        timestamp: BigInt(this.request.timestamp)
      })
    );
  }

  /**
   * Asks the next waiting operators for their partials and keeps those whose proof checks against the
   * public share the deployment lists for them.
   *
   * @param count How many operators to ask.
   * @returns False if no operator was left to ask.
   */
  private async collectPartials(count: number): Promise<boolean> {
    const asked = this.waiting.splice(0, count);

    const results = await Promise.all(
      asked.map(async (endpoint) => {
        try {
          const partial = parseShare(await this.callSealed(endpoint, "share", this.body));
          const publicShare = this.set.deployment.operators[endpoint.index - 1]?.publicShare;

          if (partial.index !== endpoint.index || publicShare === undefined) {
            throw new OperatorFault("INDEX_MISMATCH");
          }

          if (!verifyPartial(publicShare, this.phoneNumber, partial)) {
            throw new OperatorFault("INVALID_PROOF");
          }

          return partial;
        } catch (error) {
          return failureOf(endpoint.url, "share", error);
        }
      })
    );

    for (const result of results) {
      if ("stage" in result) {
        this.fail(result);
      } else {
        this.partials.set(result.index, result);
      }
    }

    return asked.length > 0;
  }

  /**
   * Checks a signing answer against the seed the holder computed, the expected expiry and the operator's
   * listed signing key.
   *
   * @param endpoint The operator that answered.
   * @param answer The decoded answer.
   * @param seed The seed of the verified partials.
   * @returns The signature.
   * @throws {OperatorFault} If any value disagrees or the signature does not verify.
   */
  private checkSignature(endpoint: OperatorEndpoint, answer: SignAnswer, seed: Uint8Array): JubjubSchnorrSignature {
    const { deployment } = this.set;
    const signingKey = deployment.operators[endpoint.index - 1]?.signingKey;

    if (answer.index !== endpoint.index || signingKey === undefined) {
      throw new OperatorFault("INDEX_MISMATCH");
    }

    if (!bytesEqual(answer.seed, seed)) {
      throw new OperatorFault("SEED_MISMATCH");
    }

    if (answer.expiry !== this.expiry) {
      throw new OperatorFault("EXPIRY_MISMATCH");
    }

    const message = attestationMessage({
      deploymentId: deployment.deploymentId,
      holderCommitment: this.request.holder.holderCommitment,
      seed,
      expiry: this.expiry,
      credentialType: credentialTypeId(deployment.credentialType)
    });

    if (!verifyAttestationSignature(signingKey, message, answer.signature)) {
      throw new OperatorFault("INVALID_SIGNATURE");
    }

    return answer.signature;
  }

  /**
   * Asks operators that gave a valid partial and have not signed yet to sign, with every valid partial.
   *
   * @param count How many operators to ask.
   * @param seed The seed of the verified partials.
   */
  private async collectSignatures(count: number, seed: Uint8Array): Promise<void> {
    const partials = [...this.partials.values()].map(encodePartial);
    const asked = this.set.endpoints
      .filter((endpoint) => this.partials.has(endpoint.index) && !this.signTried.has(endpoint.index))
      .slice(0, count);

    const results = await Promise.all(
      asked.map(async (endpoint) => {
        this.signTried.add(endpoint.index);

        try {
          const answer = parseSign(await this.callSealed(endpoint, "sign", { ...this.body, partials }));

          return { index: endpoint.index, signature: this.checkSignature(endpoint, answer, seed) };
        } catch (error) {
          return failureOf(endpoint.url, "sign", error);
        }
      })
    );

    for (const result of results) {
      if ("stage" in result) {
        this.fail(result);
      } else {
        this.signatures.set(result.index, result.signature);
      }
    }
  }

  /**
   * Runs the request until t operators signed, asking more operators each time some fail.
   *
   * @returns The attestation.
   * @throws {ClientError} NOT_ENOUGH_OPERATORS if the operators run out first.
   */
  async run(): Promise<Attestation> {
    const { threshold, operators } = this.set.deployment;

    for (;;) {
      const needed = threshold - this.signatures.size;

      if (needed <= 0) {
        break;
      }

      const ready = [...this.partials.keys()].filter((index) => !this.signTried.has(index)).length;
      const missing = Math.max(threshold - this.partials.size, needed - ready);

      if (missing > 0) {
        if (!(await this.collectPartials(missing))) {
          throw new ClientError(
            "NOT_ENOUGH_OPERATORS",
            "Fewer operators gave valid answers than the threshold",
            this.failures
          );
        }

        continue;
      }

      await this.collectSignatures(needed, deriveSeed(combinePartials([...this.partials.values()])));
    }

    return {
      deploymentId: Uint8Array.from(this.set.deployment.deploymentId),
      holderSecret: Uint8Array.from(this.request.holder.holderSecret),
      seed: deriveSeed(combinePartials([...this.partials.values()])),
      expiry: this.expiry,
      signatures: operators.map((entry) => this.signatures.get(entry.index))
    };
  }
}

/**
 * Obtains an attestation from t operators of a deployment. The client checks that every operator reports
 * the same deployment and that the presentation carries the holder's own nonce, sends the presentation with the
 * holder's encryption key to t operators for their PRF partials, opens each answer with the holder's secret key
 * and checks each proof against the published public share, asking further operators in place of those that
 * fail. It computes the
 * seed itself, then asks t operators that gave valid partials to sign with all of them, and accepts a
 * signature only if the operator's seed and expiry match and the signature verifies under its listed key.
 * Operators that fail at any step, including those whose answer does not open, are skipped and reported
 * through the failures.
 *
 * @param request The operators, holder, presentation, request time and HTTP client.
 * @returns The attestation.
 * @throws {Error} If the expected deployment identifier is not 32 bytes of hexadecimal digits.
 * @throws {ClientError} If the operators disagree, too few give valid answers, or the presentation is not bound
 * to the holder's nonce or does not disclose a phone number.
 */
export async function requestAttestation(request: AttestationRequest): Promise<Attestation> {
  const fetch = request.fetch ?? globalThis.fetch.bind(globalThis);
  const set = await fetchOperatorSet({
    operators: request.operators,
    fetch,
    ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
    ...(request.expectedDeploymentId === undefined ? {} : { expectedDeploymentId: request.expectedDeploymentId })
  });

  for (const failure of set.failures) {
    request.onFailure?.(failure);
  }

  assertPresentationNonce(
    request.presentation,
    request.holder.nonceFor(set.deployment.deploymentId, request.timestamp)
  );

  const phoneNumber = presentedPhoneNumber(request.presentation, set.deployment.phoneClaim);

  return new AttestationRun(set, request, fetch, phoneNumber).run();
}
