// npm run close-bids
// After this the pool only sells TOKEN, walking up the range, and never buys it back.
import { admin, send } from "../lib/chain";
import { loadPool, save } from "../lib/pool-file";
import { bidsClosed, closeBidsIx } from "../lib/range";

const pool = await loadPool();
save({ sellOnly: true }); // so later changes keep them closed

if (bidsClosed(pool)) {
  console.log("Bids are already closed");
} else {
  // one small tx, the asks aren't touched
  const closeBids = closeBidsIx(pool);
  const check = await pool.preview([[closeBids]]);
  if (!check.ok) throw new Error(JSON.stringify(check.errors));
  await send([closeBids], [admin]);
  console.log("Bids closed: the pool sells into a rally and holds its price on a dip");
}
