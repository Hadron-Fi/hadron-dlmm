# Exit-only liquidity on Hadron

Run a range like a Meteora DLMM position, then switch it to **sell only** whenever you want. The pool keeps
selling your token as the price rises and never buys it back on the way down.

Hadron is a Programmable Prop AMM: you run your own pool with your own curves. A range is one design among
several. Because the curves are yours, you can close one side of the range at any time with one small
transaction.

| | On the way up | On the way down |
| --- | --- | --- |
| **Range, both sides open** (like a DLMM) | Sells TOKEN, price walks up | Buys TOKEN back, price walks down |
| **After `close-bids`** | Sells TOKEN, price walks up | Buys nothing. Your price stays at its high |

It uses `@hadron-fi/sdk-v2` 0.4.2 (TypeScript), with TOKEN/USDC or TOKEN/SOL pools. There's no price crank or
bot to run: the range prices itself from what the pool holds.

## Setup

You need Node 20.6 or later, a mainnet RPC, and a wallet holding the deposit plus about 0.1 SOL.

```bash
npm install
cp .env.example .env   # RPC_URL and your wallet (a keypair file, or a base58 key as wallets export it)
```

Then edit **`config.ts`**, the only file you change:

- `BASE_MINT`: your token.
- `QUOTE_MINT`: USDC, or SOL for a TOKEN/SOL pool.
- `RANGE`: % below and above the market price, shape and spread.
- `DEPOSIT_VALUE`: how much to put in, in the quote token.

## Run it

```bash
npm run create-pool      # 1. your pool, swaps off
npm run open-range       # 2. deposit and open at the market price: trades both ways, like a DLMM
npm run status           #    any time: holdings, quotes, the market, what it has traded
npm run close-bids       # 3. sell only from here: up the range, never buying back
npm run exit             # 4. swaps off, everything back to your wallet, pool closed
```

**Opening at the market.** Writing a range takes several transactions, and volatile tokens can move a few %
in that time. A pool that opens at a stale price gets traded against at once. So `open-range` runs in three
steps:

1. Reads the market price from Jupiter.
2. Deposits and writes the range with swaps still off.
3. Reads the market again and opens in **one** transaction that moves the range to that price and turns swaps
   on. If the price moved more than 1% meanwhile, it re-centres first.

The opening transaction goes out within about a second of that price check.

The price is the middle of a small Jupiter buy and sell, never routed through Hadron, checked against Jupiter's
Price API. The free API works; `JUP_API_KEY` in `.env` uses your key. For a token Jupiter can't price yet,
set `MARKET_PRICE` in `.env`.

Each command prints its transaction signatures. `pool.json`, next to `config.ts`, holds your pool's address
and what the commands need to remember.

## Change it while it's live

```bash
npm run update-range              # apply config.ts edits (wider, narrower, shape, spread) where it trades now
npm run update-range -- market    #   ...and re-centre on the market price
npm run add -- 500                # add 500 (in the quote token) of liquidity
npm run remove -- 25              # take 25% of both tokens out
npm run take-profits              # selling only: send the quote token from what's sold to your wallet
npm run reopen-bids               # back to both ways, re-centred on the market price
npm run pause                     # swaps off, nothing withdrawn
npm run resume                    # swaps back on (resume -- market: at the market price, in one transaction)
```

- **Swaps turn off for the few seconds each change takes.** A sell-only pool's price is its high, often above
  the market. Rewriting the range with bids open, even briefly, would let anyone sell TOKEN into it there. The
  bids are closed again before swaps come back on. If a change stops partway, swaps stay off: run it again,
  or `npm run resume`, which closes the bids first in sell-only mode.
- **The price doesn't move unless you re-centre.** `update-range` puts `RANGE`'s below/above around where the
  pool trades now. `add`, `remove` and `take-profits` keep the range's bottom and top. A price you pass to
  `update-range` or `reopen-bids` is refused if it's more than 5% from the market.
- **Run `update-range` with nothing edited every hour or so** while it trades both ways. Your spread income
  builds up on top of the range and slowly widens its quotes; this puts it back to work. With `"curve"`, it
  also moves the peak to the current price, like a rebalance on Meteora.
- **Selling only, raise `above`** to spread what's left over more price, so you sell less of it per step up.
  Lower it to sell out faster.
- **`add` while selling only** adds TOKEN only, more to sell. Trading both ways, it's split for your range.
- **`take-profits`** leaves the TOKEN still to sell as a ladder from the current price up to the top.

## How `close-bids` works

On Hadron a range is a pair of curves. The bid side is priced on how much TOKEN the pool holds, the ask side
on how much of the quote token it holds. `close-bids` writes an empty bid curve over the live one. Sells into
the pool then fail, so aggregators stop routing them. The ask side isn't touched.

With the bids closed, the quote token only comes in, so the ask only moves up. A rally walks it up your range
exactly as before. On a dip nothing happens, and the next buyer pays your last price or more.

