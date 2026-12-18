#!/usr/bin/env node
/**
 * \file deploy-main.ts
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

import { runDeployCli } from "./deploy-cli.js";

try {
  await runDeployCli(process.argv.slice(2), {
    stdout: (text) => process.stdout.write(text),
    env: process.env,
    cwd: process.env["INIT_CWD"] ?? process.cwd()
  });
  process.exit(0);
} catch (error) {
  process.stderr.write((error instanceof Error ? error.message : String(error)) + "\n");
  process.exit(1);
}
