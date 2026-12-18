/**
 * \file attestation.test.ts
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

import { credentialTypeId } from "@biglup/twdiw-midnight-contract";
import {
  attestationExpiry,
  attestationMessage,
  bytesToHex,
  deploymentDigest,
  type DeploymentJson,
  generateEncryptionKeyPair,
  generateSigningKeyPair,
  nullifier,
  pointToHex,
  scalarToHex,
  verifyAttestationSignature
} from "@biglup/twdiw-midnight-core";
import {
  LIFETIME_SECONDS,
  NOW,
  type RunningOperators,
  startOperators,
  StatusFixtures,
  testDeployment
} from "@biglup/twdiw-midnight-operator/testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  appContext,
  type Attestation,
  claimBinding,
  ClientError,
  createHolder,
  type Fetch,
  fetchOperatorSet,
  type OperatorFailure,
  proveForApp,
  requestAttestation
} from "../src/index.js";
import {
  MIXED_POINT_HEX,
  presentationFor,
  PRIVATE_STATE_ID,
  recordingFetch,
  simulatedContract,
  type Tamper
} from "./harness.js";

const generated = testDeployment(3, 2);
const expectedDeployment = bytesToHex(deploymentDigest(generated.deployment));
const status = new StatusFixtures();
let running: RunningOperators;
let urls: string[];

beforeAll(async () => {
  running = await startOperators(generated.configs, status);
  urls = running.servers.map((server) => server.url);
});

afterAll(async () => {
  await running.close();
});

/**
 * Returns the address of an operator, failing the test if it is missing.
 *
 * @param index The operator index, starting from 1.
 * @returns The base address.
 */
function url(index: number): string {
  const found = urls[index - 1];

  if (found === undefined) {
    throw new Error(`No operator ${String(index)}`);
  }

  return found;
}

/**
 * Runs the attestation flow for a new holder against the test operators.
 *
 * @param tampers The operator answers to rewrite.
 * @param unreachable The operators that cannot be reached.
 * @returns The holder, the attestation, the skipped operators and the requested addresses.
 */
async function attestNewHolder(tampers: readonly Tamper[] = [], unreachable: readonly string[] = []) {
  const holder = createHolder();
  const recorder = recordingFetch(tampers, unreachable, [], {
    holder,
    deploymentId: generated.deployment.deploymentId
  });
  const reported: OperatorFailure[] = [];
  const attestation = await requestAttestation({
    operators: urls,
    expectedDeployment,
    holder,
    presentation: presentationFor(generated, holder),
    timestamp: NOW,
    fetch: recorder.fetch,
    onFailure: (failure) => reported.push(failure)
  });

  return { holder, attestation, reported, requested: recorder.requested };
}

/**
 * Lists the operator indices that signed an attestation.
 *
 * @param attestation The attestation.
 * @returns The indices, starting from 1.
 */
function signers(attestation: Attestation): number[] {
  return attestation.signatures.flatMap((signature, slot) => (signature === undefined ? [] : [slot + 1]));
}

/**
 * Captures the client error a promise rejects with.
 *
 * @param promise The promise.
 * @returns The error.
 */
async function clientError(promise: Promise<unknown>): Promise<ClientError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ClientError) {
      return error;
    }

    throw error;
  }

  throw new Error("Expected a client error");
}

