/**
 * \file deploy-cli.ts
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

import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  connectWallet,
  type ConstructorParameters,
  createProviders,
  deployTwdiwMidnight,
  LOCAL_DEV_SEED,
  LOCAL_NETWORK,
  type NetworkEndpoints
} from "./deploy.js";
import { parseDeploymentFile } from "./deploy-file.js";

/** Environment variable that holds the seed of the wallet that pays for the deployment. */
export const DEPLOYER_SEED_VARIABLE = "TWDIW_DEPLOYER_SEED";

/** How to use the command line. */
export const USAGE = `Usage:
  twdiw-midnight-deploy --deployment <deployment.json> [--network-id <id>] [--indexer <url>] [--indexer-ws <url>]
      [--node <url>] [--node-ws <url>] [--proof-server <url>]

Deploys the contract with the operators, threshold, credential type and deployment id of the public
deployment file that keygen wrote, and prints its address. The services default to the local network.
The wallet seed is read from ${DEPLOYER_SEED_VARIABLE}; on the local network it defaults to the seed the
node's dev preset funds.`;

/**
 * Deploys the contract.
 *
 * @param network The network.
 * @param seed The wallet seed as hexadecimal digits.
 * @param parameters The constructor parameters.
 * @returns The address of the deployed contract.
 */
export type DeployAction = (
  network: NetworkEndpoints,
  seed: string,
  parameters: ConstructorParameters
) => Promise<string>;

/** Where the command line writes and what it reads from its environment. */
export interface DeployCliContext {
  /** Writes to standard output. */
  readonly stdout: (text: string) => void;
  /** The environment variables. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The directory relative paths are resolved against. */
  readonly cwd: string;
  /** Deploys the contract. Defaults to {@link deployWithWallet}. */
  readonly deploy?: DeployAction;
}

/**
 * Connects a wallet, deploys the contract with it and closes the wallet.
 *
 * @param network The network.
 * @param seed The wallet seed as hexadecimal digits.
 * @param parameters The constructor parameters.
 * @returns The address of the deployed contract.
 */
export async function deployWithWallet(
  network: NetworkEndpoints,
  seed: string,
  parameters: ConstructorParameters
): Promise<string> {
  const wallet = await connectWallet(network, seed);

  try {
    return await deployTwdiwMidnight(createProviders<undefined>(wallet.provider, network), parameters);
  } finally {
    await wallet.close();
  }
}

/**
 * Chooses the wallet seed: the one in the environment, or the dev preset seed on the local network.
 *
 * @param network The network.
 * @param env The environment variables.
 * @returns The seed.
 * @throws {Error} If no seed is given for a network other than the local one, or the seed is not hexadecimal.
 */
function walletSeed(network: NetworkEndpoints, env: Readonly<Record<string, string | undefined>>): string {
  const seed =
    env[DEPLOYER_SEED_VARIABLE] ?? (network.networkId === LOCAL_NETWORK.networkId ? LOCAL_DEV_SEED : undefined);

  if (seed === undefined) {
    throw new Error(`${DEPLOYER_SEED_VARIABLE} is required on network ${network.networkId}`);
  }

  if (!/^(?:[0-9a-fA-F]{2})+$/.test(seed)) {
    throw new Error(`${DEPLOYER_SEED_VARIABLE} must be hexadecimal digits`);
  }

  return seed;
}

/**
 * Runs the command line: reads the deployment file, deploys the contract and prints its address.
 *
 * @param argv The arguments, without the program name.
 * @param context Where to write, the environment and the deploy action.
 * @returns The address of the deployed contract.
 * @throws {Error} If an option, the deployment file or the deployment is invalid.
 */
export async function runDeployCli(argv: readonly string[], context: DeployCliContext): Promise<string> {
  const { values } = parseArgs({
    args: [...argv],
    strict: true,
    options: {
      deployment: { type: "string" },
      "network-id": { type: "string", default: LOCAL_NETWORK.networkId },
      indexer: { type: "string", default: LOCAL_NETWORK.indexer },
      "indexer-ws": { type: "string", default: LOCAL_NETWORK.indexerWS },
      node: { type: "string", default: LOCAL_NETWORK.node },
      "node-ws": { type: "string", default: LOCAL_NETWORK.nodeWS },
      "proof-server": { type: "string", default: LOCAL_NETWORK.proofServer }
    }
  });

  if (values.deployment === undefined) {
    throw new Error(USAGE);
  }

  const network: NetworkEndpoints = {
    networkId: values["network-id"],
    indexer: values.indexer,
    indexerWS: values["indexer-ws"],
    node: values.node,
    nodeWS: values["node-ws"],
    proofServer: values["proof-server"]
  };
  const seed = walletSeed(network, context.env);
  const parameters = parseDeploymentFile(JSON.parse(await readFile(resolve(context.cwd, values.deployment), "utf8")));
  const address = await (context.deploy ?? deployWithWallet)(network, seed, parameters);

  context.stdout(address + "\n");

  return address;
}
