/**
 * \file logging.test.ts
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

import { createTestKey } from "@biglup/twdiw-midnight-fixtures";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Operator, startOperatorServer } from "../src/index.js";
import {
  attest,
  call,
  collectPartials,
  NOW,
  shareBody,
  StatusFixtures,
  testDeployment,
  testHolder,
  type TestHolder
} from "./harness.js";

const PHONE_NUMBER = "0912345678";
const INVALID_PHONE_NUMBER = "0287654321";

/**
 * Lists the texts that must never reach a log: every form of the phone numbers and every piece of the
 * presentations.
 *
 * @param holders The holders whose presentations were sent.
 * @returns The texts.
 */
function secretsOf(holders: readonly TestHolder[]): string[] {
  const phoneForms = [PHONE_NUMBER, PHONE_NUMBER.slice(1), "+886" + PHONE_NUMBER.slice(1), INVALID_PHONE_NUMBER];
  const pieces = holders.flatMap((holder) => [
    holder.presentation,
    ...holder.presentation.split(/[.~]/).filter((piece) => piece.length >= 16)
  ]);

  return [...phoneForms, ...pieces];
}

describe("logs", () => {
  const written: string[] = [];

  beforeEach(() => {
    written.length = 0;

    for (const stream of [process.stdout, process.stderr]) {
      vi.spyOn(stream, "write").mockImplementation((chunk: unknown) => {
        written.push(String(chunk));

        return true;
      });
    }

    for (const method of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
        written.push(args.map(String).join(" "));
      });
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("hold request ids and result codes only, never a phone number or a presentation", async () => {
    const deployment = testDeployment(3, 2);
    const status = new StatusFixtures();
    const servers = await Promise.all(
      deployment.configs.map(async (config) =>
        startOperatorServer(await Operator.create(config, { fetchStatus: status.fetch, now: () => NOW }), { port: 0 })
      )
    );
    const [first, second, third] = servers;

    if (first === undefined || second === undefined || third === undefined) {
      throw new Error("Operators did not start");
    }

    const valid = testHolder(deployment, { credential: { phoneNumber: PHONE_NUMBER } });
    const invalidNumber = testHolder(deployment, { credential: { phoneNumber: INVALID_PHONE_NUMBER } });
    const otherIssuer = testHolder(deployment, {
      credential: { phoneNumber: PHONE_NUMBER, issuerKey: createTestKey("other issuer") }
    });
    const stale = testHolder(deployment, { credential: { phoneNumber: PHONE_NUMBER }, timestamp: NOW - 3600 });
    const holders = [valid, invalidNumber, otherIssuer, stale];
    const answers: string[] = [];

    try {
      await attest([first, second], valid);

      for (const holder of holders.slice(1)) {
        answers.push((await call(first, "/v1/share", shareBody(holder))).text);
      }

      const partials = await collectPartials([first, second], valid);

      answers.push((await call(third, "/v1/sign", { ...shareBody(valid), partials })).text);
      answers.push((await call(first, "/v1/sign", { ...shareBody(valid), partials: partials.slice(0, 1) })).text);
      status.revokedIndexes = [7];
      answers.push((await call(first, "/v1/share", shareBody(valid))).text);
    } finally {
      await Promise.all(servers.map((server) => server.close()));
    }

    const lines = written
      .join("")
      .split("\n")
      .filter((line) => line.length > 0);
    const requests = lines.map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(requests.filter((entry) => entry["event"] === "request").length).toBeGreaterThanOrEqual(10);
    expect(requests.map((entry) => Object.keys(entry).sort())).toContainEqual([
      "code",
      "event",
      "requestId",
      "route",
      "status",
      "time"
    ]);
    expect(requests.map((entry) => entry["code"])).toEqual(
      expect.arrayContaining([
        "OK",
        "PHONE_NUMBER_INVALID",
        "ISSUER_NOT_ACCEPTED",
        "STALE_TIMESTAMP",
        "OWN_PARTIAL_MISSING",
        "PARTIALS_BELOW_THRESHOLD",
        "CREDENTIAL_REVOKED"
      ])
    );

    for (const secret of secretsOf(holders)) {
      for (const line of lines) {
        expect(line).not.toContain(secret);
      }

      for (const answer of answers) {
        expect(answer).not.toContain(secret);
      }
    }
  });

  it("are written as JSON lines with fixed members", async () => {
    const deployment = testDeployment(1, 1);
    const status = new StatusFixtures();
    const [config] = deployment.configs;

    if (config === undefined) {
      throw new Error("No configuration");
    }

    const server = await startOperatorServer(
      await Operator.create(config, { fetchStatus: status.fetch, now: () => NOW }),
      { port: 0 }
    );

    try {
      await call(server, "/v1/share", shareBody(testHolder(deployment, { credential: { phoneNumber: PHONE_NUMBER } })));
      await call(server, "/v1/unknown/" + PHONE_NUMBER);
    } finally {
      await server.close();
    }

    const entries = written
      .join("")
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);

    expect(entries.map((entry) => [entry["event"], entry["route"], entry["code"]])).toEqual([
      ["listening", undefined, undefined],
      ["request", "/v1/share", "OK"],
      ["request", "unknown", "NOT_FOUND"]
    ]);
    expect(written.join("")).not.toContain(PHONE_NUMBER);
  });
});
