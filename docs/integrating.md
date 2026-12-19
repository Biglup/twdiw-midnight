# Integrating the check into an app

An app asks its users to prove, once per app context, that they hold a valid phone number card. This guide is for the
developer of that app. It assumes a deployment already exists, with its contract address, its deployment digest and the
addresses of its operators and relay. Creating one is in [deploying.md](deploying.md). The browser page in
[demo.md](demo.md) is a complete example.

The holder side is the `@biglup/twdiw-midnight-client` package of this repository, with the contract package
`@biglup/twdiw-midnight-contract` for the network. They are workspace packages and are used from this repository.

## App contexts

An app context is a name chosen by the app, such as `show-2027-03-presale`. The name is hashed to 32 bytes:

```ts
import { appContext } from "@biglup/twdiw-midnight-client";

const context = appContext("show-2027-03-presale");
```

The contract records a nullifier, which is a hash of the deployment id, the holder's seed and the app context. A holder
can prove once for each app context of a contract: a second proof in the same context has the same nullifier and the
contract refuses it with `Nullifier already used`. A different context gives a different nullifier that cannot be linked
to the first, so the same attestation can be used for any number of apps and sales.

Choose the name to match what must happen once:

- One name for each sale, drop or round. Reusing a name lets nobody who already took part take part again, even in a new
  round. A new name starts a new round.
- Make the name specific to the app. Two apps that use the same name on the same contract share their nullifiers, and a
  holder who joined one cannot join the other.
- The name is not secret. It is put on the chain as its hash.

A name must not be empty. The nullifiers of a contract are all kept in one set, and different deployments have
different contracts, so a new deployment starts every holder again.

## Getting an attestation

The holder's device creates a holder, asks the relay for the wallet request, shows it as a QR code, and waits for the
presentation. It then sends the presentation to the operators for an attestation. The relay protocol is in
[presentation-relay.md](presentation-relay.md).

```ts
import {
  createHolder,
  LocalStorageAttestationStore,
  requestAttestation,
  startPresentation
} from "@biglup/twdiw-midnight-client";

const operators = ["https://attester-1.example", "https://attester-2.example", "https://attester-3.example"];
const expectedDeployment = "<the deployment digest the deployer published>";
const relayUrl = "https://relay.example";

const holder = createHolder();
const session = await startPresentation(relayUrl, { holder });

showQrCode(session.link);

const presentation = await session.waitForPresentation();
const attestation = await requestAttestation({
  operators,
  expectedDeployment,
  holder,
  presentation,
  timestamp: session.timestamp
});

await new LocalStorageAttestationStore(localStorage).save(attestation);
```

`requestAttestation` keeps only the operators that report the pinned deployment, asks `t` of them for their PRF
partials and checks each proof against the public share the pinned deployment lists, computes the seed itself, and
then asks `t` operators to sign. It accepts a signature only if the operator's seed and expiry match its own and the
signature verifies under the operator's signing key in the pinned deployment. The client does not read the contract
for this: the keys it checks with are those of the deployment it was given the digest of.
The operators encrypt every partial and signature to the holder's encryption key, which the presentation nonce
commits to; the client opens them with the secret key the holder keeps in memory, and skips an operator whose answer
does not open as `INVALID_ANSWER`. Before it sends the presentation to any operator, it checks that the presentation
carries the nonce of the holder's own commitment and encryption key, and refuses it with `PRESENTATION_NOT_BOUND`
otherwise. Keep the same holder object from `startPresentation` to `requestAttestation`, since a new or restored holder
has another encryption key. Operators that fail are skipped and the next one is asked. `fetchOperatorSet` does the
first step alone, and returns the pinned deployment, whose identifier the presentation nonce needs.

### Pinning the deployment

Both take a required `expectedDeployment`, the digest of the deployment as 64 hexadecimal digits. The digest is
SHA-256 over a domain tag and the canonical JSON of the public `deployment.json`, so it covers every member of the
deployment: the identifier, n, t, the credential type, the claim name, the audience, the issuers, the status list key
set, the lifetime and every operator's signing key and public share. The deployer publishes it next to the contract
address, as [deploying.md](deploying.md) explains, and anyone can compute it from `deployment.json` with
`npm run operator -- digest --deployment deployment.json`. Pin the published value in the app; do not take it from
the operators.

