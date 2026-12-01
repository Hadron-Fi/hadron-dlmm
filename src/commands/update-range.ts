// npm run update-range              apply config.ts edits around where the pool trades now
// npm run update-range -- market    re-centre on the Jupiter price
// npm run update-range -- 152       re-centre on 152 (refused if it's more than 5% off the market)
//
// Worth running every hour or so while it trades both ways, even with no edits. Spread income piles up on
// top of the range and slowly widens the quotes, this puts it back to work.
import { SYMBOLS, RANGE } from "../../config";
import { fmtPrice } from "../lib/chain";
import { marketPrice } from "../lib/market";
import { readSaved } from "../lib/pool-file";
import { boundsAround, changeLive, rangeFor } from "../lib/range";

const arg = process.argv[2];
let forced: number | undefined;
if (arg === "market") forced = await marketPrice();
else if (arg !== undefined) {
  forced = Number(arg);
  if (!(forced > 0)) throw new Error("Pass nothing, market, or a price: npm run update-range -- 152");
  const market = await marketPrice();
  if (Math.abs(forced / market - 1) > 0.05) throw new Error(`${arg} is more than 5% from the market (${fmtPrice(market)}): anyone would trade the gap. Use npm run update-range -- market`);
}

await changeLive(({ price, holds }) => {
  const at = forced ?? price;
  return { design: rangeFor(at, holds, boundsAround(at)), bounds: boundsAround(at) };
});
const r = readSaved().range!;
console.log(`Range is now ${fmtPrice(r.low)} to ${fmtPrice(r.high)} (${RANGE.shape}, ${RANGE.spreadBps} bps), trading at ${fmtPrice(r.price)} ${SYMBOLS.quote} per ${SYMBOLS.base}`);
