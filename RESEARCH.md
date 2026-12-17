# TWDIW credentials on Midnight: research notes

Research date: December 17, 2026. Versions refer to the Midnight compatibility matrix as of that date (Compact toolchain 0.37.0, Compact language 0.29.0, Compact runtime 0.22.0, ledger 9, proof server 9.0.2, Midnight.js 6.0.0). Statements marked "estimate" or "unverified" are not confirmed by a source.

## Summary

- **Design B (attester + Merkle membership) is feasible today, high confidence.** Every primitive it needs (SHA-256 based `persistentHash`/`persistentCommit`, `MerkleTree`/`HistoricMerkleTree` with private path witnesses, nullifiers built from hashes, block-time checks) is in the standard library, and Midnight's own `voting` example uses the same admin-enrolls, user-proves-membership-with-nullifier pattern. The `zk-loan` example and the `midnight-verifiable-credentials` packages show a close variant: the attester signs attributes with Jubjub Schnorr and the circuit verifies that signature.
- **Design A (direct ES256 proof of the TWDIW SD-JWT) is expressible since Compact toolchain 0.35.0 (September 28, 2026), but not practical on phones or in browsers today, medium confidence.** `secp256r1EcdsaVerify` exists and SHA-256 runs in-circuit, but Midnight's own benchmark (MPS-0052, November 26, 2026) shows one bare P-256 verification at 59,063 rows (`k=17`, about 7.5 s on an Apple M4 Max) and a WebAuthn-sized message at `k=18` (about 20 s, around 5 GiB peak memory). A full SD-JWT check (SHA-256 over a JWS signing input of probably over 1 KB, base64url decoding, claim location, disclosure digests, a second ES256 for the key binding JWT) would very likely land at `k=19` or above (estimate). Status list checks (GZIP) are not realistic in-circuit.
- Recommendation for the design decision: start with B. Keep A as a later option to revisit if the Midnight Foundation follows up on MPS-0052 with a cheaper non-native signature path.

## Capabilities table