describe("fetchOperatorSet", () => {
  it("returns the deployment every operator reports", async () => {
    const set = await fetchOperatorSet({ operators: urls, expectedDeployment });

    expect(bytesToHex(set.deployment.deploymentId)).toBe(bytesToHex(generated.deployment.deploymentId));
    expect(set.endpoints).toEqual(urls.map((address, position) => ({ url: address, index: position + 1 })));
    expect(set.failures).toEqual([]);
  });

  it("skips an operator that never answers and keeps the others", async () => {
    const { fetch } = recordingFetch([], [], [url(3) + "/v1/info"]);
    const set = await fetchOperatorSet({ operators: urls, expectedDeployment, fetch, timeoutMs: 200 });

    expect(set.endpoints.map((endpoint) => endpoint.index)).toEqual([1, 2]);
    expect(set.failures).toEqual([{ url: url(3), stage: "info", reason: "TIMEOUT" }]);
  });

  it("stops when two operators claim the same index", async () => {
    const { fetch } = recordingFetch([{ url: url(3), path: "/v1/info", change: (body) => ({ ...body, index: 1 }) }]);

    expect((await clientError(fetchOperatorSet({ operators: urls, expectedDeployment, fetch }))).code).toBe(
      "DEPLOYMENT_MISMATCH"
    );
  });

  it("skips operators that cannot be reached or answer garbage", async () => {
    const { fetch } = recordingFetch([{ url: url(1), path: "/v1/info", change: () => ({ index: 1 }) }], [url(3)]);
    const error = await clientError(fetchOperatorSet({ operators: urls, expectedDeployment, fetch }));

    expect(error.code).toBe("NOT_ENOUGH_OPERATORS");
    expect(error.failures).toEqual([
      { url: url(1), stage: "info", reason: "INVALID_ANSWER" },
      { url: url(3), stage: "info", reason: "UNREACHABLE" }
    ]);
  });

  it("skips an operator that reports the same deployment id with another signing key", async () => {
    const otherKey = pointToHex(generateSigningKeyPair().publicKey);
    const { fetch } = recordingFetch([
      {
        url: url(2),
        path: "/v1/info",
        change: (body) => {
          const deployment = body["deployment"] as DeploymentJson;

          return {
            ...body,
            deployment: {
              ...deployment,
              operators: deployment.operators.map((entry) =>
                entry.index === 2 ? { ...entry, signingKey: otherKey } : entry
              )
            }
          };
        }
      }
    ]);
    const set = await fetchOperatorSet({ operators: urls, expectedDeployment, fetch });

    expect(set.endpoints.map((endpoint) => endpoint.index)).toEqual([1, 3]);
    expect(set.failures).toEqual([{ url: url(2), stage: "info", reason: "UNEXPECTED_DEPLOYMENT" }]);
  });

  it("skips an operator that reports another threshold", async () => {
    const { fetch } = recordingFetch([
      {
        url: url(3),
        path: "/v1/info",
        change: (body) => ({ ...body, deployment: { ...(body["deployment"] as object), threshold: 1 } })
      }
    ]);
    const set = await fetchOperatorSet({
      operators: urls,
      expectedDeployment: expectedDeployment.toUpperCase(),
      fetch
    });

    expect(set.endpoints.map((endpoint) => endpoint.index)).toEqual([1, 2]);
    expect(set.failures).toEqual([{ url: url(3), stage: "info", reason: "UNEXPECTED_DEPLOYMENT" }]);
  });

  it("gives up when no operator reports the expected deployment", async () => {
    const error = await clientError(fetchOperatorSet({ operators: urls, expectedDeployment: "ff".repeat(32) }));

    expect(error.code).toBe("NOT_ENOUGH_OPERATORS");
    expect(error.message).toBe("NOT_ENOUGH_OPERATORS: No operator reported the expected deployment");
    expect(error.failures).toEqual(
      urls.map((address) => ({ url: address, stage: "info", reason: "UNEXPECTED_DEPLOYMENT" }))
    );
  });

  it.each([
    ["a 0x prefix", `0x${expectedDeployment}`],
    ["31 bytes", expectedDeployment.slice(2)],
    ["a non-hexadecimal digit", `${expectedDeployment.slice(1)}g`],
    ["no digits", ""]
  ])("rejects an expected deployment with %s before calling any operator", async (_, pin) => {
    const recorder = recordingFetch();
    const promise = fetchOperatorSet({ operators: urls, expectedDeployment: pin, fetch: recorder.fetch });

    await expect(promise).rejects.toThrow("Expected deployment must be 32 bytes as hexadecimal digits");
    await expect(promise).rejects.not.toBeInstanceOf(ClientError);
    expect(recorder.requested).toEqual([]);
  });
});

