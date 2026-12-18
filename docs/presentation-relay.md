# Presentation relay

The presentation relay carries a phone number card presentation from the wallet app to the holder's device. The
holder's app shows a QR code, the holder scans it with the wallet app and consents, the wallet posts the
presentation to the relay, and the holder's app collects it and sends it to the operators.

The relay is part of the operator package. One operator can run it next to its attester service, or the deployer
can run it as a separate process.

## Why a relay is needed

The wallet app answers an OpenID for Verifiable Presentations (OID4VP) request by posting the presentation to an
address the request names (`direct_post`). A web page or a phone app cannot receive such a post itself, so a
service on the network takes it and holds it until the holder's app asks for it.

## The flow

```mermaid
sequenceDiagram
    participant H as Holder app
    participant R as Relay
    participant W as Wallet app
    participant O as Operators
    H->>R: POST /v1/sessions {holderCommitment, encryptionKey, timestamp}
    R-->>H: {sessionId, link, requestUri, expiresAt}
    H->>W: QR code or deep link
    W->>R: GET /v1/requests/<state>
    R-->>W: signed request object
    W->>R: POST /v1/responses (state, vp_token, presentation_submission)
    R-->>W: {"code":0,"message":"success"}
    H->>R: GET /v1/sessions/<sessionId> (polling)
    R-->>H: {status: "received", presentation}
    H->>O: presentation, holderCommitment, encryptionKey, timestamp
    O-->>H: {index, ephemeralKey, ciphertext} sealed to encryptionKey
```

1. The holder app opens a session with its holder commitment, the public key of an X25519 key pair it made for
   this request, and the request time. The secret key stays in the app's memory.
2. The relay computes the presentation nonce from the holder commitment, the encryption key, the deployment
   identifier and the request time, the same value the operators compute later, and signs a request object that
   carries it.
3. The wallet opens the link, fetches the request object, shows the holder who asks and for what, and on consent
   posts a presentation whose `nonce` is that value and whose `aud` is the relay's `client_id`.
4. The holder app polls the relay. The relay returns the presentation once and deletes the session.
5. The holder app sends the presentation, the holder commitment, the encryption key and the same request time to
   the operators, which verify it in full and encrypt their answers to the encryption key. Only the holder app can
   open them.

A presentation is signed by the holder's wallet key and carries the nonce, so it only works for the holder
commitment and encryption key it was made for. A copy held by a relay that follows the protocol, taken from the
network or held by anyone else does disclose the phone number, but it no longer yields partials, a seed or
signatures: the operators refuse it with any other key, and their answers to the right key can only be opened with
the holder's secret key. This is why the relay hands a presentation over once and deletes it.

The relay computes the nonce and signs the request object itself, as the verifier the wallet trusts. A relay that
does not follow the protocol can put its own holder commitment and encryption key in the nonce; the wallet then signs
a presentation bound to them, and the relay can obtain partials, the seed and signatures from the operators for the
presentations it handles. The holder's client checks, before it sends a collected presentation to any operator, that
its nonce is the one of its own commitment and key, and refuses it with `PRESENTATION_NOT_BOUND` otherwise, so the
holder notices such a relay. The relay must still be trusted like an operator.

## What the wallet is asked for

The request asks for one credential of the deployment's credential type and for the phone number claim only:

- `response_type` is `vp_token` and `response_mode` is `direct_post`.
- `client_id` is the relay's identifier, and also the `iss` and `aud` of the request object.
- `response_uri` is the relay's response address.
- `nonce` is the presentation nonce of the holder commitment, encryption key, deployment and request time.
- `state` is a random value that identifies the session to the wallet.
- `presentation_definition` has one input descriptor that requires the credential type in `$.type`, the
  phone number claim in `$.credentialSubject`, and `limit_disclosure` set to `required`.
- `client_metadata` declares ES256 for `jwt_vc` and `jwt_vp`.
- `exp` is the end of the session lifetime.

