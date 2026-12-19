[繁體中文](README.md) | English

# twdiw-midnight

Prove on Midnight that you hold a valid Taiwan Digital Identity Wallet (數位憑證皮夾) credential, once per app, without revealing who you are.

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache%202.0-green)](LICENSE)
[![Node.js 22](https://img.shields.io/badge/node-%3E%3D22-blue)](.nvmrc)

> **Unofficial.** twdiw-midnight is an independent implementation. It is not affiliated with or endorsed by the Ministry of Digital Affairs.

## What it solves

Some apps need to know that each participant takes part only once: a ticket pre-sale, a limited drop, a faucet or a giveaway. Asking for a phone number or an ID document solves that, but the app then holds personal data and can link a person across every app that does the same.

twdiw-midnight answers a narrower question: "has this verified phone number already taken part in this app context?" The first supported credential is the mobile phone number card (門號電子卡).

- **The app never learns the number.** It sees only a nullifier, which is different for every deployment and app context and cannot be linked between them, and the binding it expects, such as a hash of the user's wallet address. The binding is public, so a fresh binding for each app context keeps the proofs unlinkable.
- **The chain sees only the nullifier**, the app context, the binding and a coarse time bound. Signatures, seed and expiry stay private inside a zero-knowledge proof.
- **No single operator can attest alone.** `t` of `n` independent operators must take part, and the deployer chooses `n` and `t`.
- **Operators must keep nothing.** An operator sees the phone number while it checks the presentation, as any verifier does, and in version 1 an operator that signs also computes the holder's seed. It must store neither: one compromised operator could link the nullifiers of the holders it served to their numbers. The operators never learn which app or sale a holder uses.

It is not a proof of identity. It says one verified phone number, once per app context.

## Status

Research and demo quality. **Not audited. Do not use in production.** The design is a draft (see [DESIGN.md](DESIGN.md)).

Known limits of version 1, described in [SECURITY.md](SECURITY.md):

| Limit | What it means |
|-------|---------------|
| Trusted dealer | `keygen` creates every key in one process and must discard the PRF key afterwards. There is no distributed key generation. |
| Evaluation is not oblivious | Operators see the phone number in the clear, and each operator that signs computes the seed. One compromised operator can log (phone number, seed) pairs and link the on-chain nullifiers of the holders it served to their numbers. Privacy rests on operators forgetting both. |
| Operator independence | `t` colluding operators can forge attestations and recover phone numbers by brute force. |
| Revocation lags | An attestation stays valid until its expiry, even if the card is revoked or reissued. |
| No rotation | Operators, `t` and the PRF key are fixed. A different set needs a new deployment. |
| The relay must be trusted like an operator | The presentation relay holds the presentation, and so the phone number, in memory until the holder collects it. It also computes the nonce, so a relay that rewrites it can obtain the seed for the presentations it handles. The holder client detects that and refuses the presentation, but the relay already holds it. |
| Apps must pin the deployment | Apps pin the deployment digest and the contract address. The nullifier does not include the address, so another contract from the same deployment file gives the same nullifiers. |
| The binding is public | Proofs made under the same binding, such as one wallet address, can be linked. |
| Demo storage | The demo page keeps the holder secret and the attestation in browser local storage. |
| Unconfirmed card details | The credential type, phone claim name and issuer values of the real card are assumptions until confirmed. |

## How it works

### Moving parts

```mermaid
flowchart LR
    W["Wallet app<br/>數位憑證皮夾"]
    I["Issuer<br/>key set, status lists"]
    subgraph App["dApp, e.g. pre-sale page"]
        C["Holder client"]
    end
    R["Presentation relay"]
    subgraph Ops["t of n operators"]
        O1["Operator 1<br/>twdiw-verify"]
        O2["Operator 2<br/>twdiw-verify"]
        On["Operator n<br/>twdiw-verify"]
    end
    subgraph Midnight["Midnight network"]
        P["Proof server"]
        N["Node"]
        X["Indexer"]
        K["Contract"]
    end
    C -- "QR code" --> W
    W -- "presentation" --> R
    R -- "presentation, once" --> C
    C -- "share and sign" --> Ops
    Ops -. "fetch" .-> I
    C -- "private inputs" --> P
    C -- "transaction" --> N
    N --- K
    X -- "ledger state" --> C
```

- **Holder client** (`@biglup/twdiw-midnight-client`) runs on the holder's device inside the app. It keeps the holder secret, the seed and the attestation, and holds an ephemeral encryption key in memory while it gets the attestation.
- **Presentation relay** receives the wallet's OID4VP `direct_post` answer and hands it to the holder client once. It is part of the operator package.
- **Operators** each verify the presentation with [twdiw-verify](https://github.com/Biglup/twdiw-verify), return a share of a threshold PRF with a DLEQ proof, and sign an attestation with a Jubjub Schnorr key. They encrypt both answers to the holder client's encryption key.
- **Contract** lists the operator keys and `t`, and records one nullifier per holder and app context, together with the binding of the proof.

In the demo page, the Lace wallet submits the transaction and may use a proof server it is configured with.

### End to end flow

```mermaid
sequenceDiagram
    participant C as Holder client
    participant W as Wallet app
    participant R as Relay
    participant O as Operators (t of n)
    participant P as Proof server
    participant K as Contract
    C->>C: create holderSecret and encryption key
    C->>R: open session (holderCommitment, encryptionKey)
    R-->>C: request link
    C->>W: QR code
    W->>R: presentation, nonce bound to holderCommitment and encryptionKey
    R-->>C: presentation (once)
    C->>O: GET /v1/info
    O-->>C: deployment
    C->>C: keep operators of the pinned digest, check the nonce
    C->>O: POST /v1/share (encryptionKey)
    O->>O: verify with twdiw-verify
    O-->>C: encrypted PRF partial + DLEQ proof
    C->>C: decrypt, check proofs, combine, seed
    C->>O: POST /v1/sign (partials, encryptionKey)
    O-->>C: encrypted signature, seed, expiry
    C->>C: decrypt, check signatures, store attestation
    Note over C,K: later, once per app context
    C->>P: private inputs, binding
    P-->>C: zero-knowledge proof
    C->>K: transaction with binding
    K->>K: t signatures, time bound, new nullifier
    K-->>C: nullifier to binding recorded
```

1. The holder client creates a random `holderSecret`, its commitment and an ephemeral X25519 encryption key. The relay builds an OID4VP request whose nonce is bound to that commitment, that encryption key, the deployment and the request time. A copy of the presentation still discloses the phone number in it, but gives no partial, seed or signature to anyone else, since the operators refuse it with any other key and encrypt their answers to that one.
2. The client asks the operators for `/v1/info` and keeps only those that report the deployment whose digest the app pins. It checks that the presentation carries its own nonce, and refuses it with `PRESENTATION_NOT_BOUND` otherwise. It then asks `t` operators for their PRF partials. Each operator verifies the presentation with twdiw-verify (issuer signature, accepted issuer, expiry, status list, holder signature, audience, nonce) and returns its partial with a DLEQ proof, encrypted to the client's key (X25519, HKDF-SHA256, ChaCha20-Poly1305).
3. The client decrypts and checks every proof and combines the partials into a seed. It then asks `t` operators to sign. Each checks the presentation and the partials again, computes the seed itself, and signs over the holder commitment, the seed, the expiry and the credential type. It returns the signature, seed and expiry encrypted to the client's key. Fewer than `t` operators cannot compute the seed.
4. When an app asks, the client proves in zero knowledge that at least `t` distinct listed operators signed, that it knows the secret behind the commitment, and that the attestation has not expired. The proof carries a public binding the app expects, such as a hash of the wallet address that receives the ticket. The contract records `nullifier = hash(deploymentId, seed, appContext)` with that binding and refuses the nullifier a second time with `Nullifier already used`. The app accepts a reported nullifier only if the ledger maps it to the binding it expects.

The full protocol is in [DESIGN.md](DESIGN.md) and the relay protocol in [docs/presentation-relay.md](docs/presentation-relay.md).

### What stays private

```mermaid
flowchart LR
    subgraph Device["Holder device, private"]
        S["holderSecret, seed"]
        A["expiry, signatures"]
    end
    Z["Zero-knowledge proof"]
    subgraph Chain["Midnight, public"]
        U["nullifier"]
        V["appContext, validUntil"]
        B["binding"]
    end
    S --> Z
    A --> Z
    Z --> U
    Z --> V
    Z --> B
```

| Party | Learns | Does not learn |
|-------|--------|----------------|
| Presentation relay | The presentation, and so the phone number, while it holds it. A relay that rewrites the nonce could obtain the seed, which the holder client detects | Partials, seed or signatures, if it follows the protocol. Anything after handing the presentation over once |
| Each operator | The phone number, holder commitment, request time and seed, which it must forget. One compromised operator can link the nullifiers of the holders it served to their numbers | The app or sale the holder proves to |
| Chain observer | Nullifier, app context, binding, coarse time bound | Phone number, seed, expiry, which operators signed |
| The app | That a valid card was used once in its context, and the binding it expects | Phone number, attestation, which operators signed |

## Packages

| Package | Role |
|---------|------|
| [`core`](packages/core) | Shared cryptography: threshold PRF, Shamir shares, DLEQ proofs, Jubjub Schnorr signatures, trusted dealer. |
| [`contract`](packages/contract) | Compact contract that accepts one proof per app context, and the deploy command. |
| [`operator`](packages/operator) | Attester service and presentation relay, with the `keygen` and `relay-key` commands. |
| [`client`](packages/client) | Holder library: presentation session, attestation from `t` of `n` operators, proving to an app. |
| [`fixtures`](packages/fixtures) | Synthetic wallet credentials signed with test-only keys. |
| [`demo`](packages/demo) | Pre-sale demo page in Traditional Chinese and English. |
| [`e2e`](e2e) | End to end test against a local Midnight network. |

## Quick start

Requirements:

- Node.js 22 (see [`.nvmrc`](.nvmrc))
- The Compact developer tool with toolchain 0.37.0 on the `PATH`
- Docker, for the local Midnight network

Install, build and test. `npm test` needs neither Docker nor a network.

```sh
npm ci
npm run build
npm test
```

Run a 2 of 3 deployment on a local Midnight network. The end to end test creates the keys, starts three operators, deploys the contract, gets an attestation from a synthetic presentation and proves for several app contexts:

```sh
npm run env:up
npm run test:e2e
npm run env:down
```

Open the demo page with in-process test operators, a relay and a **Use test presentation** button, so no wallet app is needed for the verify step. Joining still needs Lace and a deployed contract.

```sh
npm run dev:fixtures -w packages/demo
```

Creating the keys of a real deployment, running operators and deploying the contract are covered in [docs/deploying.md](docs/deploying.md) and [docs/operators.md](docs/operators.md). An app pins the deployment by its digest, the client's required `expectedDeployment`, which anyone can compute from the published deployment file:

```sh
npm run operator -- digest --deployment /absolute/path/deployment/deployment.json
```

The app also pins the contract address and chooses the binding each proof carries, such as `claimBinding` of the user's shielded address or a session id it issued. See [docs/integrating.md](docs/integrating.md). Development checks:

```sh
npm run lint
npm run typecheck
```

## Example: a fair ticket pre-sale

A venue sells 500 tickets and wants to keep bots and scalpers out of the pre-sale. Its ticketing partner deploys the contract with three independent operators, threshold 2, attestations valid for 30 days and the app context `show-2027-03-presale`.

1. A fan taps "Start verification", scans a QR code with the wallet app and consents to share the phone number card.
2. The operators verify it and the fan's device receives an attestation.
3. Joining the pre-sale proves the attestation to the contract in a few seconds at the proof server. The proof is bound to the fan's wallet address, and the venue accepts the registration for that address.
4. A second try with the same number gives the same nullifier, and the page shows "Already registered".

The venue learns only that a verified number joined once, for that wallet address. The operators learn nothing about which sale it was. The same attestation works for a giveaway or another drop the next week under a different app context, with a nullifier that cannot be linked to the first, as long as the second proof does not reuse the same binding. The demo page in [docs/demo.md](docs/demo.md) implements this flow.

## Documentation

| Document | Content |
|----------|---------|
| [DESIGN.md](DESIGN.md) | Design, parameters and threat model |
| [RESEARCH.md](RESEARCH.md) | Midnight capabilities and the alternatives considered |
| [docs/deploying.md](docs/deploying.md) | Choosing `n` and `t`, creating the keys, deploying the contract |
| [docs/operators.md](docs/operators.md) | Running an operator: configuration, interface, logging rules, TLS |
| [docs/presentation-relay.md](docs/presentation-relay.md) | How the presentation travels from the wallet to the holder client |
| [docs/integrating.md](docs/integrating.md) | Using the check from an app: app contexts, attestations, proving, nullifiers |
| [docs/local-network.md](docs/local-network.md) | Local Midnight network, end to end test, circuit size and measurements |
| [docs/demo.md](docs/demo.md) | Pre-sale demo page and its configuration |
| [SECURITY.md](SECURITY.md) | Reporting a vulnerability and the limits of version 1 |

## Related

- [twdiw-verify](https://github.com/Biglup/twdiw-verify): the verification library every operator uses. A portable C99 library with [bindings](https://github.com/Biglup/twdiw-verify/tree/main/bindings) for TypeScript, Python, Rust, Java, Go and .NET. This repository uses the TypeScript binding, `@biglup/twdiw-verify`, from npm.

## Security

Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md). Do not open a public issue, and do not send real credentials, phone numbers or keys.

## License

[Apache License 2.0](LICENSE).
