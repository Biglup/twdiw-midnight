/**
 * \file FixtureControls.tsx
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

import { useState } from "react";

import type { FixtureControlsProps } from "../App.js";
import type { Language } from "../i18n.js";
import { FIXTURE_PRESENTATION_PATH } from "./endpoints.js";

/** The texts of the test presentation controls. */
const LABELS: Readonly<Record<Language, { note: string; button: string; working: string; failed: string }>> = {
  zh: {
    note: "開發模式：不使用錢包。",
    button: "使用測試憑證",
    working: "正在產生測試憑證…",
    failed: "無法產生測試憑證。"
  },
  en: {
    note: "Development mode: no wallet is used.",
    button: "Use test presentation",
    working: "Preparing the test presentation...",
    failed: "The test presentation could not be made."
  }
};

/**
 * Asks the dev server for a presentation of a test phone number card made for a request.
 *
 * @param nonce The nonce the presentation must carry.
 * @param audience The audience the presentation must be made for.
 * @returns The presentation JWT.
 * @throws {Error} If the dev server refuses.
 */
async function fetchPresentation(nonce: string, audience: string): Promise<string> {
  const response = await fetch(FIXTURE_PRESENTATION_PATH, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nonce, audience })
  });

  if (!response.ok) {
    throw new Error(`The dev server answered ${String(response.status)}`);
  }

  return response.text();
}

/**
 * A button that answers the open session with a test presentation, for development without a wallet app.
 * The dev server makes the presentation with test-only keys, so nothing here is part of a production build.
 *
 * @param props The language, the session request and what to do with the presentation.
 * @returns The controls.
 */
export function FixtureControls({ language, request, onPresentation }: FixtureControlsProps) {
  const labels = LABELS[language];
  const [phase, setPhase] = useState<"idle" | "working" | "failed">("idle");

  const run = async (): Promise<void> => {
    setPhase("working");

    try {
      const needed = await request();

      if (needed === undefined) {
        throw new Error("No session is open");
      }

      onPresentation(await fetchPresentation(needed.nonce, needed.audience));
      setPhase("idle");
    } catch {
      setPhase("failed");
    }
  };

  return (
    <div className="fixtures">
      <p>{labels.note}</p>
      <button type="button" disabled={phase === "working"} onClick={() => void run()}>
        {phase === "working" ? labels.working : labels.button}
      </button>
      {phase === "failed" && <p role="alert">{labels.failed}</p>}
    </div>
  );
}
