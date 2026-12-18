/**
 * \file buffer-global.ts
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

import { Buffer } from "buffer";

/** The part of Node's `process` that the browser version of `assert` reads when an assertion fails. */
interface ProcessGlobal {
  /** The environment variables, of which there are none in a browser. */
  readonly env: Record<string, string | undefined>;
  /** The standard error stream, which is not a terminal in a browser. */
  readonly stderr: { readonly isTTY: boolean };
}

/**
 * Makes the browser version of Node's `Buffer` the page's global `Buffer`, unless one is already there. Some
 * Midnight.js packages and the address format and SCALE codec packages they use read a bare global `Buffer`,
 * for example to turn the Bech32m keys the wallet returns into hexadecimal, and a browser has none. It also
 * installs a minimal global `process` if there is none, because the browser version of `assert` reads
 * `process.stderr` and `process.emitWarning` when an assertion fails, and without it the failure would turn
 * into a `ReferenceError`. Its standard error is not a terminal, so failures are described without colours, and
 * it has no `emitWarning`, so warnings go to the console. It has to run before any Midnight.js package is loaded.
 */
export function installBufferGlobal(): void {
  const scope: { Buffer?: unknown; process?: ProcessGlobal } = globalThis;

  scope.Buffer ??= Buffer;
  scope.process ??= { env: {}, stderr: { isTTY: false } };
}
