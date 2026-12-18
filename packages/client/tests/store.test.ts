/**
 * \file store.test.ts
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

import { signAttestation } from "@biglup/twdiw-midnight-core";
import { describe, expect, it } from "vitest";

import {
  type Attestation,
  ClientError,
  DEFAULT_STORAGE_PREFIX,
  deserializeAttestation,
  type KeyValueStorage,
  LocalStorageAttestationStore,
  MemoryAttestationStore,
  serializeAttestation
} from "../src/index.js";

/**
 * Makes an attestation with large bigint values in every member that holds one.
 *
 * @param fill The byte the identifiers and secrets are filled with.
 * @returns The attestation.
 */
function sampleAttestation(fill: number): Attestation {
  const signature = signAttestation(2n ** 250n + 12_345n, new Uint8Array(32).fill(fill));

  return {
    deploymentId: new Uint8Array(32).fill(fill),
    holderSecret: new Uint8Array(32).fill(fill + 1),
    seed: new Uint8Array(32).fill(fill + 2),
    expiry: 2n ** 63n + 1n,
    signatures: [signature, undefined, signature]
  };
}

/** A storage in memory with the Web Storage interface. */
class MapStorage implements KeyValueStorage {
  readonly values = new Map<string, string>();

  /**
   * Reads a value.
   *
   * @param key The key.
   * @returns The value, or null.
   */
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  /**
   * Writes a value.
   *
   * @param key The key.
   * @param value The value.
   */
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }

  /**
   * Deletes a value.
   *
   * @param key The key.
   */
  removeItem(key: string): void {
    this.values.delete(key);
  }
}

describe("serializeAttestation", () => {
  it("round-trips an attestation, bigint values and missing signatures included", () => {
    const attestation = sampleAttestation(1);
    const text = serializeAttestation(attestation);

    expect(JSON.parse(text)).toMatchObject({ version: 1, expiry: "9223372036854775809" });
    expect(deserializeAttestation(text)).toEqual(attestation);
  });

  it("refuses text that is not a stored attestation", () => {
    const json = JSON.parse(serializeAttestation(sampleAttestation(1))) as Record<string, unknown>;

    for (const text of [
      "not json",
      "null",
      JSON.stringify({ ...json, version: 2 }),
      JSON.stringify({ ...json, expiry: 5 }),
      JSON.stringify({ ...json, expiry: "-5" }),
      JSON.stringify({ ...json, expiry: (2n ** 64n).toString() }),
      JSON.stringify({ ...json, seed: "00" }),
      JSON.stringify({ ...json, signatures: [{ announcement: "00", response: "00" }] })
    ]) {
      expect(() => deserializeAttestation(text)).toThrow(ClientError);
    }
  });

  it("accepts the largest expiry the contract takes", () => {
    const attestation = { ...sampleAttestation(1), expiry: 2n ** 64n - 1n };

    expect(deserializeAttestation(serializeAttestation(attestation))).toEqual(attestation);
  });
});

describe.each([
  ["MemoryAttestationStore", () => new MemoryAttestationStore()],
  ["LocalStorageAttestationStore", () => new LocalStorageAttestationStore(new MapStorage())]
])("%s", (_, createStore) => {
  it("keeps one attestation per deployment", async () => {
    const store = createStore();
    const first = sampleAttestation(1);
    const second = sampleAttestation(5);

    await store.save(first);
    await store.save(second);

    expect(await store.load(first.deploymentId)).toEqual(first);
    expect(await store.load(second.deploymentId)).toEqual(second);
    expect(await store.load(new Uint8Array(32))).toBeUndefined();

    await store.save({ ...first, expiry: 7n });

    expect((await store.load(first.deploymentId))?.expiry).toBe(7n);

    await store.remove(first.deploymentId);

    expect(await store.load(first.deploymentId)).toBeUndefined();
    expect(await store.load(second.deploymentId)).toEqual(second);
  });

  it("returns copies the caller cannot change", async () => {
    const store = createStore();
    const attestation = sampleAttestation(1);

    await store.save(attestation);
    (await store.load(attestation.deploymentId))?.seed.fill(0);

    expect(await store.load(attestation.deploymentId)).toEqual(attestation);
  });
});

describe("MemoryAttestationStore", () => {
  it("does not return an attestation kept under another deployment", async () => {
    const store = new MemoryAttestationStore();
    const entries = Reflect.get(store, "entries") as Map<string, string>;

    entries.set("00".repeat(32), serializeAttestation(sampleAttestation(1)));

    expect(await store.load(new Uint8Array(32))).toBeUndefined();
  });
});

describe("LocalStorageAttestationStore", () => {
  it("does not return an attestation kept under another deployment", async () => {
    const storage = new MapStorage();

    storage.setItem(DEFAULT_STORAGE_PREFIX + "00".repeat(32), serializeAttestation(sampleAttestation(1)));

    expect(await new LocalStorageAttestationStore(storage).load(new Uint8Array(32))).toBeUndefined();
  });

  it("writes under the prefix and the deployment identifier", async () => {
    const storage = new MapStorage();
    const attestation = sampleAttestation(1);

    await new LocalStorageAttestationStore(storage).save(attestation);
    await new LocalStorageAttestationStore(storage, "other:").save(attestation);

    expect([...storage.values.keys()]).toEqual([DEFAULT_STORAGE_PREFIX + "01".repeat(32), "other:" + "01".repeat(32)]);
  });

  it("rejects a stored value it cannot read", async () => {
    const storage = new MapStorage();

    storage.setItem(DEFAULT_STORAGE_PREFIX + "00".repeat(32), "{}");

    await expect(new LocalStorageAttestationStore(storage).load(new Uint8Array(32))).rejects.toThrow(
      "INVALID_ATTESTATION"
    );
  });

  it("needs a storage when the environment has none", () => {
    expect(Reflect.get(globalThis, "localStorage")).toBeUndefined();
    expect(() => new LocalStorageAttestationStore()).toThrow("STORAGE_UNAVAILABLE");
  });
});
