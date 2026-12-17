/**
 * \file operator.ts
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

import { credentialTypeId } from "@biglup/twdiw-midnight-contract";
import {
  attestationMessage,
  combinePartials,
  deriveSeed,
  evaluatePartial,
  type PartialEvaluation,
  signAttestation,
  verifyPartial
} from "@biglup/twdiw-midnight-core";
import { init } from "@biglup/twdiw-verify";

import { type DeploymentJson, deploymentToJson, type OperatorConfig, SECONDS_PER_DAY } from "./config.js";
import { bytesToHex, encodeDleqProof, encodeSignature, hexToPoint, hexToScalar, pointToHex } from "./encoding.js";
import { OperatorError } from "./errors.js";
import type { EncodedPartial, ShareResponse, SignRequest, SignResponse } from "./requests.js";
import { fetchStatusText, type StatusFetcher } from "./status.js";
import { type PresentationRequest, verifyPhoneNumberCard } from "./verification.js";

/** What an operator depends on besides its configuration. */
export interface OperatorOptions {
  /** Downloads status lists and their key set. Defaults to {@link fetchStatusText}. */
  readonly fetchStatus?: StatusFetcher;
  /** Returns the current time in seconds since the Unix epoch. Defaults to the system clock. */
  readonly now?: () => number;
}

/** The answer of GET /v1/info: the public configuration of the operator. */
export interface InfoResponse {
  /** The operator's own index. */
  readonly index: number;
  /** The clock skew the operator accepts, in seconds. */
  readonly clockSkewSeconds: number;
  /** The credential type identifier the contract stores, as 32 bytes of hexadecimal digits. */
  readonly credentialTypeId: string;
  /** The deployment the operator belongs to. */
  readonly deployment: DeploymentJson;
}

/**
 * Computes the expiry of an attestation: the request time plus the lifetime, rounded down to a whole day in
 * UTC. Every operator computes it from the same request time, which the presentation nonce binds, so the t
 * operators of one request sign the same message. Rounding to a day keeps the expiry from telling when within
 * that day the attestation was made.
 *
 * @param timestamp The validated request time in seconds since the Unix epoch.
 * @param lifetimeSeconds The attestation lifetime in seconds.
 * @returns The expiry in seconds since the Unix epoch.
 */
