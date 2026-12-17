# twdiw-midnight

Prove on Midnight that you hold a valid credential from Taiwan's Digital Identity Wallet (數位憑證皮夾), once per app, without revealing who you are.

The first supported credential is the mobile phone number card (門號電子卡). An app learns only that a verified phone number has not been used in its context before. It never learns the number.

## How it works

1. The holder presents the phone number card from the wallet app to a group of attesters, using a normal OID4VP request they consent to.
2. Each attester checks the presentation with [twdiw-verify](https://github.com/Biglup/twdiw-verify), contributes its share of a jointly held secret key, signs an attestation and keeps nothing.
3. The holder's device stores the attestation and, when an app asks, proves in zero knowledge that at least `t` of the `n` attesters signed it. The proof reveals only a nullifier that is different for every app.

The deployer chooses how many attesters there are and how many must agree. No single attester can create fake attestations or allow a number to be used twice.

See [docs/demo.md](docs/demo.md) for the pre-sale demo page, [DESIGN.md](DESIGN.md) for the full design and threat model, and [RESEARCH.md](RESEARCH.md) for the background on Midnight and the alternatives considered.

## Development

The repository is an npm workspaces monorepo with its packages under `packages/`. It needs Node 22 (see `.nvmrc`).

```sh
npm ci
npm test
npm run lint
npm run typecheck
```

`npm run build` compiles every package and `npm run format` applies the code style.

## Status

Under development. Not audited. Do not use in production.

## Scope

Intended for neutral checks such as pre-sales, limited drops, faucets, airdrops and rate limits. It is not designed for, and must not be used for, voting or any other form of political participation.

## License

Apache License 2.0. See [LICENSE](LICENSE).
