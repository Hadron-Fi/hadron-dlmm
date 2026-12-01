// npm run open-range [-- --paused]
//
// Deposits and writes the range around the Jupiter price with swaps off, then checks the price again and
// opens in a single tx at that price. If it moved more than 1% while the range was being written, it
// re-centres and tries again.
// Writing a range takes a few txs and a memecoin can move several % in that time. Opening at a stale price
// gets you picked off straight away, hence the second price check right before swaps go on.
// --paused stops after the write. `npm run resume -- market` opens it later.
import { DEPOSIT_VALUE, SYMBOLS } from "../../config";
import { admin, fmt, fmtPrice, send } from "../lib/chain";
import { marketPrice } from "../lib/market";
import { loadPool, readSaved, save } from "../lib/pool-file";
import { boundsAround, changeLive, goLiveAtMarket, rangeFor } from "../lib/range";
import { checkWallet, wrapFor } from "../lib/sol";

if (readSaved().opened) throw new Error("This pool is already open. To change the range, see the README");
const paused = process.argv.includes("--paused");
const pool = await loadPool();

let price = await marketPrice();
const bounds = boundsAround(price);
const design = rangeFor(price, { base: 1 / price, quote: 1 }, bounds); // equal value each side, so it's two-sided at any price
const { tokens, deposit } = pool.rangeDeposit(design, { value: { quote: DEPOSIT_VALUE } });
console.log(`market ${fmtPrice(price)}: range ${fmtPrice(bounds.low)} to ${fmtPrice(bounds.high)}, depositing ${fmt(tokens.base)} ${SYMBOLS.base} + ${fmt(tokens.quote, 4)} ${SYMBOLS.quote}`);
await checkWallet(deposit.amountX, deposit.amountY, SYMBOLS);

// A range doesn't fit in one tx, so pool.set hands back several groups. preview runs them on a copy first.
await wrapFor(deposit.amountX, deposit.amountY);
const groups = await pool.set(admin.publicKey, design, { poolAuthority: admin.publicKey, deposit: { authority: admin.publicKey, ...deposit } });
const check = await pool.preview(groups);
if (!check.ok) throw new Error(JSON.stringify(check.errors));
await send(groups, [admin]);
const { balances } = await pool.snapshot();
save({ range: { price, ...bounds }, opened: balances, flows: { base: 0, quote: 0 }, sellOnly: false });

if (paused) {
  console.log("written, swaps still off. npm run resume -- market opens it at the market price");
} else {
  for (let i = 0; ; i++) {
    const r = await goLiveAtMarket(pool, marketPrice);
    if ("price" in r && r.price !== undefined) { price = r.price; break; }
    if (i === 2) throw new Error("The market kept moving more than 1% while re-centring. Swaps are still off: npm run resume -- market");
    console.log(`  the market moved more than 1% while writing (now ${fmtPrice(r.recentre!)}): re-centring`);
    await changeLive(({ holds }) => ({ design: rangeFor(r.recentre!, holds, boundsAround(r.recentre!)), bounds: boundsAround(r.recentre!) }));
  }
  const r = readSaved().range!;
  console.log(`open at ${fmtPrice(price)}: trading both ways from ${fmtPrice(r.low)} to ${fmtPrice(r.high)}`);
}
