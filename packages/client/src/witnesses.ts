/**
 * \file witnesses.ts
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

import type { HolderPrivateState } from "@biglup/twdiw-midnight-contract";

import type { Attestation } from "./attestation.js";

/**
 * Builds the private state the contract's witnesses read when the holder proves: the holder secret, the
 * seed, the expiry and the signatures by slot. Give it as the private state of the deployed contract handle;
 * none of it reaches the ledger.
 *
 * @param attestation The attestation.
 * @returns The private state of the prove circuit.
 */
export function witnessesFor(attestation: Attestation): HolderPrivateState {
  return {
    holderSecret: Uint8Array.from(attestation.holderSecret),
    seed: Uint8Array.from(attestation.seed),
    expiry: attestation.expiry,
    signatures: [...attestation.signatures]
  };
}
