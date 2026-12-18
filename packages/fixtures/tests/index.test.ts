/**
 * \file index.test.ts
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

import { describe, expect, it } from "vitest";

import { toBase64Url } from "../src/index.js";

describe("toBase64Url", () => {
  it("encodes a JOSE header", () => {
    expect(toBase64Url('{"alg":"ES256"}')).toBe("eyJhbGciOiJFUzI1NiJ9");
  });

  it("uses the URL alphabet without padding", () => {
    expect(toBase64Url(Uint8Array.of(0xfb, 0xff))).toBe("-_8");
  });

  it("encodes text as UTF-8", () => {
    expect(toBase64Url("門號")).toBe("6ZaA6Jmf");
  });
});
