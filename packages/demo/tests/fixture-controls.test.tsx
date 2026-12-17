/**
 * \file fixture-controls.test.tsx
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

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { FixtureControls } from "../src/fixtures/FixtureControls.js";
import { FIXTURE_PRESENTATION_PATH } from "../src/fixtures/endpoints.js";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("FixtureControls", () => {
  it("asks the dev server for a presentation of the session's request and hands it on", async () => {
    const fetchMock = vi.fn(() => Promise.resolve(new Response("jwt")));
    const onPresentation = vi.fn();

    vi.stubGlobal("fetch", fetchMock);
    render(
      <FixtureControls
        language="en"
        request={() => Promise.resolve({ nonce: "n", audience: "a" })}
        onPresentation={onPresentation}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Use test presentation" }));

    await vi.waitFor(() => {
      expect(onPresentation).toHaveBeenCalledWith("jwt");
    });
    expect(fetchMock).toHaveBeenCalledWith(FIXTURE_PRESENTATION_PATH, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nonce: "n", audience: "a" })
    });
  });

  it("labels the button in Traditional Chinese", () => {
    render(<FixtureControls language="zh" request={() => Promise.resolve(undefined)} onPresentation={vi.fn()} />);

    expect(screen.getByRole("button", { name: "使用測試憑證" })).toBeTruthy();
  });

  it("reports a dev server that refuses", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("", { status: 500 })));
    render(
      <FixtureControls
        language="en"
        request={() => Promise.resolve({ nonce: "n", audience: "a" })}
        onPresentation={vi.fn()}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "Use test presentation" }));

    expect((await screen.findByRole("alert")).textContent).toBe("The test presentation could not be made.");
  });

  it("reports that no session is open", async () => {
    render(<FixtureControls language="en" request={() => Promise.resolve(undefined)} onPresentation={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Use test presentation" }));

    expect(await screen.findByRole("alert")).toBeTruthy();
  });
});
