/**
 * \file controller.test.ts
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

import { ClientError } from "@biglup/twdiw-midnight-client";
import { describe, expect, it } from "vitest";

import { DemoController } from "../src/controller.js";
import { DemoError, NULLIFIER_USED_MESSAGE } from "../src/errors.js";
import { type FlowAction, type FlowState, INITIAL_STATE, reduceFlow } from "../src/flow.js";
import type { DemoServices } from "../src/services.js";
import { deferredAttestation, EXPIRY, fakeAttestation, fakeServices, fakeSession } from "./fakes.js";

/** A controller with the state its actions lead to. */
interface Harness {
  /** The controller. */
  readonly controller: DemoController;
  /** The actions it dispatched, in order. */
  readonly actions: FlowAction[];
  /** The state after the actions so far. */
  readonly state: () => FlowState;
}

/**
 * Creates a controller over services.
 *
 * @param services The services.
 * @returns The controller and what it reports.
 */
function harness(services: DemoServices): Harness {
  const actions: FlowAction[] = [];

  return {
    controller: new DemoController(services, (action) => actions.push(action)),
    actions,
    state: () => actions.reduce(reduceFlow, INITIAL_STATE)
  };
}

/** Lets pending promise callbacks run. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("DemoController.connect", () => {
  it("reports the wallet it connected to", async () => {
    const { controller, state } = harness(fakeServices());

    await controller.connect();

    expect(state().wallet).toEqual({ status: "connected", name: "Lace" });
  });

  it("reports why the wallet could not be connected", async () => {
    const { controller, state } = harness(
      fakeServices({ connectWallet: () => Promise.reject(new DemoError("WALLET_MISSING", "none")) })
    );

    await controller.connect();

    expect(state().wallet).toEqual({ status: "failed", failure: "WALLET_MISSING" });
  });
});

describe("DemoController.verify", () => {
  it("shows the request, waits for the wallet app and reports the attestation", async () => {
    const session = fakeSession();
    const { controller, actions, state } = harness(fakeServices({ beginVerification: () => Promise.resolve(session) }));
    const running = controller.verify();

    await settle();
    expect(state().verify).toEqual({ status: "waiting", link: session.link, expiresAt: session.expiresAt });

    session.answer("presentation");
    await running;

    expect(session.attested).toEqual(["presentation"]);
    expect(state().verify).toEqual({ status: "verified", validUntil: EXPIRY });
    expect(actions.map((action) => action.type)).toEqual([
      "verify-starting",
      "verify-waiting",
      "verify-attesting",
      "verify-done"
    ]);
  });

  it("reports a relay that cannot be used", async () => {
    const { controller, state } = harness(
      fakeServices({ beginVerification: () => Promise.reject(new ClientError("RELAY_FAILED", "down")) })
    );

    await controller.verify();

    expect(state().verify).toEqual({ status: "failed", failure: "RELAY_FAILED" });
  });

  it("reports operators that cannot give an attestation", async () => {
    const session = { ...fakeSession(), waitForPresentation: () => Promise.resolve("presentation") };
    const { controller, state } = harness(
      fakeServices({
        beginVerification: () =>
          Promise.resolve({
            ...session,
            attest: () => Promise.reject(new ClientError("NOT_ENOUGH_OPERATORS", "few"))
          })
      })
    );

    await controller.verify();

    expect(state().verify).toEqual({ status: "failed", failure: "NOT_ENOUGH_OPERATORS" });
  });

  it("returns to the start when the holder cancels the wait", async () => {
    const session = fakeSession();
    const { controller, state } = harness(fakeServices({ beginVerification: () => Promise.resolve(session) }));
    const running = controller.verify();

    await settle();
    controller.cancel();
    session.abort();
    await running;

    expect(state().verify).toEqual({ status: "idle" });
  });
});

describe("DemoController.usePresentation", () => {
  it("answers the open session with the presentation it is given", async () => {
    const session = fakeSession();
    const { controller, state } = harness(fakeServices({ beginVerification: () => Promise.resolve(session) }));
    const running = controller.verify();

    await settle();
    await controller.usePresentation("test presentation");
    session.abort();
    await running;

    expect(session.attested).toEqual(["test presentation"]);
    expect(state().verify).toEqual({ status: "verified", validUntil: EXPIRY });
  });

  it("does nothing without an open session", async () => {
    const { controller, actions } = harness(fakeServices());

    await controller.usePresentation("test presentation");

    expect(actions).toEqual([]);
  });

  it("reports operators that refuse the presentation", async () => {
    const session = {
      ...fakeSession(),
      attest: () => Promise.reject(new ClientError("PHONE_NUMBER_UNREADABLE", "none"))
    };
    const { controller, state } = harness(fakeServices({ beginVerification: () => Promise.resolve(session) }));
    const running = controller.verify();

    await settle();
    await controller.usePresentation("test presentation");
    session.abort();
    await running;

    expect(state().verify).toEqual({ status: "failed", failure: "PHONE_NUMBER_UNREADABLE" });
  });
});

describe("DemoController.describeRequest", () => {
  it("reads what the open session needs", async () => {
    const session = fakeSession();
    const { controller } = harness(fakeServices({ beginVerification: () => Promise.resolve(session) }));

    expect(await controller.describeRequest()).toBeUndefined();

    void controller.verify();
    await settle();

    expect(await controller.describeRequest()).toEqual({ nonce: "nonce", audience: "audience" });
    controller.cancel();
  });
});

describe("DemoController.restore", () => {
  it("shows an attestation kept from an earlier visit as verified", async () => {
    const { controller, state } = harness(
      fakeServices({ restoreAttestation: () => Promise.resolve(fakeAttestation()) })
    );

    await controller.restore();

    expect(state().verify).toEqual({ status: "verified", validUntil: EXPIRY });
  });

  it("shows nothing when none is kept or the operators cannot be reached", async () => {
    const none = harness(fakeServices());
    const down = harness(fakeServices({ restoreAttestation: () => Promise.reject(new Error("down")) }));

    await none.controller.restore();
    await down.controller.restore();

    expect(none.actions).toEqual([]);
    expect(down.actions).toEqual([]);
  });

  it("changes nothing when it finishes after a verification started", async () => {
    const kept = deferredAttestation();
    const session = fakeSession();
    const { controller, actions, state } = harness(
      fakeServices({ restoreAttestation: () => kept.promise, beginVerification: () => Promise.resolve(session) })
    );
    const restoring = controller.restore();
    const running = controller.verify();

    await settle();
    kept.resolve(fakeAttestation());
    await restoring;

    expect(state().verify).toEqual({ status: "waiting", link: session.link, expiresAt: session.expiresAt });
    expect(actions.map((action) => action.type)).toEqual(["verify-starting", "verify-waiting"]);

    session.answer("presentation");
    await running;

    expect(state().verify).toEqual({ status: "verified", validUntil: EXPIRY });
  });

  it("keeps the new attestation when it fails after a verification finished", async () => {
    const kept = deferredAttestation();
    const session = { ...fakeSession(), waitForPresentation: () => Promise.resolve("presentation") };
    const { controller, state } = harness(
      fakeServices({
        connectWallet: () => Promise.resolve({ name: "Lace", join: () => Promise.resolve({ transactionId: "tx-2" }) }),
        restoreAttestation: () => kept.promise,
        beginVerification: () => Promise.resolve(session)
      })
    );
    const restoring = controller.restore();

    await controller.connect();
    await controller.verify();
    kept.reject(new Error("down"));
    await restoring;
    await controller.join();

    expect(state().join).toEqual({ status: "joined", transactionId: "tx-2" });
  });

  it("changes nothing when it finishes after the controller was cancelled", async () => {
    const kept = deferredAttestation();
    const { controller, actions } = harness(fakeServices({ restoreAttestation: () => kept.promise }));
    const restoring = controller.restore();

    controller.cancel();
    kept.resolve(fakeAttestation());
    await restoring;
    await controller.join();

    expect(actions).toEqual([]);
  });
});

describe("DemoController.join", () => {
  /**
   * Connects and verifies, so the controller holds both a wallet and an attestation.
   *
   * @param services The services.
   * @returns The harness.
   */
  async function ready(services: DemoServices): Promise<Harness> {
    const result = harness({ ...services, restoreAttestation: () => Promise.resolve(fakeAttestation()) });

    await result.controller.connect();
    await result.controller.restore();

    return result;
  }

  it("reports the transaction that recorded the nullifier", async () => {
    const { controller, state } = await ready(fakeServices());

    await controller.join();

    expect(state().join).toEqual({ status: "joined", transactionId: "tx-1" });
  });

  it("shows a second attempt as already registered, not as a failure", async () => {
    const wallet = { name: "Lace", join: () => Promise.reject(new Error(NULLIFIER_USED_MESSAGE)) };
    const { controller, state } = await ready(fakeServices({ connectWallet: () => Promise.resolve(wallet) }));

    await controller.join();

    expect(state().join).toEqual({ status: "already" });
  });

  it("asks for a new verification when the attestation has expired", async () => {
    const wallet = { name: "Lace", join: () => Promise.reject(new ClientError("ATTESTATION_EXPIRED", "expired")) };
    const { controller, state, actions } = await ready(fakeServices({ connectWallet: () => Promise.resolve(wallet) }));

    await controller.join();

    expect(state().verify).toEqual({ status: "idle" });
    expect(state().join).toEqual({ status: "failed", failure: "ATTESTATION_EXPIRED" });
    expect(actions.at(-1)).toEqual({ type: "verify-expired" });

    await controller.join();

    expect(actions.filter((action) => action.type === "join-proving")).toHaveLength(1);
  });

  it("reports any other failure of the proof", async () => {
    const wallet = { name: "Lace", join: () => Promise.reject(new Error("proof server down")) };
    const { controller, state } = await ready(fakeServices({ connectWallet: () => Promise.resolve(wallet) }));

    await controller.join();

    expect(state().join).toEqual({ status: "failed", failure: "UNKNOWN" });
  });

  it("does nothing before a wallet is connected and an attestation is held", async () => {
    const { controller, actions } = harness(fakeServices());

    await controller.join();

    expect(actions).toEqual([]);
  });
});
