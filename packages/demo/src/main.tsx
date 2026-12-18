/**
 * \file main.tsx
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

import { LocalStorageAttestationStore } from "@biglup/twdiw-midnight-client";
import { type ComponentType, StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App, type FixtureControlsProps } from "./App.js";
import { type DemoConfig, parseDemoConfig } from "./config.js";
import { MESSAGES } from "./i18n.js";
import { connectWallet } from "./midnight.js";
import type { DemoServices } from "./services.js";
import { createVerificationServices } from "./verification.js";
import "./styles.css";

/**
 * Builds the services of the page from its configuration.
 *
 * @param config The page configuration.
 * @returns The services.
 */
function createServices(config: DemoConfig): DemoServices {
  const now = (): number => Math.floor(Date.now() / 1000);

  return {
    connectWallet: () => connectWallet(config),
    now,
    ...createVerificationServices(config, { store: new LocalStorageAttestationStore(), now })
  };
}

/**
 * Loads the test presentation controls when the page runs in fixture mode.
 *
 * @returns The component, or undefined when fixture mode is off.
 */
async function loadFixtureControls(): Promise<ComponentType<FixtureControlsProps> | undefined> {
  return __DEMO_FIXTURES__ ? (await import("./fixtures/FixtureControls.js")).FixtureControls : undefined;
}

/**
 * Starts the page, or shows why it cannot start when its configuration is wrong.
 */
async function start(): Promise<void> {
  const container = document.getElementById("root");

  if (container === null) {
    throw new Error("The page has no root element");
  }

  const root = createRoot(container);

  try {
    const config = parseDemoConfig(import.meta.env, window.location.origin);

    root.render(
      <StrictMode>
        <App services={createServices(config)} fixtureControls={await loadFixtureControls()} />
      </StrictMode>
    );
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);

    container.textContent = `${MESSAGES.zh.configurationError} ${reason} (${MESSAGES.en.configurationError} ${reason})`;
  }
}

void start();
