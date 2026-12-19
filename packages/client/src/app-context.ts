/**
 * \file app-context.ts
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

import { concatBytes } from "@biglup/twdiw-midnight-core";
import { sha256 } from "@noble/hashes/sha2.js";

/** Domain tag of the app context hash. */
export const APP_CONTEXT_TAG = "twdiw-midnight:app-context:v1";

/** Domain tag of the claim binding hash. */
export const BINDING_TAG = "twdiw-midnight:binding:v1";

/**
 * Turns the human-readable name of an app context, such as "show-2027-03-presale", into the 32 bytes the
 * contract takes: SHA-256(len(tag) || tag || name) with the tag {@link APP_CONTEXT_TAG} and the name as UTF-8.
 * Every holder that proves to the same app must use the same name, so the app should publish it.
 *
 * @param name The name of the app context.
 * @returns The 32-byte app context.
 * @throws {Error} If the name is empty.
 */
export function appContext(name: string): Uint8Array {
  if (name.length === 0) {
    throw new Error("App context name must not be empty");
  }

  return taggedHash(APP_CONTEXT_TAG, name);
}

/**
 * Turns a value that identifies the claimant, such as the address that receives what the app grants or a session
 * id the app issued, into the 32-byte binding the contract records with the nullifier: SHA-256(len(tag) || tag ||
 * value) with the tag {@link BINDING_TAG} and the value as UTF-8. The binding is public. The app accepts a reported
 * nullifier only if the ledger maps it to the binding it expects, so the app and the holder must derive it from the
 * same value.
 *
 * @param value The value that identifies the claimant.
 * @returns The 32-byte binding.
 * @throws {Error} If the value is empty.
 */
export function claimBinding(value: string): Uint8Array {
  if (value.length === 0) {
    throw new Error("Binding value must not be empty");
  }

  return taggedHash(BINDING_TAG, value);
}

/**
 * Hashes a UTF-8 text under a domain tag: SHA-256(len(tag) || tag || text).
 *
 * @param tag The domain tag.
 * @param text The text.
 * @returns The 32-byte hash.
 */
function taggedHash(tag: string, text: string): Uint8Array {
  const label = new TextEncoder().encode(tag);

  return sha256(concatBytes(Uint8Array.of(label.length), label, new TextEncoder().encode(text)));
}
