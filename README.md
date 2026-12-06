# Looker

Looker adds Hedera Testnet x402 payments to an existing JSON API. Import a POST endpoint from OpenAPI and serve it through the Rust gateway. A buyer discovers the route, receives an HTTP 402 payment challenge, and retries with a signed payment. The gateway uses a facilitator to verify and settle the payment, and forwards the request to the upstream API.

## Quickstart with the SQLite example

You’ll need Rust with Cargo, SQLite 3.38+, curl, and a public Hedera Testnet account ID for the seller. The example charges 100,000 tinybars (0.001 HBAR) through Blocky402 Testnet.

Copy `.env.example` to `.env` if you haven’t already, then set `LOOKER_RECIPIENT` to the seller’s public account ID. The gateway only needs that public ID. Run the following in a terminal to initialize the demo database and start the upstream.

```sh
mkdir -p state
if [ ! -e state/hedera-demo.sqlite ]; then
  cat examples/hedera/schema.sql examples/hedera/fixture.sql | sqlite3 -bail state/hedera-demo.sqlite
fi
cargo run -- hedera-example 127.0.0.1:8081 state/hedera-demo.sqlite
```

In a second terminal, import the route and start the gateway.

```sh
cargo run -- import examples/hedera/openapi.json http://127.0.0.1:8081 \
  /hedera/transfer-summary transfer-summary > state/transfer-summary.json
cargo run -- serve state/transfer-summary.json http://127.0.0.1:8080 \
  127.0.0.1:8080 state/transfer-payments
```

In a third terminal, list the route and save a payment challenge. The expected status for the POST is `402 Payment Required`. Requesting a challenge is free.

```sh
curl -sS http://127.0.0.1:8080/routes
cat > state/request.json <<'JSON'
{"account":"0.0.100","token":"0.0.300","start_second":1700000000,"end_second":1700000005}
JSON
curl -sS -D - -o state/challenge.json http://127.0.0.1:8080/call/transfer-summary \
  -H 'Content-Type: application/json' --data-binary @state/request.json
cat state/challenge.json
```

## Pay with a test buyer

Use a separate funded Hedera Testnet account to simulate a customer. Copy `.env.buyer.example` to `.env.buyer` and fill in the test buyer’s account ID and ECDSA private key. The key authorizes this account to spend its own HBAR. The signing command reads it locally and emits a signed payment. The gateway receives only that signed payment. Both local environment files are ignored by Git.

Install the adapters with Node.js 22+ and npm. The gateway returns the challenge as JSON in the response body and as a Base64-encoded value in the `PAYMENT-REQUIRED` header. The quickstart saves the JSON body as `state/challenge.json`. Sign it, then retry with the exact same request body.

```sh
npm ci --prefix adapters
node --env-file=.env --env-file=.env.buyer adapters/sign-hedera.mjs \
  < state/challenge.json > state/payment.json
curl -i http://127.0.0.1:8080/call/transfer-summary \
  -H 'Content-Type: application/json' \
  -H "PAYMENT-SIGNATURE: $(base64 < state/payment.json | tr -d '\n')" \
  --data-binary @state/request.json
```

The signer uses the seller settings as its default recipient, asset, and maximum. To test a different seller or price, set `LOOKER_EXPECTED_RECIPIENT`, `LOOKER_EXPECTED_ASSET`, or `LOOKER_MAX_AMOUNT` in `.env.buyer`. Decode the response’s `PAYMENT-RESPONSE` header to get the transaction ID for HashScan. For a retry, reuse the same request and signed payment.

Use one gateway process per state directory. A confirmed settlement can replay its saved response using the original signed payment. If settlement is uncertain, reconcile against the facilitator and Hedera before taking further payment.

## Wrap your own API

Start a JSON upstream that accepts `POST /lookup`, then import and serve the route. Replace the example spec, upstream origin, and path with your API details as needed.

```sh
mkdir -p state
cargo run -- import examples/openapi.json http://127.0.0.1:8081 /lookup lookup > state/lookup.json
cargo run -- serve state/lookup.json http://127.0.0.1:8080 127.0.0.1:8080 state/lookup-payments
```

The importer accepts local or HTTPS OpenAPI JSON with an inline, flat scalar request schema. Each gateway process serves one route and uses its own state directory. Use trusted specs, upstreams, and facilitator settings. The current gateway supports read-only upstream operations and unauthenticated upstreams. An interrupted upstream response can cause the operation to run again.

The CLI loads `.env` from the working directory. Exported variables take precedence. Reimport the route after changing the recipient, asset, or price, which are saved in the route JSON.

## Run the Cloudflare Worker locally

From the repository root, use Bun to install Wrangler, apply the migrations to the local D1 database, and start the Worker. Open the local URL printed by Wrangler.

```sh
bun install --frozen-lockfile
bun run wrangler d1 migrations apply looker-prompts --local
bun run dev
```

## Publish the landing page on Cloudflare

Sign in to the Cloudflare account that owns the `looker-prompts` database configured in `wrangler.jsonc`. For a separate account, run `bun run wrangler d1 create looker-prompts` and replace the `database_id` under the `PROMPTS` binding with the new ID. Apply the migrations before deploying the Worker.

```sh
bun run wrangler login
bun run wrangler d1 migrations apply looker-prompts --remote
bun run deploy
```

Wrangler prints the public URL after deployment. The Worker serves the landing page and stores the custom prompt, the discovery result (`transfer-summary` or `no-match`), and the submission time in D1. The built-in example runs in the browser. At 03:00 UTC every day, the Worker deletes rows that are at least seven days old from the active database. D1 Time Travel can still recover older database states within its backup window. The Rust payment gateway runs as a separate service.

