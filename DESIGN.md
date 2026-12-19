# Verified person checks on Midnight with threshold attesters

Status: draft, December 17, 2026. On hold. Background and sources are in `RESEARCH.md`.

## Goal

Let a holder of Taiwan's Digital Identity Wallet prove to an app on Midnight that they hold a valid credential, once per app, without revealing who they are. The first credential is the mobile phone number card (門號電子卡), which every wallet user has. The check is "one verified phone number per app context". It does not identify a person.

Uses in scope: pre-sales, limited drops, testnet faucets, airdrops, beta invites, review platforms, rate limits. Out of scope: voting, petitions or any other form of political participation.

## Why attesters

Midnight can verify ES256 in a circuit since Compact 0.35.0, but a full SD-JWT check is too heavy for phones today (see `RESEARCH.md`). Uniqueness per phone number also needs a secret: the number has about 10^8 possible values, so a plain hash of it can be reversed by anyone. Both problems are solved by attesters that verify the credential off chain and hold a shared secret key. The trust they need is spread across several independent operators so that no single one can cheat.

## Parameters chosen by the deployer

- `n`: number of operators, up to a compile-time maximum (proposed: 7).
- `t`: how many operators must take part. 1 of 1 is allowed for testing.
- The operators' signing public keys, stored in the contract.
- Attestation lifetime, for example 30 days.
- Accepted credential type and accepted issuer keys.

## Operator setup

- The operators run a distributed key generation. Each operator `i` holds a share `k_i` of a secret key `k` and publishes `K_i = k_i * G`. No party ever holds `k`.
- Each operator also has a Jubjub Schnorr signing key, which the contract lists.
- Replacing an operator reshares the same `k` among the new set. Generating a new `k` would change every seed and let users claim twice.

Version 1: the key is dealt by a trusted dealer, the operator CLI's keygen, which holds `k` while it deals the shares and must discard it afterwards. Resharing and operator rotation are not supported yet. See [SECURITY.md](SECURITY.md) and [docs/deploying.md](docs/deploying.md).

## Getting an attestation

Clients do not take the deployment from the operators on trust. An app pins the digest of the public deployment file, which the deployer publishes with the contract address, and a client skips any operator that reports another deployment. The digest covers every operator's signing key and public share, so the client checks answers against the pinned keys and does not need to read the contract for them.

1. The holder's device generates a random `holderSecret` and computes `holderCommitment = persistentHash(domain, holderSecret)`. It also generates an ephemeral X25519 key pair for this request. The secret key stays in memory and is never stored, not even with the attestation.
2. The holder scans one QR code. The OID4VP request asks only for the phone number card. Its nonce is `hash(holderCommitment, encryptionKey, deploymentId, timestamp)`, where `encryptionKey` is the X25519 public key, so the presentation, which the holder's wallet signs together with the nonce and the audience, is tied to this holder's commitment and encryption key.
3. The client sends the same presentation, with the commitment, the encryption key and the timestamp, to `t` operators. Each operator checks it with twdiw-verify: issuer signature, accepted issuer, expiry, status list, the holder's signature, the audience and the nonce. A request that names another encryption key than the one in the nonce fails the nonce check.
4. Each operator returns `y_i = k_i * H1(phone number)` with a proof of equal discrete logarithms against `K_i`, encrypted to the encryption key. The client opens the answers, combines `t` shares with Lagrange coefficients into `k * H1(phone number)` and sets `seed = H2(k * H1(phone number))`. Fewer than `t` operators cannot compute the seed.
5. Each operator checks the other shares' proofs, signs `m = persistentHash(domain, deploymentId, holderCommitment, seed, expiry, credentialType)`, returns the signature, seed and expiry encrypted to the encryption key, and keeps nothing. The holder stores `seed` and the signatures on the device. Nothing is written on chain at this step.

Every answer of steps 4 and 5 is sealed with a fresh ephemeral X25519 key, HKDF-SHA256 and ChaCha20-Poly1305, and authenticated together with the deployment, the operator index, the route, the holder commitment and the timestamp. A copy of the presentation, taken from the network or held by a relay that follows the protocol, still discloses the phone number, but it yields no partial, seed or signature: the operators only answer to the key in the nonce, and only the holder has its secret.

## Proving to an app

The contract holds the operator keys, `t`, the accepted credential type and the used nullifiers, each mapped to the binding of the proof that recorded it. The circuit takes as public inputs the `appContext`, a `binding` and a time bound `validUntil`, and as private inputs `holderSecret`, `seed`, `expiry` and the signatures, and checks:

- at least `t` valid signatures over `m` from distinct listed operators
- `holderCommitment` matches `holderSecret`
- a public time bound `validUntil`, chosen by the holder near proving time, is not later than `expiry` and is later than the current block time
- `nullifier = persistentHash(domain, deploymentId, seed, appContext)` is not in the used set

It records the nullifier with the binding and discloses only the nullifier, the app context, the binding and the time bound. Signatures, seed and expiry stay private, so proofs for different apps cannot be linked through them. The binding is public too, so proofs made under the same binding, such as one wallet address, can be linked; a fresh binding for each app context avoids that. The expiry is compared against the bound instead of the block time because a block time check would publish the exact expiry, which is the same in every proof made from one attestation. Holders round the bound to a coarse value, such as the next hour plus one hour, so it reveals only roughly when the proof was made.

