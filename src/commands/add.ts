// npm run add -- 500   (value in the quote token)
// Two-way: split across both tokens for the current range. Sell-only: all TOKEN, i.e. more to sell.
import { SYMBOLS } from "../../config";
import { decimals, fmt, toTokens } from "../lib/chain";
import { loadPool, readSaved } from "../lib/pool-file";
import { changeLive, livePrice, rangeFor, savedBounds } from "../lib/range";
import { checkWallet } from "../lib/sol";

const value = Number(process.argv[2]);
if (!(value > 0)) throw new Error(`Pass a value in ${SYMBOLS.quote}: npm run add -- 500`);

// work out the deposit and check the wallet before touching the pool
const pool = await loadPool();
const price = await livePrice(pool);
const { sellOnly } = readSaved();
const deposit = sellOnly
  ? { amountX: BigInt(Math.floor((value / price) * 10 ** decimals.base)), amountY: 0n }
  : pool.rangeDeposit(rangeFor(price, (await pool.snapshot()).balances, savedBounds()), { value: { quote: value } }).deposit;
await checkWallet(deposit.amountX, deposit.amountY, SYMBOLS);

await changeLive(({ price, holds }) => ({
  // range for what the pool will hold after the deposit
  design: rangeFor(price, {
    base: holds.base + toTokens(deposit.amountX, decimals.base),
    quote: holds.quote + toTokens(deposit.amountY, decimals.quote),
  }, savedBounds()),
  deposit,
}));
console.log(`Added ${fmt(toTokens(deposit.amountX, decimals.base))} ${SYMBOLS.base} + ${fmt(toTokens(deposit.amountY, decimals.quote), 4)} ${SYMBOLS.quote}`);
