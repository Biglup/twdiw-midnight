# twdiw-midnight

Prove on Midnight that you hold a valid credential from Taiwan's Digital Identity Wallet (數位憑證皮夾), once per app, without revealing who you are.

The first supported credential is the mobile phone number card (門號電子卡). An app learns only that a verified phone number has not been used in its context before. It never learns the number.

## How it works

1. The holder presents the phone number card from the wallet app to a group of attesters, using a normal OID4VP request they consent to.
2. Each attester checks the presentation with [twdiw-verify](https://github.com/Biglup/twdiw-verify), contributes its share of a jointly held secret key, signs an attestation and keeps nothing.
3. The holder's device stores the attestation and, when an app asks, proves in zero knowledge that at least `t` of the `n` attesters signed it. The proof reveals only a nullifier that is different for every app.

The deployer chooses how many attesters there are and how many must agree. No single attester can create fake attestations or allow a number to be used twice.

See [DESIGN.md](DESIGN.md) for the full design and threat model, and [RESEARCH.md](RESEARCH.md) for the background on Midnight and the alternatives considered.

## Guides

- [Deploying a t of n setup](docs/deploying.md): choosing n and t, independent operators, creating the keys, deploying the contract.
- [Running an operator](docs/operators.md): configuration, what an operator sees and must never store, logging, TLS, wallet registration.
- [Integrating the check into an app](docs/integrating.md): app contexts, getting an attestation, proving, reading nullifiers.
- [Presentation relay](docs/presentation-relay.md): how the presentation travels from the wallet to the holder's app.
- [Local network](docs/local-network.md) and [pre-sale demo page](docs/demo.md): trying everything on one machine.
- [SECURITY.md](SECURITY.md): reporting a vulnerability and the limits of version 1.

## Quickstart

Requirements: Node 22 (see `.nvmrc`), the Compact developer tool with toolchain 0.37.0 on the `PATH` and Docker for the local network. The verifier binding `@biglup/twdiw-verify` is installed from npm with the other dependencies.

Install, build and test:

```sh
npm ci
npm run build
npm test
```

The workspaces are listed in dependency order in the root `package.json`, so `npm run build` compiles them in that order.

Try a 2 of 3 deployment on a local Midnight network. The end to end test creates the keys, starts three operators, deploys the contract, gets an attestation from a synthetic presentation and proves twice:

```sh
npm run env:up
npm run test:e2e
npm run env:down
```

Create the keys of your own deployment, start an operator and deploy the contract:

```sh
npm run operator -- relay-key --out /absolute/path/relay-key.json
npm run operator -- keygen --n 3 --t 2 --out /absolute/path/deployment \
  --issuer <issuer did> --audience <client_id printed by relay-key> --status-keys <https address of the issuer key set>
npm run operator -- start --config /absolute/path/deployment/operator-1.json
npm run deploy -- --deployment /absolute/path/deployment/deployment.json
```

Apps pin the deployment by its digest, which anyone can compute from the public deployment file and which the client requires as `expectedDeployment`:

```sh
npm run operator -- digest --deployment /absolute/path/deployment/deployment.json
```

The guides above explain each step. Use absolute paths for files given to npm scripts.

## Development

The repository is an npm workspaces monorepo with its packages under `packages/`.

```sh
npm run lint
npm run typecheck
npm run format
```

## Status

Under development. Not audited. Do not use in production.

## Scope

Intended for neutral checks such as pre-sales, limited drops, faucets, airdrops and rate limits. It is not designed for, and must not be used for, voting or any other form of political participation.

## License

Apache License 2.0. See [LICENSE](LICENSE).