export function attestationExpiry(timestamp: number, lifetimeSeconds: number): number {
  return Math.floor((timestamp + lifetimeSeconds) / SECONDS_PER_DAY) * SECONDS_PER_DAY;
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
 * One attester. It verifies phone number card presentations, returns its share of the threshold PRF with a
 * proof, and signs attestations once at least t operators' partials agree. It keeps nothing between
 * requests: the phone number lives only in the call that verified it.
 */
export class Operator {
  /** The validated configuration the operator runs with. */
  readonly config: OperatorConfig;
  private readonly fetchStatus: StatusFetcher;
  private readonly now: () => number;

  /**
   * Creates an operator. Use {@link Operator.create}, which also loads the verifier.
   *
   * @param config The validated configuration.
   * @param options The status downloader and the clock.
   */
  private constructor(config: OperatorConfig, options: OperatorOptions) {
    this.config = config;
    this.fetchStatus = options.fetchStatus ?? fetchStatusText;
    this.now = options.now ?? systemTime;
  }

  /**
   * Loads the twdiw-verify module and creates an operator.
   *
   * @param config The validated configuration.
   * @param options The status downloader and the clock.
   * @returns The operator.
   */
  static async create(config: OperatorConfig, options: OperatorOptions = {}): Promise<Operator> {
    await init();

    return new Operator(config, options);
  }

  /**
   * Describes the public configuration of the operator.
   *
   * @returns The public configuration.
   */
  info(): InfoResponse {
    return {
      index: this.config.index,
      clockSkewSeconds: this.config.clockSkewSeconds,
      credentialTypeId: bytesToHex(credentialTypeId(this.config.deployment.credentialType)),
      deployment: deploymentToJson(this.config.deployment)
    };
  }

  /**
   * Verifies a presentation and returns the operator's PRF partial on its phone number with a DLEQ proof.
   *
   * @param request The presentation, the holder commitment and the request time.
   * @returns The partial.
   * @throws {OperatorError} If the presentation is refused.
   */
  async share(request: PresentationRequest): Promise<ShareResponse> {
    const partial = await this.ownPartial(request);

    return { index: partial.index, partial: pointToHex(partial.point), dleqProof: encodeDleqProof(partial.proof) };
  }

  /**
   * Verifies a presentation again, checks the partials of at least t distinct operators including its own,
   * combines them into the seed and signs the attestation message over (deployment id, holder commitment,
   * seed, expiry, credential type).
   *
   * @param request The presentation, the holder commitment, the request time and the partials.
   * @returns The signature, the seed and the expiry.
   * @throws {OperatorError} If the presentation or a partial is refused, or there are too few partials.
   */
  async sign(request: SignRequest): Promise<SignResponse> {
    const { deployment } = this.config;
    const own = await this.ownPartial(request);
    const indices = new Set<number>();

    for (const partial of request.partials) {
      if (partial.index < 1 || partial.index > deployment.operators.length) {
        throw new OperatorError("PARTIAL_UNKNOWN_INDEX", String(partial.index));
      }

      if (indices.has(partial.index)) {
        throw new OperatorError("PARTIAL_DUPLICATE", String(partial.index));
      }

      indices.add(partial.index);
    }

    if (indices.size < deployment.threshold) {
      throw new OperatorError("PARTIALS_BELOW_THRESHOLD");
    }

    if (!indices.has(own.index)) {
      throw new OperatorError("OWN_PARTIAL_MISSING");
    }

    const phoneNumber = own.phoneNumber;
    const partials = request.partials.map((encoded) => this.checkPartial(encoded, phoneNumber));
    const seed = deriveSeed(combinePartials(partials));
    const expiry = attestationExpiry(request.timestamp, deployment.lifetimeSeconds);
    const message = attestationMessage({
      deploymentId: deployment.deploymentId,
      holderCommitment: request.holderCommitment,
      seed,
      expiry: BigInt(expiry),
      credentialType: credentialTypeId(deployment.credentialType)
    });

    return {
      index: this.config.index,
      signature: encodeSignature(signAttestation(this.config.signingSecretKey, message)),
      seed: bytesToHex(seed),
      expiry
    };
  }

  /**
   * Verifies a presentation and evaluates the operator's own partial on its phone number.
   *
   * @param request The presentation, the holder commitment and the request time.
   * @returns The partial with the phone number it was computed on.
   * @throws {OperatorError} If the presentation is refused.
   */
  private async ownPartial(request: PresentationRequest): Promise<PartialEvaluation & { phoneNumber: string }> {
    const phoneNumber = await verifyPhoneNumberCard(request, this.config, this.fetchStatus, this.now());
    const partial = evaluatePartial({ index: this.config.index, value: this.config.keyShare }, phoneNumber);

    return { ...partial, phoneNumber };
  }

  /**
   * Decodes a partial and checks its DLEQ proof against the operator's published public share.
   *
   * @param encoded The partial as JSON.
   * @param phoneNumber The verified phone number.
   * @returns The partial.
   * @throws {OperatorError} PARTIAL_INVALID if the partial does not decode or its proof is invalid.
   */
  private checkPartial(encoded: EncodedPartial, phoneNumber: string): PartialEvaluation {
    const entry = this.config.deployment.operators[encoded.index - 1];
    let partial: PartialEvaluation;

    try {
      partial = {
        index: encoded.index,
        point: hexToPoint("Partial", encoded.partial),
        proof: {
          challenge: hexToScalar("Challenge", encoded.dleqProof.challenge),
          response: hexToScalar("Response", encoded.dleqProof.response)
        }
      };
    } catch {
      throw new OperatorError("PARTIAL_INVALID", String(encoded.index));
    }

    if (entry === undefined || !verifyPartial(entry.publicShare, phoneNumber, partial)) {
      throw new OperatorError("PARTIAL_INVALID", String(encoded.index));
    }

    return partial;
  }
}
