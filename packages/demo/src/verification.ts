/**
 * \file verification.ts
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

import {
  type Attestation,
  type AttestationStore,
  createHolder,
  type Fetch,
  fetchOperatorSet,
  requestAttestation,
  startPresentation
} from "@biglup/twdiw-midnight-client";
import { proofTimeBound } from "@biglup/twdiw-midnight-contract";

import type { DemoConfig } from "./config.js";
import type { DemoServices, VerificationSession } from "./services.js";

/** What the verification half of the services needs from the outside world. */
export interface VerificationOptions {
  /** Where attestations are kept on the device. */
  readonly store: AttestationStore;
  /** The current time in seconds since the Unix epoch. */
  readonly now: () => number;
  /** The HTTP client. Defaults to the global fetch. */
  readonly fetch?: Fetch;
}

/**
 * Builds the verification half of the page services: it opens sessions at the relay and asks the configured
 * operators for attestations, trusting only those that report the configured deployment digest, and it keeps
 * the attestation on the device. A new holder secret is made for
 * every session, so a session never reuses an earlier attestation's commitment.
 *
 * @param config The page configuration.
 * @param options The attestation store, the clock and the HTTP client.
 * @returns The services that verify and restore.
 */
export function createVerificationServices(
  config: DemoConfig,
  options: VerificationOptions
): Pick<DemoServices, "beginVerification" | "restoreAttestation"> {
  const fetchOptions = options.fetch === undefined ? {} : { fetch: options.fetch };
  const operatorOptions = {
    operators: config.operatorUrls,
    expectedDeployment: config.deploymentDigest,
    ...fetchOptions
  };

  return {
    beginVerification: async (signal): Promise<VerificationSession> => {
      const holder = createHolder();
      const session = await startPresentation(config.relayUrl, {
        holder,
        signal,
        ...fetchOptions
      });

      return {
        link: session.link,
        expiresAt: session.expiresAt,
        waitForPresentation: session.waitForPresentation,
        describeRequest: async () => {
          const { deployment } = await fetchOperatorSet(operatorOptions);

          return {
            nonce: holder.nonceFor(deployment.deploymentId, session.timestamp),
            audience: deployment.audience
          };
        },
        attest: async (presentation) => {
          const attestation = await requestAttestation({
            ...operatorOptions,
            holder,
            presentation,
            timestamp: session.timestamp
          });

          await options.store.save(attestation);

          return attestation;
        }
      };
    },
    restoreAttestation: async (): Promise<Attestation | undefined> => {
      const { deployment } = await fetchOperatorSet(operatorOptions);
      const attestation = await options.store.load(deployment.deploymentId);

      return attestation !== undefined && proofTimeBound(BigInt(options.now())) <= attestation.expiry
        ? attestation
        : undefined;
    }
  };
}