`reopen-bids` re-centres on the market price for a reason. After a dip, your pool's price is still at its
high. Reopening the bids there would buy TOKEN back above the market, which is the loss you closed them to
avoid.

## Choosing a shape and a spread

From the SDK's range builder, on a ±15% range holding about $40 (the size of our mainnet tests):

| Shape | A rally to the top sells at (average) | A dump to the bottom buys at (average) | A $5 buy pays (average, before spread) |
| --- | --- | --- | --- |
| `"curve"` (concentration 0.5) | +5.5% | −5.7% | +1.1% |
| **`"spot"`** (default; `"bins"` is the same on a range) | **+7.3%** | **−7.7%** | +1.7% |
| `"bidask"` (concentration 0.5) | +10.4% | −10.6% | +5.4% |

- **For exiting, spot is a good default.** It sells higher in a rally than `"curve"`. `"bidask"` sells highest
  but quotes small trades poorly, so it gets less flow.
- **Spread:** 50 bps (the default) suits volatile tokens, whose own venues charge 30–100 bps. 10–30 bps suits
  majors and stablecoins. Takers also pay [Hadron's fee](https://docs.hadron.fi/fees).

## TOKEN/SOL pools

Set `QUOTE_MINT` to `So11111111111111111111111111111111111111112` and `SYMBOLS.quote` to `"SOL"`. The pool
holds wrapped SOL; the commands wrap your SOL before it goes in and unwrap it when it comes out. 0.05 SOL
always stays in your wallet for fees.

## What it costs

- **Rent:** creating a pool locks about 0.05 SOL; closing it returns all but about **0.006 SOL**. What stays:
  - **the pool's 724-byte config** (≈ 0.0043 SOL), which stays on chain marked closed;
  - **Hadron's fee account** for your token (≈ 0.0015 SOL), paid only the first time anyone creates a pool for
    that token.
- **Network and priority fees:** about 0.0002 SOL per pool, all commands included.
- **Hadron's fee:** paid by takers, not by you.

## status

- **Market comparison:** `status` shows how far the pool is from the Jupiter market price.
- **"Traded":** what the pool has sold or bought since it opened, without your own `add`, `remove` and
  `take-profits`.
- **"vs hold":** what the pool is worth now against simply holding what you put in.

## Good to know

- **Meteora → Hadron.**
  - Bin step → `shape: "bins"`.
  - Spot / Curve / Bid-Ask → `"spot"`, `"curve"`, `"bidask"`.
  - Pool fee → `spreadBps`, your edge, which stays in your pool.
- **Aggregators find new pools on their own.** In our mainnet tests, Jupiter routed to a new pool 3–140 seconds
  after it opened, with no listing step.
- **No partial fills.** A trade bigger than what's left fails instead of filling part of it.
- **Move tokens only with these commands.** A plain withdraw or deposit on a live range leaves the pool holding
  a different amount than its curves expect, and takers can trade against the gap. `add`, `remove`,
  `take-profits` and `exit` rebuild the range for what's left.
- **Outside the range** you hold only one token. Selling up past the top leaves you all quote token, and buys
  fail. That's the exit done: run `exit`, or `update-range -- market` and `add` to keep going.

## Files

```
config.ts          the one file to edit
src/commands/      every npm run command
src/lib/           shared code: chain (RPC, wallet, sending), pool-file (pool.json), range (safe changes,
                   opening at the market), market (Jupiter price), sol (wrapping SOL)
test/              LiteSVM tests against the deployed program
scripts/           fetch-program.mjs
```

## Tests

```bash
npm run fetch-program   # the Hadron program as deployed on mainnet, into test/hadron.so
npm test
```

The tests run every command, as written, on [LiteSVM](https://github.com/LiteSVM/litesvm) against the deployed
program. The market price comes from the environment instead of Jupiter. They cover:

- TOKEN/USDC and TOKEN/SOL;
- opening at the market (a small shift and a re-centre);
- close-bids and sell-only;
- every live change, with "swaps on means bids closed" checked after every transaction;
- `status`'s P&L;
- retries and partial failures.

They run on macOS and Linux arm64. On Linux x64, LiteSVM itself currently crashes before any test starts
(`std::bad_alloc`), at least on GitHub's runners. That only affects the tests: the commands don't use LiteSVM.

## Disclaimer

This is example code, not financial advice. It moves real funds on mainnet. Tokens can lose their value
quickly, and a range buys more of a token as it falls (until you close the bids). Read the code, start small,
and use it at your own risk.

## License

Apache-2.0. See [LICENSE](LICENSE).

Docs: [docs.hadron.fi](https://docs.hadron.fi) · [Pool Designs (SDK 0.4.2)](https://docs.hadron.fi/sdk/v0-4-2/designs) ·
[Segmenting Flow](https://docs.hadron.fi/sdk/v0-4-2/segmenting-flow) (charge some takers more, e.g. arbitrage bots;
ask us to switch it on for your wallet)

Questions: Telegram @adamgpeters · adam@hadron.fi
