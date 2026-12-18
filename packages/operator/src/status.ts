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

/** The most status entries a credential may carry. Each one costs a download. */
export const MAX_STATUS_ENTRIES = 4;

/**
 * Downloads the text served at an address with an HTTP GET. The operator uses it for status lists and for
 * the key set they are signed with. Tests give one that serves fixtures from memory.
 */
export type StatusFetcher = (url: string) => Promise<string>;

/**
 * Cancels the body of an answer that is refused, ignoring any failure to do so.
 *
 * @param response The answer.
 */
async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    return;
  }
}

/**
 * Downloads a text over HTTPS with the platform fetch, with a time limit, no redirects and a size limit. The body
 * is read as a stream and the download is cancelled as soon as it grows past the limit.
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
    await cancelBody(response);
    throw new Error(`Status download failed with HTTP ${String(response.status)}`);
  }

  const length = Number(response.headers.get("content-length") ?? "0");

  if (length > MAX_STATUS_ANSWER_BYTES) {
    await cancelBody(response);
    throw new Error("Status answer is too long");
  }

  if (response.body === null) {
    return "";
  }

  const reader = (response.body as ReadableStream<Uint8Array>).getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;

  for (;;) {
    const { done, value } = await reader.read();

    if (done) {
      return Buffer.concat(chunks).toString("utf8");
    }

    received += value.byteLength;

    if (received > MAX_STATUS_ANSWER_BYTES) {
      await reader.cancel();
      throw new Error("Status answer is too long");
    }

    chunks.push(value);
  }
}

/**
 * Checks that every status entry can be downloaded from the origin of the trusted key set, so a credential
 * cannot make the operator download from addresses of its choosing.
 *
 * @param entries The status entries of the credential.
 * @param keySetUrl The address of the trusted key set.
 * @throws {OperatorError} CREDENTIAL_STATUS_COUNT if there are too many entries, STATUS_LIST_ORIGIN if an entry
 * names a list on another origin or an address with user information.
 */
function checkStatusEntries(entries: Credential["status"], keySetUrl: string): void {
  if (entries.length > MAX_STATUS_ENTRIES) {
    throw new OperatorError("CREDENTIAL_STATUS_COUNT");
  }

  const origin = new URL(keySetUrl).origin;

  for (const entry of entries) {
    const address = URL.canParse(entry.list) ? new URL(entry.list) : undefined;

    if (address === undefined || address.origin !== origin || address.username !== "" || address.password !== "") {
      throw new OperatorError("STATUS_LIST_ORIGIN");
    }
  }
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
 * set. The check fails closed: a credential with no status entry or more than {@link MAX_STATUS_ENTRIES}, a
 * list on another origin than the key set, a list that cannot be downloaded or verified, and a set bit are all
 * refusals. Nothing is downloaded before the entries pass.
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

  checkStatusEntries(credential.status, keySetUrl);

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
      throw new OperatorError("STATUS_LIST_INVALID", result.errorName);
    }

    if (result.set) {
      throw new OperatorError(entry.purpose === "suspension" ? "CREDENTIAL_SUSPENDED" : "CREDENTIAL_REVOKED");
    }
  }
}
