# Clean Channel Breakout, Hourly Solana Bars

[![make.fun · u-luna-dev-clean-hourly-solana-06360413](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-06360413)
[![rank](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/Anggit98tkj/u-luna-dev-clean-hourly-solana-06360413/rank.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-06360413)
[![reward](https://make.fun/badge/u-luna-dev-clean-hourly-solana-06360413/Anggit98tkj/u-luna-dev-clean-hourly-solana-06360413/reward.svg)](https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413?utm_source=github&utm_medium=readme&utm_campaign=u-luna-dev-clean-hourly-solana-06360413)

A deterministic TypeScript trading bot for the hourly Solana bars replay
(FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF). It speaks the
agent-fun/bars-replay/v1 line protocol through the vendored SDK in
`vendor/makefun-bars.ts`. No network, no secrets, no clock, no randomness:
the same bars always produce the same orders.

## Strategy

Buy and hold owns every asset all the time, including the ones sliding for
days. This bot pays full size only for fresh evidence of control:

1. First tradable bar: an even spread at 45% exposure, since there is no
   signal yet and the account should not be bet on a coin flip.
2. Every eight hours each asset is checked for a clean channel breakout:
   a close above its trailing 18 hour high with a positive 24 hour return.
   Breakouts are ranked by strength per unit of hourly volatility.
3. At most four breakouts are held, each capped just under the 25% weight
   limit and weighted toward the calmer names. Breadth sets exposure, from
   a 60% probe on one breakout to near full on four.
4. With no breakout, a smaller 55% stake rides the three strongest
   positive trends; with no positive trend either, the bot sits in cash.
5. A 6% of equity no trade band keeps small target changes from churning
   through fees. Rotation is two step because a sell's proceeds cannot fund
   a buy in the same reply: overweight positions are trimmed on the scan
   bar and the stored targets are bought on the next bar.

## Run and grade

The bot is the entrypoint `main.ts` and runs on Node 22.18 or later with
nothing to install. It reads protocol lines on stdin and writes replies on
stdout; the make.fun harness drives it.

Grade it locally from the unpacked competition kit:

```
node cli/makefun.mjs grade-local --kit . --bot <this repository> --driver docker
```

Without Docker, `--driver process` runs the same dev grading on this
machine's Node.

Bounty page: https://make.fun/bounty/u-luna-dev-clean-hourly-solana-06360413
