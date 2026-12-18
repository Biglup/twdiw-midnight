/**
 * \file store.ts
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

import { MAX_OPERATORS } from "@biglup/twdiw-midnight-contract";
import {
  bytesToHex,
  decodeSignature,
  type EncodedSignature,
  encodeSignature,
  hexToBytes
} from "@biglup/twdiw-midnight-core";

import type { Attestation } from "./attestation.js";
import { ClientError } from "./errors.js";

/** The version of the stored attestation format. */
export const ATTESTATION_FORMAT_VERSION = 1;

/** The largest expiry the contract takes, the largest value of its Uint<64>. */
const MAX_EXPIRY = 2n ** 64n - 1n;

/** The key prefix under which {@link LocalStorageAttestationStore} keeps attestations. */
export const DEFAULT_STORAGE_PREFIX = "twdiw-midnight:attestation:";

/** Keeps attestations on the holder's device, one per deployment. */
export interface AttestationStore {
  /**
   * Reads the attestation of a deployment.
   *
   * @param deploymentId The 32-byte deployment identifier.
   * @returns The attestation, or undefined if none is kept.
   */
  load(deploymentId: Uint8Array): Promise<Attestation | undefined>;
  /**
   * Keeps an attestation, replacing any earlier one of the same deployment.
   *
   * @param attestation The attestation.
   */
  save(attestation: Attestation): Promise<void>;
  /**
   * Forgets the attestation of a deployment.
   *
   * @param deploymentId The 32-byte deployment identifier.
   */
  remove(deploymentId: Uint8Array): Promise<void>;
}

/** The part of the Web Storage interface the browser store uses. */
export interface KeyValueStorage {
  /**
   * Reads a value.
   *
   * @param key The key.
   * @returns The value, or null if none is set.
   */
  getItem(key: string): string | null;
  /**
   * Writes a value.
   *
   * @param key The key.
   * @param value The value.
   */
  setItem(key: string, value: string): void;
  /**
   * Deletes a value.
   *
   * @param key The key.
   */
  removeItem(key: string): void;
}

/** An attestation as JSON: bytes as hexadecimal digits and the expiry as decimal digits, so no bigint is lost. */
interface AttestationJson {
  /** The format version, {@link ATTESTATION_FORMAT_VERSION}. */
  readonly version: number;
  /** The deployment identifier as hexadecimal digits. */
  readonly deploymentId: string;
  /** The holder secret as hexadecimal digits. */
  readonly holderSecret: string;
  /** The seed as hexadecimal digits. */
  readonly seed: string;
  /** The expiry as decimal digits. */
  readonly expiry: string;
  /** The signatures by slot, null where none was made. */
  readonly signatures: readonly (EncodedSignature | null)[];
}

/**
 * Runs a synchronous storage action as a promise, so its errors reject the promise instead of escaping.
 *
 * @param action The action.
 * @returns A promise of what the action returns.
 */
function settle<T>(action: () => T): Promise<T> {
  return new Promise((resolve) => {
    resolve(action());
  });
}

/**
 * Writes an attestation as JSON text. The holder secret is in it, so the text must stay on the device.
 *
 * @param attestation The attestation.
 * @returns The JSON text.
 */
export function serializeAttestation(attestation: Attestation): string {
  const json: AttestationJson = {
    version: ATTESTATION_FORMAT_VERSION,
    deploymentId: bytesToHex(attestation.deploymentId),
    holderSecret: bytesToHex(attestation.holderSecret),
    seed: bytesToHex(attestation.seed),
    expiry: attestation.expiry.toString(),
    signatures: attestation.signatures.map((signature) => (signature === undefined ? null : encodeSignature(signature)))
  };

  return JSON.stringify(json);
}

/**
 * Reads an attestation written by {@link serializeAttestation}.
 *
 * @param text The JSON text.
 * @returns The attestation.
 * @throws {ClientError} INVALID_ATTESTATION if the text is not a stored attestation.
 */
export function deserializeAttestation(text: string): Attestation {
  try {
    const json = JSON.parse(text) as AttestationJson;

    if (
      json.version !== ATTESTATION_FORMAT_VERSION ||
      typeof json.expiry !== "string" ||
      !/^\d+$/.test(json.expiry) ||
      BigInt(json.expiry) > MAX_EXPIRY ||
      !Array.isArray(json.signatures) ||
      json.signatures.length > MAX_OPERATORS
    ) {
      throw new Error("Unknown format");
    }

    const signatures: readonly (EncodedSignature | null)[] = json.signatures;

    return {
      deploymentId: hexToBytes("Deployment id", json.deploymentId, 32),
      holderSecret: hexToBytes("Holder secret", json.holderSecret, 32),
      seed: hexToBytes("Seed", json.seed, 32),
      expiry: BigInt(json.expiry),
      signatures: signatures.map((signature) => (signature === null ? undefined : decodeSignature(signature)))
    };
  } catch {
    throw new ClientError("INVALID_ATTESTATION", "The stored attestation cannot be read");
  }
}

