// npm run reopen-bids              back to two-way, re-centred on the Jupiter price
// npm run reopen-bids -- 142.5     same, at 142.5 (refused if it's more than 5% off the market)
import { SYMBOLS } from "../../config";
import { fmt, fmtPrice } from "../lib/chain";
import { marketPrice } from "../lib/market";
import { readSaved, save } from "../lib/pool-file";
import { boundsAround, changeLive, rangeFor } from "../lib/range";

const market = await marketPrice();
const at = process.argv[2] === undefined ? market : Number(process.argv[2]);
if (!(at > 0)) throw new Error(`Pass nothing (the market price) or a price: npm run reopen-bids -- <${SYMBOLS.quote} per ${SYMBOLS.base}>`);
if (Math.abs(at / market - 1) > 0.05) throw new Error(`${at} is more than 5% from the market (${fmtPrice(market)}): bidding there, anyone could sell into it at a profit`);

// Don't just restore the old bids. With bids closed the pool's price only goes up, so after a dip it would
// be bidding above market. Rebuild around the market price instead (writing both sides reopens the bids).
let quoteHeld = 0;
await changeLive(({ holds }) => {
  quoteHeld = holds.quote;
  return { design: rangeFor(at, holds, boundsAround(at)), bounds: boundsAround(at) };
}, { sellOnly: false });
save({ sellOnly: false });
const r = readSaved().range!;
console.log(`Bids open: trading both ways from ${fmtPrice(r.low)} to ${fmtPrice(r.high)}, now at ${fmtPrice(at)}`);
if (quoteHeld <= 0) console.log(`The pool holds no ${SYMBOLS.quote}, so there's nothing to bid with yet: npm run add -- <value>`);
else console.log(`Bidding with ${fmt(quoteHeld, 4)} ${SYMBOLS.quote} below ${fmtPrice(at)}`);
