// npm run pause
// Swaps off, nothing withdrawn. npm run resume turns them back on.
import { PoolState } from "@hadron-fi/sdk-v2";
import { admin, send } from "../lib/chain";
import { loadPool } from "../lib/pool-file";

const pool = await loadPool();
if ((await pool.snapshot()).state !== PoolState.Initialized) {
  console.log("Swaps are already off");
} else {
  await send([pool.setPoolState(admin.publicKey, { newState: PoolState.RejectSwaps })], [admin]);
  console.log("Paused: swaps are off. npm run resume to turn them back on");
}
