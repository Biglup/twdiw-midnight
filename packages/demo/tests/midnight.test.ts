/**
 * \file midnight.test.ts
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

import { appContext, claimBinding, type KeyValueStorage } from "@biglup/twdiw-midnight-client";
import type { InitialAPI } from "@midnightntwrk/dapp-connector-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseDemoConfig } from "../src/config.js";
import { DemoError } from "../src/errors.js";
import { connectWallet, STORAGE_PASSWORD_KEY } from "../src/midnight.js";
import { fakeAttestation } from "./fakes.js";

const mocks = vi.hoisted(() => ({
  loadOrder: [] as string[],
  passwordProviders: [] as (() => string)[],
  levelPrivateStateProvider: vi.fn(),
  findDeployedContract: vi.fn(),
  proveForApp: vi.fn(() => Promise.resolve({ txId: "tx" }))
}));

vi.mock("../src/buffer-global.js", () => ({
  installBufferGlobal: () => {
    mocks.loadOrder.push("buffer-global");
  }
}));
vi.mock("@midnightntwrk/midnight-js-contracts", () => {
  mocks.loadOrder.push("midnight-js-contracts");

  return { findDeployedContract: mocks.findDeployedContract };
});
vi.mock("@midnightntwrk/midnight-js-indexer-public-data-provider", () => ({
  indexerPublicDataProvider: () => ({})
}));
vi.mock("@midnightntwrk/midnight-js-level-private-state-provider", () => ({
  levelPrivateStateProvider: mocks.levelPrivateStateProvider
}));
vi.mock("@midnightntwrk/midnight-js-fetch-zk-config-provider", () => ({ fetchZkConfigProvider: () => ({}) }));
vi.mock("@midnightntwrk/midnight-js-dapp-connector-proof-provider", () => ({
  dappConnectorProofProvider: () => Promise.resolve({}),
  dappConnectorWalletProviders: () =>
    Promise.resolve({ walletProvider: { getCoinPublicKey: () => "key" }, midnightProvider: {} })
}));
vi.mock("@biglup/twdiw-midnight-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@biglup/twdiw-midnight-client")>()),
  proveForApp: mocks.proveForApp
}));

const SHIELDED_ADDRESS = "mn_shield-addr_preprod1example";

/** A storage kept in memory. */
class MemoryStorage implements KeyValueStorage {
  private readonly values = new Map<string, string>();

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }
}

const CONFIG = parseDemoConfig(
  {
    VITE_NETWORK: "preprod",
    VITE_CONTRACT_ADDRESS: "ab".repeat(32),
    VITE_OPERATOR_URLS: "https://one.example",
    VITE_DEPLOYMENT_DIGEST: "cd".repeat(32),
    VITE_RELAY_URL: "https://relay.example",
    VITE_ZK_CONFIG_URL: "https://keys.example"
  },
  "http://localhost"
);

/**
 * Makes a wallet connector that reports a network.
 *
 * @param name The wallet name.
 * @param networkId The network the connected wallet reports.
 * @returns The connector.
 */
function connector(name: string, networkId: string): InitialAPI {
  return {
    name,
    connect: vi.fn(() => Promise.resolve({ getConfiguration: () => Promise.resolve({ networkId }) }))
  } as unknown as InitialAPI;
}

afterEach(() => {
  mocks.loadOrder.length = 0;
  mocks.passwordProviders.length = 0;
  vi.clearAllMocks();
  delete (globalThis as { midnight?: unknown }).midnight;
});

/**
 * Makes a connector whose wallet answers everything the join needs.
 *
 * @returns The connector.
 */
function joiningConnector(): InitialAPI {
  return {
    name: "Lace",
    connect: () =>
      Promise.resolve({
        getConfiguration: () => Promise.resolve({ networkId: "preprod", indexerUri: "", indexerWsUri: "" }),
        getShieldedAddresses: () =>
          Promise.resolve({
            shieldedAddress: SHIELDED_ADDRESS,
            shieldedCoinPublicKey: "coin",
            shieldedEncryptionPublicKey: "encryption"
          })
      })
  } as unknown as InitialAPI;
}

