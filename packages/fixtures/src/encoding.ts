/**
 * \file encoding.ts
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

/**
 * Encodes bytes or a UTF-8 text as base64url without padding, the encoding of every part of
 * an SD-JWT, a disclosure and a key binding JWT.
 *
 * @param input The bytes, or a text that is encoded as UTF-8 first.
 * @returns The base64url text.
 */
export function toBase64Url(input: Uint8Array | string): string {
  return Buffer.from(input).toString("base64url");
}