describe("requestAttestation", () => {
  it("obtains an attestation from t operators that the contract accepts once per app context", async () => {
    const { holder, attestation, reported, requested } = await attestNewHolder();
    const context = appContext("faucet-2027-week-12");
    const { contract, providers, states } = await simulatedContract(generated, attestation);
    const expiry = BigInt(attestationExpiry(NOW, LIFETIME_SECONDS));

    expect(reported).toEqual([]);
    expect(requested.filter((address) => address.endsWith("/v1/share"))).toHaveLength(2);
    expect(signers(attestation)).toEqual([1, 2]);
    expect(attestation.signatures).toHaveLength(3);
    expect(attestation.expiry).toBe(expiry);
    expect(attestation.holderSecret).toEqual(holder.holderSecret);

    const message = attestationMessage({
      deploymentId: generated.deployment.deploymentId,
      holderCommitment: holder.holderCommitment,
      seed: attestation.seed,
      expiry,
      credentialType: credentialTypeId(generated.deployment.credentialType)
    });
    const verified = attestation.signatures.map((signature, slot) => {
      const signingKey = generated.deployment.operators[slot]?.signingKey;

      return (
        signature !== undefined &&
        signingKey !== undefined &&
        verifyAttestationSignature(signingKey, message, signature)
      );
    });

    expect(verified).toEqual([true, true, false]);

    const options = {
      attestation,
      appContext: context,
      binding: claimBinding("session-1"),
      contract,
      providers,
      privateStateId: PRIVATE_STATE_ID,
      now: NOW
    };
    const proof = await proveForApp(options);

    expect(proof.nullifier).toEqual(nullifier(generated.deployment.deploymentId, attestation.seed, context));
    expect(proof.appContext).toEqual(context);
    expect(proof.binding).toEqual(claimBinding("session-1"));
    expect(proof.txId).toBe("tx-1");
    expect(states.size).toBe(1);
    await expect(proveForApp(options)).rejects.toThrow("Nullifier already used");
    await expect(proveForApp({ ...options, binding: claimBinding("session-2") })).rejects.toThrow(
      "Nullifier already used"
    );

    const other = await proveForApp({ ...options, appContext: appContext("show-2027-03-presale") });

    expect(other.nullifier).not.toEqual(proof.nullifier);
  });

  it("gives the same seed to the same phone number whichever operators take part", async () => {
    const first = await attestNewHolder();
    const second = await attestNewHolder([], [url(1)]);

    expect(signers(second.attestation)).toEqual([2, 3]);
    expect(second.attestation.seed).toEqual(first.attestation.seed);
    expect(second.attestation.holderSecret).not.toEqual(first.attestation.holderSecret);
  });

  it("skips an operator whose partial proof is invalid", async () => {
    const tamper: Tamper = {
      url: url(1),
      path: "/v1/share",
      change: (body) => ({ ...body, dleqProof: { ...(body["dleqProof"] as object), response: scalarToHex(1n) } })
    };
    const { attestation, reported } = await attestNewHolder([tamper]);

    expect(reported).toEqual([{ url: url(1), stage: "share", reason: "INVALID_PROOF" }]);
    expect(signers(attestation)).toEqual([2, 3]);
  });

  it("skips an operator whose partial has a small-order component as an invalid answer", async () => {
    const tamper: Tamper = {
      url: url(1),
      path: "/v1/share",
      change: (body) => ({ ...body, partial: MIXED_POINT_HEX })
    };
    const { attestation, reported } = await attestNewHolder([tamper]);

    expect(reported).toEqual([{ url: url(1), stage: "share", reason: "INVALID_ANSWER" }]);
    expect(signers(attestation)).toEqual([2, 3]);
  });

  it("skips an operator that returns a mismatching seed", async () => {
    const tamper: Tamper = {
      url: url(2),
      path: "/v1/sign",
      change: (body) => ({ ...body, seed: "ab".repeat(32) })
    };
    const { attestation, reported } = await attestNewHolder([tamper]);

    expect(reported).toEqual([{ url: url(2), stage: "sign", reason: "SEED_MISMATCH" }]);
    expect(signers(attestation)).toEqual([1, 3]);
  });

  it("reports an operator that returns another expiry or an invalid signature", async () => {
    const holder = createHolder();
    const { fetch } = recordingFetch(
      [
        { url: url(1), path: "/v1/sign", change: (body) => ({ ...body, expiry: Number(body["expiry"]) + 86_400 }) },
        {
          url: url(2),
          path: "/v1/sign",
          change: (body) => ({ ...body, signature: { ...(body["signature"] as object), response: scalarToHex(1n) } })
        }
      ],
      [],
      [],
      { holder, deploymentId: generated.deployment.deploymentId }
    );
    const error = await clientError(
      requestAttestation({
        operators: urls,
        expectedDeployment,
        holder,
        presentation: presentationFor(generated, holder),
        timestamp: NOW,
        fetch
      })
    );

    expect(error.code).toBe("NOT_ENOUGH_OPERATORS");
    expect(error.failures).toEqual([
      { url: url(1), stage: "sign", reason: "EXPIRY_MISMATCH" },
      { url: url(2), stage: "sign", reason: "INVALID_SIGNATURE" }
    ]);
  });

  it("skips an operator whose answer is encrypted to another key", async () => {
    const tamper: Tamper = {
      url: url(1),
      path: "/v1/share",
      change: (body) => body,
      recipientKey: generateEncryptionKeyPair().publicKey
    };
    const { attestation, reported } = await attestNewHolder([tamper]);

    expect(reported).toEqual([{ url: url(1), stage: "share", reason: "INVALID_ANSWER" }]);
    expect(signers(attestation)).toEqual([2, 3]);
  });

  it("skips an operator whose signing answer does not open or names another operator in the clear", async () => {
    const tampers: Tamper[] = [
      { url: url(1), path: "/v1/sign", change: (body) => body, recipientKey: generateEncryptionKeyPair().publicKey }
    ];
    const holder = createHolder();
    const recorder = recordingFetch(tampers, [], [], { holder, deploymentId: generated.deployment.deploymentId });
    const clear: Fetch = async (input, init) => {
      const response = await recorder.fetch(input, init);

      if (input !== url(2) + "/v1/sign") {
        return response;
      }

      const body = (await response.json()) as Record<string, unknown>;

      return Response.json({ ...body, index: 3 });
    };
    const error = await clientError(
      requestAttestation({
        operators: urls,
        expectedDeployment,
        holder,
        presentation: presentationFor(generated, holder),
        timestamp: NOW,
        fetch: clear
      })
    );

    expect(error.code).toBe("NOT_ENOUGH_OPERATORS");
    expect(error.failures).toEqual([
      { url: url(1), stage: "sign", reason: "INVALID_ANSWER" },
      { url: url(2), stage: "sign", reason: "INDEX_MISMATCH" }
    ]);
  });

  it("sends the holder's encryption key and never receives a partial, seed or signature in the clear", async () => {
    const holder = createHolder();
    const bodies: string[] = [];
    const answers: string[] = [];
    const watching: Fetch = async (input, init) => {
      const response = await globalThis.fetch(input, init);

      if (typeof init?.body === "string") {
        bodies.push(init.body);
        answers.push(await response.clone().text());
      }

      return response;
    };
    const attestation = await requestAttestation({
      operators: urls,
      expectedDeployment,
      holder,
      presentation: presentationFor(generated, holder),
      timestamp: NOW,
      fetch: watching
    });
    const signatures = attestation.signatures.flatMap((signature) =>
      signature === undefined ? [] : [scalarToHex(signature.response)]
    );

    expect(bodies.length).toBe(4);

    for (const body of bodies) {
      expect(JSON.parse(body)).toMatchObject({ encryptionKey: bytesToHex(holder.encryptionKey) });
    }

    for (const answer of answers) {
      expect(Object.keys(JSON.parse(answer) as object).sort()).toEqual(["ciphertext", "ephemeralKey", "index"]);
      expect(answer).not.toContain(bytesToHex(attestation.seed));

      for (const signature of signatures) {
        expect(answer).not.toContain(signature);
      }
    }
  });

  it("replaces an operator that never gives its partial", async () => {
    const holder = createHolder();
    const { fetch } = recordingFetch([], [], [url(1) + "/v1/share"]);
    const reported: OperatorFailure[] = [];
    const attestation = await requestAttestation({
      operators: urls,
      expectedDeployment,
      holder,
      presentation: presentationFor(generated, holder),
      timestamp: NOW,
      fetch,
      timeoutMs: 200,
      onFailure: (failure) => reported.push(failure)
    });

    expect(reported).toEqual([{ url: url(1), stage: "share", reason: "TIMEOUT" }]);
    expect(signers(attestation)).toEqual([2, 3]);
  });

  it("replaces an operator that never signs", async () => {
    const holder = createHolder();
    const { fetch } = recordingFetch([], [], [url(2) + "/v1/sign"]);
    const reported: OperatorFailure[] = [];
    const attestation = await requestAttestation({
      operators: urls,
      expectedDeployment,
      holder,
      presentation: presentationFor(generated, holder),
      timestamp: NOW,
      fetch,
      timeoutMs: 200,
      onFailure: (failure) => reported.push(failure)
    });

    expect(reported).toEqual([{ url: url(2), stage: "sign", reason: "TIMEOUT" }]);
    expect(signers(attestation)).toEqual([1, 3]);
  });

  it("gives up with every timed out operator when too few answer", async () => {
    const holder = createHolder();
    const { fetch } = recordingFetch([], [], [url(1) + "/v1/info", url(2) + "/v1/info"]);
    const error = await clientError(
      requestAttestation({
        operators: urls,
        expectedDeployment,
        holder,
        presentation: presentationFor(generated, holder),
        timestamp: NOW,
        fetch,
        timeoutMs: 200
      })
    );

    expect(error.code).toBe("NOT_ENOUGH_OPERATORS");
    expect(error.failures).toEqual([
      { url: url(1), stage: "info", reason: "TIMEOUT" },
      { url: url(2), stage: "info", reason: "TIMEOUT" }
    ]);
  });

  it("reports every operator when too few give valid answers", async () => {
    const holder = createHolder();
    const { fetch } = recordingFetch(
      [{ url: url(3), path: "/v1/sign", change: (body) => ({ ...body, index: 1 }) }],
      [url(1)],
      [],
      { holder, deploymentId: generated.deployment.deploymentId }
    );
    const error = await clientError(
      requestAttestation({
        operators: urls,
        expectedDeployment,
        holder,
        presentation: presentationFor(generated, holder),
        timestamp: NOW,
        fetch
      })
    );

    expect(error.code).toBe("NOT_ENOUGH_OPERATORS");
    expect(error.failures).toEqual([
      { url: url(1), stage: "info", reason: "UNREACHABLE" },
      { url: url(3), stage: "sign", reason: "INDEX_MISMATCH" }
    ]);
  });

  it("reports the refusals of the operators", async () => {
    const holder = createHolder();
    const presentation = presentationFor(generated, holder, { notBefore: NOW - 100_000, expiresAt: NOW - 10_000 });
    const error = await clientError(
      requestAttestation({ operators: urls, expectedDeployment, holder, presentation, timestamp: NOW })
    );

    expect(error.code).toBe("NOT_ENOUGH_OPERATORS");
    expect(error.failures.map((failure) => failure.error)).toEqual([
      "INVALID_PRESENTATION",
      "INVALID_PRESENTATION",
      "INVALID_PRESENTATION"
    ]);
  });

  it.each([
    ["another holder", () => createHolder()],
    [
      "the same commitment with another encryption key",
      (holder: ReturnType<typeof createHolder>) => createHolder(holder.holderSecret)
    ]
  ])("refuses a presentation bound to %s before sending it to any operator", async (_, other) => {
    const holder = createHolder();
    const recorder = recordingFetch();
    const error = await clientError(
      requestAttestation({
        operators: urls,
        expectedDeployment,
        holder,
        presentation: presentationFor(generated, other(holder)),
        timestamp: NOW,
        fetch: recorder.fetch
      })
    );

    expect(error.code).toBe("PRESENTATION_NOT_BOUND");
    expect(recorder.requested.every((address) => address.endsWith("/v1/info"))).toBe(true);
  });

  it("refuses a presentation that cannot be read as bound to the holder", async () => {
    const holder = createHolder();
    const recorder = recordingFetch();
    const error = await clientError(
      requestAttestation({
        operators: urls,
        expectedDeployment,
        holder,
        presentation: "a.%%%.b",
        timestamp: NOW,
        fetch: recorder.fetch
      })
    );

    expect(error.code).toBe("PRESENTATION_NOT_BOUND");
    expect(recorder.requested.every((address) => address.endsWith("/v1/info"))).toBe(true);
  });

  it("refuses a presentation that does not disclose a phone number before contacting any operator for a share", async () => {
    const holder = createHolder();
    const recorder = recordingFetch();
    const error = await clientError(
      requestAttestation({
        operators: urls,
        expectedDeployment,
        holder,
        presentation: presentationFor(generated, holder, { withholdPhoneNumber: true }),
        timestamp: NOW,
        fetch: recorder.fetch
      })
    );

    expect(error.code).toBe("PHONE_NUMBER_UNREADABLE");
    expect(recorder.requested.every((address) => address.endsWith("/v1/info"))).toBe(true);
  });

  it("passes the expected deployment on and stops before any share when no operator reports it", async () => {
    const holder = createHolder();
    const recorder = recordingFetch();
    const error = await clientError(
      requestAttestation({
        operators: urls,
        expectedDeployment: "ff".repeat(32),
        holder,
        presentation: presentationFor(generated, holder),
        timestamp: NOW,
        fetch: recorder.fetch
      })
    );

    expect(error.code).toBe("NOT_ENOUGH_OPERATORS");
    expect(error.failures.map((failure) => failure.reason)).toEqual([
      "UNEXPECTED_DEPLOYMENT",
      "UNEXPECTED_DEPLOYMENT",
      "UNEXPECTED_DEPLOYMENT"
    ]);
    expect(recorder.requested.every((address) => address.endsWith("/v1/info"))).toBe(true);
  });
});
