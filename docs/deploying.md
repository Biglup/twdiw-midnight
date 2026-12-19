# Deploying a t of n setup

A deployment is a group of n operators, a threshold t and one contract on Midnight that lists the operators. This guide
is for the party that sets it up, the deployer. Running an operator is in [operators.md](operators.md), the presentation
relay is in [presentation-relay.md](presentation-relay.md) and using the deployment from an app is in
[integrating.md](integrating.md). The reasons behind the design are in [DESIGN.md](../DESIGN.md).

## Choosing n and t

- `n` is the number of operators, from 1 to 7. Seven is the number of signature slots the contract is compiled with,
  and it is fixed. The circuit checks all seven slots whatever n is, so a smaller n does not make proofs cheaper.
- `t` is how many operators must take part, from 1 to n. A holder needs `t` operators online while it gets an
  attestation. After that only the chain is involved, so an operator going offline does not stop holders who already
  have one.

`t` is both the number of operators that must be reachable and the number that can do harm together. Fewer than `t`
operators cannot compute a holder's seed or create an attestation. `t` or more operators colluding can create fake
attestations and can recover phone numbers by brute force, since there are only about 10^8 possible numbers. Choose `t`
as high as availability allows, and not lower than a majority when n is 3 or more. With 3 operators, 2 of 3 survives the
loss of one operator and also needs two to collude. 1 of 1 is allowed, and is meant for testing: the one operator can do
everything alone.

The lifetime of an attestation is a second choice. A credential that is revoked after the attestation was made is still
accepted until the attestation expires, so a shorter lifetime limits that, and a longer one means holders come back to
the wallet less often. It must be longer than one day plus the clock skew. The expiry is rounded down to a whole day.

## Independence of operators

The protection against a corrupt operator only holds when `t` operators cannot collude. Choose operators that are
independent of each other: different organizations, different hosting providers and different people with access, who
have no reason to share what they see. Two operators run by the same organization count as one when asking who can
collude. An operator that is also the deployer, or the app that uses the check, is not independent of itself.

Do not use the issuer of the credentials, or a body that could learn which holders use the deployment, as an operator.

## Creating the keys

The command `keygen` creates a new deployment. It generates a signing key pair for every operator, splits a new PRF key
into n shares so that any t of them recover it, and writes the files.

If the holder app gets the presentation through the relay, create the relay's key first. Its `client_id` is the
audience of the deployment:

```sh
npm run operator -- relay-key --out /absolute/path/relay-key.json
```

The command writes the key to a file that only its owner can read and prints the `client_id`. Then run keygen, with
that value as the audience:

```sh
npm run operator -- keygen --n 3 --t 2 --out /absolute/path/deployment \
  --issuer did:key:zExampleIssuer \
  --audience <client_id> \
  --status-keys https://issuer.example/api/keys
```

| Option | Default | Meaning |
|--------|---------|---------|
| `--n` | Required | The number of operators. |
| `--t` | Required | The threshold. |
| `--out` | Required | The directory to write to. Created if missing. Existing files are never overwritten: if any output file exists, nothing is written. |
| `--issuer` | Required | The DID of an accepted issuer. Repeat the option for more than one. |
| `--audience` | Required | The audience every presentation must be made for, the relay's `client_id`. |
| `--status-keys` | Required | The HTTPS address of the key set the issuer's status lists are signed with. The status lists that credentials name must be on the same origin as this address. |
| `--credential-type` | `MobilePhoneNumberCard` | The credential type name. |
| `--phone-claim` | `mobile_number` | The name of the claim that holds the phone number. |
| `--lifetime` | 2592000 | The attestation lifetime in seconds, 30 days. |
| `--clock-skew` | 300 | The clock skew every operator accepts, in seconds. |
| `--base-port` | 8081 | The port of operator 1. Operator i listens on `base-port` + i - 1. |
| `--deployment-id` | Random | The 32-byte deployment identifier as hexadecimal digits. |

The credential type and the phone claim name of the real card have not been confirmed, so their defaults are
assumptions. So are the accepted issuer and the status list key set: take all four from the issuer's published
information and the cards in use, and pass them explicitly. A deployment with a wrong value refuses every real
presentation. Operators also refuse a presentation whose status list is not on the same origin (scheme, host and port)
as the key set address, so choose a key set on the origin that serves the issuer's status lists.

Keygen writes into the directory:

- `deployment.json`, the public deployment. It holds the deployment identifier, n, t, the credential type, the claim
  name, the audience, the issuers, `statusListKeys` (the HTTPS address of the key set the status lists are signed
  with), the lifetime and every operator's signing public key and public share. It is not secret. Publish it, so that
  holders and apps can check what they talk to.
- `operator-1.json` to `operator-n.json`, one configuration per operator. Each holds that operator's signing secret key
  and PRF key share and can be read by its owner only.

It prints their paths, and a warning about the dealer on standard error. No key is ever printed.

### The deployment digest

