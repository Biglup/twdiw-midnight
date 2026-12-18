/**
 * \file vitest.config.ts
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

import { mergeConfig } from "vitest/config";

import base from "../../vitest.config.base.js";

/**
 * Tests run in a simulated browser against workspace sources, with fixture mode off. Node's VM modules are
 * enabled so a test can run the built scripts in a context without Node's globals.
 */
export default mergeConfig(base, {
  define: { __DEMO_FIXTURES__: "false" },
  test: { environment: "jsdom", execArgv: ["--experimental-vm-modules"] }
});
