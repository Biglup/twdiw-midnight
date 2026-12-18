/**
 * \file status.ts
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

import { checkStatusList, type Credential } from "@biglup/twdiw-verify";

import { OperatorError } from "./errors.js";

/** The longest answer, in bytes, accepted for a status list or a key set. */
export const MAX_STATUS_ANSWER_BYTES = 1024 * 1024;

/** How long, in milliseconds, a status list or key set download may take. */
export const STATUS_FETCH_TIMEOUT_MS = 5000;

/**
 * Downloads the text served at an address with an HTTP GET. The operator uses it for status lists and for
 * the key set they are signed with. Tests give one that serves fixtures from memory.
 */
export type StatusFetcher = (url: string) => Promise<string>;

/**
 * Downloads a text over HTTPS with the platform fetch, with a time limit, no redirects and a size limit.
 *
 * @param url The HTTPS address.
 * @returns The body of the answer.
 * @throws {Error} If the address is not HTTPS, the answer is not a success, too long or too slow.
 */
export async function fetchStatusText(url: string): Promise<string> {
  if (new URL(url).protocol !== "https:") {
    throw new Error("Status lists and keys are only downloaded over HTTPS");
  }

  const response = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(STATUS_FETCH_TIMEOUT_MS) });

  if (!response.ok) {
    throw new Error(`Status download failed with HTTP ${String(response.status)}`);
  }

  const length = Number(response.headers.get("content-length") ?? "0");

  if (length > MAX_STATUS_ANSWER_BYTES) {
    throw new Error("Status answer is too long");
  }

  const body = await response.text();

  if (Buffer.byteLength(body, "utf8") > MAX_STATUS_ANSWER_BYTES) {
    throw new Error("Status answer is too long");
  }

  return body;
}

/**
 * Downloads a text, turning any failure into a refusal that says the status could not be learned.
 *
 * @param fetcher The downloader.
 * @param url The address.
 * @returns The text.
 * @throws {OperatorError} STATUS_UNAVAILABLE if the download fails.
 */
async function download(fetcher: StatusFetcher, url: string): Promise<string> {
  try {
    return await fetcher(url);
  } catch {
    throw new OperatorError("STATUS_UNAVAILABLE");
  }
}

/**
 * Checks every status entry of a verified credential against a fresh status list signed by the trusted key
 * set. The check fails closed: a credential with no status entry, a list that cannot be downloaded or
 * verified, and a set bit are all refusals.
 *
 * @param credential The verified credential.
 * @param fetcher The downloader.
 * @param keySetUrl The address of the trusted key set.
 * @param now The current time in seconds since the Unix epoch.
 * @param clockSkew The accepted clock skew in seconds.
 * @throws {OperatorError} If the credential is revoked or suspended, or its status cannot be learned.
 */
export async function checkCredentialStatus(
  credential: Credential,
  fetcher: StatusFetcher,
  keySetUrl: string,
  now: number,
  clockSkew: number
): Promise<void> {
  if (credential.status.length === 0) {
    throw new OperatorError("CREDENTIAL_STATUS_MISSING");
  }

  const key = await download(fetcher, keySetUrl);

  for (const entry of credential.status) {
    const result = checkStatusList({
      list: await download(fetcher, entry.list),
      key,
      statusList: entry.list,
      statusIndex: entry.index,
      statusPurpose: entry.purpose,
      now,
      clockSkew
    });

    if (!result.valid) {
      throw new OperatorError("STATUS_LIST_INVALID", result.error);
    }

    if (result.set) {
      throw new OperatorError(entry.purpose === "suspension" ? "CREDENTIAL_SUSPENDED" : "CREDENTIAL_REVOKED");
    }
  }
}
