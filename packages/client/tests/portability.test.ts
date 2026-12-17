/**
 * \file portability.test.ts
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

import { readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SOURCE_DIRECTORY = fileURLToPath(new URL("../src/", import.meta.url));
const SOURCE_FILES = readdirSync(SOURCE_DIRECTORY).filter((name) => name.endsWith(".ts"));

/**
 * Reads a source file of the package.
 *
 * @param name The file name inside the source directory.
 * @returns The file text.
 */
function readSource(name: string): string {
  return readFileSync(SOURCE_DIRECTORY + name, "utf8");
}

/**
 * Lists the module specifiers a source text imports or re-exports, statically or dynamically.
 *
 * @param source The source text.
 * @returns The specifiers.
 */
function importedModules(source: string): string[] {
  return Array.from(
    source.matchAll(/(?:\bfrom|\bimport|\brequire)\s*\(?\s*["']([^"']+)["']/g),
    (match) => match[1] ?? ""
  );
}

/**
 * Checks whether a module specifier names a Node.js built-in module.
 *
 * @param specifier The module specifier.
 * @returns True if the module is built into Node.js.
 */
function isNodeBuiltin(specifier: string): boolean {
  return specifier.startsWith("node:") || builtinModules.includes(specifier.split("/")[0] ?? "");
}

describe("source portability", () => {
  it("finds the source files", () => {
    expect(SOURCE_FILES).toContain("index.ts");
  });

  it("detects Node.js built-in modules", () => {
    expect(importedModules('import { a } from "node:crypto";\nexport * from "fs";\nawait import("./b.js");')).toEqual([
      "node:crypto",
      "fs",
      "./b.js"
    ]);
    expect(isNodeBuiltin("node:crypto")).toBe(true);
    expect(isNodeBuiltin("fs")).toBe(true);
    expect(isNodeBuiltin("@noble/hashes/sha2.js")).toBe(false);
  });

  it.each(SOURCE_FILES)("%s imports no Node.js built-in module", (name) => {
    expect(importedModules(readSource(name)).filter(isNodeBuiltin)).toEqual([]);
  });

  it.each(SOURCE_FILES)("%s does not use Buffer", (name) => {
    expect(readSource(name)).not.toMatch(/\bBuffer\b/);
  });
});