The binding ties a proof to its claimant. It is a 32-byte value the claimant chooses with the app, such as a hash of the address that receives what the app grants or a session id the app issued. It does not change the nullifier. Since the nullifier is public, anyone who sees it on chain could report it to the app as their own; the app instead accepts a reported nullifier only if the ledger maps it to the binding it expects. A copied proof cannot be reported under another binding, and a second proof under another binding is refused because the nullifier is already used.

## Threats

| Threat | Result |
|---|---|
| One operator compromised | Cannot create fake holders or extra nullifiers. Each operator computes the seed in `/v1/sign`, so in version 1 a compromised operator can log (phone number, seed) pairs and link the on-chain nullifiers of the holders it served to their numbers |
| Fewer than `t` operators colluding | Same as above |
| `t` or more operators colluding | Can create fake attestations and can recover phone numbers by brute force. Operators must be independent of each other |
| Operator sees the presentation | Sees the phone number while checking, as any verifier does. Must not store it |
| Relay that follows the protocol, network observer or anyone holding a copy of the presentation | Sees the phone number. Gets no partial, seed or signature, since the operators encrypt their answers to the holder's key committed in the nonce |
| Relay that rewrites the nonce | Can obtain the seed for the presentations it handles, since it signs the request the wallet answers. The holder's client detects the foreign nonce and refuses. The relay must be trusted like an operator |
| Observer of the chain | Sees nullifiers, which cannot be linked to each other, and the bindings, which link the proofs that reuse one. Cannot claim a holder's nullifier, which the ledger maps to the holder's binding |
| Apps comparing records | Different nullifier per deployment and app context |
| Holder claims twice | Same number gives the same seed and the same nullifier |
| Holder reissues the card | Same number, same seed. Uniqueness does not depend on the holder key |
| Credential revoked after attestation | Accepted until the attestation expires. Kept short for this reason |

## Operator rules

- Registered as a normal verifier in the wallet trust list, so the holder sees who asks and consents.
- Requests only the phone number card.
- No database, no personal data in logs, nothing written to disk.
- Open source with reproducible builds. Later: run in a TEE with remote attestation.
- Exits when its runtime traps, so that a supervisor restarts it with a clean runtime. The relay does the same.
- The relay limits open sessions per client address, expires sessions the wallet never opened sooner and refuses new ones when full.
- The ministry should not run an operator, since it would learn which holders use Midnight.

Version 1: the relay's `client_id` is what is registered as the verifier, and the key is dealt by a trusted dealer that must discard `k`. Resharing and operator rotation are not supported yet. See [SECURITY.md](SECURITY.md) and [docs/deploying.md](docs/deploying.md).

## Open items

- Confirm what the phone number card contains: the full number, a hash, or only a flag. If it carries only a per-issuance identifier, uniqueness needs another design.
- Confirm whether reissuing a card revokes the old one.
- Choose the distributed key generation and resharing protocol.
- Check whether FROST threshold Schnorr can produce signatures that `jubjubSchnorrVerify` accepts. If so, the contract can store one group key and check one signature.
- Confirm that a registered sandbox verifier can set the OID4VP nonce.
- Measure the circuit with `n` = 7.
- Oblivious evaluation: let operators evaluate their PRF share on a blinded point and sign without learning the seed, so that no single operator sees both the phone number and the seed.
- Publish the group public key `K` and have operators and clients check that the public shares lie on one polynomial with constant term `K`. Without it, a dealer error could give one phone number several seeds, and so several nullifiers.
- Deploy with no usable maintenance authority, and document how apps check that on chain. Midnight.js 6 `deployContract` has no option to deploy without one: it always registers an authority of one key at threshold 1, sampled when the caller names none. The deploy command keeps that key in memory and drops it on exit, so nobody holds it afterwards, but that is a claim about the deployer's process and not something the chain shows. An app can read the contract's maintenance authority (committee, threshold and counter) from the indexer, but it will still see one key. Making the authority unusable on chain needs a replacement whose committee cannot reach its threshold, which the Midnight.js `replaceAuthority` call, taking a single key, cannot express, so it would need a lower level ledger transaction.
- Have each operator generate its own signing key, instead of the dealer generating every operator's signing key in keygen.
- Cache the issuer key sets and status lists in the operator, which downloads them for each request now, so that fewer requests leave the operator and it depends less on the issuer being reachable.
- The nullifier is computed from the deployment identifier and not from the contract address, so another contract deployed with the same identifier yields the same nullifiers, and a holder can prove once in each. Apps must pin the contract address, together with the deployment digest, and accept proofs from that contract only.
- Check whether paying Midnight fees links proofs to one wallet. If it does, proofs made by one wallet for different apps can be linked, which weakens the unlinkability across apps that the nullifiers give.
- Legal review of Midnight's terms before any public release. Communications and Legal review before any publication.

## Build order

1. Operator service with threshold key shares, built on twdiw-verify.
2. Compact contract.
3. Holder client.
4. Pre-sale demo page.

## Example

A venue sells 500 tickets and wants to keep bots out of the pre-sale. Its ticketing partner deploys the contract with three independent operators, threshold 2, attestations valid for 30 days, and app context `show-2027-03-presale`. A fan taps "Verify", scans a QR code with the wallet app, consents to share the phone number card, and receives an attestation. Joining the pre-sale generates a proof in a second or two. A second try with the same number gets the same nullifier and is rejected. The venue learns only that a verified number joined once. The operators learn nothing about which sale it was. The same attestation works for another drop the next week under a different app context, with a nullifier that cannot be linked to the first.
