// npm run status
import { PoolState } from "@hadron-fi/sdk-v2";
import { SYMBOLS } from "../../config";
import { fmt as n, fmtPrice as px } from "../lib/chain";
import { marketPrice } from "../lib/market";
import { loadPool, readSaved } from "../lib/pool-file";
import { bidsClosed, livePrice } from "../lib/range";

const pool = await loadPool();
const s = await pool.snapshot();
const bidsOpen = !bidsClosed(pool);
const saved = readSaved();
const { book } = await pool.preview([]); // current quotes, Hadron's fee included
const total = s.balances.base * (s.rangePrice ?? s.price) + s.balances.quote;
const ask = book.find((l) => l.side === "ask" && l.quote >= total * 1e-4), bid = book.find((l) => l.side === "bid" && l.quote >= total * 1e-4);

console.log(`pool    ${pool.poolAddress.toBase58()}`);
console.log(`state   ${PoolState[s.state]}${s.state !== PoolState.Initialized ? " (swaps off)" : bidsOpen ? ": trading both ways" : ": bids closed, selling only"}`);
console.log(`holds   ${n(s.balances.base)} ${SYMBOLS.base} + ${n(s.balances.quote, 4)} ${SYMBOLS.quote}`);
console.log(`buy     ${ask ? `${px(ask.price)} per ${SYMBOLS.base} (a ${n(ask.quote, 4)} ${SYMBOLS.quote} buy)` : `no ${SYMBOLS.base} left to sell`}`);
console.log(`sell    ${bidsOpen ? (bid ? `${px(bid.price)} per ${SYMBOLS.base} (a ${n(bid.base)} ${SYMBOLS.base} sell)` : `no ${SYMBOLS.quote} left to buy with`) : "closed"}`);
if (saved.opened) {
  const now = await livePrice(pool);
  const r = saved.range;
  console.log(`range   ${r ? `${px(r.low)} to ${px(r.high)}, ` : ""}trading at ${px(now)}${s.rangePosition !== null ? `, ${Math.round(s.rangePosition * 100)}% of the way from low to high` : ""}`);
  const market = await marketPrice().catch(() => null);
  if (market) console.log(`market  ${px(market)} on Jupiter: the pool is ${((now / market - 1) * 100).toFixed(2)}% ${now >= market ? "above" : "below"} it`);
  if (saved.sellOnly && bidsOpen) console.log("note    you set sell-only, but bids are open (a change stopped partway?): npm run close-bids");

  // traded = holdings now - what it opened with - your own adds/removes
  const o = saved.opened, f = saved.flows ?? { base: 0, quote: 0 };
  const sold = o.base + f.base - s.balances.base, got = s.balances.quote - o.quote - f.quote;
  if (Math.abs(sold) * now + Math.abs(got) < total * 1e-4) console.log("traded  nothing yet");
  else if (sold > 0) console.log(`traded  sold ${n(sold)} ${SYMBOLS.base} for ${n(got, 4)} ${SYMBOLS.quote}, ${px(got / sold)} each`);
  else console.log(`traded  bought ${n(-sold)} ${SYMBOLS.base} for ${n(-got, 4)} ${SYMBOLS.quote}, ${px(got / sold)} each`);
  // what the pool is worth now vs just holding what you put in, both at today's price
  const putIn = (o.base + f.base) * now + (o.quote + f.quote);
  console.log(`vs hold ${n(s.balances.base * now + s.balances.quote, 4)} ${SYMBOLS.quote} now vs ${n(putIn, 4)} if you'd held what you put in (${((total ? (s.balances.base * now + s.balances.quote) / putIn - 1 : 0) * 100).toFixed(2)}%)`);
}
