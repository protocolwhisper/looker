# Looker

Looker helps API providers check demand for an endpoint and sell API calls with x402 on Hedera Testnet.

## Use case

Give an agent a read-only API call it can discover and run. Looker’s first integration reads the latest block height from Hashio on Hedera Testnet. The sponsored call is free to the caller. [Try it on Cloudflare](https://looker.protocol-eth.workers.dev/dashboard/)

## First integration

1. Read [the RPC catalog](https://looker.protocol-eth.workers.dev/api/rpc/routes) to see which routes are available.
2. Call the sponsored route.

   ```sh
   curl -fsS https://looker.protocol-eth.workers.dev/api/rpc/sponsored \
     -H 'Content-Type: application/json' \
     --data '{"jsonrpc":"2.0","id":1,"method":"eth_blockNumber"}'
   ```

3. Read the hex block height in `result`, or sign in with a passkey to view request metrics. [Get the agent skill](https://looker.protocol-eth.workers.dev/skill.md)

For your own API, start with the [demand checker](https://looker.protocol-eth.workers.dev/demand/) or [draft an x402 route](https://looker.protocol-eth.workers.dev/wrap/). Paid calls require a hosted Rust gateway.

## Run the web demo locally

You’ll need Bun and Node.js 22.12 or newer.

```sh
bun install --frozen-lockfile
bun run wrangler d1 migrations apply looker-prompts --local
bun run dev
```

Open the URL printed by Wrangler. The Rust payment gateway runs separately.

## Guides

- **Try the agent demo.** With the Looker skill installed, ask “Show me HBAR transfers three hops out from 0.0.100.” The skill uses the public Looker Worker and returns a synthetic transfer graph. [Looker agent skill](https://looker.protocol-eth.workers.dev/skill.md) · [OpenAPI spec](https://looker.protocol-eth.workers.dev/hedera-transfer-paths.openapi.json)
- **Discover a provider through ENS.** If the provider publishes a `com.looker.openapi` text record, the skill can resolve its OpenAPI URL. [ENS demo setup](docs/guide.md#discover-an-api-through-ens)
- [RPC demo and API metrics](https://looker.protocol-eth.workers.dev/dashboard/)
- [Demand API request and response](docs/guide.md#check-demand-for-an-api)
- [Deploy the Worker and D1 database](docs/guide.md#publish-the-landing-page-on-cloudflare)
- [Wrap your own API](docs/guide.md#wrap-your-own-api)
- [Hedera Testnet payments and Sepolia approval](docs/guide.md#live-hedera-and-particle-demo)
