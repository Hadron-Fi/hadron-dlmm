// npm run resume                swaps back on, range where it is
// npm run resume -- market      slide the range to the Jupiter price and turn swaps on, in one tx
// npm run resume -- 151.2       same, at 151.2
// Sliding only works within 1% of where the range was written. Further than that, update-range first.
import { PoolState } from "@hadron-fi/sdk-v2";
import { admin, fmtPrice, send } from "../lib/chain";
import { marketPrice } from "../lib/market";
import { loadPool, readSaved } from "../lib/pool-file";
import { bidsClosed, closeBidsIx, goLiveAtMarket } from "../lib/range";

const arg = process.argv[2];
if (arg !== undefined && arg !== "market" && !(Number(arg) > 0)) throw new Error("Pass nothing, market, or a price: npm run resume -- market");

const { opened, sellOnly } = readSaved();
if (!opened) throw new Error("This pool hasn't been opened yet: run open-range");
const pool = await loadPool();

if ((await pool.snapshot()).state === PoolState.Initialized) {
  console.log("Swaps are already on");
} else {
  // if a change died halfway the bids could be open, close them before anyone can trade
  if (sellOnly && !bidsClosed(pool)) await send([closeBidsIx(pool)], [admin]);
  if (arg === undefined) {
    await send([pool.setPoolState(admin.publicKey, { newState: PoolState.Initialized })], [admin]);
    console.log(`Swaps on${sellOnly ? ", selling only" : ""}`);
  } else {
    const r = await goLiveAtMarket(pool, arg === "market" ? marketPrice : async () => Number(arg));
    if ("recentre" in r) throw new Error(`${fmtPrice(r.recentre!)} is more than 1% from where the range was written: npm run update-range -- ${arg}, then npm run resume`);
    console.log(`Swaps on at ${fmtPrice(r.price!)}${sellOnly ? ", selling only" : ""}`);
  }
}
