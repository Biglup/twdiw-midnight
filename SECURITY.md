# Security

## Status

This software has not been audited. Do not use it in production, and do not rely on it to protect anything of value,
until it has been reviewed independently.

## Reporting a vulnerability

Report security issues privately by email to angel.castillob@proton.me. Please do not open a public issue or pull
request for a vulnerability. Include what you found, the steps to reproduce it, and the version or commit. You will get
an answer, and a fix is prepared before details are made public.

Do not send real credentials, phone numbers or private keys in a report. Use the synthetic test data of the fixtures
package to show a problem.

## Threat model summary

The full design is in [DESIGN.md](DESIGN.md). In short:

| Threat | Result |
|--------|--------|
| One operator compromised | Cannot create fake holders or extra nullifiers |
| Fewer than `t` operators colluding | Same as above |
| `t` or more operators colluding | Can create fake attestations and can recover phone numbers by brute force. Operators must be independent of each other |
| An operator sees the presentation | Sees the phone number while checking, as any verifier does. It must not store it |
| An observer of the chain | Sees nullifiers, which cannot be linked to each other, and the bindings, which link the proofs that reuse one. Cannot claim a holder's nullifier, which the ledger maps to the holder's binding |
| Apps comparing records | Each deployment and app context has its own nullifier |
| A holder claims twice | The same number gives the same seed and the same nullifier, so the contract refuses it |
| A holder reissues the card | Same number, same seed. Uniqueness does not depend on the holder key |
| A credential revoked after attestation | Accepted until the attestation expires |
| A malformed curve point in a request, answer or deployment file | Refused by a pure integer check before any runtime curve operation sees it, so it cannot crash the runtime |

A copy of a presentation taken from the network is useless to anyone else, because the wallet signs it together with a
nonce that is bound to one holder commitment. The presentation relay hands a presentation over once and keeps sessions in
memory only.

## Limits of version 1

These are known and documented, not bugs to report:

- **Trusted dealer.** The keys are created by one process, which knows the whole PRF key and every operator's secret
  keys while it runs. See [docs/deploying.md](docs/deploying.md). There is no distributed key generation.
- **Evaluation is not oblivious.** An operator sees the phone number in the clear when it checks a presentation and
  computes its share. The privacy of the number rests on the operators forgetting it.
- **Operators must be independent.** `t` colluding operators can forge attestations and recover phone numbers by brute
  force. The deployment is only as strong as the independence of its operators.
- **Revocation lags.** An attestation stays valid until its expiry even if the credential is revoked or the card is
  reissued afterwards. The lifetime is chosen by the deployer.
- **No rotation.** Operators and the threshold are fixed in the contract and the PRF key cannot be replaced without
  changing every seed. A different set needs a new deployment, and holders start again.
- **The relay sees the presentation.** The presentation relay holds a presentation in memory until the holder collects
  it. Whoever runs it must be trusted not to keep it, and it is as exposed as an operator while it holds it. Someone who
  sees the QR code and holds their own valid card can answer the session before the holder does. The holder's app may
  collect that presentation, the operators then attest the answerer's number for the holder's commitment, the holder's
  client learns that number, and the attestation and nullifiers belong to the answerer's number rather than the
  holder's. It cannot create an extra claim, since one number still yields one nullifier per app context. Holders
  should scan only codes they opened themselves, and check who asks in the wallet.
- **The public time bound** of a proof reveals roughly when it was made.
- **The demo stores secrets in local storage.** The holder secret, the attestation and the storage password of the demo
  page are kept in the browser's local storage, where any script on the page's origin can read them. See
  [docs/demo.md](docs/demo.md).
- **Unconfirmed card details.** The credential type, the phone claim name and the issuer values of the real card are
  assumptions until confirmed. So is the expectation that the issuer serves its status lists from the same origin as
  its key set.

## Neutral use

The software is intended for neutral checks such as pre-sales, limited drops, faucets, airdrops and rate limits. It is not
designed for, and must not be used for, voting or any other form of political participation.