The request object is a JWT signed with ES256 by the relay's key, of type `oauth-authz-req+jwt`, and its `kid` is
the `client_id` followed by `#` and the `client_id` without its `did:key:` prefix. The link the wallet opens is
`modadigitalwallet://authorize?client_id=<client_id>&request_uri=<request address>`, with both values
percent-encoded.

This is the request form of the example verifiers of twdiw-verify, which follow an exchange with the official
wallet app. Other versions of the wallet may need adjustments.

The relay differs on purpose from the reference receiver described in `examples/SPEC.md` of twdiw-verify: an
invalid presentation does not use up the state, so the wallet can still answer the session; refusals use the
operator's `{requestId, error, reason}` body; when it holds as many sessions as it can, the relay refuses new
sessions rather than evicting the oldest; it signs the request object each time the wallet fetches it rather than
storing it; and it does not answer 411 when `Content-Length` is missing.

## HTTP interface

| Route | Caller | Answer |
|-------|--------|--------|
| `POST /v1/sessions` | Holder app | JSON body `{holderCommitment, encryptionKey, timestamp}`: the commitment and the holder's X25519 public key, each as 64 hexadecimal digits, and the time in seconds. Answers `{sessionId, link, requestUri, expiresAt}`, where `expiresAt` is the end of the idle time. |
| `GET /v1/sessions/<sessionId>` | Holder app | `{status: "pending", expiresAt}` until the wallet answered, then `{status: "received", presentation}` once. `expiresAt` is the end of the idle time until the wallet fetched the request object, then the end of the session lifetime. |
| `GET /v1/requests/<state>` | Wallet | The request object, as `application/oauth-authz-req+jwt`. |
| `POST /v1/responses` | Wallet | Form with `state`, `vp_token` and `presentation_submission`. Answers `{"code":0,"message":"success"}`. |

Refusals have the JSON body `{requestId, error, reason}` of the operator service. The error codes that belong to
the relay are:

| Code | Status | Meaning |
|------|--------|---------|
| `STALE_TIMESTAMP` | 422 | The request time is further from the relay's clock than the clock skew. |
| `SESSION_NOT_FOUND` | 404 | The session or state is unknown, expired, or its presentation was already collected. |
| `SESSION_ANSWERED` | 409 | The wallet already answered this state. |
| `INVALID_PRESENTATION` | 422 | The posted presentation does not verify for the session's nonce and the relay's `client_id`, or carries a credential from an issuer the deployment does not accept (reason `issuer`). The session stays open. |
| `CLIENT_SESSION_LIMIT` | 429 | The client address already holds as many open sessions as `maxSessionsPerClient` allows. |
| `SESSION_LIMIT` | 503 | The relay holds as many sessions as it can, 16384. |

The session identifier works as a password for the presentation: whoever holds it can collect the presentation.
It is only given to the holder app, never put in the link, and differs from the `state` the wallet sees.

## Sessions and privacy

- Sessions are kept in memory only, never written to disk, and gone when the relay stops.
- A session the wallet has not opened yet lives for the idle time from the moment it is opened, one minute by
  default. Once the wallet fetched its request object, it lives for its lifetime from the moment it was opened,
  five minutes by default. After that it is forgotten, whether the wallet answered or not.
- A session holds its identifiers, nonce, client address and expiry only. The request object is signed again each
  time the wallet fetches it.
- A presentation is returned once and deleted with its session at that moment.
- The relay checks that a posted presentation is signed by the holder, made for the session's nonce and
  audience, and carries credentials from accepted issuers only. Only such a presentation can fill a session. It
  reads no claim from the credential. The operators do the full verification.
- The log holds, for each request, a random request identifier, the route pattern such as `/v1/sessions/:id`, the
  HTTP status and the result code. It never holds a session identifier, a state, a nonce, a holder commitment, an
  encryption key, a presentation or a phone number.

## What a deployer configures

### The relay's identity

