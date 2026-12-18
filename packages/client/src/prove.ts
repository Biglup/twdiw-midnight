/**
 * \file prove.ts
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

import { type HolderPrivateState, type ProofOutput, proofTimeBound } from "@biglup/twdiw-midnight-contract";
import { assertBytes32 } from "@biglup/twdiw-midnight-core";

import type { Attestation } from "./attestation.js";
import { ClientError } from "./errors.js";
import { witnessesFor } from "./witnesses.js";

/** What a call of the prove circuit returns: the public transaction data and the circuit's private result. */
export interface ProveCallResult {
  /** The public data of the finalized transaction. */
  readonly public: {
    /** The identifier of the transaction. */
    readonly txId: string;
  };
  /** The private data of the call. */
  readonly private: {
    /** What the circuit returned. */
    readonly result: ProofOutput;
  };
}

/**
 * The deployed contract as the holder uses it. A Midnight.js handle from findDeployedContract or
 * deployContract has this shape: its address and a callTx member with one function per circuit, which
 * builds, proves and submits the call and resolves once the transaction is final.
 */
export interface ProvingContract {
  /** The address of the contract. */
  readonly contractAddress: string;
  /** The circuits of the contract. */
  readonly callTx: {
    /**
     * Calls the prove circuit.
     *
     * @param appContext The 32-byte app context.
     * @param binding The 32-byte public binding of the claimant.
     * @param validUntil The public time bound in seconds since the Unix epoch.
     * @returns The transaction data.
     */
    readonly prove: (appContext: Uint8Array, binding: Uint8Array, validUntil: bigint) => Promise<ProveCallResult>;
  };
}

/** The private states of one contract, as a Midnight.js private state provider returns them for an address. */
export interface ContractPrivateStates {
  /**
   * Stores a private state.
   *
   * @param privateStateId The identifier the contract handle reads its private state from.
   * @param state The private state.
   */
  set(privateStateId: string, state: HolderPrivateState): Promise<void>;
}

/** The providers proving needs: where the witnesses read the attestation from. A Midnight.js provider set has it. */
export interface ProveProviders {
  /** The private state provider. */
  readonly privateStateProvider: {
    /**
     * Returns the private states of a contract.
     *
     * @param contractAddress The address of the contract.
     * @returns Its private states.
     */
    forContract(contractAddress: string): ContractPrivateStates;
  };
}

/** Options of {@link proveForApp}. */
export interface ProveForAppOptions {
  /** The attestation to prove with. */
  readonly attestation: Attestation;
  /** The 32-byte app context, such as the result of appContext(name). */
  readonly appContext: Uint8Array;
  /**
   * The 32-byte public binding of the claimant, such as the result of claimBinding(value) for the address that
   * receives what the app grants. The contract records it with the nullifier, and the app accepts the nullifier
   * only for the binding it expects.
   */
  readonly binding: Uint8Array;
  /** The deployed contract of the attestation's deployment. */
  readonly contract: ProvingContract;
  /** The providers the contract handle was created with. */
  readonly providers: ProveProviders;
  /** The identifier the contract handle reads its private state from. */
  readonly privateStateId: string;
  /** The current time in seconds since the Unix epoch. Defaults to the system clock. */
  readonly now?: number;
}

/** What a proof made public. */
export interface AppProof {
  /** The nullifier the contract recorded for the app context. */
  readonly nullifier: Uint8Array;
  /** The app context. */
  readonly appContext: Uint8Array;
  /** The binding the contract recorded with the nullifier. */
  readonly binding: Uint8Array;
  /** The public time bound of the proof. */
  readonly validUntil: bigint;
  /** The identifier of the transaction. */
  readonly txId: string;
}

/**
 * Proves to an app that the holder has a valid attestation, once per app context. It chooses a coarse public
 * time bound with proofTimeBound, refuses if the bound is later than the attestation expiry, stores the
 * attestation as the private state the witnesses read, and calls the contract's prove circuit. The contract
 * records the nullifier with the binding and refuses a second proof in the same app context.
 *
 * @param options The attestation, app context, binding, contract handle, providers and private state identifier.
 * @returns What the proof made public.
 * @throws {ClientError} ATTESTATION_EXPIRED if the attestation expires before the time bound; ask the
 * operators for a fresh attestation then.
 * @throws {Error} If the app context or the binding is not 32 bytes long.
 */
export async function proveForApp(options: ProveForAppOptions): Promise<AppProof> {
  const appContext = assertBytes32("App context", options.appContext);
  const binding = assertBytes32("Binding", options.binding);
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const validUntil = proofTimeBound(BigInt(now));

  if (validUntil > options.attestation.expiry) {
    throw new ClientError(
      "ATTESTATION_EXPIRED",
      "The attestation expires before the proof time bound; request a fresh attestation"
    );
  }

  await options.providers.privateStateProvider
    .forContract(options.contract.contractAddress)
    .set(options.privateStateId, witnessesFor(options.attestation));

  const result = await options.contract.callTx.prove(appContext, binding, validUntil);

  return {
    nullifier: result.private.result.nullifier,
    appContext: result.private.result.appContext,
    binding: result.private.result.binding,
    validUntil,
    txId: result.public.txId
  };
}
