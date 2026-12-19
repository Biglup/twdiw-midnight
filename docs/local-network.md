# Running on a local Midnight network

The contract, the operators and the holder client can run together against a local Midnight network: a node with the dev preset, an indexer and a proof server, all on this machine. Nothing contacts a public network.

## Services

`docker-compose.yml` at the repository root starts three services, under the compose name `twdiw-midnight-local`. Each listens on 127.0.0.1 only.

| Service | Image | Address |
|---|---|---|
| Node, dev preset | `midnightntwrk/midnight-node:2.1.101` | `ws://127.0.0.1:9944` |
| Indexer | `midnightntwrk/indexer-standalone:4.4.101` | `http://127.0.0.1:8088/api/v4/graphql` |
| Proof server | `midnightntwrk/proof-server:9.0.2` | `http://127.0.0.1:6300` |

The node is reported healthy once block 1 exists, and the indexer starts after that. The dev preset funds a wallet at genesis from the seed `00...01` (63 zeros and a 1). That seed is published with the node and only holds tokens of the local network; the deploy command and the end to end test use it to pay fees.

## Commands

```sh
npm run env:up      # start the three services and wait until they are healthy
npm run compile     # compile the contract with its proving and verifier keys
npm run deploy -- --deployment /absolute/path/to/deployment.json
npm run test:e2e    # compile, then run the end to end test against the services
npm run env:down    # stop and remove the services
```

`npm test` does not need the services or Docker. The end to end test runs only through `npm run test:e2e`.

### Deploying

`npm run deploy` builds the contract package and deploys the contract with the values of the public deployment file that `twdiw-midnight-operator keygen` writes: the operator signing keys in index order (n is their number), the threshold t, the accepted credential type and the deployment identifier. It prints the contract address on its last line. A relative path to the deployment file is resolved against the folder the command was run from; use an absolute path in scripts that may run from another folder.

The services default to the local ones and can be changed with `--network-id`, `--indexer`, `--indexer-ws`, `--node`, `--node-ws` and `--proof-server`. The wallet seed comes from `TWDIW_DEPLOYER_SEED`; on the local network it defaults to the dev preset seed, and on any other network it is required.

The deployer's contract maintenance key is kept in memory only and dropped when the command exits, so nobody holds it afterwards. The contract still lists that key as its maintenance authority on chain.

## End to end flow

`e2e/local-network.e2e.test.ts` runs these steps in order:

1. Generate a deployment with keygen: 3 operators, threshold 2, the synthetic issuer of the fixtures package, 30 day attestations. Write it to a temporary directory.
2. Start the 3 operators in the test process on free local ports. They check revocation against a status list served from memory.
3. Deploy the contract from the written `deployment.json` with the deploy command line, then read the ledger back and check n, t, the keys, the credential type and the deployment identifier.
4. Create a holder, make a fixture presentation bound to its nonce and obtain an attestation from the operators.
5. Attach the holder to the contract with `findHolderContract` and prove for the app context `show-2027-03-presale` with the holder's binding. The ledger maps the nullifier to that binding.
6. Prove again with the same attestation for the same app context under another binding. The circuit refuses it with "Nullifier already used" before any proof is made, and the ledger still maps the nullifier to the holder's binding.
7. Prove for another app context. It succeeds with a different nullifier.
8. Build two claims for a third app context against the same ledger state, before either is submitted, so both carry the same nullifier: one under the holder's binding and one under an observer's binding. Submit the first. The node refuses the second when it enters the mempool, because the contract's nullifier check fails when the node runs it again, and the ledger keeps one nullifier for that app context, mapped to the holder's binding. This is what stops a client that skips the local check.

## Circuit size

The `prove` circuit checks a signature in each of the 7 operator slots. An inactive slot is checked against a stand-in key, a hash to curve point with no known discrete logarithm, so every slot runs the same check. The stand-in key is computed once per proof and passed to each slot check, instead of once per slot.

| | k | Rows | Prover key | Verifier key |
|---|---|---|---|---|
| Stand-in key computed in every slot | 15 | 25859 | 49,305,837 bytes | 2,313 bytes |
| Stand-in key computed once | 15 | 24304 | 49,305,188 bytes | 2,313 bytes |

The change removes 1555 rows, 6 percent. The circuit still fits in 2^15 = 32768 rows, so k and the size of the proving key do not change. The full compile takes about 4 seconds on an Apple silicon laptop.

## Measurements

Measured on an Apple silicon laptop with Docker Desktop limited to 7.65 GiB of memory, with the stand-in key computed once, in two runs on a fresh network each.

| | Run 1 | Run 2 |
|---|---|---|
| Proof of the first `prove` call, at the proof server | 3.8 s | 3.6 s |
| Proof of the second successful `prove` call | 3.1 s | 3.1 s |
| `proveForApp` end to end: local circuit, proof, balancing, submission and finality | 19.0 s | 21.1 s |
| Deploy command: wallet sync, fee setup and deployment | 48.5 s | 44.9 s |
| Peak proof server memory, from its cgroup `memory.peak` | 788 MiB | 802 MiB |
| Highest `docker stats` sample of the proof server | 727 MiB | 734 MiB |
| Whole end to end test | 123 s | 113 s |

The proof times are taken around the proof provider's `proveTx` call. The proof server's memory peak covers its whole life, from start to the end of the test, so it includes loading the proving key. Proving uses several cores: `docker stats` showed up to about 670 percent CPU. Proving fits easily in the memory Docker has here.

`npm run env:up` takes about 12 seconds once the images are present.

To measure again, read the proof server's peak after a run:

```sh
docker exec twdiw-midnight-local-proof-server-1 cat /sys/fs/cgroup/memory.peak
```
