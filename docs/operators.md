# Running an operator

An operator is one of the n attesters of a deployment. It checks a phone number card presentation with
[twdiw-verify](https://github.com/Biglup/twdiw-verify), contributes its share of the threshold PRF, signs the
attestation and keeps nothing. This guide covers what an operator needs to run, what it sees, what it must never
store and how to put it on the network. How the deployment is created is in [deploying.md](deploying.md).

## What you receive

The deployer gives each operator two things over a private channel:

- `operator-<i>.json`, the operator's own configuration. It holds the operator's signing secret key and its PRF key
  share. Anyone who reads this file can sign as the operator and can help compute seeds, so it is treated like a
  private key.
- `deployment.json`, the public deployment file. It is also inside the operator file. It holds no secret.

Clients trust only operators that report the deployment whose digest the deployer published. To check that the file
you received is that deployment, compute its digest with `npm run operator -- digest --deployment deployment.json` and
compare it with the published value.

The operator also needs the build of this repository. The twdiw-verify binding it depends on, `@biglup/twdiw-verify`,
is installed from npm with the other dependencies:

```sh
npm ci
npm run build
```

`npm run build` compiles every package in dependency order. The service runs on Node 22.

## Configuration

The configuration is one JSON file. Keygen writes it with every member filled in; the members with a default may be
left out.

```json operator-config
{
  "index": 1,
  "signingSecretKey": "<hexadecimal scalar>",
  "keyShare": "<hexadecimal scalar>",
  "clockSkewSeconds": 300,
  "host": "127.0.0.1",
  "port": 8081,
  "deployment": "<the public deployment file>"
}
```

| Member | Default | Meaning |
|--------|---------|---------|
| `index` | Required | The operator's index in the deployment, from 1 to n. |
| `signingSecretKey` | Required | The Jubjub Schnorr secret key, as a hexadecimal scalar. Must match the operator's `signingKey` in the deployment. |
| `keyShare` | Required | The operator's share of the PRF key, as a hexadecimal scalar. Must match the operator's `publicShare` in the deployment. |
| `clockSkewSeconds` | 300 | How far the request time and the times in a credential may be from the operator's clock, from 0 to 86400 seconds. |
| `host` | `127.0.0.1` | The address the service listens on. |
| `port` | 8080 | The port the service listens on, 0 to 65535. Keygen writes 8081 for operator 1, 8082 for operator 2 and so on. |
| `deployment` | Required | The public deployment, described below. |

The two secrets can be kept out of the file and given by environment variable instead. A variable takes precedence
over the file:

| Variable | Replaces |
|----------|----------|
| `TWDIW_OPERATOR_CONFIG` | The `--config` option, when it is not given. |
| `TWDIW_OPERATOR_SIGNING_SECRET_KEY` | `signingSecretKey` |
| `TWDIW_OPERATOR_KEY_SHARE` | `keyShare` |
| `TWDIW_OPERATOR_HOST` | `host` |
| `TWDIW_OPERATOR_PORT` | `port` |

The service starts only if the configuration is valid. It refuses a secret that does not match the operator's public
values in the deployment, a zero secret, and an attestation lifetime that is not longer than one day plus the clock
skew. Its error messages name the member at fault and never repeat a secret.

### The deployment file

Every operator of a deployment, the relay and the holders must use the same deployment values.

```json deployment
{
  "deploymentId": "<32 bytes as hexadecimal digits>",
  "count": 3,
  "threshold": 2,
  "credentialType": "MobilePhoneNumberCard",
  "phoneClaim": "mobile_number",
  "audience": "<client_id of the presentation relay>",
  "acceptedIssuers": ["did:key:zExampleIssuer"],
  "statusListKeys": "https://issuer.example/api/keys",
  "lifetimeSeconds": 2592000,
  "operators": [
    { "index": 1, "signingKey": "<point>", "publicShare": "<point>" },
    { "index": 2, "signingKey": "<point>", "publicShare": "<point>" },
    { "index": 3, "signingKey": "<point>", "publicShare": "<point>" }
  ]
}
```

| Member | Meaning |
|--------|---------|
| `deploymentId` | The 32-byte identifier. It is stored in the contract and bound into every attestation and presentation nonce. |
| `count`, `threshold` | n and t. `count` must equal the number of operators listed, from 1 to 7. |
| `credentialType` | The credential type name the presentation must carry. |
| `phoneClaim` | The name of the claim that holds the phone number. |
| `audience` | The audience every presentation must be made for. |
| `acceptedIssuers` | The DIDs of the issuers whose credentials are accepted. At least one. |
| `statusListKeys` | The HTTPS address of the key set that the issuer's status lists are signed with. Status lists must be on its origin. |
| `lifetimeSeconds` | How long an attestation lasts. The expiry is the request time plus this, rounded down to a whole day. |
| `operators` | The signing public key and the public PRF share of each operator, in index order. |

The credential type `MobilePhoneNumberCard` and the claim name `mobile_number` are the defaults of keygen. They are
assumptions: the type and claim names of the real card have not been confirmed. Both are configurable at keygen
(`--credential-type`, `--phone-claim`) and must be set to what the issuer actually uses before a deployment goes to
real holders. The accepted issuer DIDs and the status list key set address are likewise values the deployer takes from
the issuer.

## Running

```sh
npm run operator -- start --config /absolute/path/operator-1.json
```

The service prints one JSON line when it listens and runs until it receives SIGINT or SIGTERM. Run it under a process
manager that restarts it. A relative path given by option or environment variable, such as the configuration, is
resolved against the folder the command was run from. A process manager that runs the service directly resolves such
a path against the service's working directory, so give absolute paths in a service definition.

The service exits with code 1 when a request ends with a WebAssembly trap (a `WebAssembly.RuntimeError`). A trap leaves
the WebAssembly runtime the service computes with corrupted, so every later request would fail. The request that
trapped is answered with `INTERNAL_ERROR`, the log gets a `fatal` line, the service stops accepting connections and
exits. It must therefore run under a supervisor that restarts it, such as systemd with `Restart=always` or a container
restart policy of `always` or `on-failure`. The same holds for the relay.

By default only the local machine can reach it. A deployment on several machines puts a reverse proxy in front, see
[Running behind TLS](#running-behind-tls). The operator's public address is what the deployer gives to the holder app
as one of the operator addresses.

## The interface

The service speaks JSON over HTTP and answers every request with the header `x-request-id` and `cache-control:
no-store`. Bodies are at most 256 KiB and the presentation at most 64 KiB.

| Route | Answer |
|-------|--------|
| `GET /v1/info` | The operator's `index`, `clockSkewSeconds`, `credentialTypeId` and the whole `deployment`. A holder client uses it to keep only operators that report the deployment whose digest it pins. |
| `POST /v1/share` | Body `{presentation, holderCommitment, encryptionKey, timestamp}`. Verifies the presentation and answers the operator's PRF partial `{index, partial, dleqProof}` for the phone number, sealed to `encryptionKey`. |
| `POST /v1/sign` | Body `{presentation, holderCommitment, encryptionKey, timestamp, partials}` with the opened partials of at least t operators, the receiving operator's own included. Verifies the presentation again, checks every partial, uses its own evaluation for its own index, and answers `{index, signature, seed, expiry}`, sealed to `encryptionKey`. |

`holderCommitment` is 64 hexadecimal digits, `encryptionKey` is the holder's X25519 public key as 64 hexadecimal
digits and `timestamp` is the request time in seconds. The nonce the presentation must carry is
`base64url(SHA-256(len(tag) || tag || holderCommitment || encryptionKey || deploymentId || timestamp))` with the tag
`twdiw-midnight:presentation-nonce:v2` and the timestamp as 8 bytes, least significant first, and the audience must be
the deployment's `audience`. A request whose `encryptionKey` is not the one the nonce commits to is refused as
`INVALID_PRESENTATION` with the nonce mismatch reason, so a copy of a presentation cannot be sent with another key.

### Sealed answers

A successful `/v1/share` or `/v1/sign` answers `{index, ephemeralKey, ciphertext}`. `index` is the operator's index in
the clear. `ephemeralKey` (64 hexadecimal digits) and `ciphertext` (hexadecimal digits) hold the JSON of the answer
described above, encrypted to the holder's `encryptionKey`:

1. The operator makes a fresh X25519 key pair for the answer; its public key is `ephemeralKey`.
2. `shared = X25519(ephemeral secret, encryptionKey)`. An all-zero result, or an `encryptionKey` of low order, is
   refused as `INVALID_REQUEST` with reason `encryptionKey`.
3. `key = HKDF-SHA256(ikm = shared, salt = ephemeralKey || encryptionKey, info = "twdiw-midnight:response:v1")`, 32
   bytes.
4. `ciphertext = ChaCha20-Poly1305(key, nonce = 12 zero bytes, aad).encrypt(JSON)`, followed by its 16-byte tag. A
   zero nonce is safe because every key is used for one answer only.

The associated data binds the answer to its context, with this fixed layout:

| Bytes | Field |
|-------|-------|
| 32 | `deploymentId` |
| 1 | operator index |
| 1 | length of the route name |
| 4 or 5 | route name in ASCII, `share` or `sign` |
| 32 | `holderCommitment` |
| 8 | `timestamp`, least significant byte first |
| 32 | `ephemeralKey` |
| 32 | `encryptionKey` |

The holder opens the answer with its secret key and the context it expects. An answer that does not open, for another
deployment, operator, route, commitment or time, is treated as an invalid answer and the operator is skipped.

A refusal has the body `{requestId, error, reason}`. `reason` is a fixed name, such as the result code of twdiw-verify,
and is left out when the code says it all. The codes are:

| Code | Status | Meaning |
|------|--------|---------|
| `INVALID_REQUEST` | 400 | The body is not valid JSON or a member is missing or malformed. `reason` names the member. |
| `NOT_FOUND` | 404 | No such route. |
| `SESSION_NOT_FOUND` | 404 | Relay only: the session is unknown, expired or already collected. |
| `METHOD_NOT_ALLOWED` | 405 | The route does not accept this method. The `allow` header names the one that it does. |
| `SESSION_ANSWERED` | 409 | Relay only: the wallet already answered this session. |
| `PAYLOAD_TOO_LARGE` | 413 | The body or the presentation is too long. |
| `UNSUPPORTED_MEDIA_TYPE` | 415 | The body is not of the media type the route takes. |
| `STALE_TIMESTAMP` | 422 | The request time is further from the operator's clock than the clock skew. |
| `INVALID_PRESENTATION` | 422 | twdiw-verify refused the presentation. `reason` is its result code, for example a wrong nonce or audience. |
| `CREDENTIAL_COUNT` | 422 | The presentation does not carry exactly one credential. |
| `ISSUER_NOT_ACCEPTED` | 422 | The credential's issuer is not in `acceptedIssuers`. |
| `CREDENTIAL_TYPE_MISMATCH` | 422 | The credential is not of the deployment's credential type. |
| `CREDENTIAL_STATUS_MISSING` | 422 | The credential has no status list entry, so it cannot be checked for revocation. |
| `CREDENTIAL_STATUS_COUNT` | 422 | The credential has more than 4 status list entries. |
| `STATUS_LIST_ORIGIN` | 422 | A status list entry names a list on another origin than `statusListKeys`. |
| `CREDENTIAL_REVOKED` | 422 | The status list says the credential is revoked. |
| `CREDENTIAL_SUSPENDED` | 422 | The status list says the credential is suspended. |
| `STATUS_LIST_INVALID` | 422 | The status list or its key set did not verify. `reason` is the result code. |
| `PHONE_NUMBER_MISSING` | 422 | The credential does not disclose the phone claim as text. |
| `PHONE_NUMBER_INVALID` | 422 | The phone claim is not a phone number the operator can normalize. |
| `PARTIAL_UNKNOWN_INDEX` | 422 | A partial names an operator that is not in the deployment. |
| `PARTIAL_DUPLICATE` | 422 | Two partials name the same operator. |
| `PARTIAL_INVALID` | 422 | A partial does not decode or its proof does not verify against the operator's public share. |
| `PARTIALS_BELOW_THRESHOLD` | 422 | Fewer than t distinct partials were sent. |
| `OWN_PARTIAL_MISSING` | 422 | The receiving operator's own partial is not among them. |
| `CLIENT_SESSION_LIMIT` | 429 | Relay only: the client address holds as many open sessions as the relay allows one address. |
| `STATUS_UNAVAILABLE` | 503 | A status list or key set could not be downloaded. The holder can try again later. |
| `SESSION_LIMIT` | 503 | Relay only: the relay holds as many sessions as it can. |
| `INTERNAL_ERROR` | 500 | An unexpected failure. Nothing about the request is reported. When the failure is a WebAssembly trap, the service exits after answering, see [Running](#running). |

The relay routes and their codes are in [presentation-relay.md](presentation-relay.md).

## What an operator sees

To verify a presentation the operator reads everything in it, as any verifier does. In particular it sees the holder's
phone number. For the signature it also learns the holder commitment, the holder's encryption key, the request time
and, after combining the partials in `/v1/sign`, the holder's seed. Its answers are encrypted to the holder's key, so
a relay that follows the protocol, an observer of the network and anyone else holding a copy of the presentation see
the phone number but not the partials, the seed or the signatures. A relay that rewrites the nonce with its own key can
read the answers for the presentations it handles; the holder's client refuses such a presentation, and the relay must
be trusted like an operator, see [presentation-relay.md](presentation-relay.md).

In version 1 evaluation is not oblivious: each operator computes the seed itself in `/v1/sign`. One compromised
operator can therefore log (phone number, seed) pairs for the holders it serves and link their on-chain nullifiers to
their numbers, without the help of any other operator. Oblivious evaluation, where no single operator sees both, is
future work.

That is enough to do harm if it is kept. A phone number with the seed lets anyone compute the holder's nullifier for
every app context and look for it on the chain, which links the holder's activity across apps. A stored phone
number lets anyone who later obtains t shares of the key compute that holder's seed directly. And t colluding
operators can recover phone numbers from seeds or nullifiers by brute force, since there are only about 10^8 numbers.
This is why the design depends on each operator forgetting all of it as soon as the request is answered, and on the
operators being independent of one another.

An operator must never store:

- the presentation, any part of it, or the phone number;
- the nonce, the holder commitment, the encryption key or the request time together with anything that identifies the
  caller;
- the seed, the partials it receives or the signature it makes.

The service writes nothing to disk and keeps no state between requests other than its configuration. Keep it that
way: do not add a database, a cache of results or a request recorder, and do not run it with a tool that captures
request bodies, such as a debugger, a tracing agent or an application monitoring product configured to record payloads.
Disable core dumps and swap for the process where the host allows it, since memory may hold a presentation while a
request is being served.

## Logging rules

The service log is one JSON line per event on standard output. A line holds a time, the event and fixed fields only:

- `listening`: the operator `index` and its `url`;
- `request`: a random `requestId` (also sent back in `x-request-id`), the `route` such as `/v1/share` or `unknown`, the
  HTTP `status` and the result `code`, which is `OK` or one of the error codes above.
- `fatal`: the `code` `WASM_TRAP`, written once before the service exits on a WebAssembly trap.

It never holds a body, a header, a presentation, a phone number, a commitment, a seed or the caller's address. The
relay's log is the same with the route pattern, never a session identifier or a state.

These rules extend to what surrounds the service:

- The reverse proxy must not log request or response bodies. On the relay it must also not log request paths, which
  carry session identifiers.
- Access logs hold network addresses. Keep them only as long as needed to run the service and keep the operators'
  logs apart, so that no one party can join them. Do not put the request time or the `requestId` into a system that
  also receives the holder's address.
- Errors that a process manager or a monitoring system captures must come from the log lines above, not from the
  request bodies.

## Running behind TLS

The service speaks plain HTTP and listens on `127.0.0.1` by default. Holders send a presentation to it, so it must
only be reached over HTTPS: put a reverse proxy that terminates TLS in front of it and keep `host` on the local
address. Requirements for the proxy:

- It forwards only `/v1/info`, `/v1/share` and `/v1/sign`.
- It limits the request body to 256 KiB.
- It rate limits `POST /v1/share` and `POST /v1/sign` per client address, since each call verifies a presentation and
  downloads status lists.
- When the holder app is a web page served from another origin, it answers the browser's preflight request itself and
  adds the cross-origin headers the browser needs, because the service answers `OPTIONS` with `METHOD_NOT_ALLOWED`.
  Allow only the origin of the app, and the `content-type` request header.
- It does not log bodies, as above.

Each operator needs its own address and its own certificate. The operators the holder app is given are the HTTPS
addresses of these proxies.

## Network and time

- The operator makes outbound HTTPS requests to download the key set at `statusListKeys` and the status lists named by
  the credential. Redirects are refused, a download takes at most 5 seconds and at most 1 MiB. When one fails the
  holder sees `STATUS_UNAVAILABLE`. Nothing else leaves the machine.
- A status list is only downloaded when its address has the same origin (scheme, host and port) as `statusListKeys`,
  and a credential may name at most 4 of them. Otherwise the presentation is refused before anything is downloaded.
- Keep the clock synchronized with a time service. Presentations, status lists and the request time are all checked
  against it, within `clockSkewSeconds`.

## Wallet verifier registration

The wallet shows the holder who is asking for the credential. The identity it shows is the `client_id` of the
presentation relay, a `did:key` made from the relay's own key, and the deployment's `audience` must be that value. The
holder app opens its sessions at the relay and the operators only receive the presentation afterwards.

Registering that `client_id` as a verifier in the wallet's trust list, and whatever the wallet requires of a
registered verifier, is outside what this software does. The party that runs the relay does it before real holders use
it, and keeps the relay key, since the registration stands for that key. How to create the key, set the audience and
configure the relay is in [presentation-relay.md](presentation-relay.md).

The operator list the holder sees is not part of that registration. Holders trust the deployment because the app pins
its digest, which covers the operators' signing keys, and a client skips every operator that reports another
deployment.

## Checking an operator is up

With the service running, ask it for its public configuration:

```sh
curl http://127.0.0.1:8081/v1/info
```

The answer holds the operator's `index` and the deployment. Compare the `deployment` with the file the deployer
published: if any member differs, the operator is configured for another deployment.