/** Installs a wallet that can join and makes the mocked Midnight.js providers answer. */
function prepareJoin(): void {
  globalThis.midnight = { id: joiningConnector() };
  mocks.findDeployedContract.mockResolvedValue({ contractAddress: "ab".repeat(32) });
  mocks.levelPrivateStateProvider.mockImplementation((options: { privateStoragePasswordProvider: () => string }) => {
    mocks.passwordProviders.push(options.privateStoragePasswordProvider);

    return { setContractAddress: vi.fn(), forContract: () => ({ set: () => Promise.resolve() }) };
  });
}

describe("connectWallet", () => {
  it("fails with WALLET_MISSING when no wallet is installed", async () => {
    await expect(connectWallet(CONFIG)).rejects.toMatchObject({ code: "WALLET_MISSING" });
    await expect(connectWallet(CONFIG)).rejects.toBeInstanceOf(DemoError);
  });

  it("connects to the configured network and reports the wallet's name", async () => {
    const lace = connector("Lace", "preprod");

    globalThis.midnight = { id: lace };

    expect((await connectWallet(CONFIG)).name).toBe("Lace");
    expect(lace.connect).toHaveBeenCalledWith("preprod");
  });

  it("prefers Lace when several wallets are installed", async () => {
    globalThis.midnight = { first: connector("Other", "preprod"), second: connector("Lace", "preprod") };

    expect((await connectWallet(CONFIG)).name).toBe("Lace");
  });

  it("fails with NETWORK_MISMATCH when the wallet is on another network", async () => {
    globalThis.midnight = { id: connector("Lace", "mainnet") };

    await expect(connectWallet(CONFIG)).rejects.toMatchObject({ code: "NETWORK_MISMATCH" });
  });

  describe("loading Midnight.js", () => {
    beforeEach(prepareJoin);

    it("installs the global Buffer before the first Midnight.js package is loaded", async () => {
      vi.resetModules();

      const { connectWallet: connect } = await import("../src/midnight.js");

      await (await connect(CONFIG, new MemoryStorage())).join(fakeAttestation());

      expect(mocks.loadOrder).toEqual(["buffer-global", "midnight-js-contracts"]);
    });
  });

  describe("joining", () => {
    beforeEach(prepareJoin);

    it("binds the proof to the wallet's shielded address", async () => {
      const result = await (await connectWallet(CONFIG, new MemoryStorage())).join(fakeAttestation());

      expect(result).toEqual({ transactionId: "tx" });
      expect(mocks.proveForApp).toHaveBeenCalledWith(
        expect.objectContaining({
          appContext: appContext(CONFIG.appContextName),
          binding: claimBinding(SHIELDED_ADDRESS)
        })
      );
    });
  });

  describe("storage password", () => {
    beforeEach(prepareJoin);

    it("is made once, kept next to the attestation and used for every join", async () => {
      const storage = new MemoryStorage();
      const wallet = await connectWallet(CONFIG, storage);

      await wallet.join(fakeAttestation());
      await wallet.join(fakeAttestation());

      const kept = storage.getItem(STORAGE_PASSWORD_KEY);
      const passwords = mocks.passwordProviders.map((provider) => provider());

      expect(kept).toMatch(/^.{32}$/);
      expect(mocks.levelPrivateStateProvider).toHaveBeenCalledTimes(1);
      expect(mocks.findDeployedContract).toHaveBeenCalledTimes(2);
      expect(new Set(passwords)).toEqual(new Set([kept]));
    });

    it("is read back from storage after a reload", async () => {
      const storage = new MemoryStorage();

      await (await connectWallet(CONFIG, storage)).join(fakeAttestation());

      const first = storage.getItem(STORAGE_PASSWORD_KEY);

      await (await connectWallet(CONFIG, storage)).join(fakeAttestation());

      expect(storage.getItem(STORAGE_PASSWORD_KEY)).toBe(first);
      expect(mocks.passwordProviders.map((provider) => provider())).toEqual([first, first]);
    });
  });
});
