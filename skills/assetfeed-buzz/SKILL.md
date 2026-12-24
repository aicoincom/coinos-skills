---
name: assetfeed-buzz
description: "What people say about a coin: daily mention counts for the last week and a mood index (0 very bearish to 100 very bullish) from posts and news, via AssetFeed. Use when the user asks how much a coin is being talked about, what the mood or sentiment around it is, whether buzz is rising, or wants recent daily mentions and mood to check against candles. Triggers: 'BTC sentiment', 'mentions of SOL', 'is anyone talking about PEPE', 'mood around ETH', '舆情', '市场情绪', '讨论热度', '提及量'. No prices here: use aicoin-market for prices, K-lines, funding and news. Needs ASSETFEED_API_KEY."
metadata: { "openclaw": { "primaryEnv": "ASSETFEED_API_KEY", "requires": { "bins": ["node"], "env": ["ASSETFEED_API_KEY"] }, "homepage": "https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=coinos-skills", "source": "https://github.com/aicoincom/coinos-skills", "license": "MIT" } }
required_environment_variables:
  - name: ASSETFEED_API_KEY
    prompt: "AssetFeed API key"
    help: "https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=coinos-skills"
---

# AssetFeed Buzz

Mention counts and mood for a coin, from the [AssetFeed market data API](https://assetfeed.com/market-data/api?utm_source=github&utm_medium=pr&utm_campaign=integrations&utm_content=coinos-skills).

> Run the script from this SKILL.md's directory. Node 18+, no dependencies.

## Setup

This skill has no built-in key. Put yours in `~/.coinos/.env`, the same file the other skills read:

```bash
ASSETFEED_API_KEY="your-key"
```

Never print the key or ask the user to paste it into the chat.

## Usage

```bash
node scripts/buzz.mjs coin '{"symbol":"BTC"}'                # latest mood, plus daily mood and mentions
node scripts/buzz.mjs history '{"symbol":"SOL"}'             # daily rows: date, mentions, mood
node scripts/buzz.mjs market                                 # mood of the whole market
```

| Action | Params | Returns |
|:--|:--|:--|
| `coin` | `symbol` (`BTC`, `BTC/USDT` or name `bitcoin`) | `mood` and `mentions` |
| `history` | `symbol` | `from`, `to`, `rows` |
| `market` | none | mood of the whole market |

All three cover 7 days by default. `days` can be 3 or 7. Do not ask for a longer range unless the user says their key has longer history (`coin` and `market` then take 14, 30, 90; `history` also 180, 365).

Every reply is `{ ok, data, error }`. Check `ok` first. On `ok:false`, tell the user `error.message`; do not fill in numbers yourself.

## Reading the numbers

- The data is late. The newest day can be the day before yesterday. Take the latest date that arrived (`to`, `as_of`) and name it; do not call it today.
- Mood: 0 is very bearish, 100 is very bullish. It is calculated once a day (UTC). It is not live.
- `insufficient_data: true` or a `null` value means there were not enough posts. Say so. It does not mean neutral.
- Mentions are posts per UTC day.
- This describes what people wrote. It is not a price and not a trading signal.

## Using it with a backtest

`history` returns one row per UTC day. To avoid look-ahead, apply the row for day D only to candles that open after D has ended. Days with `null` stay empty: do not interpolate or generate values. A week of rows is enough to check a filter on recent intraday candles, not to judge a strategy. A backtest longer than the returned rows has no filter data for the earlier part; tell the user instead of extending it.

## Cross-skill

- Prices, K-lines, funding, news: `aicoin-market`
- Writing and backtesting strategies: `aicoin-freqtrade`
