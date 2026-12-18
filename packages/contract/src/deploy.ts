/**
 * \file deploy.ts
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

import type { JubjubPoint } from "@midnight-ntwrk/compact-runtime";
import { deployContract, findDeployedContract } from "@midnightntwrk/midnight-js-contracts";
import { httpClientProofProvider } from "@midnightntwrk/midnight-js-http-client-proof-provider";
import { indexerPublicDataProvider } from "@midnightntwrk/midnight-js-indexer-public-data-provider";
import { NodeZkConfigProvider } from "@midnightntwrk/midnight-js-node-zk-config-provider";
import { CompiledContract } from "@midnightntwrk/midnight-js-protocol/v9/compact-js";
import { ContractState } from "@midnightntwrk/midnight-js-protocol/v9/compact-runtime";
import type { MidnightProviders } from "@midnightntwrk/midnight-js-types";
import {
  type EnvironmentConfiguration,
  inMemoryPrivateStateProvider,
  logger,
  MidnightWalletProvider
} from "@midnightntwrk/testkit-js";
import { fileURLToPath } from "node:url";

import { credentialTypeId, operatorSlots } from "./index.js";
import { Contract, type Ledger, ledger, type Witnesses } from "./managed/twdiw-midnight/contract/index.js";
import { type HolderPrivateState, MAX_OPERATORS, witnesses } from "./witnesses.js";

/** The circuits of the contract that make proofs. */
export type TwdiwMidnightCircuit = "prove";

/** The providers a deployer or a holder talks to the network with. */
export type TwdiwMidnightProviders<PS = HolderPrivateState> = MidnightProviders<TwdiwMidnightCircuit, string, PS>;

/** Where the services of a Midnight network listen. */
export interface NetworkEndpoints {
  /** The network identifier, such as undeployed for a local network. */
  readonly networkId: string;
  /** The HTTP address of the indexer's GraphQL API. */
  readonly indexer: string;
  /** The WebSocket address of the indexer's GraphQL API. */
  readonly indexerWS: string;
  /** The HTTP address of the node. */
  readonly node: string;
  /** The WebSocket address of the node. */
  readonly nodeWS: string;
  /** The HTTP address of the proof server. */
  readonly proofServer: string;
}

/** The services of the local network that docker-compose.yml at the repository root starts. */
export const LOCAL_NETWORK: NetworkEndpoints = {
  networkId: "undeployed",
  indexer: "http://127.0.0.1:8088/api/v4/graphql",
  indexerWS: "ws://127.0.0.1:8088/api/v4/graphql/ws",
  node: "http://127.0.0.1:9944",
  nodeWS: "ws://127.0.0.1:9944",
  proofServer: "http://127.0.0.1:6300"
};

/**
 * The wallet seed the node's dev preset funds at genesis. It is published with the node and only holds
 * tokens of a local network, so it is no secret.
 */
export const LOCAL_DEV_SEED = "0000000000000000000000000000000000000000000000000000000000000001";

/** How long a built transaction stays valid, in seconds. */
export const TX_TTL_SECONDS = 3600;

/** The directory with the compiled contract and its proving and verifier keys. */
export const ZK_CONFIG_PATH = fileURLToPath(new URL("./managed/twdiw-midnight", import.meta.url));

/** What the constructor of a deployment takes. */
export interface ConstructorParameters {
  /** The operator signing keys, in index order. Their number is n. */
  readonly keys: readonly JubjubPoint[];
  /** The number t of operators that must sign an attestation. */
  readonly threshold: number;
  /** The accepted credential type name. */
  readonly credentialType: string;
  /** The 32-byte deployment identifier. */
  readonly deploymentId: Uint8Array;
}

/**
 * Builds the witness of a party that holds no attestation, such as the deployer. The constructor reads no
 * witness, so these are never called when deploying; a call means the party tried to prove.
 *
 * @returns Witnesses that refuse every call.
 */
function absentAttestation(): Witnesses<undefined> {
  const refuse = (): never => {
    throw new Error("This party holds no attestation");
  };

  return {
    holderSecret: refuse,
    attestationSeed: refuse,
    attestationExpiry: refuse,
    operatorSignature: refuse
  };
}

/** The contract as a deployer runs it: the constructor only, with no private state. */
export const DeployerContract = CompiledContract.make<Contract<undefined>>("TwdiwMidnight", Contract).pipe(
  CompiledContract.withWitnesses(absentAttestation()),
  CompiledContract.withCompiledFileAssets(ZK_CONFIG_PATH)
);

/** The contract as a holder runs it: the witnesses read the attestation from the private state. */
export const HolderContract = CompiledContract.make<Contract<HolderPrivateState>>("TwdiwMidnight", Contract).pipe(
  CompiledContract.withWitnesses(witnesses),
  CompiledContract.withCompiledFileAssets(ZK_CONFIG_PATH)
);

