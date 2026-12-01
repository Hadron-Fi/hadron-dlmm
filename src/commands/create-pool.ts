// npm run create-pool
// Creates the pool with swaps off. Nothing trades until open-range.
import { existsSync, writeFileSync } from "node:fs";
import { Hadron } from "@hadron-fi/sdk-v2";
import { admin, base, connection, priceQ32, quote, send } from "../lib/chain";
import { marketPrice } from "../lib/market";
import { POOL_FILE } from "../lib/pool-file";

if (existsSync(POOL_FILE)) throw new Error("pool.json exists: this pool is already created");

const { instructions, poolAddress } = Hadron.initialize(admin.publicKey, {
  mintX: base.mint,
  mintY: quote.mint,
  tokenProgramX: base.tokenProgram,
  tokenProgramY: quote.tokenProgram,
  authority: admin.publicKey,
  initialMidpriceQ32: priceQ32(await marketPrice()), // placeholder, open-range sets the real one
  maxCurvePoints: 32, // enough for any range, can't be changed later
  maxPrefabSlots: 2,  // ranges get written to the standby slot and switched in
  setup: { feeRecipient: await Hadron.fetchFeeRecipient(connection) }, // Hadron's fee accounts for this pair, swaps fail without them
});
await send([instructions], [admin]);
writeFileSync(POOL_FILE, JSON.stringify({ poolAddress: poolAddress.toBase58() }, null, 2));
console.log("pool:", poolAddress.toBase58(), "(swaps are off until open-range)");
