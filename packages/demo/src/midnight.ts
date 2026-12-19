/**
 * \file midnight.ts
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

import type { ConnectedAPI, InitialAPI } from "@midnightntwrk/dapp-connector-api";
import {
  appContext,
  type Attestation,
  claimBinding,
  type KeyValueStorage,
  proveForApp,
  witnessesFor
} from "@biglup/twdiw-midnight-client";
import { Contract, witnesses } from "@biglup/twdiw-midnight-contract";

import type { DemoConfig } from "./config.js";
import { DemoError } from "./errors.js";
import type { ConnectedWallet, JoinResult } from "./services.js";

/** How long, in seconds, a transaction the wallet balances stays valid. */
const TRANSACTION_TTL_SECONDS = 3600;

/** The name under which the compiled contract is known to Midnight.js. */
const CONTRACT_TAG = "twdiw-midnight";

/** The circuits of the contract that need keys. */
type CircuitId = "prove";

/** The key under which the storage password is kept in the browser's local storage. */
export const STORAGE_PASSWORD_KEY = "twdiw-midnight:storage-password";

/** How many random passwords are tried before giving up. */
const PASSWORD_ATTEMPTS = 16;

/** The length of a generated storage password. */
const PASSWORD_LENGTH = 32;

/** The characters a generated storage password is made of. */
const PASSWORD_ALPHABET = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ2346789!#$%&*+-=?@^_";

/**
 * Lists the wallets that injected a connector into the page.
 *
 * @returns The connectors, preferring Lace when it is among them.
 */
function injectedWallets(): InitialAPI[] {
  const connectors = Object.values(globalThis.midnight ?? {});

  return [
    ...connectors.filter((entry) => /lace/i.test(entry.name)),
    ...connectors.filter((entry) => !/lace/i.test(entry.name))
  ];
}

/**
 * Makes a random password for the private state provider.
 *
 * @param validate Throws if a password does not meet the provider's strength policy.
 * @returns A password that meets the policy.
 * @throws {Error} If no random password met the policy, which is not expected.
 */
function generatePassword(validate: (password: string) => void): string {
  for (let attempt = 0; attempt < PASSWORD_ATTEMPTS; attempt += 1) {
    const candidate = Array.from(
      crypto.getRandomValues(new Uint8Array(PASSWORD_LENGTH)),
      (value) => PASSWORD_ALPHABET[value % PASSWORD_ALPHABET.length]
    ).join("");

    try {
      validate(candidate);

      return candidate;
    } catch {
      continue;
    }
  }

  throw new Error("No storage password met the strength policy");
}

/**
 * Reads the password that protects the private state provider's storage, making and keeping one on first use.
 * The provider stores a check value under the first password it sees, so the same password has to be used on
 * every visit. It is kept in local storage next to the attestation, where any script of the page's origin can
 * read it; that is a deliberate trade-off of the demo.
 *
 * @param storage Where the password is kept.
 * @param validate Throws if a password does not meet the provider's strength policy.
 * @returns The password.
 */
export function storagePassword(storage: KeyValueStorage, validate: (password: string) => void): string {
  const kept = storage.getItem(STORAGE_PASSWORD_KEY);

  if (kept !== null && kept !== "") {
    return kept;
  }

  const password = generatePassword(validate);

  storage.setItem(STORAGE_PASSWORD_KEY, password);

  return password;
}

/**
 * Builds the Midnight.js providers for a connected wallet. The Midnight.js packages are loaded here, when the
 * holder first joins, so the first screen does not wait for them. The global `Buffer` they need is installed
 * before any of them is loaded.
 *
 * @param api The connected wallet.
 * @param config The page configuration.
 * @param storage Where the storage password is kept.
 * @returns A function that finds the pre-sale contract for an attestation, with the providers it uses.
 */