The relay has one P-256 key. Its `client_id` is the `did:key` of that key, in the form the wallet uses: the
compact JSON Web Key text of the public key, prefixed with the multicodec bytes `0xD1 0xD6 0x03`, encoded in
base58 and prefixed with `did:key:z`. The `client_id` is derived from the key, so keeping the key keeps the
identity.

```sh
npm run operator -- relay-key --out /absolute/path/relay-key.json
```

writes a new key readable by its owner only and prints its `client_id`.

### The deployment audience

The wallet makes the `client_id` of the request the audience of the presentation, and the operators accept only
the deployment audience. The deployment audience must therefore be the relay's `client_id`: give it to keygen as
`--audience`. The relay refuses to start when the two differ.

All holders of a deployment use the same relay identity. Running the relay on more than one machine for
availability means sharing the same key and routing each session to the machine that opened it.

### The public address

`publicUrl` is the HTTPS origin the wallet reaches the relay at, such as `https://relay.example`. The relay
builds the request address (`<publicUrl>/v1/requests/<state>`) and the response address, the `response_uri`
(`<publicUrl>/v1/responses`), from it. The relay itself speaks plain HTTP and listens on the local machine by
default, so it is put behind a reverse proxy that terminates TLS for that origin. When the holder app is a web
page served from another origin, the proxy also adds the cross-origin headers the browser needs for the two
`/v1/sessions` routes.

### Session limits

Anyone can open sessions, so the relay limits them in three ways:

- One client address holds at most `maxSessionsPerClient` open sessions, eight by default. Further sessions from
  that address are refused with `CLIENT_SESSION_LIMIT` until one of its sessions is collected or expires. Other
  addresses are not affected. An IPv4 address counts on its own, and an IPv4 address written as an IPv6 address,
  such as `::ffff:192.0.2.1`, counts as the IPv4 address. Any other IPv6 address counts by its /64 prefix, the
  first four groups, since one subscriber usually holds a whole /64: `2001:db8:1:2::1` and `2001:db8:1:2::2` share
  one count, `2001:db8:1:3::1` has its own.
- A session whose request object the wallet never fetched expires after `sessionIdleSeconds`, one minute by
  default. This frees the places of sessions honest holders abandon, such as a QR code nobody scanned. It does not
  stop someone who opens sessions on purpose: the opener receives the `requestUri` and can fetch the request object
  itself, which gives the session its full lifetime.
- The relay holds at most 16384 sessions in all, and refuses new ones with `SESSION_LIMIT` until some end.

The client address is the address of the connection. Behind a reverse proxy every connection comes from the proxy,
so all holders would share one count. Set `trustProxy` to `true` to take the client address from the last entry of
the `X-Forwarded-For` header instead, the address the proxy saw. Enable it only when the relay is reachable through
a proxy that sets that header and nothing else can reach the relay: otherwise any client can name its own address
and escape the limit. Earlier entries of the header are written by the client and never read. A port or brackets
the proxy writes around the address, as in `192.0.2.1:51234` or `[2001:db8::1]:443`, are dropped, so a client
counts the same from every source port.

Rate limiting `POST /v1/sessions`, `GET /v1/requests/<state>` and `POST /v1/responses` per client address at the
reverse proxy is therefore still recommended, so that one client, or many addresses acting together, cannot keep the
relay full or flood it with posts. Many holders behind one shared address, such as a carrier network, share one
count, so a deployment that expects that raises `maxSessionsPerClient`.

One case cannot be closed by the relay. Someone who sees the QR code of a session and holds their own valid card
can answer the session before the holder does. The holder's app may then collect that presentation. The operators
attest the answerer's phone number for this holder's commitment, the holder's client learns that number, and the
resulting attestation and nullifiers belong to the answerer's number, not the holder's. It cannot create an extra
claim, because one number still yields one nullifier per app context. To avoid it, holders should scan only codes they
opened themselves, and check the wallet, which shows who asks.

### The configuration file

