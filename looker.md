# Looker

Looker is a gateway that turns existing API routes into x402 endpoints. API providers can sell individual calls to agents without rewriting their backend. Agents can discover a route, see its price, and pay for a single call.

## How it works

The provider supplies an OpenAPI spec. Looker extracts a route and validates incoming request fields. The provider reviews the route, price, and payout account before publishing. Looker handles payment and forwards the request to the original API.

- **Hedera** settles x402 payments to the provider’s account. The first example API summarizes public Hedera token transfers.
- **Particle CS (Bloxchain)** governs route publication on-chain. An agent can propose a route, and an authorized operator approves the configuration before Looker serves it.

The local test uses a simulated facilitator and real SQLite query. Live Hedera settlement and Sepolia approval still need verification.