Clients do not take the deployment from the operators on trust. They pin its digest: SHA-256 over a domain tag and
the canonical JSON of `deployment.json`, which covers every member of the file, every operator's signing key and
public share included. A client skips any operator that reports a deployment with another digest. Compute it from the
public file:

```sh
npm run operator -- digest --deployment /absolute/path/deployment/deployment.json
```

The command checks the file and prints the digest as one line of 64 hexadecimal digits. Anyone with the file gets the
same value, so holders, apps and operators can check it on their own.

### Keygen is a trusted dealer

Version 1 has no distributed key generation. Keygen is a single process that generates the whole PRF key and every
operator's signing key, and then hands out the shares. While it runs, the machine it runs on knows everything that `t`
colluding operators would know: it can compute every holder's seed, recover phone numbers by brute force and sign
attestations for holders who do not exist.

What that means in practice:

- Whoever runs keygen is trusted completely at that moment. Run it on a machine you control that no operator can reach,
  preferably freshly installed and offline, with the output on an encrypted volume or a memory-backed folder.
- The PRF key and the shares exist in memory only. The process keeps no copy, and only the files it writes remain.
- Deliver each operator file to its operator over a private channel, such as an encrypted message, and then delete the
  files and the volume on the dealer machine, together with any backup. Only `deployment.json` stays.
- An operator who also acts as the dealer holds everything alone. The dealer should be someone who is not an operator,
  or each party should insist on seeing the machine wiped.

The parties therefore trust the dealer once, at setup, and then trust that `t` operators do not collude. Replacing the
dealer with a protocol in which no party ever holds the key is planned work and is not in version 1.

## Deploying the contract

The contract is deployed from the public deployment file. It takes the operators' signing keys in index order (their
number is n), t, the credential type and the deployment identifier, and stores them as values that cannot be changed.

```sh
npm run deploy -- --deployment /absolute/path/deployment/deployment.json
```

A relative path is resolved against the folder you ran the command from. Use an absolute path in scripts that may run
from another folder. The command builds the contract package, deploys, and prints the contract address on its last
line. Other lines come from the wallet while it syncs.

The services default to the local network (see [local-network.md](local-network.md)) and are chosen with:

| Option | Default | Meaning |
|--------|---------|---------|
| `--network-id` | `undeployed` | The Midnight network identifier. |
| `--indexer` | `http://127.0.0.1:8088/api/v4/graphql` | The indexer's HTTP address. |
| `--indexer-ws` | `ws://127.0.0.1:8088/api/v4/graphql/ws` | The indexer's WebSocket address. |
| `--node` | `http://127.0.0.1:9944` | The node's HTTP address. |
| `--node-ws` | `ws://127.0.0.1:9944` | The node's WebSocket address. |
| `--proof-server` | `http://127.0.0.1:6300` | The proof server. |

The wallet that pays for the deployment is made from the seed in the variable `TWDIW_DEPLOYER_SEED`, hexadecimal
digits. On the local network it defaults to the published development seed. On any other network the variable is
required, and the wallet must hold enough funds for the fees of that network. The seed is a secret: pass it in the
environment of the command, never on a command line that is recorded. The command keeps the contract's maintenance
key in memory only and drops it when it exits, so nobody holds it afterwards. Midnight.js cannot deploy without a
maintenance authority, so the chain still lists one key as the authority, and that nobody holds the key is a statement
about the deploy process, not something an app can verify.

After deploying:

1. Give the contract address and the deployment digest to every app that uses the deployment, and publish both with
   `deployment.json`. Apps pin the digest as the client's `expectedDeployment`; without it they cannot obtain
   attestations.
2. Start the operators and the relay with their files, as in [operators.md](operators.md).
3. Check the deployment from the outside. Read the contract state back with `readLedger` (see
   [integrating.md](integrating.md)) and compare its `operatorCount`, `threshold`, `operatorKeys` and `deploymentId`
   with `deployment.json`. The contract always holds seven `operatorKeys` slots and those after n are padded with the
   identity point, so compare only the first n. Ask each operator for `/v1/info` and compare its deployment with the
   file, or its digest with the published one.

## Rotation is not supported

Version 1 cannot replace an operator, change t or change an operator's keys. The contract stores the operators and t
as sealed values, so a different set needs a different contract. The PRF key is also fixed: a new key gives every
phone number a new seed, so every nullifier changes and holders could use each app context again.

If an operator is lost or compromised, the deployer creates a new deployment with new keys and a new contract, and
holders obtain new attestations from it. Nullifiers of the old contract do not carry over. Plan for this when choosing
the operators, and keep t high enough that losing a few does not stop the deployment. Resharing the same key among a new
set of operators under the same deployment id, which would keep seeds and nullifiers, is planned work and is not in
version 1.

## Unconfirmed values

The deployer sets these, and they must be confirmed against the real wallet and issuer before a public deployment:

- the credential type name and the phone claim name of the card;
- whether the card discloses the full phone number;
- the issuer DIDs and the address of the issuer's status list key set.

Until they are confirmed, a deployment is only as good as the assumptions in the keygen defaults.
