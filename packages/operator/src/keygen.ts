/**
 * \file keygen.ts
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

import {
  dealPrfKey,
  type Deployment,
  deploymentToJson,
  generateSigningKeyPair,
  parseDeployment
} from "@biglup/twdiw-midnight-core";
import { randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import {
  DEFAULT_CLOCK_SKEW_SECONDS,
  DEFAULT_HOST,
  type OperatorConfig,
  operatorConfigToJson,
  parseOperatorConfig
} from "./config.js";

/** The name of the public deployment file keygen writes. */
export const DEPLOYMENT_FILE = "deployment.json";

/** The warning keygen prints on standard error. */
export const DEALER_WARNING =
  "Warning: this run acted as a trusted dealer and saw the whole PRF key. The key and every share were held in " +
  "memory only and are discarded when it exits. Deliver each operator file to its operator over a private " +
  "channel, then delete it here.";

/** What the deployer chooses for a new deployment. */
export interface KeygenOptions {
  /** The number n of operators. */
  readonly count: number;
  /** The threshold t. */
  readonly threshold: number;
  /** The accepted issuer DIDs. */
  readonly acceptedIssuers: readonly string[];
  /** The audience every presentation must be made for. */
  readonly audience: string;
  /** The HTTPS address of the key set the status lists must be signed with. */
  readonly statusListKeys: string;
  /** The accepted credential type name. */
  readonly credentialType: string;
  /** The name of the claim that holds the phone number. */
  readonly phoneClaim: string;
  /** The attestation lifetime in seconds. */
  readonly lifetimeSeconds: number;
  /** The accepted clock skew in seconds. Defaults to {@link DEFAULT_CLOCK_SKEW_SECONDS}. */
  readonly clockSkewSeconds?: number;
  /** The port of operator 1. Operator i listens on basePort + i - 1. */
  readonly basePort: number;
  /** The 32-byte deployment identifier. Defaults to random bytes. */
  readonly deploymentId?: Uint8Array;
}

/** The output of keygen: the public deployment and one configuration per operator. */
export interface GeneratedDeployment {
  /** The public deployment. */
  readonly deployment: Deployment;
  /** The configuration of each operator, secrets included, in index order. */
  readonly configs: readonly OperatorConfig[];
}

/**
 * Creates a deployment with a trusted dealer: a signing key pair for every operator and a PRF key split
 * among them with core's dealer. The dealer's PRF key goes out of scope when this returns; only the shares
 * remain, one in each configuration.
 *
 * @param options What the deployer chose.
 * @returns The public deployment and the operator configurations.
 * @throws {Error} If an option is out of range.
 */
export function generateDeployment(options: KeygenOptions): GeneratedDeployment {
  const deal = dealPrfKey(options.count, options.threshold);
  const signers = Array.from({ length: options.count }, generateSigningKeyPair);
  const operators = signers.map((signer, position) => {
    const publicShare = deal.publicShares[position];

    if (publicShare === undefined) {
      throw new Error(`No public share for operator ${String(position + 1)}`);
    }

    return { index: position + 1, signingKey: signer.publicKey, publicShare };
  });
  const deployment = parseDeployment(
    deploymentToJson({
      deploymentId: options.deploymentId ?? new Uint8Array(randomBytes(32)),
      threshold: options.threshold,
      credentialType: options.credentialType,
      phoneClaim: options.phoneClaim,
      audience: options.audience,
      acceptedIssuers: options.acceptedIssuers,
      statusListKeys: options.statusListKeys,
      lifetimeSeconds: options.lifetimeSeconds,
      operators
    })
  );
  const configs = signers.map((signer, position) => {
    const share = deal.shares[position];

    if (share === undefined) {
      throw new Error(`No key share for operator ${String(position + 1)}`);
    }

    return parseOperatorConfig(
      operatorConfigToJson({
        index: position + 1,
        signingSecretKey: signer.secretKey,
        keyShare: share.value,
        clockSkewSeconds: options.clockSkewSeconds ?? DEFAULT_CLOCK_SKEW_SECONDS,
        host: DEFAULT_HOST,
        port: options.basePort + position,
        deployment
      })
    );
  });

  return { deployment, configs };
}

/**
 * Returns the file name of an operator's configuration.
 *
 * @param index The operator index.
 * @returns The file name.
 */
export function operatorFileName(index: number): string {
  return `operator-${String(index)}.json`;
}

/**
 * Writes a generated deployment to a directory: the public deployment file and one configuration file per
 * operator, readable by the owner only. Existing files are never overwritten.
 *
 * @param directory The output directory, created if missing.
 * @param generated The generated deployment.
 * @returns The paths of the files written, the deployment file first.
 * @throws {Error} If a file exists or cannot be written.
 */
export async function writeDeployment(directory: string, generated: GeneratedDeployment): Promise<string[]> {
  await mkdir(directory, { recursive: true, mode: 0o700 });

  const deploymentPath = join(directory, DEPLOYMENT_FILE);

  await writeFile(deploymentPath, JSON.stringify(deploymentToJson(generated.deployment), null, 2) + "\n", {
    flag: "wx",
    mode: 0o644
  });

  const paths = [deploymentPath];

  for (const config of generated.configs) {
    const path = join(directory, operatorFileName(config.index));

    await writeFile(path, JSON.stringify(operatorConfigToJson(config), null, 2) + "\n", { flag: "wx", mode: 0o600 });
    paths.push(path);
  }

  return paths;
}
