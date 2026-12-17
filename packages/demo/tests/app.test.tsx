/**
 * \file app.test.tsx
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

import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { App, type FixtureControlsProps } from "../src/App.js";
import { DemoError, NULLIFIER_USED_MESSAGE } from "../src/errors.js";
import { MESSAGES } from "../src/i18n.js";
import type { ConnectedWallet, DemoServices } from "../src/services.js";
import { EXPIRY, fakeAttestation, fakeServices, fakeSession } from "./fakes.js";

afterEach(cleanup);

const EN = MESSAGES.en;
const ZH = MESSAGES.zh;
const VALID_UNTIL = new Date(EXPIRY * 1000).toLocaleDateString(EN.locale, { dateStyle: "long" });

/**
 * Renders the page in English.
 *
 * @param services The services.
 * @param fixtureControls Test presentation controls, if any.
 */
function renderPage(services: DemoServices, fixtureControls?: (props: FixtureControlsProps) => null): void {
  render(<App services={services} initialLanguage="en" fixtureControls={fixtureControls} />);
}

/**
 * Clicks a button by its label.
 *
 * @param label The label.
 */
function press(label: string): void {
  fireEvent.click(screen.getByRole("button", { name: label }));
}

describe("App", () => {
  it("shows the three steps and the panel of what each party learned", () => {
    renderPage(fakeServices());

    for (const heading of Object.values(EN.steps)) {
      expect(screen.getByRole("heading", { name: heading })).toBeTruthy();
    }

    expect(screen.getByRole("heading", { name: EN.learnedTitle })).toBeTruthy();

    for (const note of EN.learned) {
      expect(screen.getByText(note.party)).toBeTruthy();
    }
  });

  it("switches between Traditional Chinese and English", () => {
    render(<App services={fakeServices()} />);

    expect(screen.getByRole("heading", { name: ZH.title })).toBeTruthy();

    press(ZH.switchLanguage);

    expect(screen.getByRole("heading", { name: EN.title })).toBeTruthy();
  });

  it("connects the wallet and shows its name", async () => {
    renderPage(fakeServices());

    press(EN.buttons.connect);

    expect(await screen.findByText(EN.status.connected("Lace"))).toBeTruthy();
  });

  it("explains a failed connection", async () => {
    renderPage(fakeServices({ connectWallet: () => Promise.reject(new DemoError("WALLET_MISSING", "none")) }));

    press(EN.buttons.connect);

    expect((await screen.findByRole("alert")).textContent).toBe(EN.failures.WALLET_MISSING);
  });

  it("shows the request as a QR code and then the attestation's validity", async () => {
    const session = fakeSession();

    renderPage(fakeServices({ beginVerification: () => Promise.resolve(session) }));
    press(EN.buttons.verify);

    expect(await screen.findByRole("img", { name: EN.status.scan })).toBeTruthy();
    expect(screen.getByRole("link", { name: EN.status.openOnPhone }).getAttribute("href")).toBe(session.link);

    session.answer("presentation");

    expect(await screen.findByText(EN.status.verified(VALID_UNTIL))).toBeTruthy();
  });

  it("offers a way back when the verification fails", async () => {
    renderPage(fakeServices({ beginVerification: () => Promise.reject(new Error("down")) }));

    press(EN.buttons.verify);

    expect((await screen.findByRole("alert")).textContent).toBe(EN.failures.UNKNOWN);
    expect(screen.getByRole("button", { name: EN.buttons.retry })).toBeTruthy();
  });

  it("restores a verification kept from an earlier visit", async () => {
    renderPage(fakeServices({ restoreAttestation: () => Promise.resolve(fakeAttestation()) }));

    expect(await screen.findByText(EN.status.verified(VALID_UNTIL))).toBeTruthy();
  });

  it("keeps joining unavailable until the wallet is connected and the holder is verified", async () => {
    renderPage(fakeServices({ restoreAttestation: () => Promise.resolve(fakeAttestation()) }));
    await screen.findByText(EN.status.verified(VALID_UNTIL));

    expect(screen.getByRole<HTMLButtonElement>("button", { name: EN.buttons.join }).disabled).toBe(true);

    press(EN.buttons.connect);
    await screen.findByText(EN.status.connected("Lace"));

    expect(screen.getByRole<HTMLButtonElement>("button", { name: EN.buttons.join }).disabled).toBe(false);
  });

  /**
   * Connects, restores an attestation and presses join, with a wallet whose join is given.
   *
   * @param join What joining does.
   */
  async function joinWith(join: ConnectedWallet["join"]): Promise<void> {
    renderPage(
      fakeServices({
        connectWallet: () => Promise.resolve({ name: "Lace", join }),
        restoreAttestation: () => Promise.resolve(fakeAttestation())
      })
    );
    press(EN.buttons.connect);
    await screen.findByText(EN.status.connected("Lace"));
    await screen.findByText(EN.status.verified(VALID_UNTIL));
    press(EN.buttons.join);
  }

  it("shows the transaction when joining works", async () => {
    await joinWith(() => Promise.resolve({ transactionId: "tx-9" }));

    expect(await screen.findByText(EN.status.joined("tx-9"))).toBeTruthy();
  });

  it("shows Already registered on a second attempt", async () => {
    await joinWith(() => Promise.reject(new Error(NULLIFIER_USED_MESSAGE)));

    expect(await screen.findByText("Already registered")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("shows other failures of joining", async () => {
    await joinWith(() => Promise.reject(new Error("proof server down")));

    expect((await screen.findByRole("alert")).textContent).toBe(EN.failures.UNKNOWN);
  });

  it("shows no test presentation controls unless it is given them", async () => {
    const { container } = render(<App services={fakeServices()} initialLanguage="en" />);

    press(EN.buttons.verify);
    await screen.findByRole("img", { name: EN.status.scan });

    expect(container.querySelector(".fixtures")).toBeNull();
  });

  it("gives the test presentation controls the open session's request and uses what they return", async () => {
    const session = fakeSession();
    const seen = vi.fn();
    const controls = ({ request, onPresentation }: FixtureControlsProps): null => {
      void request().then((needed) => {
        seen(needed);
        onPresentation("test presentation");
      });

      return null;
    };

    renderPage(fakeServices({ beginVerification: () => Promise.resolve(session) }), controls);
    press(EN.buttons.verify);

    expect(await screen.findByText(EN.status.verified(VALID_UNTIL))).toBeTruthy();
    await waitFor(() => {
      expect(seen).toHaveBeenCalledWith({ nonce: "nonce", audience: "audience" });
    });
    expect(session.attested).toEqual(["test presentation"]);
  });
});
