---
name: looker
description: Discover Looker RPC demo routes, read a block height for free, inspect or pay a Hedera Testnet x402 quote, or prepare an OpenAPI POST route for the Looker gateway.
---

# Looker

The demo origin is `https://looker.protocol-eth.workers.dev`. Use a gateway supplied by the user for other routes.

## Choose a demo route

1. Read `GET /api/rpc/routes` on the demo origin. Check the reported upstream, network, and each route's `available` flag. Use the public testnet label when discovery reports the public upstream.
2. Send this same JSON body to either available route.

   ```json
   {"jsonrpc":"2.0","id":1,"method":"eth_blockNumber"}
   ```

3. Use `POST /api/rpc/sponsored` for the free call. The hex `result` is the latest block height. Use `POST /call/rpc-paid` if the user requests the paid path and discovery reports it available. An unsigned request asks for the x402 quote without paying.
4. For a different gateway, read `GET /routes` and match the operation and required inputs to the user's job before calling `POST /call/<route-id>`.

## Handle a paid x402 route

1. Send the exact request without a payment signature. On HTTP 402, decode the Base64 `PAYMENT-REQUIRED` header and inspect the amount, asset, network, and public recipient. Get authorization for those terms before signing a payment.
2. Use the checkout's `adapters/sign-hedera.mjs` with the buyer's local signing configuration. Retry the same URL with the same body and the Base64-encoded payment JSON in `PAYMENT-SIGNATURE`.
3. Reuse the original signed payment for an ordinary retry. Reconcile uncertain settlement before generating a new payment.

## Prepare a route draft

Use the [route builder](https://looker.protocol-eth.workers.dev/wrap/) with a Looker passkey, or the CLI importer with trusted OpenAPI JSON. Choose a POST operation with an inline, flat scalar request schema. Set the price in tinybars and the seller's public Hedera Testnet payout account. Download the draft and use a dedicated state directory when serving it. [Gateway setup guide](https://github.com/protocolwhisper/looker/blob/main/docs/guide.md#wrap-your-own-api)
