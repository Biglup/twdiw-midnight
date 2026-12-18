/**
 * \file build.test.ts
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

// @vitest-environment node
import { TEST_ISSUER_KEY } from "@biglup/twdiw-midnight-fixtures";
import { ShieldedCoinPublicKey } from "@midnightntwrk/wallet-sdk-address-format";
import { spawnSync, type SpawnSyncReturns } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createContext, type Module, SourceTextModule } from "node:vm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { FIXTURE_PREFIX } from "../src/fixtures/endpoints.js";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

/** Text that exists only in the fixture code and the test packages it uses. */
const FIXTURE_MARKERS = [
  FIXTURE_PREFIX,
  "Use test presentation",
  "使用測試憑證",
  "issuer.example",
  "MobilePhoneNumberCard",
  TEST_ISSUER_KEY.publicJwk.x.slice(0, 16)
];

/** The text of the warning Vite prints when a Node module has no browser version and is left out. */
const EXTERNALIZED_WARNING = "externalized for browser compatibility";

/** Text of the address format package's parser, which reads the global `Buffer`. */
const ADDRESS_PARSER_MARKER = "Expected prefix";

/** The network the wallet's keys are encoded for. */
const NETWORK = "preprod";

/** A coin public key, as hexadecimal digits. */
const COIN_PUBLIC_KEY = "ab".repeat(32);

/** The exports of the built module that installs the global `Buffer`. */
interface BufferGlobalExports {
  readonly installBufferGlobal: () => void;
}

/** The exports of the built Midnight.js utilities module that are used here. */
interface UtilsExports {
  readonly parseCoinPublicKeyToHex: (key: string, networkId: string) => string;
}

let output: string | undefined;
let build: SpawnSyncReturns<string> | undefined;

beforeAll(() => {
  const outDir = mkdtempSync(join(tmpdir(), "twdiw-demo-build-"));
  const vite = join(dirname(createRequire(import.meta.url).resolve("vite/package.json")), "bin", "vite.js");

  output = outDir;
  build = spawnSync(process.execPath, [vite, "build", "--outDir", outDir, "--emptyOutDir"], {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, DEMO_FIXTURES: "1", NODE_ENV: "production" }
  });
}, 180_000);

afterAll(() => {
  if (output !== undefined) {
    rmSync(output, { recursive: true, force: true });
  }
});

/**
 * Lists the files of a directory and its subdirectories.
 *
 * @param directory The directory.
 * @returns The paths of the files.
 */
function filesOf(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesOf(join(directory, entry.name)) : [join(directory, entry.name)]
  );
}

/**
 * Checks that the page was built and returns where it was written.
 *
 * @returns The output directory.
 */
function builtPage(): string {
  expect(build?.status, build?.stderr).toBe(0);

  if (output === undefined) {
    throw new Error("The page was not built");
  }

  return output;
}

/**
 * Finds the one built script whose text contains a marker.
 *
 * @param scripts The texts of the built scripts by path.
 * @param marker The text to look for.
 * @returns The path of the script.
 */
function scriptWith(scripts: ReadonlyMap<string, string>, marker: string): string {
  const matches = [...scripts].filter(([, text]) => text.includes(marker)).map(([path]) => path);

  expect(matches, marker).toHaveLength(1);

  return matches[0] ?? "";
}

/**
 * Makes a loader of built scripts into a context that has the web globals they use but neither `Buffer` nor
 * `process`. Assets the scripts fetch by their absolute path are read from the output directory.
 *
 * @param outDir The output directory.
 * @returns A function that loads, links and runs a built script and returns its exports.
 */
function browserLikeLoader(outDir: string): <T>(path: string) => Promise<T> {
  const context = createContext({
    atob,
    btoa,
    clearTimeout,
    console,
    crypto,
    fetch: (asset: string) => Promise.resolve(new Response(readFileSync(join(outDir, asset)))),
    queueMicrotask,
    setTimeout,
    TextDecoder,
    TextEncoder,
    URL
  });
  const modules = new Map<string, Promise<Module>>();

  const load = (path: string): Promise<Module> => {
    let loaded = modules.get(path);

    if (loaded === undefined) {
      loaded = (async () => {
        const module = new SourceTextModule(readFileSync(path, "utf8"), {
          context,
          identifier: path,
          initializeImportMeta: (meta) => {
            meta.url = pathToFileURL(path).href;
          },
          importModuleDynamically: (specifier) => load(join(dirname(path), specifier))
        });

        await module.link((specifier) => load(join(dirname(path), specifier)));
        await module.evaluate();

        return module;
      })();
      modules.set(path, loaded);
    }

    return loaded;
  };

  return async <T>(path: string) => (await load(path)).namespace as T;
}

describe("production build", () => {
  it("holds no fixture code or test keys, even when DEMO_FIXTURES is set", () => {
    const outDir = builtPage();

    expect((build?.stdout ?? "") + (build?.stderr ?? "")).not.toContain(EXTERNALIZED_WARNING);

    const scripts = filesOf(outDir).filter((path) => /\.(js|html|css)$/.test(path));
    const text = scripts.map((path) => readFileSync(path, "utf8")).join("\n");

    expect(scripts.length).toBeGreaterThan(0);
    expect(text).toContain("Already registered");

    for (const marker of FIXTURE_MARKERS) {
      expect(text, marker).not.toContain(marker);
    }
  });

  it("parses the wallet's Bech32m keys with only the installed Buffer", { timeout: 60_000 }, async () => {
    const outDir = builtPage();
    const scripts = new Map(
      filesOf(outDir)
        .filter((path) => path.endsWith(".js"))
        .map((path) => [path, readFileSync(path, "utf8")])
    );
    const parser = scriptWith(scripts, ADDRESS_PARSER_MARKER);
    const utils = scriptWith(scripts, " as parseCoinPublicKeyToHex,");
    const installer = scriptWith(scripts, " as installBufferGlobal}");
    const key = ShieldedCoinPublicKey.codec.encode(NETWORK, ShieldedCoinPublicKey.fromHexString(COIN_PUBLIC_KEY));
    const load = browserLikeLoader(outDir);

    expect(scripts.get(utils)).toContain(basename(parser));

    const { installBufferGlobal } = await load<BufferGlobalExports>(installer);

    installBufferGlobal();

    const { parseCoinPublicKeyToHex } = await load<UtilsExports>(utils);

    expect(parseCoinPublicKeyToHex(key.asString(), NETWORK)).toBe(COIN_PUBLIC_KEY);
  });
});
