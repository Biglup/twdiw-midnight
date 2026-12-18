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
  attestationExpiry,
  attestationMessage,
  bytesToHex,
  combinePartials,
  type DeploymentJson,
  deploymentToJson,
  deriveSeed,
  encodeDleqProof,
  encodeSignature,
  evaluatePartial,
  hexToPoint,
  hexToScalar,
  type PartialEvaluation,
  pointToHex,
  type ResponseRoute,
  type SealedResponse,
  sealResponse,
  signAttestation,
  verifyPartial
} from "@biglup/twdiw-midnight-core";
import { init } from "@biglup/twdiw-verify";

import type { OperatorConfig } from "./config.js";
import { isWasmTrap, OperatorError } from "./errors.js";
import type { EncodedPartial, SealedAnswer, ShareResult, SignRequest, SignResult } from "./requests.js";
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
 * Reads the current time from the system clock.
 *
 * @returns Seconds since the Unix epoch.
 */
function systemTime(): number {
  return Math.floor(Date.now() / 1000);
}

/**
 * One attester. It verifies phone number card presentations, returns its share of the threshold PRF with a
 * proof, and signs attestations once at least t operators' partials agree. Both answers are encrypted to the
 * encryption key the presentation nonce commits to, so only the holder whose wallet signed that nonce can
 * read them. It keeps nothing between requests: the phone number lives only in the call that verified it.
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
   * Verifies a presentation and returns the operator's PRF partial on its phone number with a DLEQ proof,
   * encrypted to the holder's encryption key.
   *
   * @param request The presentation, the holder commitment, the encryption key and the request time.
   * @returns The sealed partial.
   * @throws {OperatorError} If the presentation is refused.
   */
  async share(request: PresentationRequest): Promise<SealedAnswer> {
    const partial = await this.ownPartial(request);
    const result: ShareResult = {
      index: partial.index,
      partial: pointToHex(partial.point),
      dleqProof: encodeDleqProof(partial.proof)
    };

    return this.seal(request, "share", result);
  }

  /**
   * Verifies a presentation again, checks the partials of at least t distinct operators including its own,
   * combines them into the seed and signs the attestation message over (deployment id, holder commitment,
   * seed, expiry, credential type). The partial submitted under its own index is replaced by the one it evaluates
   * itself, so the seed it signs always holds its own share. The signature, the seed and the expiry are
   * encrypted to the holder's encryption key.
   *
   * @param request The presentation, the holder commitment, the encryption key, the request time and the partials.
   * @returns The sealed signature, seed and expiry.
   * @throws {OperatorError} If the presentation or a partial is refused, or there are too few partials.
   */
  async sign(request: SignRequest): Promise<SealedAnswer> {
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

    const { phoneNumber, ...ownPartial } = own;
    const partials = request.partials.map((encoded) =>
      encoded.index === ownPartial.index ? ownPartial : this.checkPartial(encoded, phoneNumber)
    );
    const seed = deriveSeed(combinePartials(partials));
    const expiry = attestationExpiry(request.timestamp, deployment.lifetimeSeconds);
    const message = attestationMessage({
      deploymentId: deployment.deploymentId,
      holderCommitment: request.holderCommitment,
      seed,
      expiry: BigInt(expiry),
      credentialType: credentialTypeId(deployment.credentialType)
    });

    const result: SignResult = {
      index: this.config.index,
      signature: encodeSignature(signAttestation(this.config.signingSecretKey, message)),
      seed: bytesToHex(seed),
      expiry
    };

    return this.seal(request, "sign", result);
  }

  /**
   * Encrypts the JSON of a result to the encryption key of a request, bound to the deployment, the operator
   * index, the route, the holder commitment and the request time.
   *
   * @param request The request the result answers.
   * @param route The route that answers.
   * @param result The result.
   * @returns The sealed answer.
   * @throws {OperatorError} INVALID_REQUEST if the encryption key is of low order.
   */
  private seal(request: PresentationRequest, route: ResponseRoute, result: ShareResult | SignResult): SealedAnswer {
    let sealed: SealedResponse;

    try {
      sealed = sealResponse({
        deploymentId: this.config.deployment.deploymentId,
        operatorIndex: this.config.index,
        route,
        holderCommitment: request.holderCommitment,
        timestamp: BigInt(request.timestamp),
        recipientKey: request.encryptionKey,
        plaintext: new TextEncoder().encode(JSON.stringify(result))
      });
    } catch {
      throw new OperatorError("INVALID_REQUEST", "encryptionKey");
    }

    return {
      index: this.config.index,
      ephemeralKey: bytesToHex(sealed.ephemeralKey),
      ciphertext: bytesToHex(sealed.ciphertext)
    };
  }

  /**
   * Verifies a presentation and evaluates the operator's own partial on its phone number.
   *
   * @param request The presentation, the holder commitment, the encryption key and the request time.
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
   * @throws {Error} A WebAssembly trap, unchanged, so the service treats it as fatal.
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
    } catch (error) {
      if (isWasmTrap(error)) {
        throw error;
      }

      throw new OperatorError("PARTIAL_INVALID", String(encoded.index));
    }

    if (entry === undefined || !verifyPartial(entry.publicShare, phoneNumber, partial)) {
      throw new OperatorError("PARTIAL_INVALID", String(encoded.index));
    }

    return partial;
  }
}
