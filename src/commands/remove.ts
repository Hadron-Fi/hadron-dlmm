// npm run remove -- 25   (% of both tokens, use exit to take everything)
// The range gets rebuilt for what's left, at the same price.
import { SYMBOLS } from "../../config";
import { decimals, fmt, toTokens } from "../lib/chain";
import { changeLive, rangeFor, savedBounds } from "../lib/range";

const percent = Number(process.argv[2]);
if (!(percent > 0 && percent < 100)) throw new Error("Pass a percent above 0 and below 100: npm run remove -- 25 (to take everything, use exit)");

let out = { x: 0n, y: 0n };
await changeLive(({ price, vault }) => {
  const share = BigInt(Math.round(percent * 100));
  out = { x: (vault.x * share) / 10_000n, y: (vault.y * share) / 10_000n };
  const left = { base: toTokens(vault.x - out.x, decimals.base), quote: toTokens(vault.y - out.y, decimals.quote) };
  return { design: rangeFor(price, left, savedBounds()), withdraw: { amountX: out.x, amountY: out.y } };
});
console.log(`Removed ${fmt(toTokens(out.x, decimals.base))} ${SYMBOLS.base} + ${fmt(toTokens(out.y, decimals.quote), 4)} ${SYMBOLS.quote} to your wallet`);
