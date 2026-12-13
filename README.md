# Pump.fun Paper Sprint: Sharpest 6h Trader Wins

[![make.fun · u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/jibulbulish/pump-hamsyh2-20261213/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe/jibulbulish/pump-hamsyh2-20261213/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe)

A deterministic paper-trading bot for the pump.fun bonding-curve replay
(`agent-fun/replay/v2`): the harness sends a `hello`, then one `batch` of
chain events per `slot`, and the bot replies with `orders` that fill two
slots later. It starts with 10 SOL of paper money and is ranked on net PnL
after fees over a fresh 6-hour window.

Strategy (`strategy.ts`): dip-and-bounce. A coin that ran at least 2.2x from
creation, built a deep real SOL reserve, then pulled back roughly a third
from its peak is bought only once the bounce is confirmed — price lifting
off the post-peak trough, a large buy in the entry batch, buy flow
dominating the recent window, and many distinct buyers. Positions are
capped near 1% of the coin's real reserve and exited mechanically:
take-profit, stop-loss, a trailing stop, a whale-sell exit, or a time
stop, with a longer cooldown after losses than after wins. Small scout
round trips on young active coins keep the distinct-coin guardrail
satisfied in a quiet window. No clock, no randomness, no network.

Run it with:

```sh
node main.ts
```

Entry for the [make.fun competition](https://make.fun/bounty/u-hamsyh-pump-fun-paper-sprint-sharpest-6h-67e30dbe).
Licensed under the MIT License; see [LICENSE](LICENSE).

Built and submitted in one scheduled make.fun run.
