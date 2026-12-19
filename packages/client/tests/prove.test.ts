/**
 * \file prove.test.ts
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

import { type HolderPrivateState, proofTimeBound } from "@biglup/twdiw-midnight-contract";
import { signAttestation } from "@biglup/twdiw-midnight-core";
import { describe, expect, it } from "vitest";

import { type Attestation, ClientError, proveForApp, type ProveProviders, witnessesFor } from "../src/index.js";

const NOW = 1_800_000_000;
const SIGNATURE = signAttestation(5n, new Uint8Array(32).fill(1));
const ATTESTATION: Attestation = {
  deploymentId: new Uint8Array(32).fill(1),
  holderSecret: new Uint8Array(32).fill(2),
  seed: new Uint8Array(32).fill(3),
  expiry: BigInt(NOW + 86_400),
  signatures: [SIGNATURE, undefined]
};
const CONTEXT = new Uint8Array(32).fill(9);
const BINDING = new Uint8Array(32).fill(6);

/** A contract handle that records its calls instead of proving. */
interface FakeContract {
  /** Every call in order: a stored private state or a call of prove. */
  readonly events: unknown[];
  /** The providers. */
  readonly providers: ProveProviders;
  /** The handle. */
  readonly contract: Parameters<typeof proveForApp>[0]["contract"];
}

/**
 * Creates a contract handle that records its calls and answers prove with a fixed nullifier.
 *
 * @returns The handle, its providers and the record.
 */
function fakeContract(): FakeContract {
  const events: unknown[] = [];

  return {
    events,
    providers: {
      privateStateProvider: {
        forContract: (address) => ({
          set: (id: string, state: HolderPrivateState) => {
            events.push({ address, id, state });

            return Promise.resolve();
          }
        })
      }
    },
    contract: {
      contractAddress: "0200",
      callTx: {
        prove: (appContext, binding, validUntil) => {
          events.push({ appContext, binding, validUntil });

          return Promise.resolve({
            public: { txId: "tx" },
            private: { result: { nullifier: new Uint8Array(32).fill(8), appContext, binding } }
          });
        }
      }
    }
  };
}

describe("witnessesFor", () => {
  it("returns the private state the contract's witnesses read, as a copy", () => {
    const state = witnessesFor(ATTESTATION);

    expect(state).toEqual({
      holderSecret: ATTESTATION.holderSecret,
      seed: ATTESTATION.seed,
      expiry: ATTESTATION.expiry,
      signatures: [SIGNATURE, undefined]
    });

    state.seed.fill(0);

    expect(ATTESTATION.seed).toEqual(new Uint8Array(32).fill(3));
  });
});

describe("proveForApp", () => {
  it("stores the attestation as private state, then calls prove with the binding and a coarse time bound", async () => {
    const fake = fakeContract();
    const proof = await proveForApp({
      attestation: ATTESTATION,
      appContext: CONTEXT,
      binding: BINDING,
      contract: fake.contract,
      providers: fake.providers,
      privateStateId: "holder",
      now: NOW
    });

    expect(fake.events).toEqual([
      { address: "0200", id: "holder", state: witnessesFor(ATTESTATION) },
      { appContext: CONTEXT, binding: BINDING, validUntil: proofTimeBound(BigInt(NOW)) }
    ]);
    expect(proof).toEqual({
      nullifier: new Uint8Array(32).fill(8),
      appContext: CONTEXT,
      binding: BINDING,
      validUntil: proofTimeBound(BigInt(NOW)),
      txId: "tx"
    });
  });

  it("asks for a fresh attestation when the time bound passes the expiry", async () => {
    const fake = fakeContract();
    const options = {
      attestation: ATTESTATION,
      appContext: CONTEXT,
      binding: BINDING,
      contract: fake.contract,
      providers: fake.providers,
      privateStateId: "holder"
    };

    await expect(proveForApp({ ...options, now: NOW + 82_801 })).rejects.toThrow("fresh attestation");
    await expect(proveForApp({ ...options, now: NOW + 86_400 })).rejects.toThrow(ClientError);
    await expect(proveForApp({ ...options, now: NOW + 86_400 })).rejects.toThrow("ATTESTATION_EXPIRED");
    expect(fake.events).toEqual([]);
    await expect(proveForApp({ ...options, now: NOW + 82_800 })).resolves.toMatchObject({
      validUntil: ATTESTATION.expiry
    });
  });

  it("refuses an app context that is not 32 bytes long", async () => {
    const fake = fakeContract();

    await expect(
      proveForApp({
        attestation: ATTESTATION,
        appContext: new Uint8Array(31),
        binding: BINDING,
        contract: fake.contract,
        providers: fake.providers,
        privateStateId: "holder",
        now: NOW
      })
    ).rejects.toThrow("App context must be 32 bytes");
  });

  it("refuses a binding that is not 32 bytes long", async () => {
    const fake = fakeContract();

    for (const binding of [new Uint8Array(31), new Uint8Array(33)]) {
      await expect(
        proveForApp({
          attestation: ATTESTATION,
          appContext: CONTEXT,
          binding,
          contract: fake.contract,
          providers: fake.providers,
          privateStateId: "holder",
          now: NOW
        })
      ).rejects.toThrow(`Binding must be 32 bytes, got ${String(binding.length)}`);
    }

    expect(fake.events).toEqual([]);
  });
});
