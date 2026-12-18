/**
 * \file fixture-plugin.ts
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

import { type Plugin, runnerImport } from "vite";

import { FIXTURE_ZK_CONFIG_PATH } from "../src/fixtures/endpoints.js";
import type { FixtureBackend } from "./fixture-backend.js";

/** The contract address the page is given in fixture mode, where no contract is used. */
const PLACEHOLDER_CONTRACT_ADDRESS = "0".repeat(64);

/** The name of the environment variable that turns fixture mode on. */
export const FIXTURES_VARIABLE = "DEMO_FIXTURES";

/**
 * Tells whether fixture mode is on: the variable is set to something other than 0 or the empty text.
 *
 * @param environment The environment variables.
 * @returns True if fixture mode is on.
 */
export function fixturesEnabled(environment: Readonly<Record<string, string | undefined>>): boolean {
  const value = environment[FIXTURES_VARIABLE];

  return value !== undefined && value !== "" && value !== "0";
}

/**
 * A Vite plugin for the dev server only. It starts in-process operators and a relay with a generated test
 * deployment, forwards the page's requests to them, makes test presentations with test-only keys, and
 * points the page's configuration at them. It loads the test packages through the dev server's own module
 * runner, so none of them is part of the page's module graph or of a production build.
 *
 * @returns The plugin.
 */
export function fixtureServer(): Plugin {
  let backend: FixtureBackend | undefined;

  return {
    name: "twdiw-midnight-fixture-server",
    apply: "serve",
    async config() {
      const { module } = await runnerImport<typeof import("./fixture-backend.js")>("./fixture-backend.ts", {
        configFile: false,
        root: import.meta.dirname,
        environments: { inline: { resolve: { conditions: ["source"], noExternal: [/^@biglup\/twdiw-midnight-/] } } }
      });

      backend = await module.startFixtureBackend();

      return {
        define: {
          "import.meta.env.VITE_NETWORK": JSON.stringify("undeployed"),
          "import.meta.env.VITE_CONTRACT_ADDRESS": JSON.stringify(PLACEHOLDER_CONTRACT_ADDRESS),
          "import.meta.env.VITE_OPERATOR_URLS": JSON.stringify(backend.operatorPaths.join(",")),
          "import.meta.env.VITE_DEPLOYMENT_DIGEST": JSON.stringify(backend.deploymentDigest),
          "import.meta.env.VITE_RELAY_URL": JSON.stringify(backend.relayPath),
          "import.meta.env.VITE_ZK_CONFIG_URL": JSON.stringify(FIXTURE_ZK_CONFIG_PATH)
        }
      };
    },
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        if (backend === undefined) {
          next();
        } else {
          backend.handle(request, response, next);
        }
      });
      server.httpServer?.once("close", () => {
        void backend?.close();
      });
    }
  };
}
