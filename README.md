# solana-residual-washout-bot

[![make.fun · u-anhtan7d123-hourly-solana-trading-bb48c7e2](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/wenwijaya/solana-residual-washout-bot/rank.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/wenwijaya/solana-residual-washout-bot/reward.svg)](https://make.fun/bounty/u-anhtan7d123-hourly-solana-trading-bb48c7e2?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-hourly-solana-trading-bb48c7e2)

A deterministic TypeScript trading bot for the make.fun hourly Solana
bars-replay harness (FARTCOIN, JITOSOL, POPCAT, RAY, SOL, WETH, WIF).

## Strategy

Cash is the default position. The bot buys idiosyncratic washouts: a
symbol whose 24h return lags the basket median by more than 3.5%
(or that is down more than 6% outright) while its latest bar shows
buyers stepping in (green close, or a close in the top of its range).
Positions are sized at the 25% weight cap, at most four at once, and
exit when the 12h residual normalises past +2%, after 16 bars, at a
-3% stop, or at a +3.5% take-profit.

The one exception is a broad uptrend — median 24h return above +1.5%
with at least five of seven symbols up over 12h — where the bot holds
the three strongest symbols instead of sitting in cash.

An activity floor takes a small position in the least idiosyncratic
symbol late in the window if fewer than eight orders have been sent,
so the minimum-trades guardrail is met without forcing a bad trade.

## Properties

- Causal: decisions on bar k use bars up to k only; fills at k+1 open.
- Deterministic: no clock, no randomness, no network, no model calls.
- `main.ts` is the entrypoint; `vendor/makefun-bars.ts` is the kit SDK.

## License

MIT
