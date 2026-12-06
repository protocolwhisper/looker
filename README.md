# Looker

Looker helps API providers check demand for an endpoint and sell API calls with x402 on Hedera Testnet.

- **Check demand.** Submit an HTTPS API URL and optional keywords to see a signal based on the last seven days of Looker discovery prompts. [Try the live form](https://looker.protocol-eth.workers.dev/#valuation)
- **Charge per call.** Import an OpenAPI POST endpoint into the Rust gateway. It issues an HTTP 402 challenge, verifies and settles the signed payment, then forwards the request. [Run the payment demo](docs/guide.md#quickstart-with-the-sqlite-example)

## Run the web demo locally

You’ll need Bun and Node.js 22.12 or newer.

```sh
bun install --frozen-lockfile
bun run wrangler d1 migrations apply looker-prompts --local
bun run dev
```

Open the URL printed by Wrangler. The Rust payment gateway runs separately.

## Guides

- [Demand API request and response](docs/guide.md#check-demand-for-an-api)
- [Deploy the Worker and D1 database](docs/guide.md#publish-the-landing-page-on-cloudflare)
- [Wrap your own API](docs/guide.md#wrap-your-own-api)
- [Hedera Testnet payments and Sepolia approval](docs/guide.md#live-hedera-and-particle-demo)