| Feature | Supported? | Source | Version / date |
|---|---|---|---|
| Native proof curve / embedded curve | Jubjub curve over the proof system's scalar field (BLS12-381 scalar field implied, not stated on the pages read); `JubjubPoint`, `JubjubScalar`, `ecAdd`, `ecMul`, `ecMulGenerator`, `hashToCurve` | [Std lib exports](https://docs.midnight.network/compact/compact-std-library/exports), [MPS-0052](https://github.com/midnightntwrk/midnight-improvement-proposals/blob/main/mps/mps-0052-non-native-signature-cost.md) | Current docs, toolchain 0.37.0 |
| SHA-256 in-circuit | Yes: `persistentHash<T>` and `persistentCommit<T>` are documented as using SHA-256 and stable across upgrades ("non-circuit-optimised") | [Std lib reference](https://docs.midnight.network/compact/standard-library/exports.md) | Current docs |
| Circuit-friendly hash | Yes: `transientHash`, `transientCommit` (return `Field`; algorithm not named; not guaranteed stable across upgrades, so not for state). Poseidon is mentioned only in passing in 0.34.0 notes | [Std lib reference](https://docs.midnight.network/compact/standard-library/exports.md), [Compact releases](https://github.com/midnightntwrk/compact/releases) | Current docs |
| Keccak-256, SHA-512 | Yes: `keccak256` (toolchain 0.34.0+), `sha512` (0.35.0+) | [Compact features by ledger](https://github.com/midnightntwrk/midnight-docs/blob/main/docs/relnotes/compact-features-by-ledger.mdx) | Ledger 9 toolchains |
| Schnorr signatures | Yes: `jubjubSchnorrVerify` (native, cheap) | Same as above | 0.34.0+ |
| secp256k1 ECDSA | Yes: `secp256k1EcdsaVerify`, `Secp256k1Point/Base/Scalar` | [Toolchain 0.34.0 notes](https://docs.midnight.network/relnotes/compact/toolchain-0.34.0) | August 18, 2026 |
| P-256 (secp256r1) ECDSA | Yes: `secp256r1EcdsaVerify(msgHash: Bytes<32>, sig: Secp256r1EcdsaSignature, pk: Secp256r1Point): Boolean`; accepts low-s and high-s; rejects identity key. Point types cannot be constructed in Compact, only passed as arguments or witnesses | [Compact 0.35.0 release](https://github.com/midnightntwrk/compact/releases/tag/compactc-v0.35.0), [x402-midnight verify-p256.compact](https://github.com/midnightntwrk/x402-midnight/blob/main/contracts/src/verify-p256.compact), [Passport webauthn.compact](https://github.com/midnightntwrk/passport/blob/main/contract/contracts/webauthn.compact) | Added 0.35.0 (September 28, 2026) behind `--feature-zkir-v3`; no flag from 0.36.0 (November 2, 2026) |
| Non-native field arithmetic | Yes for fixed foreign fields: `Secp256k1Base/Scalar`, `Secp256r1Base/Scalar`, `Curve25519Base/Scalar` with `+ - *` and casts to/from `Bytes<32>` (little-endian). No generic big-integer or arbitrary-modulus type found | [Compact releases](https://github.com/midnightntwrk/compact/releases) | 0.34.0 to 0.37.0 |
| Ed25519 | Yes: `ed25519Verify<#n>` | [Compact 0.35.0 release](https://github.com/midnightntwrk/compact/releases/tag/compactc-v0.35.0) | 0.35.0+ |
| Merkle trees | Yes: ledger `MerkleTree<n, T>` and `HistoricMerkleTree<n, T>` (depth 2 to 32); `checkRoot` in-circuit; `merkleTreePathRoot` and `merkleTreePathRootNoLeafHash`; paths come from witnesses (`pathForLeaf`, `findPathForLeaf` in TypeScript). No remove: `insertIndexDefault` emulates removal. `HistoricMerkleTree.checkRoot` accepts past roots; `resetHistory` drops them. Internal hash of the tree not confirmed | [Ledger ADT reference](https://docs.midnight.network/compact/reference/ledger-adt) | Language 0.29.0 |
| Commitments / nullifiers | Commitments: `persistentCommit`, `transientCommit`. Nullifiers: no dedicated primitive; built as a domain-separated `persistentHash` stored in a `Set` (pattern in the `voting` example) | [Std lib reference](https://docs.midnight.network/compact/standard-library/exports.md), [voting.compact](https://github.com/midnightntwrk/midnight-examples/blob/main/examples/voting/contract/voting.compact) | Current |
| Witnesses (private inputs) | Yes: `witness` declarations implemented in TypeScript; values reaching public state must pass through `disclose()` | [voting.compact](https://github.com/midnightntwrk/midnight-examples/blob/main/examples/voting/contract/voting.compact) | Current |
| Time | `blockTimeLt/Gte/Gt/Lte` | [Std lib exports](https://docs.midnight.network/compact/compact-std-library/exports) | Current |
| Max circuit size | No hard limit stated. Proof server fetches parameters up to `k=25`. Measured peak memory: `k=16` about 1.3 GiB, `k=18` about 5 GiB | [Local proving guide](https://docs.midnight.network/guides/local-proving) | Proof server 9.0.2 |

## Design A assessment (direct ES256 proof)

What the circuit would have to do, all in-circuit, for one presentation:

1. Rebuild the JWS signing input `base64url(header) "." base64url(payload)` and SHA-256 it with `persistentHash` (the Passport WebAuthn code relies on `persistentHash` over byte tuples equaling SHA-256 of the concatenated bytes; that equivalence is not stated in the reference docs).
2. Verify the issuer ES256 signature with `secp256r1EcdsaVerify`, with the issuer key passed as a `Secp256r1Point` and compared against an accepted issuer key held in the ledger (whether point coordinates can be extracted or compared for r1 as for k1 is not confirmed).
3. Base64url-decode the payload and locate `_sd`, `cnf`, `exp` and the claim of interest. Compact uses fixed-size vectors, so this needs fixed offsets supplied by witnesses and checked in-circuit, and every conditional pays for both branches.
4. SHA-256 each needed disclosure and check its digest is in `_sd`; parse the disclosed value for the predicate (for example a birth date against a cutoff).
5. Verify the key binding JWT: a second ES256 verification under the `cnf` key, plus SHA-256 over the whole presentation for `sd_hash`. Without this step a copied credential could be replayed.
6. Status list: decompressing GZIP and reading a bit in-circuit is not realistic; it would also expose the list index. Revocation would have to be dropped or handled off-chain.

Cost evidence (Midnight's own measurements, MPS-0052, Compact 0.35.0, proof server 9.0.0-rc.8, Apple M4 Max):

- Bare P-256 ECDSA over a prehashed digest: 59,063 rows, `k=17`, 7.47 s. 37% of those rows are the identity check inside the library.
- WebAuthn assertion with a 134-byte `clientDataJSON`: 112,156 rows. Digest preparation for two short layouts plus a 69-byte message took 86,363 rows.
- Every P-256 WebAuthn account operation: `k=18`, about 20 s; one proof ran out of memory in an 8 GiB proof server; prover key for one `k=18` circuit was 448 MiB.
- Consumer laptops, phones and in-browser provers were not measured. MPS-0052 lists in-browser proving of a `2^18` circuit as an open question.

Estimate for TWDIW: two ES256 checks (about 118,000 rows) plus SHA-256 over a JWS signing input that is probably 1 KB or more, plus the presentation hash and disclosure hashes, puts the circuit well above WebAuthn size, likely `k=19` or `k=20`. Following the measured trend (time and memory roughly double per `k`), that implies tens of seconds and roughly 10 to 20 GiB of memory on a desktop proof server (estimate, not measured). This rules out phones and browsers today and makes a desktop proof server marginal. Delegating proving to a remote server would hand the credential to that server, which the Midnight docs advise against outside a TEE.

Privacy note: if it worked, A would hide the issuer signature, the holder key and all other claims, and needs no trusted intermediary. That is its main advantage over B.

Verdict: technically expressible with toolchain 0.36.0 or later; not practical for end users today.

## Design B assessment (attester + membership proof)

Sketch:

- **Off-chain (attester service, our C99 library):** receives an SD-JWT VC presentation with a key binding JWT over a fresh nonce, verifies issuer signature, did:key resolution, disclosures, `exp`, status list and holder binding. It extracts only the attributes needed (for example issuer id, birth date or an over-18 flag, expiry). The user's device generates a random `holderSecret` and sends only a commitment to the attester.
- **Contract ledger holds:** attester authority (a hashed admin key as in `voting`, or a Jubjub public key checked with `jubjubSchnorrVerify`); accepted issuer ids; `HistoricMerkleTree<20, Bytes<32>>` of leaves `leaf = persistentHash(domain, holderSecretCommitment, issuerId, attributeValue or bucket, expiry, salt)`; a `Set<Bytes<32>>` of used nullifiers; optionally a set of revoked leaves or an epoch counter.
- **Attester circuit (`register`):** authorized by the attester key; inserts the leaf. This step is public and the attester can link the leaf to the person at that moment.
- **User circuit (`prove`):** private witnesses are `holderSecret`, attributes, salt and the Merkle path. The circuit recomputes the leaf, checks `checkRoot(merkleTreePathRoot(path))`, checks the predicate (for example `birthDate <= cutoff` or `issuerId == X`), checks `expiry` with `blockTimeLt`, derives `nullifier = persistentHash(domain, holderSecret, contextId)`, asserts it is unused, inserts it, and discloses only the nullifier and the predicate result. Different `contextId` values give unlinkable nullifiers across verifiers.
- **Stays off-chain:** the SD-JWT, disclosures, PII, holder P-256 key, status list, `holderSecret`.

Variant B2 (no on-chain registration): the attester signs the attribute commitment with Jubjub Schnorr, and the user's circuit verifies `jubjubSchnorrVerify` against the attester key in the ledger. This is the `zk-loan` pattern and the model used by `@midnightntwrk/credential-compact` 1.0.0. It is cheaper for the attester and avoids per-user transactions, but revocation and unlinkability need more care (the signature itself must stay a witness).

Trade-offs and risks:

- Trust moves to the attester: it sees credential contents and must be trusted not to register false leaves. Running it inside a TEE, publishing its code and logging registrations are mitigations.
- Revocation: TWDIW status changes after registration are not reflected unless the attester rechecks and blanks the leaf (`insertIndexDefault`) and old roots are dropped (`resetHistory`), or leaves carry a short expiry and users re-register. Each choice has linkability or liveness costs.
- Expected circuit size is small (a depth-20 path plus a few hashes), likely within `k=14` to `k=16` (estimate, not measured; depends on the hash used inside `merkleTreePathRoot`), which the local proving guide measured at 0.4 to 1.3 GiB and about 1 to 4 s on an Apple M4 laptop.

Verdict: feasible now with documented primitives and an official example of the same pattern.

## Toolchain and network status

- **Mainnet:** live. Official blog: genesis block "created on March 17 at 3:17am UTC" (2026), federated operators (Google Cloud, Blockdaemon, Shielded Technologies, MoneyGram, eToro, Pairpoint by Vodafone, Worldpay, Bullish, AlphaTON Capital). Ledger 9 upgrade on November 6, 2026. Some press reports give March 30 or 31, 2026 as the launch date.
- **Test networks:** Preprod (final validation; ledger 9 in place since November 9, 2026; RPC and indexer via Blockfrost, Midnight-hosted endpoints retired October 9 and November 18, 2026) and Preview (early development; relaunched as a new chain on November 7, 2026, Midnight-hosted node and indexer). Faucets give tNIGHT; DUST (fees) is generated by registering tNIGHT. "testnet-02" is retired. A local Docker network (midnight-local-dev) is available.
- **Compact:** toolchain 0.37.0 (December 1, 2026), language 0.29.0, runtime 0.22.0, devtool `compact` 0.5.3. Note an inconsistency: some docs pages still say networks use 0.36.1; the support matrix says clients moved to 0.37.0 on December 4, 2026. Compiler source moved to [LFDT-Minokawa/compact](https://github.com/LFDT-Minokawa/compact) (Apache-2.0).
- **Proof server:** 9.0.2, Docker image on `localhost:6300`, no auth or TLS, fetches parameters from `srs.midnight.network`. Wallets may also prove in-process; the wallet SDK has a WebAssembly prover for browsers. Recent Lace releases can prove in the wallet or via a TEE-hosted remote prover (per the local proving guide; not independently verified).
- **SDK:** Midnight.js 6.0.0, Wallet SDK 2.0.1, DApp Connector API 4.x (`window.midnight`), Indexer 4.4.101, node 2.1.300. Contracts compiled for Midnight.js 5 must be recompiled; recompiling changes verifier keys.
- **How a DApp calls a contract:** the TypeScript app uses Midnight.js with the compiled contract artifacts, supplies witness implementations, the proof server or wallet proves the circuit call locally, the wallet balances and pays DUST fees, and the transaction is submitted through the node; state is read through the indexer.
- **Wallets:** Lace (Chrome extension), plus CTRL and 1am named by the Foundation.

## Relevant examples

- [midnight-examples/voting](https://github.com/midnightntwrk/midnight-examples/tree/main/examples/voting): admin enrolls voter keys into `MerkleTree<10, Bytes<32>>`, voters prove membership with a witness path and publish a domain-separated nullifier. Closest official match to design B.
- [midnight-examples/zk-loan](https://github.com/midnightntwrk/midnight-examples/tree/main/examples/zk-loan) and [tutorial](https://docs.midnight.network/tutorials/zk-loan): an attestation API signs user data with Jubjub Schnorr, and the contract verifies the signature in-circuit before acting. Matches variant B2.
- [midnight-verifiable-credentials](https://github.com/midnightntwrk/midnight-verifiable-credentials): Midnight's VC/VP core, packages `@midnightntwrk/credential-compact` 1.0.0 (December 3, 2026). Credentials are signed with Jubjub Schnorr, not ES256 or SD-JWT; spec is `0.2-draft`.
- [midnight-verifiable-credential-digital-passport](https://github.com/midnightntwrk/midnight-verifiable-credential-digital-passport): credential family with committed claims, selective disclosure and an age-over-threshold predicate; release candidate `0.1.0-rc1`, "reference" maturity.
- [Passport](https://github.com/midnightntwrk/passport) (IOG ARC): account contract verifying P-256 WebAuthn signatures in-circuit; the source of the MPS-0052 measurements and the best reference for writing P-256 code in Compact.
- [x402-midnight verify-p256.compact](https://github.com/midnightntwrk/x402-midnight/blob/main/contracts/src/verify-p256.compact): minimal P-256 verification over a SHA-256 digest.
- `midnight-identity-solution-examples`, `midnight-identity-oracle-ssi` and `midnight-identity-workspace` repositories exist in the Midnight GitHub organization but contained only template READMEs when checked.
- No example verifying W3C VCs as JWTs or SD-JWTs on Midnight was found.

## Licensing and terms

- Compact compiler (LFDT-Minokawa/compact), the examples, `midnight-verifiable-credentials` and Passport are Apache-2.0. `example-kitties` is GPL-3.0 (avoid copying from it).
- Midnight Improvement Proposals text is CC-BY-4.0.
- Mainnet contract deployment is described as permissionless; the Foundation does not review contracts; a deployment rubric is optional guidance.
- Network use through Lace is governed by the "Midnight Global Terms" (agreement with Midnight TGE Ltd., per the Lace third-party notice). I could not retrieve that text. The older Devnet terms (February 2024) do not cover Preprod or Preview. The Midnight Foundation website terms (October 6, 2025) restrict reuse of site content and materials.
- No terms specific to publishing an open-source DApp on Preprod or Preview were found. Legal review is needed before any public release, and Communications and Legal review applies to any publication.

## Open questions for the Midnight Foundation

1. Is a cheaper P-256 verification path planned after MPS-0052 (for example removing the `0 x G` identity check cost, or a ledger-level verification bound to the call), and on what timeline?
2. Are there measured proving times and peak memory for `k=17` to `k=20` circuits on phones and in the browser WebAssembly prover?
3. What is the practical maximum `k` for wallet proving in Lace and for the browser prover?
4. Is `persistentHash` over `Bytes<n>` or tuples of `Bytes` guaranteed to equal plain SHA-256 of the concatenated bytes, so it can match external JWS and SD-JWT digests?
5. Which hash does `MerkleTree` use internally, and what is the row cost of a depth-20 membership proof?
6. Can `Secp256r1Point` coordinates be read or compared in-circuit (equivalent of `secp256k1PointX`) to pin an issuer key held in the ledger?
7. Is there guidance or a planned profile for revocation in Merkle-based credential registries, and for attesters running in a TEE?
8. Will `midnight-verifiable-credentials` support external issuer formats (SD-JWT VC with ES256) through an attester or bridge profile?
9. Which terms govern deploying and publishing an open-source DApp on Preprod and Preview, and where is the authoritative text of the Midnight Global Terms?

## Sources

- https://docs.midnight.network/compact/compact-std-library/exports
- https://docs.midnight.network/compact/standard-library/exports.md
- https://docs.midnight.network/compact/reference/ledger-adt
- https://docs.midnight.network/relnotes/overview
- https://docs.midnight.network/relnotes/support-matrix
- https://docs.midnight.network/relnotes/compact
- https://docs.midnight.network/relnotes/compact/toolchain-0.34.0
- https://docs.midnight.network/relnotes/compact/toolchain-0.37.0.md
- https://github.com/midnightntwrk/compact/releases
- https://github.com/midnightntwrk/compact/releases/tag/compactc-v0.35.0
- https://github.com/midnightntwrk/midnight-docs/blob/main/docs/relnotes/compact-features-by-ledger.mdx
- https://github.com/LFDT-Minokawa/compact
- https://www.lfdecentralizedtrust.org/blog/compact-smart-contract-language-is-now-minokawa-newest-lf-decentralized-trust-project
- https://github.com/midnightntwrk/midnight-improvement-proposals/blob/main/mps/mps-0052-non-native-signature-cost.md
- https://github.com/midnightntwrk/passport
- https://github.com/midnightntwrk/passport/blob/main/contract/contracts/webauthn.compact
- https://github.com/midnightntwrk/x402-midnight/blob/main/contracts/src/verify-p256.compact
- https://docs.rs/crate/midnight-circuits/7.0.0/source/src/utils/ecdsa.rs
- https://docs.midnight.network/guides/local-proving
- https://docs.midnight.network/guides/networks-and-environments
- https://docs.midnight.network/relnotes/dapp-connector-api/dapp-connector-api-4-0-0
- https://midnight.network/blog/state-of-the-network-march-2026
- https://midnight.network/blog/consensus-hk-2026-recap
- https://github.com/midnightntwrk/midnight-examples
- https://github.com/midnightntwrk/midnight-examples/blob/main/examples/voting/contract/voting.compact
- https://github.com/midnightntwrk/midnight-examples/tree/main/examples/zk-loan
- https://github.com/midnightntwrk/example-zkloan
- https://docs.midnight.network/tutorials/zk-loan
- https://github.com/midnightntwrk/midnight-verifiable-credentials
- https://github.com/midnightntwrk/midnight-verifiable-credentials/blob/main/spec/proof-semantics.md
- https://github.com/midnightntwrk/midnight-verifiable-credentials/blob/main/packages/core/compact/README.md
- https://github.com/midnightntwrk/midnight-verifiable-credential-digital-passport
- https://midnight.network/website-terms-of-use
- https://docs.midnight.network/legal/public-devnet-toc
- https://www.lace.io/legal/midnight-network-third-party-notice
