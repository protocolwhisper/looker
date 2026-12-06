---
name: looker
description: Discover Looker API specs through ENS text records, run the three-hop HBAR fixture, use sponsored Hedera RPC, or prepare x402 routes.
---

# Looker

The demo origin is `https://looker.protocol-eth.workers.dev`. Use a gateway supplied by the user for other routes.

## Discover an API through ENS

When the user supplies an ENS name for API discovery, resolve its `com.looker.openapi` text record on Ethereum mainnet. This record contains an HTTPS OpenAPI URL. In the Looker checkout, run `npm ci --prefix adapters` once, then `node adapters/resolve-ens.mjs <name.eth>`. Set `LOOKER_ENS_RPC` to an Ethereum mainnet RPC URL if needed. Review the resolved spec and check that its operation and server match the user's requested job before making a call. If the record is missing, report that and ask for an OpenAPI URL.

To demo a public ENS read independently, run `node adapters/resolve-ens.mjs ens.eth url`. That record is the ENS website URL. Use the public Looker demo origin for the HBAR walkthrough.

## Trace outgoing HBAR transfers

For a read request such as “Show me HBAR transfers three hops out from 0.0.100,” use the public Looker demo origin by default. Read `/hedera-transfer-paths.openapi.json` there and select `getHbarTransferPaths`. Use a different origin only if the user supplies one.

- Interpret “jumps” and “hops” as the maximum depth. Read the account ID and hop count from the request or conversation. Ask for the missing input when needed. Use `0.0.100` and three hops when asked for the demo example.
- Send `POST /api/hedera/transfer-paths` with `Content-Type: application/json` and `{"account":"0.0.100","hops":3}` for the example. This read-only fixture supports that account and depths 1–3. If the route is unavailable, report the missing fixture. For a live lookup or any other account, use a separately configured live data route if available.
- Present the outgoing edges grouped by hop and label the result synthetic. One HBAR is 100,000,000 tinybars. Treat each amount as specific to its transfer. Use this operation for tracing requests. A request to send HBAR is outside this operation.

## Choose a demo route

1. Read `GET /api/rpc/routes` on the demo origin. Check the reported upstream, network, and each route's `available` flag. The default upstream is Hashio on Hedera Testnet (chain ID 296).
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
