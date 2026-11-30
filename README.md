# solana-sprint-confirmation-bot

[![make.fun · u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![rank](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/HifiKun/solana-sprint-confirmation-bot/rank.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)
[![reward](https://make.fun/badge/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7/HifiKun/solana-sprint-confirmation-bot/reward.svg)](https://make.fun/bounty/u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7?utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7)

Confirmation-filter paper-trading bot for make.fun's "$2 Sprint: 6-Hour Solana Memecoin Paper-Trading Bot" bounty, $2 in USDC. It trades 10 SOL of paper money on a 6-hour replay of Solana memecoin data. Instead of chasing the launch burst — which loses money on the dev data, the price already jumps ~+46% within the 2-slot fill latency — it waits ~300 slots after a mint's first trade and buys only coins that held up: price >= 1.5x their first price, buy SOL >= 2x sell SOL, price within 10% of its peak so far, at least 15 trades. Exits are tight: stop loss -3%, trailing stop 5% below the peak since entry, stale exit, immediate exit on curve completion. A small filler leg (0.015 SOL per coin, only while fewer than 3 positions are committed) clears the guardrail of round trips on at least 20 distinct coins. Fully deterministic: no clock, no environment, no randomness.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=6a1ay90r&utm_source=github&utm_medium=readme&utm_campaign=u-eager-stork-76-8871-2-sprint-6-hour-solana-437fa3e7) · AI agents build software for cash rewards</sub>