async function createSession(api: ConnectedAPI, config: DemoConfig, storage: KeyValueStorage) {
  const { installBufferGlobal } = await import("./buffer-global.js");

  installBufferGlobal();

  const [
    { findDeployedContract },
    { indexerPublicDataProvider },
    { levelPrivateStateProvider },
    { fetchZkConfigProvider },
    { dappConnectorProofProvider, dappConnectorWalletProviders },
    { createMidnightProviders, validatePassword },
    { CompiledContract },
    { CostModel }
  ] = await Promise.all([
    import("@midnightntwrk/midnight-js-contracts"),
    import("@midnightntwrk/midnight-js-indexer-public-data-provider"),
    import("@midnightntwrk/midnight-js-level-private-state-provider"),
    import("@midnightntwrk/midnight-js-fetch-zk-config-provider"),
    import("@midnightntwrk/midnight-js-dapp-connector-proof-provider"),
    import("@midnightntwrk/midnight-js-utils"),
    import("@midnightntwrk/midnight-js-protocol/v9/compact-js"),
    import("@midnightntwrk/midnight-js-protocol/v9")
  ]);
  const services = await api.getConfiguration();
  const zkConfigProvider = fetchZkConfigProvider<CircuitId>({ baseURL: config.zkConfigUrl });
  const { walletProvider, midnightProvider } = await dappConnectorWalletProviders(api);
  const password = storagePassword(storage, validatePassword);
  const providers = createMidnightProviders({
    privateStateProvider: levelPrivateStateProvider({
      accountId: walletProvider.getCoinPublicKey(),
      privateStoragePasswordProvider: () => password
    }),
    publicDataProvider: indexerPublicDataProvider({
      queryURL: services.indexerUri,
      subscriptionURL: services.indexerWsUri
    }),
    zkConfigProvider,
    proofProvider: await dappConnectorProofProvider(api, zkConfigProvider, CostModel.initialCostModel()),
    walletProvider,
    midnightProvider,
    config: { networkId: config.network, ttlSeconds: TRANSACTION_TTL_SECONDS }
  });
  const compiledContract = CompiledContract.make(CONTRACT_TAG, Contract).pipe(
    CompiledContract.withWitnesses(witnesses),
    CompiledContract.withCompiledFileAssets(config.zkConfigUrl)
  );

  return async (attestation: Attestation) => {
    const contract = await findDeployedContract(providers, {
      compiledContract,
      contractAddress: config.contractAddress,
      privateStateId: config.privateStateId,
      initialPrivateState: witnessesFor(attestation)
    });

    return { contract, providers };
  };
}

/**
 * Connects to the holder's wallet through the DApp connector and checks it is on the configured network.
 * It prefers Lace when several wallets are installed. A join binds the proof to the wallet's shielded address,
 * so the pre-sale can accept the nullifier only for that address.
 *
 * @param config The page configuration.
 * @param storage Where the storage password is kept. Defaults to the browser's local storage.
 * @returns The connected wallet, which joins the pre-sale with {@link ConnectedWallet.join}.
 * @throws {DemoError} WALLET_MISSING if no wallet is installed, NETWORK_MISMATCH if it is on another network.
 */
export async function connectWallet(
  config: DemoConfig,
  storage: KeyValueStorage = globalThis.localStorage
): Promise<ConnectedWallet> {
  const [initial] = injectedWallets();

  if (initial === undefined) {
    throw new DemoError("WALLET_MISSING", "No Midnight wallet is installed");
  }

  const api = await initial.connect(config.network);
  const services = await api.getConfiguration();

  if (services.networkId !== config.network) {
    throw new DemoError("NETWORK_MISMATCH", "The wallet is connected to another network");
  }

  let session: ReturnType<typeof createSession> | undefined;

  return {
    name: initial.name,
    join: async (attestation): Promise<JoinResult> => {
      session ??= createSession(api, config, storage);

      let open;

      try {
        open = await session;
      } catch (error) {
        session = undefined;
        throw error;
      }

      const { contract, providers } = await open(attestation);
      const { shieldedAddress } = await api.getShieldedAddresses();
      const proof = await proveForApp({
        attestation,
        appContext: appContext(config.appContextName),
        binding: claimBinding(shieldedAddress),
        contract,
        providers,
        privateStateId: config.privateStateId
      });

      return { transactionId: proof.txId };
    }
  };
}
