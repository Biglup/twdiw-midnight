/**
 * \file flow.test.ts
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

import { describe, expect, it } from "vitest";

import { currentStep, type FlowAction, type FlowState, INITIAL_STATE, reduceFlow } from "../src/flow.js";

/**
 * Applies actions in order.
 *
 * @param actions The actions.
 * @returns The state after the last one.
 */
function run(...actions: FlowAction[]): FlowState {
  return actions.reduce(reduceFlow, INITIAL_STATE);
}

describe("reduceFlow", () => {
  it("follows the wallet connection", () => {
    expect(run({ type: "wallet-connecting" }).wallet).toEqual({ status: "connecting" });
    expect(run({ type: "wallet-connected", name: "Lace" }).wallet).toEqual({ status: "connected", name: "Lace" });
    expect(run({ type: "wallet-failed", failure: "WALLET_MISSING" }).wallet).toEqual({
      status: "failed",
      failure: "WALLET_MISSING"
    });
  });

  it("follows the verification from request to attestation", () => {
    const waiting = run({ type: "verify-starting" }, { type: "verify-waiting", link: "link", expiresAt: 10 });

    expect(waiting.verify).toEqual({ status: "waiting", link: "link", expiresAt: 10 });
    expect(reduceFlow(waiting, { type: "verify-attesting" }).verify).toEqual({ status: "attesting" });
    expect(reduceFlow(waiting, { type: "verify-done", validUntil: 99 }).verify).toEqual({
      status: "verified",
      validUntil: 99
    });
  });

  it("returns to the start when the wait is cancelled", () => {
    expect(run({ type: "verify-starting" }, { type: "verify-cancelled" }).verify).toEqual({ status: "idle" });
  });

  it("records a failed verification", () => {
    expect(run({ type: "verify-failed", failure: "RELAY_FAILED" }).verify).toEqual({
      status: "failed",
      failure: "RELAY_FAILED"
    });
  });

  it("follows the registration", () => {
    expect(run({ type: "join-proving" }).join).toEqual({ status: "proving" });
    expect(run({ type: "join-done", transactionId: "tx" }).join).toEqual({ status: "joined", transactionId: "tx" });
    expect(run({ type: "join-already" }).join).toEqual({ status: "already" });
    expect(run({ type: "join-failed", failure: "PROOF_FAILED" }).join).toEqual({
      status: "failed",
      failure: "PROOF_FAILED"
    });
  });

  it("returns verification to idle when the attestation is found expired", () => {
    const state = run({ type: "verify-done", validUntil: 1 }, { type: "verify-expired" });

    expect(state.verify).toEqual({ status: "idle" });
  });

  it("forgets an earlier registration result when verification starts again", () => {
    const state = run({ type: "join-already" }, { type: "verify-starting" });

    expect(state.join).toEqual({ status: "idle" });
  });
});

describe("currentStep", () => {
  it("is connect until the wallet is connected", () => {
    expect(currentStep(INITIAL_STATE)).toBe("connect");
  });

  it("is verify until an attestation is held", () => {
    expect(currentStep(run({ type: "wallet-connected", name: "Lace" }))).toBe("verify");
  });

  it("is join once connected and verified", () => {
    expect(currentStep(run({ type: "wallet-connected", name: "Lace" }, { type: "verify-done", validUntil: 1 }))).toBe(
      "join"
    );
  });

  it("stays on connect when the holder verified first", () => {
    expect(currentStep(run({ type: "verify-done", validUntil: 1 }))).toBe("connect");
  });
});
