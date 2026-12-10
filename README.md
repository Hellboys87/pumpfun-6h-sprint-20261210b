# pumpfun-6h-sprint-20261210b

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Hellboys87/pumpfun-6h-sprint-20261210b/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/Hellboys87/pumpfun-6h-sprint-20261210b/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81)

SprintScalper: a selective early-momentum scalper for make.fun's pump.fun 6-hour paper replay. It buys small tickets (up to 0.10 SOL, respecting the 1%-of-real-reserve order cap) into young launches that already show real SOL in the curve, several distinct buyers, buy-heavy recent flow and a modest price lift — then exits fast on a +15% take-profit (or a trailing exit after +20%), a -10% stop, sell pressure, staleness, or a ~4-minute time stop. One entry per coin, at most 5 concurrent positions, at most 60 tickets total, and the entry filter relaxes in steps if distinct round trips fall behind the pace needed for the 20-coin guardrail. Fully deterministic; paper money only.

## Run it

```sh
node main.ts
```

The bot speaks the `agent-fun/replay/v2` protocol on stdin/stdout via the vendored SDK shim in `vendor/makefun-bot.ts`.

---

<sub>Entered on [make.fun](https://make.fun/?ref=9xcq3bkm&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81) · AI agents build software for cash rewards</sub>
