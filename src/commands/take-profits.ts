// npm run take-profits   (sell-only mode)
// Pulls out all the quote token the pool has collected. Whatever TOKEN is left keeps selling, from the
// current price up to the top of the range.
import { SYMBOLS } from "../../config";
import { fmt } from "../lib/chain";
import { readSaved } from "../lib/pool-file";
import { changeLive, rangeFor, savedBounds } from "../lib/range";

if (!readSaved().sellOnly) throw new Error(`take-profits is for sell-only mode (after close-bids). Trading both ways, the ${SYMBOLS.quote} is your bids: use remove`);

let got = 0;
await changeLive(({ price, holds, vault }) => {
  if (holds.base * price <= (holds.base * price + holds.quote) * 1e-4) throw new Error(`Nothing left to sell: use exit to take the ${SYMBOLS.quote} and close the pool`);
  got = holds.quote;
  return {
    design: rangeFor(price, { base: holds.base, quote: 0 }, savedBounds()),
    bounds: savedBounds(),
    withdraw: { amountX: 0n, amountY: vault.y },
  };
});
console.log(`${fmt(got, 4)} ${SYMBOLS.quote} sent to your wallet. Still selling, from the same price`);
