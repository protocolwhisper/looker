# Looker

Looker wraps an existing JSON API behind Hedera Testnet x402. The Rust CLI creates a route configuration from OpenAPI. The gateway publishes the route, calls the facilitator, and forwards a paid request to the upstream.

## Set up the seller

Copy `.env.example` to `.env` if needed. Set `LOOKER_RECIPIENT` to the seller’s public Hedera Testnet account ID. The gateway does not need the seller’s private key. The example charges 100,000 tinybars (0.001 HBAR) through Blocky402 Testnet.

Run an upstream that accepts `POST /lookup` and returns JSON, then import and start its wrapped route.

```sh
cargo run -- import examples/openapi.json http://127.0.0.1:8081 /lookup lookup > route.json
cargo run -- serve route.json http://127.0.0.1:8080 127.0.0.1:8080 state
```

The Rust CLI reads `.env` from the working directory. Exported variables take precedence. Import the route again after changing the recipient, asset, or price, since those fields are saved in `route.json`.

```sh
curl -i http://127.0.0.1:8080/routes
curl -i http://127.0.0.1:8080/call/lookup \
  -H 'Content-Type: application/json' -d '{"account":"0.0.789"}'
```

The second call returns HTTP 402 with the price, asset, network, and recipient. At this point no payment has been made.

## Optional test buyer

Use a separate funded Hedera Testnet account to simulate a customer. Copy `.env.buyer.example` to `.env.buyer` and fill in the test buyer’s account ID and ECDSA private key. The key authorizes this account to spend its own HBAR. The signing command reads it locally and emits a signed payment. The gateway receives only that signed payment. Both local environment files are ignored by Git.

With Node and `@x402/hedera` installed for the adapter, save the decoded `PAYMENT-REQUIRED` header as `challenge.json` and sign it.

```sh
node --env-file=.env --env-file=.env.buyer adapters/sign-hedera.mjs < challenge.json > payment.json
curl -i http://127.0.0.1:8080/call/lookup \
  -H 'Content-Type: application/json' \
  -H "PAYMENT-SIGNATURE: $(base64 < payment.json | tr -d '\n')" \
  -d '{"account":"0.0.789"}'
```

The signer uses the seller settings as its default recipient, asset, and maximum. To test a different seller or price, set `LOOKER_EXPECTED_RECIPIENT`, `LOOKER_EXPECTED_ASSET`, or `LOOKER_MAX_AMOUNT` in `.env.buyer`. Decode the response’s `PAYMENT-RESPONSE` header to get the transaction ID for HashScan. For a retry, reuse the same request and signed payment.

Use one gateway process per state directory. A confirmed settlement can replay its saved response using the original signed payment. If settlement is uncertain, reconcile against the facilitator and Hedera before taking further payment. Wrap read-only upstream operations in this milestone because delivery after an interrupted upstream response can run again.

## SQLite-backed Hedera example

`POST /hedera/transfer-summary` answers “Where did this account send this token during this time window?” in one API call. The [SQL query](examples/hedera/transfer-summary.sql) groups multiple transfer entries from the same transaction, ranks recipient totals, and uses a window function to select the three largest source transactions for each recipient. The response includes the overall total and up to 25 ranked recipients. Amounts are strings in atomic units.

Use SQLite 3.38 or newer. Seed a new demo database and run the upstream in one terminal.

```sh
mkdir -p state
cat examples/hedera/schema.sql examples/hedera/fixture.sql | sqlite3 -bail state/hedera-demo.sqlite
cargo run -- hedera-example 127.0.0.1:8081 state/hedera-demo.sqlite
```

Import the upstream’s [OpenAPI document](examples/hedera/openapi.json) and launch the gateway in another terminal. Use a separate state directory for this route.

```sh
cargo run -- import examples/hedera/openapi.json http://127.0.0.1:8081 \
  /hedera/transfer-summary transfer-summary > state/transfer-summary.json
cargo run -- serve state/transfer-summary.json http://127.0.0.1:8080 127.0.0.1:8080 state/transfer-payments
curl -i http://127.0.0.1:8080/call/transfer-summary \
  -H 'Content-Type: application/json' \
  -d '{"account":"0.0.100","token":"0.0.300","start_second":1700000000,"end_second":1700000005}'
```

Follow the optional test-buyer steps above with this route and preserve the exact request on the paid retry. With the provided fixture, the result is 1,600 atomic units across two recipients. The SQLite database represents a local index populated by the fixture or an upstream data loader. The service queries only the rows loaded into it.

Run `cargo test paid_imported_hedera_route_runs_sqlite_and_replays_without_resettlement` for the end-to-end fixture. It imports the served OpenAPI document, exchanges HTTP messages in memory, uses a simulated facilitator, and runs the real query against SQLite. It also checks that a replay after restarting the gateway returns the saved result and that reusing the payment with different inputs is rejected.

## Scope of this milestone

A server instance hosts one route. The importer accepts local or HTTPS OpenAPI JSON and inline flat scalar request schemas for POST endpoints. Use trusted specs, upstreams, and facilitator configuration. Authenticated upstreams and sponsored calls remain outside the current gateway path.

## Live Hedera and Particle demo

From a network-enabled terminal, run `bash scripts/hedera-demo.sh` to resolve the funded accounts, start both services, and verify one Hedera Testnet payment. It defaults to the funded `state/hedera-faucet-buyer.pem` key and reuses the saved payment on repeat runs. After configuring the Sepolia registry below, use `bash scripts/hedera-demo.sh governed` to run the same demo with the on-chain approval check enabled.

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
