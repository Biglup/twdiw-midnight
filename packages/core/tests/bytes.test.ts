/**
 * \file bytes.test.ts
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

import { assertBytes32, bigintToBytesLE, bytesToBase64Url, bytesToBigintLE, concatBytes } from "../src/index.js";

describe("concatBytes", () => {
  it("joins the parts in order", () => {
    expect(concatBytes(Uint8Array.of(1, 2), Uint8Array.of(), Uint8Array.of(3))).toEqual(Uint8Array.of(1, 2, 3));
  });

  it("returns an empty array when there are no parts", () => {
    expect(concatBytes()).toEqual(new Uint8Array());
  });

  it("returns a copy that does not share memory with the parts", () => {
    const part = Uint8Array.of(7);
    const result = concatBytes(part);

    part[0] = 8;

    expect(result).toEqual(Uint8Array.of(7));
  });
});

describe("assertBytes32", () => {
  it("returns a 32-byte value", () => {
    const value = new Uint8Array(32);

    expect(assertBytes32("Seed", value)).toBe(value);
  });

  it("rejects other lengths and names the value", () => {
    expect(() => assertBytes32("Seed", new Uint8Array(31))).toThrow("Seed must be 32 bytes, got 31");
  });
});

describe("bigintToBytesLE", () => {
  it("writes the least significant byte first", () => {
    expect(bigintToBytesLE(0x0102n, 4)).toEqual(Uint8Array.of(2, 1, 0, 0));
  });

  it("rejects negative values and values that do not fit", () => {
    expect(() => bigintToBytesLE(-1n, 4)).toThrow("does not fit");
    expect(() => bigintToBytesLE(1n << 32n, 4)).toThrow("does not fit");
  });
});

describe("bytesToBigintLE", () => {
  it("reverses bigintToBytesLE", () => {
    expect(bytesToBigintLE(bigintToBytesLE(0xdeadbeefn, 8))).toBe(0xdeadbeefn);
  });

  it("reads an empty array as zero", () => {
    expect(bytesToBigintLE(new Uint8Array())).toBe(0n);
  });
});

describe("bytesToBase64Url", () => {
  it("encodes every remainder length without padding", () => {
    const text = new TextEncoder().encode("foobar");

    expect(bytesToBase64Url(text.subarray(0, 0))).toBe("");
    expect(bytesToBase64Url(text.subarray(0, 1))).toBe("Zg");
    expect(bytesToBase64Url(text.subarray(0, 2))).toBe("Zm8");
    expect(bytesToBase64Url(text.subarray(0, 3))).toBe("Zm9v");
    expect(bytesToBase64Url(text)).toBe("Zm9vYmFy");
  });

  it("uses the URL safe characters", () => {
    expect(bytesToBase64Url(Uint8Array.of(0xfb, 0xff, 0xbf))).toBe("-_-_");
  });

  it("matches the Node.js base64url encoder", () => {
    const bytes = Uint8Array.from({ length: 256 }, (_, index) => (index * 7 + 3) & 0xff);

    for (let length = 0; length <= bytes.length; length += 17) {
      const part = bytes.subarray(0, length);

      expect(bytesToBase64Url(part)).toBe(Buffer.from(part).toString("base64url"));
    }
  });
});
