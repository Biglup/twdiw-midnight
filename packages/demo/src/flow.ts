/**
 * \file flow.ts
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

import type { DemoFailure } from "./errors.js";

/** The steps of the page, in order. */
export type StepName = "connect" | "verify" | "join";

/** The wallet connection. */
export type WalletState =
  | { readonly status: "idle" }
  | { readonly status: "connecting" }
  | { readonly status: "connected"; readonly name: string }
  | { readonly status: "failed"; readonly failure: DemoFailure };

/** The verification with the wallet app and the operators. */
export type VerifyState =
  | { readonly status: "idle" }
  | { readonly status: "starting" }
  | { readonly status: "waiting"; readonly link: string; readonly expiresAt: number }
  | { readonly status: "attesting" }
  | { readonly status: "verified"; readonly validUntil: number }
  | { readonly status: "failed"; readonly failure: DemoFailure };

/** The pre-sale registration. */
export type JoinState =
  | { readonly status: "idle" }
  | { readonly status: "proving" }
  | { readonly status: "joined"; readonly transactionId: string }
  | { readonly status: "already" }
  | { readonly status: "failed"; readonly failure: DemoFailure };

/** Everything the page shows. */
export interface FlowState {
  /** The wallet connection. */
  readonly wallet: WalletState;
  /** The verification. */
  readonly verify: VerifyState;
  /** The registration. */
  readonly join: JoinState;
}

/** A change of the page state. */
export type FlowAction =
  | { readonly type: "wallet-connecting" }
  | { readonly type: "wallet-connected"; readonly name: string }
  | { readonly type: "wallet-failed"; readonly failure: DemoFailure }
  | { readonly type: "verify-starting" }
  | { readonly type: "verify-waiting"; readonly link: string; readonly expiresAt: number }
  | { readonly type: "verify-attesting" }
  | { readonly type: "verify-done"; readonly validUntil: number }
  | { readonly type: "verify-failed"; readonly failure: DemoFailure }
  | { readonly type: "verify-cancelled" }
  | { readonly type: "verify-expired" }
  | { readonly type: "join-proving" }
  | { readonly type: "join-done"; readonly transactionId: string }
  | { readonly type: "join-already" }
  | { readonly type: "join-failed"; readonly failure: DemoFailure };

/** The state of a page that has not done anything yet. */
export const INITIAL_STATE: FlowState = {
  wallet: { status: "idle" },
  verify: { status: "idle" },
  join: { status: "idle" }
};

/**
 * Applies a change to the page state. Starting the verification again forgets an earlier registration
 * result, since that result belonged to the earlier attestation.
 *
 * @param state The current state.
 * @param action The change.
 * @returns The new state.
 */
export function reduceFlow(state: FlowState, action: FlowAction): FlowState {
  switch (action.type) {
    case "wallet-connecting":
      return { ...state, wallet: { status: "connecting" } };
    case "wallet-connected":
      return { ...state, wallet: { status: "connected", name: action.name } };
    case "wallet-failed":
      return { ...state, wallet: { status: "failed", failure: action.failure } };
    case "verify-starting":
      return { ...state, verify: { status: "starting" }, join: { status: "idle" } };
    case "verify-waiting":
      return { ...state, verify: { status: "waiting", link: action.link, expiresAt: action.expiresAt } };
    case "verify-attesting":
      return { ...state, verify: { status: "attesting" } };
    case "verify-done":
      return { ...state, verify: { status: "verified", validUntil: action.validUntil } };
    case "verify-failed":
      return { ...state, verify: { status: "failed", failure: action.failure } };
    case "verify-cancelled":
    case "verify-expired":
      return { ...state, verify: { status: "idle" } };
    case "join-proving":
      return { ...state, join: { status: "proving" } };
    case "join-done":
      return { ...state, join: { status: "joined", transactionId: action.transactionId } };
    case "join-already":
      return { ...state, join: { status: "already" } };
    case "join-failed":
      return { ...state, join: { status: "failed", failure: action.failure } };
  }
}

/**
 * Tells which step the holder is on: the first one that is not finished. Verifying does not need the wallet,
 * so a holder may do it before connecting; the step shown is only a guide.
 *
 * @param state The page state.
 * @returns The current step.
 */
export function currentStep(state: FlowState): StepName {
  if (state.wallet.status !== "connected") {
    return "connect";
  }

  if (state.verify.status !== "verified") {
    return "verify";
  }

  return "join";
}
