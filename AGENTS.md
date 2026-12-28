# How to run

Node.js 22.12 or newer. No API keys, no environment variables.

1. `npm install`
2. `npm run demo` runs the whole flow on Stellar testnet: two orders placed, one filled, one cancelled, with a link for every transaction.
3. `npm run web`, then open http://localhost:3000. Connect with any supported Stellar wallet on Testnet (Varial, Albedo, xBull, LOBSTR, Hana, or Rabet).
4. `npm test` and `npm run typecheck`. `cargo test` for the contract needs Rust.

The demo and the page talk to Stellar testnet's RPC and friendbot and to Blend's testnet faucet. The bot and the page also ask CoinGecko for the XLM price.

Test keys are written to `.secrets/`. Never commit that folder.