To count the recorded matches and misses, run:

```sh
bun run wrangler d1 execute looker-prompts --remote --command \
  "SELECT result, COUNT(*) AS submissions FROM custom_prompts WHERE result IS NOT NULL GROUP BY result"
```

To clear all saved prompts immediately, run `bun run wrangler d1 execute looker-prompts --remote --command 'DELETE FROM custom_prompts'`.

## Check demand for an API

Use the demand form on the landing page or send an HTTPS API URL and optional discovery keywords to the Worker.

```sh
curl -sS http://localhost:8787/api/valuation \
  -H 'Content-Type: application/json' \
  --data '{"url":"https://api.example.com/weather","keywords":["weather","forecast"]}'
```

If you omit keywords, Looker derives them from the URL. The response includes the keywords and an aggregate demand signal from the past seven days of Looker discovery prompts. The signal is `limited` below five matching prompts, `some` from five through 24, and `high` at 25 or more. If the URL yields no keywords, it returns `unavailable`. The Worker does not fetch the submitted URL or store the valuation request.

## Run the tests

```sh
cargo test --locked
```

The end-to-end fixture uses a simulated facilitator and the real [SQLite query](examples/hedera/transfer-summary.sql). It checks that paid requests return the expected fixture data, a replay after restart returns the saved response, and reusing a payment with different inputs is rejected. The demo fixture returns 1,600 atomic units across two recipients. The API ranks up to 25 recipients and includes their three largest source transactions. Amounts are strings in atomic units.

## Live Hedera and Particle demo

From a network-enabled terminal, run `bash scripts/hedera-demo.sh` to resolve the funded accounts, start both services, and verify one Hedera Testnet payment. It expects a funded buyer PEM at `state/hedera-faucet-buyer.pem` by default and reuses the saved payment on repeat runs. After configuring the Sepolia registry below, use `bash scripts/hedera-demo.sh governed` to run the same demo with the on-chain approval check enabled.

Use a network-enabled machine with Node 22+, npm, Rust, OpenSSL, and SQLite. Install the command adapters with `npm install --prefix adapters`. Keep test keys under the ignored `state/` directory. For a fresh checkout, generate them locally without overwriting existing keys.

```sh
mkdir -p state
(
  umask 077
  for role in hedera-buyer hedera-seller particle-owner particle-broadcaster particle-recovery; do
    key="state/${role}.pem"
    if [ ! -e "$key" ]; then
      openssl ecparam -name secp256k1 -genkey -noout -out "$key" || exit 1
    fi
  done
)
node adapters/test-identity.mjs state/*.pem
```

Fund the two Hedera public addresses through the [Hedera Testnet faucet](https://portal.hedera.com/faucet). Fund the Particle owner and broadcaster on Ethereum Sepolia. Fund the recovery wallet with a small amount of Sepolia ETH for the rejected governed transaction. Only the public addresses go into a faucet.

If Blocky402 reports `could not resolve payer key`, the funded buyer may be a hollow account. Run `node adapters/activate-hedera-buyer.mjs` to make the buyer pay the fee for a native Testnet transaction and wait for its public key to appear in the Mirror Node. This creates a small Testnet topic only when the key is absent. After activation, use a fresh payment state file for a previously rejected quote, for example `LOOKER_DEMO_PAYMENT_FILE=state/live-demo/payment-activated.json bash scripts/hedera-demo.sh`.

To use a different funded buyer PEM, set `LOOKER_PAYER_KEY_FILE` for both the `accounts` and `pay` commands. Set `LOOKER_RECIPIENT` to an existing seller account ID to use it instead of the generated seller key.

1. Run `node adapters/hedera-live.mjs accounts` to resolve the generated Hedera addresses to numeric account IDs. Put the seller ID in `LOOKER_RECIPIENT` in `.env` and import the transfer-summary route as shown above.
2. Set `LOOKER_SEPOLIA_RPC` and run `node --env-file=.env adapters/particle.mjs deploy`. Save the printed governed Account address and set `LOOKER_APPROVAL_REGISTRY` to the printed registry address. The command uses the official Sepolia address catalog from the contracts package.
3. Run `node --env-file=.env adapters/particle.mjs configure <account> <registry>` to allowlist the registry’s approval function and grant the two actors their respective steps.
4. Compute the route digest with `cargo run -- route-digest state/transfer-summary.json`. Run `node --env-file=.env adapters/particle.mjs approve <account> <registry> <digest>`. Confirm the transaction and the matching storage value.
5. Start the upstream, then run `cargo run -- serve-governed state/transfer-summary.json http://127.0.0.1:8080 127.0.0.1:8080 state/transfer-payments`. Use `node adapters/hedera-live.mjs pay http://127.0.0.1:8080` to sign a fresh test payment and check the successful transfer on Hedera’s Mirror Node. The command prints a HashScan link and saves the signed payment with owner-only permissions in `state/hedera-live-payment.json` before sending it. Run the same command after an uncertain result to replay that payment. Pass a new payment-state filename only when intentionally making another payment.
6. Make a draft route with a different recipient and compute its digest. Run `node --env-file=.env adapters/particle.mjs reject-governed <account> <registry> <changed-digest>`. This first simulates valid calldata as the broadcaster, then submits the same calldata from the recovery wallet, which lacks the execution role. Require a reverted Particle transaction and the original on-chain digest. The separate `reject <registry> <changed-digest>` command checks that direct registry writes also revert. Confirm `GET /routes` still reports the original recipient.

`serve-governed` checks the current Sepolia digest for each discovery or payment request and fails closed if the RPC check fails. The plain `serve` command is for development. The example uses fixture transfer data even when the x402 payment is real.
