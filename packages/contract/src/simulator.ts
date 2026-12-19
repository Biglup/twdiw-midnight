/**
 * \file simulator.ts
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
  type CallProofData,
  type ChargedState,
  CompactTypeField,
  CompactTypeVector,
  createCircuitContext,
  createConstructorContext,
  degradeToTransient,
  type EncodedZswapLocalState,
  type JubjubPoint,
  jubjubSchnorrSign,
  jubjubSchnorrVerifyingKey,
  sampleContractAddress,
  sampleJubjubSchnorrSk
} from "@midnight-ntwrk/compact-runtime";
import { randomBytes } from "node:crypto";

import {
  Contract,
  type HolderPrivateState,
  type JubjubSchnorrSignature,
  type Ledger,
  ledger,
  type ProofOutput,
  pureCircuits,
  witnesses
} from "./index.js";

/** A test-only operator signing key pair. */
export interface OperatorKeyPair {
  readonly secretKey: bigint;
  readonly publicKey: JubjubPoint;
}

/** Constructor arguments of a deployment. */
export interface DeploymentParameters {
  readonly keys: readonly JubjubPoint[];
  readonly count: bigint;
  readonly threshold: bigint;
  readonly credentialType: Uint8Array;
  readonly deploymentId: Uint8Array;
}

/** What a proof call returned, with the proof data of the call. */
export interface ProveResult {
  readonly output: ProofOutput;
  readonly proofData: CallProofData;
}

const messageType = new CompactTypeVector(1, CompactTypeField);
const coinPublicKey = "0".repeat(64);

/**
 * Generates a random operator key pair for tests.
 *
 * @returns The key pair.
 */
export function generateOperatorKeyPair(): OperatorKeyPair {
  const secretKey = sampleJubjubSchnorrSk();

  return { secretKey, publicKey: jubjubSchnorrVerifyingKey(secretKey) };
}

/**
 * Generates 32 random bytes.
 *
 * @returns The bytes.
 */
export function randomBytes32(): Uint8Array {
  return new Uint8Array(randomBytes(32));
}

/**
 * Signs an attestation message the way the contract verifies it.
 *
 * @param secretKey The operator signing key.
 * @param message The attestation message.
 * @returns The signature.
 */
export function signAttestation(secretKey: bigint, message: Uint8Array): JubjubSchnorrSignature {
  return jubjubSchnorrSign(messageType, [degradeToTransient(message)], secretKey);
}

/**
 * Runs the contract in memory. Each call is its own transaction: on success the public and private state
 * move forward, and on a failed assertion nothing changes. It is a test helper, not meant for production use.
 */
export class TwdiwMidnightSimulator {
  readonly contract = new Contract<HolderPrivateState>(witnesses);
  readonly address = sampleContractAddress();
  state: ChargedState;
  privateState: HolderPrivateState;
  private zswapLocalState: EncodedZswapLocalState;

  /**
   * Creates a simulator from a deployed state.
   *
   * @param state The contract state after construction.
   * @param privateState The holder private state.
   * @param zswapLocalState The zswap local state after construction.
   */
  private constructor(state: ChargedState, privateState: HolderPrivateState, zswapLocalState: EncodedZswapLocalState) {
    this.state = state;
    this.privateState = privateState;
    this.zswapLocalState = zswapLocalState;
  }

  /**
   * Deploys the contract in memory.
   *
   * @param parameters The constructor arguments.
   * @param privateState The holder private state.
   * @returns The simulator.
   */
  static async deploy(
    parameters: DeploymentParameters,
    privateState: HolderPrivateState
  ): Promise<TwdiwMidnightSimulator> {
    const contract = new Contract<HolderPrivateState>(witnesses);
    const { currentContractState, currentPrivateState, currentZswapLocalState } = await contract.initialState(
      createConstructorContext(privateState, coinPublicKey),
      [...parameters.keys],
      parameters.count,
      parameters.threshold,
      parameters.credentialType,
      parameters.deploymentId
    );

    return new TwdiwMidnightSimulator(currentContractState.data, currentPrivateState, currentZswapLocalState);
  }

  /**
   * Decodes the public state.
   *
   * @returns The ledger.
   */
  getLedger(): Ledger {
    return ledger(this.state);
  }

  /**
   * Calls the prove circuit at a given block time.
   *
   * @param appContext The app context.
   * @param binding The public binding of the claimant.
   * @param validUntil The public time bound of the proof in seconds since the Unix epoch.
   * @param time The block time in seconds since the Unix epoch.
   * @returns The disclosed output and the proof data of the call.
   */
  async prove(appContext: Uint8Array, binding: Uint8Array, validUntil: bigint, time: number): Promise<ProveResult> {
    const context = createCircuitContext<HolderPrivateState>({
      circuitId: "prove",
      contractAddress: this.address,
      coinPublicKeyOrZswapState: this.zswapLocalState,
      contractState: this.state,
      privateState: this.privateState,
      time
    });
    const { result, context: after } = await this.contract.impureCircuits.prove(
      context,
      appContext,
      binding,
      validUntil
    );
    const proofData = after.callProofDataTrace.at(-1);

    if (proofData === undefined) {
      throw new Error("The call produced no proof data");
    }

    this.state = after.callContext.currentQueryContext.state;
    this.privateState = after.callContext.currentPrivateState ?? this.privateState;
    this.zswapLocalState = after.callContext.currentZswapLocalState ?? this.zswapLocalState;

    return { output: result, proofData };
  }
}

/**
 * Computes the attestation message for a holder under a deployment, as the operators sign it.
 *
 * @param parameters The deployment.
 * @param privateState The holder private state.
 * @returns The message.
 */
export function messageFor(parameters: DeploymentParameters, privateState: HolderPrivateState): Uint8Array {
  return pureCircuits.attestationMessage(
    parameters.deploymentId,
    pureCircuits.holderCommitment(privateState.holderSecret),
    privateState.seed,
    privateState.expiry,
    parameters.credentialType
  );
}
