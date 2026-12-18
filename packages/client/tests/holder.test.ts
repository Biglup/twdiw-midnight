/**
 * \file holder.test.ts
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

import { concatBytes, holderCommitment, presentationNonce } from "@biglup/twdiw-midnight-core";
import { sha256 } from "@noble/hashes/sha2.js";
import { describe, expect, it } from "vitest";

import { APP_CONTEXT_TAG, appContext, BINDING_TAG, claimBinding, createHolder } from "../src/index.js";

describe("createHolder", () => {
  it("generates a fresh secret and its commitment", () => {
    const holder = createHolder();

    expect(holder.holderSecret).toHaveLength(32);
    expect(holder.holderCommitment).toEqual(holderCommitment(holder.holderSecret));
    expect(createHolder().holderSecret).not.toEqual(holder.holderSecret);
  });

  it("restores a holder from a kept secret", () => {
    const secret = new Uint8Array(32).fill(3);
    const holder = createHolder(secret);

    secret.fill(4);

    expect(holder.holderSecret).toEqual(new Uint8Array(32).fill(3));
    expect(holder.holderCommitment).toEqual(createHolder(new Uint8Array(32).fill(3)).holderCommitment);
  });

  it("refuses a secret that is not 32 bytes long", () => {
    expect(() => createHolder(new Uint8Array(31))).toThrow("Holder secret must be 32 bytes");
  });

  it("computes the presentation nonce the operators expect", () => {
    const holder = createHolder();
    const deploymentId = new Uint8Array(32).fill(7);

    expect(holder.nonceFor(deploymentId, 1_800_000_000)).toBe(
      presentationNonce(holder.holderCommitment, deploymentId, 1_800_000_000n)
    );
    expect(holder.nonceFor(deploymentId, 1_800_000_001)).not.toBe(holder.nonceFor(deploymentId, 1_800_000_000));
  });
});

describe("appContext", () => {
  it("hashes the name into 32 bytes", () => {
    expect(APP_CONTEXT_TAG).toBe("twdiw-midnight:app-context:v1");
    expect(appContext("show-2027-03-presale")).toHaveLength(32);
    expect(appContext("show-2027-03-presale")).toEqual(appContext("show-2027-03-presale"));
    expect(appContext("show-2027-03-presale")).not.toEqual(appContext("show-2027-04-presale"));
  });

  it("refuses an empty name", () => {
    expect(() => appContext("")).toThrow("must not be empty");
  });
});

describe("claimBinding", () => {
  it("hashes the value under its own tag into 32 bytes", () => {
    const label = new TextEncoder().encode(BINDING_TAG);
    const value = "mn_shield-addr_test1example";

    expect(BINDING_TAG).toBe("twdiw-midnight:binding:v1");
    expect(claimBinding(value)).toEqual(
      sha256(concatBytes(Uint8Array.of(label.length), label, new TextEncoder().encode(value)))
    );
  });

  it("is deterministic and depends on the value", () => {
    expect(claimBinding("session-1")).toHaveLength(32);
    expect(claimBinding("session-1")).toEqual(claimBinding("session-1"));
    expect(claimBinding("session-1")).not.toEqual(claimBinding("session-2"));
  });

  it("is separated from the app context of the same text", () => {
    expect(claimBinding("show-2027-03-presale")).not.toEqual(appContext("show-2027-03-presale"));
  });

  it("refuses an empty value", () => {
    expect(() => claimBinding("")).toThrow("Binding value must not be empty");
  });
});