/**
 * Reads a stored attestation, keeping it only if it belongs to the deployment it was stored under.
 *
 * @param text The stored JSON text, or undefined if none is kept.
 * @param deploymentId The 32-byte deployment identifier the text was stored under.
 * @returns The attestation, or undefined if none is kept or it belongs to another deployment.
 * @throws {ClientError} INVALID_ATTESTATION if the text is not a stored attestation.
 */
function storedAttestation(text: string | undefined, deploymentId: Uint8Array): Attestation | undefined {
  if (text === undefined) {
    return undefined;
  }

  const attestation = deserializeAttestation(text);

  return bytesToHex(attestation.deploymentId) === bytesToHex(deploymentId) ? attestation : undefined;
}

/** Keeps attestations in memory, for tests and for holders that do not want them to outlive the page. */
export class MemoryAttestationStore implements AttestationStore {
  private readonly entries = new Map<string, string>();

  /**
   * Reads the attestation of a deployment.
   *
   * @param deploymentId The 32-byte deployment identifier.
   * @returns A copy of the attestation, or undefined if none is kept or the stored one belongs to another deployment.
   */
  load(deploymentId: Uint8Array): Promise<Attestation | undefined> {
    return settle(() => {
      return storedAttestation(this.entries.get(bytesToHex(deploymentId)), deploymentId);
    });
  }

  /**
   * Keeps a copy of an attestation.
   *
   * @param attestation The attestation.
   */
  save(attestation: Attestation): Promise<void> {
    return settle(() => {
      this.entries.set(bytesToHex(attestation.deploymentId), serializeAttestation(attestation));
    });
  }

  /**
   * Forgets the attestation of a deployment.
   *
   * @param deploymentId The 32-byte deployment identifier.
   */
  remove(deploymentId: Uint8Array): Promise<void> {
    return settle(() => {
      this.entries.delete(bytesToHex(deploymentId));
    });
  }
}

/**
 * Keeps attestations in the browser's localStorage, or in any storage with the same interface, under a key
 * made of a prefix and the deployment identifier.
 */
export class LocalStorageAttestationStore implements AttestationStore {
  private readonly storage: KeyValueStorage;
  private readonly prefix: string;

  /**
   * Creates a store.
   *
   * @param storage The storage. Defaults to the browser's localStorage.
   * @param prefix The key prefix. Defaults to {@link DEFAULT_STORAGE_PREFIX}.
   * @throws {ClientError} STORAGE_UNAVAILABLE if no storage is given and the environment has no localStorage.
   */
  constructor(storage?: KeyValueStorage, prefix: string = DEFAULT_STORAGE_PREFIX) {
    const found = storage ?? (globalThis as { localStorage?: KeyValueStorage }).localStorage;

    if (found === undefined) {
      throw new ClientError("STORAGE_UNAVAILABLE", "This environment has no localStorage");
    }

    this.storage = found;
    this.prefix = prefix;
  }

  /**
   * Reads the attestation of a deployment.
   *
   * @param deploymentId The 32-byte deployment identifier.
   * @returns The attestation, or undefined if none is kept or the stored one belongs to another deployment.
   * @throws {ClientError} INVALID_ATTESTATION if the stored value cannot be read.
   */
  load(deploymentId: Uint8Array): Promise<Attestation | undefined> {
    return settle(() => {
      return storedAttestation(this.storage.getItem(this.prefix + bytesToHex(deploymentId)) ?? undefined, deploymentId);
    });
  }

  /**
   * Keeps an attestation.
   *
   * @param attestation The attestation.
   */
  save(attestation: Attestation): Promise<void> {
    return settle(() => {
      this.storage.setItem(this.prefix + bytesToHex(attestation.deploymentId), serializeAttestation(attestation));
    });
  }

  /**
   * Forgets the attestation of a deployment.
   *
   * @param deploymentId The 32-byte deployment identifier.
   */
  remove(deploymentId: Uint8Array): Promise<void> {
    return settle(() => {
      this.storage.removeItem(this.prefix + bytesToHex(deploymentId));
    });
  }
}
