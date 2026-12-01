// npm run exit
// Swaps off, withdraw everything, close the pool (most of the rent comes back). SOL comes back unwrapped.
// Each step is skipped if it's already done, so if it dies halfway (expired tx etc.) just run it again.
import { renameSync } from "node:fs";
import { PoolState } from "@hadron-fi/sdk-v2";
import { SYMBOLS } from "../../config";
import { admin, fmt, send } from "../lib/chain";
import { POOL_FILE, loadPool } from "../lib/pool-file";
import { readyForWithdraw, unwrap } from "../lib/sol";

const pool = await loadPool();

// swaps off first, so nothing trades while we pull everything out
if ((await pool.snapshot()).state === PoolState.Initialized) {
  await send([pool.setPoolState(admin.publicKey, { newState: PoolState.RejectSwaps })], [admin]);
}
const { raw, balances } = await pool.snapshot();
if (raw.vaultX > 0n || raw.vaultY > 0n) {
  await readyForWithdraw();
  await send([pool.withdraw(admin.publicKey, { amountX: raw.vaultX, amountY: raw.vaultY })], [admin]);
}
await send(await pool.closePoolInstructions(admin.publicKey), [admin]); // the config account stays, marked closed
await unwrap();

const address = pool.poolAddress.toBase58();
renameSync(POOL_FILE, POOL_FILE.replace(/pool\.json$/, `pool.${address}.closed.json`));
console.log(raw.vaultX > 0n || raw.vaultY > 0n
  ? `Closed ${address}: ${fmt(balances.base)} ${SYMBOLS.base} and ${fmt(balances.quote, 4)} ${SYMBOLS.quote} back in your wallet`
  : `Closed ${address} (its tokens were already withdrawn to your wallet)`);
