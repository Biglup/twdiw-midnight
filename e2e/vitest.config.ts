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

import { defineConfig, mergeConfig } from "vitest/config";

import base from "../vitest.config.base.js";

/** How long, in milliseconds, a step on the local network may take: wallet sync, deployment or a proof. */
const STEP_TIMEOUT_MS = 10 * 60_000;

/** Runs the end to end tests one after the other against the local network. */
export default mergeConfig(
  base,
  defineConfig({
    test: {
      include: ["**/*.e2e.test.ts"],
      testTimeout: STEP_TIMEOUT_MS,
      hookTimeout: STEP_TIMEOUT_MS,
      fileParallelism: false
    }
  })
);