/** A deployed contract handle as findDeployedContract returns it for a holder. */
export type HolderContractHandle = Awaited<ReturnType<typeof findHolderContract>>;

/** A wallet connected to a network, which pays the fees of the transactions it signs. */
export interface ConnectedWallet {
  /** The wallet provider. */
  readonly provider: MidnightWalletProvider;
  /** Stops syncing and closes the connections of the wallet. */
  readonly close: () => Promise<void>;
}

/**
 * Builds a wallet from a seed, starts it and waits until it has synced with the network and can pay fees.
 *
 * @param network The network.
 * @param seed The wallet seed as hexadecimal digits.
 * @returns The connected wallet.
 */
export async function connectWallet(network: NetworkEndpoints, seed: string): Promise<ConnectedWallet> {
  const environment: EnvironmentConfiguration = {
    walletNetworkId: network.networkId,
    networkId: network.networkId,
    indexer: network.indexer,
    indexerWS: network.indexerWS,
    node: network.node,
    nodeWS: network.nodeWS,
    proofServer: network.proofServer,
    faucet: undefined
  };

  logger.level = "warn";

  const provider = await MidnightWalletProvider.build(logger, environment, seed);

  await provider.start(true);

  return { provider, close: () => provider.stop() };
}

/**
 * Creates the providers of one party. Private states and the contract maintenance key stay in memory and
 * are gone when the process exits.
 *
 * @param wallet The wallet that pays the fees.
 * @param network The network.
 * @returns The providers.
 */
export function createProviders<PS>(
  wallet: MidnightWalletProvider,
  network: NetworkEndpoints
): TwdiwMidnightProviders<PS> {
  const zkConfigProvider = new NodeZkConfigProvider<TwdiwMidnightCircuit>(ZK_CONFIG_PATH);

  return {
    privateStateProvider: inMemoryPrivateStateProvider<string, PS>(),
    publicDataProvider: indexerPublicDataProvider({ queryURL: network.indexer, subscriptionURL: network.indexerWS }),
    zkConfigProvider,
    proofProvider: httpClientProofProvider({ url: network.proofServer, zkConfigProvider }),
    walletProvider: wallet,
    midnightProvider: wallet,
    config: { networkId: network.networkId, ttlSeconds: TX_TTL_SECONDS }
  };
}

/**
 * Deploys the contract with an operator set, a threshold, the accepted credential type and the deployment
 * identifier, and waits until the deployment is final.
 *
 * @param providers The deployer's providers.
 * @param parameters The constructor parameters.
 * @returns The address of the deployed contract.
 * @throws {Error} If there are more operators than slots, or the network refuses the deployment.
 */
export async function deployTwdiwMidnight(
  providers: TwdiwMidnightProviders<undefined>,
  parameters: ConstructorParameters
): Promise<string> {
  if (parameters.keys.length > MAX_OPERATORS) {
    throw new Error(`At most ${String(MAX_OPERATORS)} operators are supported, got ${String(parameters.keys.length)}`);
  }

  const deployed = await deployContract(providers, {
    compiledContract: DeployerContract,
    args: [
      operatorSlots(parameters.keys),
      BigInt(parameters.keys.length),
      BigInt(parameters.threshold),
      credentialTypeId(parameters.credentialType),
      parameters.deploymentId
    ]
  });

  return deployed.deployTxData.public.contractAddress;
}

/**
 * Attaches a holder to a deployed contract. The holder's attestation is stored as the private state the
 * witnesses read under the given identifier; give proveForApp the same identifier.
 *
 * @param providers The holder's providers.
 * @param contractAddress The address of the contract.
 * @param privateStateId The identifier the handle reads its private state from.
 * @param initialPrivateState The attestation as private state.
 * @returns The contract handle.
 */
export async function findHolderContract(
  providers: TwdiwMidnightProviders,
  contractAddress: string,
  privateStateId: string,
  initialPrivateState: HolderPrivateState
) {
  return findDeployedContract(providers, {
    compiledContract: HolderContract,
    contractAddress,
    privateStateId,
    initialPrivateState
  });
}

/**
 * Reads the public state of a deployed contract.
 *
 * @param providers Providers with a public data provider.
 * @param contractAddress The address of the contract.
 * @returns The decoded ledger.
 * @throws {Error} If no contract is deployed at the address.
 */
export async function readLedger(
  providers: Pick<TwdiwMidnightProviders<unknown>, "publicDataProvider">,
  contractAddress: string
): Promise<Ledger> {
  const read = await providers.publicDataProvider.queryContractState(contractAddress);

  if (read === null) {
    throw new Error(`No contract is deployed at ${contractAddress}`);
  }

  return ledger(read.contractState.deserialize({ v9: ContractState }).data);
}
