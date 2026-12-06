---
name: looker
description: Find an API route for a custom job on a Looker gateway, inspect x402 payment terms on Hedera Testnet, or prepare an existing OpenAPI POST route for publication through Looker.
---

# Looker

Looker wraps existing JSON POST endpoints in an x402 payment flow. The current gateway serves one configured route per instance. Use a gateway URL supplied by the user or configured in the project. ENS discovery and Particle CS approval are planned.

## Find a route for a job

1. Read `GET /routes` on the configured gateway. Compare each route's description and input schema with the user's job. If the gateway URL or required inputs are missing, ask for them. If no route fits, say which capability is missing.
2. Present the matched route, required JSON body, and advertised price. For a transfer summary, get the account, token, and time window from the caller or their context.
3. When testing the quote, send the exact JSON to `POST /call/<route-id>` without a payment signature. HTTP 402 is the payment challenge. Decode the Base64 `PAYMENT-REQUIRED` header and report the amount, asset, network, and recipient before asking the user to authorize a paid call.
4. For an authorized payment, use the project's `adapters/sign-hedera.mjs` and the buyer's local signing configuration. Keep signing keys local. Retry the same URL with the same body and the Base64-encoded payment JSON in `PAYMENT-SIGNATURE`. After a settlement with an uncertain result, reconcile it before creating another payment. For an ordinary retry, reuse the original request and signed payment.

## Prepare a route for publication

1. Use a trusted OpenAPI JSON document and upstream URL. Identify the POST operation, route ID, price in tinybars, and public Hedera Testnet payout account. The importer supports inline, flat scalar JSON request schemas.
2. From the Looker checkout, use `cargo run -- import <openapi> <upstream-url> <operation-path> <route-id>`. Read the checkout's README for the current environment settings. The seller's public recipient is sufficient to configure the gateway.
3. Show the generated configuration for review. When asked to serve it, use the checkout's `serve` command with a dedicated state directory for that gateway process. Verify the advertised route through `GET /routes` before presenting it to callers.
