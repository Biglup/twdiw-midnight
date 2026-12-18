# Pre-sale demo page

The demo page shows the whole experience in a browser: connect a wallet, verify with the Digital Identity Wallet,
receive an attestation, and join a pre-sale once. It is a neutral example of an app that accepts one registration
per holder, such as a fair pre-sale for a show. The labels are in Traditional Chinese and English.

## The steps

1. **Connect.** The page connects to Lace through the DApp connector. The wallet must be on the configured
   network. The wallet only sends the registration transaction and proves for the page; it takes no part in
   verification.
2. **Verify.** The page creates a holder, opens a session at the presentation relay and shows the request as a QR
   code. The holder scans it with the Digital Identity Wallet and consents. The page collects the presentation,
   asks the operators for an attestation, keeps it on the device and shows "Verified, valid until" its expiry. An
   attestation kept from an earlier visit is shown as verified again while it is valid.
3. **Join.** The page proves the attestation to the pre-sale contract in the app context `show-2027-03-presale`, bound
   to the connected wallet: the binding is `claimBinding` of the wallet's shielded address. The contract records the
   nullifier, which is different for every app context, with that binding, so the organiser can accept the registration
   only for that address. A second attempt in the same app context is refused by the contract with `Nullifier already
   used`, and the page shows "Already registered" instead of an error.

The last panel of the page states what each party learned: the holder's device, the relay, the operators, the
blockchain and contract, and the pre-sale organiser.

## Configuration

The page reads its settings from `VITE_` environment variables, set in the shell or in the npm script. They are
read once by a typed module that checks them, and a missing or invalid variable stops the page with a message
that names it. No file holds them.

| Variable                 | Required | Meaning                                                                                             |
| ------------------------ | -------- | --------------------------------------------------------------------------------------------------- |
| `VITE_NETWORK`           | Yes      | The Midnight network the wallet must be on: `undeployed`, `preview`, `preprod` or `mainnet`.        |
| `VITE_CONTRACT_ADDRESS`  | Yes      | The address of the deployed contract, as hexadecimal digits.                                        |
| `VITE_OPERATOR_URLS`     | Yes      | The base addresses of the operators of the deployment, separated by commas.                         |
| `VITE_DEPLOYMENT_DIGEST` | Yes      | The digest the deployer published for the deployment, as 64 hexadecimal digits.                     |
| `VITE_RELAY_URL`         | Yes      | The base address of the presentation relay.                                                         |
| `VITE_ZK_CONFIG_URL`     | Yes      | The base address that serves the compiled circuit keys of the contract.                             |
| `VITE_APP_CONTEXT`       | No       | The app context name. Defaults to `show-2027-03-presale`.                                           |
| `VITE_PRIVATE_STATE_ID`  | No       | The identifier the contract handle reads its private state from. Defaults to `twdiw-midnight-demo`. |

The page trusts only operators that report the deployment with the digest in `VITE_DEPLOYMENT_DIGEST`, and skips
the others. It is the deployment digest of [deploying.md](deploying.md), published with the contract address.

An address that starts with a slash is taken relative to the origin the page is served from. Because the
operators and the relay are separate services, a page served from another origin needs them to answer with the
cross-origin headers the browser requires, as described in the presentation relay document.

```sh
VITE_NETWORK=preprod \
VITE_CONTRACT_ADDRESS=<address> \
VITE_OPERATOR_URLS=https://attester-1.example,https://attester-2.example,https://attester-3.example \
VITE_DEPLOYMENT_DIGEST=<deployment digest> \
VITE_RELAY_URL=https://relay.example \
VITE_ZK_CONFIG_URL=https://keys.example/presale \
npm run dev -w packages/demo
```

`npm run build -w packages/demo` writes the static page to `packages/demo/dist`. The variables are read at build
time, so set them for the build as well.

## Development without a wallet app

Starting the dev server with `DEMO_FIXTURES=1` (`npm run dev:fixtures -w packages/demo`) starts three in-process
operators and a relay with a generated test deployment. The deployment is dealt in memory, accepts only the
test issuer of the fixtures package and is gone when the server stops. Nothing is written to disk and nothing is
downloaded. The dev server forwards the page's requests to these services and points the page's configuration at
them, including the digest of the test deployment, so the page needs no variables in this mode.

While the page waits for the wallet app, a **Use test presentation** button asks the dev server for a
presentation of a test phone number card made for the nonce and audience of the open session. The page then
asks the operators for an attestation as usual. The join step still needs Lace and a deployed contract.

Fixture mode exists only on the dev server. A production build defines the flag as false, so the button, the
dev server plugin and the test packages with their test-only keys are not part of it; a test builds the page
and checks this.

## What runs where

- The holder secret, the attestation and the password that protects the Midnight.js private state storage stay
  in the browser's local storage. The password is made on the first join and kept so that later joins can open
  the same storage. Any script that runs on the page's origin can read all three. This is a deliberate trade-off
  of the demo, which has no server of its own and no account to protect them with.
- To join, the page hands the holder secret and the attestation to the wallet, which makes the proof from them
  and may use a proof server it is configured with.
- The relay and the operators are the services described in the presentation relay document and the design
  document.
- Midnight.js and the wallet are used through one module of the page. Its packages are loaded when the holder
  joins, not when the page opens.