An operator that reports a deployment with another digest, even one with the same identifier and a single other key
or threshold, is skipped with the reason `UNEXPECTED_DEPLOYMENT`. When no operator reports the pinned deployment, the
client gives up with `NOT_ENOUGH_OPERATORS` and the message `No operator reported the expected deployment`. A value
that is not 32 bytes of hexadecimal digits is refused with an error before any operator is called. Both also take
`timeoutMs`, how long each call to an operator may take before it is skipped as `TIMEOUT`; it defaults to 15 seconds.

An attestation holds the holder's secret, the seed and the signatures. It stays on the device: the store keeps one
attestation for each deployment, in memory (`MemoryAttestationStore`) or in browser storage
(`LocalStorageAttestationStore`). Anything that can read that storage can read the secret and spend the attestation.
The demo keeps it in local storage, which any script on the page's origin can read, as described in [demo.md](demo.md).

An attestation is valid until its expiry, the request time plus the deployment's lifetime rounded down to a whole day.
`attestation.expiry` is a bigint in seconds since the Unix epoch. After it, the holder presents the card again.

## Bindings

A nullifier is public, so the app must not accept it from whoever reports it first. Each proof carries a binding, 32
public bytes that tie it to its claimant, and the contract records the binding next to the nullifier. The app chooses or
knows the binding, the user proves with it, and the app accepts a reported nullifier only if the ledger maps it to that
binding. Good bindings are values the app can check on its own side:

- the address that receives what the app grants, such as the user's shielded address
- a session id the app issued to the user before the proof

`claimBinding` hashes such a value to 32 bytes under its own domain tag, so it never equals an app context of the same
text:

```ts
import { claimBinding } from "@biglup/twdiw-midnight-client";

const binding = claimBinding(shieldedAddress);
```

The binding does not change the nullifier. A second proof in the same app context is refused with `Nullifier already
used` whatever its binding, and the first binding stays recorded. Any other 32 bytes the app and the user agree on work
as a binding too. The binding is public and the same binding in several app contexts links those proofs, so an app
that wants unlinkable proofs uses a fresh session id for each.

## Proving

Proving needs a connected wallet and the Midnight.js providers. In a browser the wallet comes from the DApp connector;
on a server or a script the repository's deploy module builds the providers for a seed, as the end to end test does. The
holder first attaches to the deployed contract, then calls `proveForApp`:

```ts
import { appContext, claimBinding, proveForApp, witnessesFor } from "@biglup/twdiw-midnight-client";
import { findHolderContract } from "@biglup/twdiw-midnight-contract/deploy";

const privateStateId = "holder";
const contract = await findHolderContract(providers, contractAddress, privateStateId, witnessesFor(attestation));
const proof = await proveForApp({
  attestation,
  appContext: appContext("show-2027-03-presale"),
  binding: claimBinding(sessionId),
  contract,
  providers,
  privateStateId
});
```

`proveForApp` chooses the public time bound, which is the current time rounded up to the next hour plus one hour, hands
the attestation to the circuit, and submits the transaction. It refuses an app context or a binding that is not 32 bytes
long. It returns:

| Member | Meaning |
|--------|---------|
| `nullifier` | The 32-byte nullifier the contract recorded. |
| `appContext` | The app context the nullifier was computed for. |
| `binding` | The binding the contract recorded with the nullifier. |
| `validUntil` | The public time bound of the proof, in seconds. |
| `txId` | The identifier of the transaction. |

The circuit checks that at least `t` distinct listed operators signed the attestation, that the holder knows the secret
behind the commitment, that the time bound is not later than the attestation's expiry and is still ahead of the block
time, and that the nullifier is new. Signatures, seed and expiry stay private. The only public data are the nullifier,
the app context, the binding and the time bound.

A proof takes a few seconds at the proof server and about twenty seconds with balancing, submission and finality on the
local network. The measurements are in [local-network.md](local-network.md).

### What can go wrong

The client refuses before any proof when the attestation would expire before the time bound, with a `ClientError` of
code `ATTESTATION_EXPIRED`: the holder gets a fresh attestation. The circuit's own refusals arrive as errors whose
message is the assertion:

| Message | Meaning |
|---------|---------|
| `Nullifier already used` | This phone number already proved in this app context. Show "already registered", not an error. |
| `Not enough operator signatures` | The attestation does not carry `t` valid signatures from listed operators, for example one from another deployment. |
| `Time bound is after the attestation expiry` | The attestation is too close to its expiry. |
| `Time bound has passed` | The transaction was included after its time bound. Try again. |

The other `ClientError` codes of the holder library are:

| Code | Meaning |
|------|---------|
| `DEPLOYMENT_MISMATCH` | Operators of the pinned deployment claim the same or an unknown index. |
| `NOT_ENOUGH_OPERATORS` | Fewer than `t` operators gave valid answers. The error lists each skipped operator and why. |
| `PHONE_NUMBER_UNREADABLE` | The presentation does not disclose a phone number in the deployment's claim. |
| `INVALID_ATTESTATION` | A stored attestation could not be read. |
| `STORAGE_UNAVAILABLE` | The browser storage cannot be used. |
| `RELAY_FAILED` | The relay refused or cannot be reached. |
| `PRESENTATION_EXPIRED` | The relay forgot the session before the wallet answered. |
| `PRESENTATION_TIMEOUT` | The wallet did not answer in time. |
| `PRESENTATION_ABORTED` | The caller aborted the wait. |
| `PRESENTATION_NOT_BOUND` | The presentation does not carry the nonce of this holder's commitment and encryption key, for example because the relay rewrote it or another holder object was used. Nothing was sent to the operators. |

Error messages are fixed text. They never hold a phone number or a presentation.

## Reading nullifiers

The contract's public state is read from the indexer. `readLedger` gives the typed state:

```ts
import { claimBinding } from "@biglup/twdiw-midnight-client";
import { isClaimedBy, nullifierBinding } from "@biglup/twdiw-midnight-contract";
import { readLedger } from "@biglup/twdiw-midnight-contract/deploy";

const state = await readLedger(providers, contractAddress);

isClaimedBy(state, reportedNullifier, claimBinding(sessionId));
nullifierBinding(state, reportedNullifier);
state.nullifiers.size();
```

The state holds the sealed `operatorKeys`, `operatorCount`, `threshold`, `credentialType` and `deploymentId`, and the
map `nullifiers` from each used nullifier to its binding. `isClaimedBy` tells whether the ledger maps a nullifier to the
given binding, and `nullifierBinding` returns the recorded binding, or `undefined` for a nullifier that was never used.
Pin the contract address in the app together with the deployment digest, since the nullifier does not include the
address and another contract deployed from the same deployment file has the same nullifiers. Before trusting a contract
address, compare the sealed values with the deployment's published `deployment.json`: the operator keys, n, t and the
deployment identifier, and that the credential type is the hash of the expected name (`credentialTypeId`). Check also
that the digest of the file is the published one, so the contract, the file and the `expectedDeployment` the client pins
are the same deployment.

An app that needs to know that a user took part reads their nullifier. Keep in mind what the nullifier is:

- It is public. Everyone can read it from the chain, so it is not a password. An app that uses it to give something to
  a user accepts it only through the binding: the app chooses or knows the binding, for example the user's address or
  its own session id for the user, the user proves with it, and the app accepts the reported nullifier only if the
  ledger maps it to that binding. Another person who sees the transaction can report the nullifier, but not under their
  own binding.
- It is the same for the same phone number in the same app context, and unlinkable between app contexts, apps and deployments.
- The app learns that a valid card was used once for its context. It does not learn the number, and not which
  attestation or which operators signed.

Do not treat the check as proof of identity. It says one verified phone number, once. It is meant for neutral uses such
as pre-sales, limited drops, faucets, airdrops and rate limits.

## Settings the app needs

| Setting | Where it comes from |
|---------|---------------------|
| The contract address | The deployer, from the deploy command. |
| The deployment digest | The deployer, published with the contract address. It is the client's `expectedDeployment`. |
| The operator addresses | The deployer. Their order does not matter. |
| The relay address | The deployer or the operator that runs the relay. |
| The app context name | The app. |
| The network and its services | The Midnight network the contract is on. |
| The compiled circuit keys | Served from the contract package's build, `packages/contract/dist/managed/twdiw-midnight`, for the browser. |

The credential type and the phone claim name are not set in the app. They are part of the deployment and the client
reads them from the operators that report the pinned deployment. They are assumptions until confirmed against the real
card, as [deploying.md](deploying.md) explains.
