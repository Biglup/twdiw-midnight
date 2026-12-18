/**
 * \file vite.config.ts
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

import react from "@vitejs/plugin-react";
import { defaultClientConditions, defineConfig } from "vite";

import { fixturesEnabled, fixtureServer } from "./dev/fixture-plugin.js";

/**
 * The page's build configuration. Workspace packages resolve to their sources through the source export
 * condition. Fixture mode exists only on the dev server: a production build defines the flag as false, so
 * the code behind it and the test packages it needs are left out. The preview server serves a build and never
 * starts the fixture backend. Node's `events` and `assert` come from their browser packages, and the
 * `NODE_DEBUG` lookup of the `util` they pull in is fixed at build time. Node's `Buffer` comes from the `buffer`
 * package, which the page installs as the global `Buffer` before it loads Midnight.js, because Midnight.js and
 * the address format and SCALE codec packages it uses read a bare global `Buffer` that a browser does not have.
 * The same step installs a minimal global `process`, which the browser `assert` reads when an assertion fails.
 */
export default defineConfig(({ command, isPreview }) => {
  const fixtures = command === "serve" && !isPreview && fixturesEnabled(process.env);

  return {
    plugins: [react(), ...(fixtures ? [fixtureServer()] : [])],
    define: { __DEMO_FIXTURES__: JSON.stringify(fixtures), "process.env.NODE_DEBUG": "false" },
    resolve: { conditions: ["source", ...defaultClientConditions] }
  };
});