```json relay-config
{
  "publicUrl": "https://relay.example",
  "clientName": "Example ticketing",
  "termsUri": "https://relay.example/terms",
  "sessionLifetimeSeconds": 300,
  "sessionIdleSeconds": 60,
  "maxSessionsPerClient": 8,
  "trustProxy": false,
  "clockSkewSeconds": 300,
  "host": "127.0.0.1",
  "port": 8090,
  "signingKey": { "kty": "EC", "crv": "P-256", "x": "<base64url>", "y": "<base64url>", "d": "<base64url>" },
  "deployment": "<the public deployment file written by keygen>"
}
```

| Member | Default | Meaning |
|--------|---------|---------|
| `publicUrl` | Required | The HTTPS origin the wallet reaches the relay at. Plain HTTP is accepted on the local machine only, for tests. |
| `clientName` | `twdiw-midnight` | The verifier name the wallet shows to the holder. |
| `termsUri` | Empty | The address of the terms the wallet may link to. |
| `sessionLifetimeSeconds` | 300 | How long a session lives, from 1 to 3600 seconds. |
| `sessionIdleSeconds` | 60 | How long a session lives while the wallet has not fetched its request object, from 1 second to the session lifetime. Defaults to the session lifetime when that is shorter than 60. |
| `maxSessionsPerClient` | 8 | How many open sessions one client address may hold, from 1 to 1024. |
| `trustProxy` | `false` | Whether the client address is the last entry of `X-Forwarded-For`. Only behind a reverse proxy that sets that header. |
| `clockSkewSeconds` | 300 | How far the request time and the presentation times may be from the relay's clock. |
| `host`, `port` | `127.0.0.1`, 8090 | The address the relay listens on. |
| `signingKey` | Required | The relay key as a JSON Web Key. |
| `deployment` | Required | The public deployment. Its audience must be the relay's `client_id`. |

The environment variables `TWDIW_RELAY_SIGNING_KEY`, `TWDIW_RELAY_HOST` and `TWDIW_RELAY_PORT` take precedence
over the file, so the key can be kept out of it. The relay starts with:

```sh
npm run operator -- relay --config /absolute/path/relay.json
```

or with the file named by `TWDIW_RELAY_CONFIG`.

Like an operator, the relay exits with code 1 after answering a request that ended with a WebAssembly trap, since
the runtime is unusable afterwards. Run it under a supervisor that restarts it, such as systemd with
`Restart=always` or a container restart policy. Its sessions are kept in memory, so the open ones are lost and their
holders start again.

### Registration in the trust list

The wallet shows the holder who asks for the credential. Registering the relay's `client_id` as a verifier in the
trust list of the Ministry of Digital Affairs, and whatever the wallet requires of a registered verifier, is
outside what this software does. A deployer completes that registration before real holders use the relay.

## The holder app

The client package opens a session and waits for the presentation:

```ts
const expectedDeployment = "<the deployment digest the deployer published>";
const holder = createHolder();
const session = await startPresentation("https://relay.example", { holder, signal });

showQrCode(session.link);

const presentation = await session.waitForPresentation();
const attestation = await requestAttestation({
  operators,
  expectedDeployment,
  holder,
  presentation,
  timestamp: session.timestamp
});
```

`expectedDeployment` is the deployment digest as 64 hexadecimal digits, which the deployer publishes and the app
pins, as [integrating.md](integrating.md#pinning-the-deployment) explains.

`startPresentation` takes the holder, and optionally the request time, the HTTP client, an abort signal, the time
between two polls (one second by default) and how long to wait for the wallet (five minutes by default). The
wait ends with an error when the time runs out, when the relay has forgotten the session, when the signal
aborts or when the relay cannot be used. It works in browsers and in Node.js.

The holder carries the encryption key pair the nonce commits to, and its secret key lives only in that object. Use the
same holder object for `startPresentation` and `requestAttestation`: a new holder, or one restored from a kept secret,
has another key, so the client refuses the presentation with `PRESENTATION_NOT_BOUND` before it sends the presentation
to any operator, and the operators would refuse it too.
