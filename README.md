# Senja Equities — cash-ballasted intraday trend

[![make.fun](https://make.fun/badge/predicted-stocks-week-01.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![rank](https://make.fun/badge/predicted-stocks-week-01/goperek48/senja-equities-week/rank.svg)](https://make.fun/bounty/predicted-stocks-week-01)
[![reward](https://make.fun/badge/predicted-stocks-week-01/goperek48/senja-equities-week/reward.svg)](https://make.fun/bounty/predicted-stocks-week-01)

Entry for [predicted-stocks-week-01](https://make.fun/bounty/predicted-stocks-week-01) on
[make.fun](https://make.fun): a live US equities paper-trading bot on predicted.gg,
scored by annualized MPPM(gamma = 10) over the NYSE sessions of 28–30 December 2026.

## Strategy

MPPM at gamma = 10 punishes variance far more than it rewards raw return, so the
book is built to be boring on purpose:

- **Long-only, cash-ballasted.** Gross exposure caps at 55% of equity, 16% per
  name, across SPY, QQQ, AAPL, MSFT, NVDA and AMZN. A negative signal means
  cash, never a short.
- **Trend versus the session open.** Each name is scored on where it trades
  relative to its own open (60%) and fast-vs-slow EMA slope on 5-minute bars
  (40%), squashed through tanh so one wild print cannot demand a full position.
  Weight scales with conviction instead of flipping all-or-nothing.
- **Index participation floor.** SPY/QQQ keep a small floor weight on flat days
  so the race prints fills; a hard down day removes even the floors.
- **Flat before every close.** Positions are closed starting 12 minutes before
  16:00 ET, so no overnight gap can erase a day of steady fills, and no fresh
  buys are opened after 15:30 ET.
- **Drift band.** Rebalances only fire past a 0.4%-of-equity band, keeping
  turnover (and fees) low while still clearing the 10-fill gate through the
  daily enter/flatten cycle.

## Layout

- `strategy.mjs` — pure signal, sizing, order-planning and NYSE session clock.
- `bot.mjs` — live runner: polls account/positions, reads 5-minute bars from an
  external price feed (predicted.gg serves no quotes), places market orders
  tagged `mf1.<commit8>.<n>` with a restart-safe counter.
- `bind.mjs` — bind-by-receipt: parks the far-below-touch resting order carrying
  the deterministic `mf1:<base32>` nonce and writes `PREDICTED.json`.
- `main.py` — sandbox entrypoint; copies `PREDICTED.json` to `/output`.
- `test.mjs` — offline checks for the strategy math and session clock.

## Run

```sh
node test.mjs
CT_API_KEY=... RACE_COMMIT8=<commit8> node bot.mjs   # live paper race
BOT_DRY=1 RACE_COMMIT8=0123abcd ONCE=1 node bot.mjs  # plan only, no orders
```

Keys come from the environment only and are never committed.
