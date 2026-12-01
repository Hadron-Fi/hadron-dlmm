// Market price (quote per base) from Jupiter: the geometric mid of a ~$5 buy and a ~$5 sell quote, with
// Hadron excluded so your own pool can't feed into its own price. Sanity checked against the Price API.
// Works without a key (lite-api). With JUP_API_KEY set it uses api.jup.ag.
// MARKET_PRICE overrides it, for tokens Jupiter can't price yet. MARKET_PRICE_SEQUENCE=a,b,c is for tests.
import { base, quote } from "./chain";

const KEY = process.env.JUP_API_KEY;
const API = KEY ? "https://api.jup.ag" : "https://lite-api.jup.ag";
const headers: Record<string, string> = KEY ? { "x-api-key": KEY } : {};
const AGREE = 0.05; // loose on purpose, the Price API lags fast movers by a few %

async function get(path: string) {
  const r = await fetch(`${API}${path}`, { headers });
  if (!r.ok) throw new Error(`Jupiter ${path.split("?")[0]}: ${r.status} ${(await r.text()).slice(0, 160)}`);
  return r.json();
}

async function usdPrices() {
  const ids = [base.mint.toBase58(), quote.mint.toBase58()];
  const d = await get(`/price/v3?ids=${ids.join(",")}`);
  const p = ids.map((m) => d?.[m]?.usdPrice);
  if (!(p[0] > 0 && p[1] > 0)) throw new Error("Jupiter's Price API has no price for one of the tokens");
  return { base: p[0] as number, quote: p[1] as number };
}

async function quoteOut(inputMint: string, outputMint: string, amount: bigint) {
  const q = new URLSearchParams({ inputMint, outputMint, amount: amount.toString(), slippageBps: "100", excludeDexes: "Hadron", restrictIntermediateTokens: "true" });
  const r = await get(`/swap/v1/quote?${q}`);
  return { in: BigInt(r.inAmount), out: BigInt(r.outAmount) };
}

async function quoteMid(usd: { base: number; quote: number }) {
  const sellIn = BigInt(Math.max(1, Math.round((5 / usd.base) * 10 ** base.decimals)));
  const buyIn = BigInt(Math.max(1, Math.round((5 / usd.quote) * 10 ** quote.decimals)));
  const [sell, buy] = await Promise.all([
    quoteOut(base.mint.toBase58(), quote.mint.toBase58(), sellIn),
    quoteOut(quote.mint.toBase58(), base.mint.toBase58(), buyIn),
  ]);
  const bid = (Number(sell.out) / 10 ** quote.decimals) / (Number(sell.in) / 10 ** base.decimals);
  const ask = (Number(buy.in) / 10 ** quote.decimals) / (Number(buy.out) / 10 ** base.decimals);
  return Math.sqrt(bid * ask);
}

let call = 0;
export async function marketPrice(): Promise<number> {
  const seq = process.env.MARKET_PRICE_SEQUENCE?.split(",").map(Number);
  if (seq?.length) return seq[Math.min(call++, seq.length - 1)];
  if (process.env.MARKET_PRICE) return Number(process.env.MARKET_PRICE);
  let last = "";
  for (let i = 0; i < 5; i++) {
    try {
      const usd = await usdPrices();
      const mid = await quoteMid(usd);
      const api = usd.base / usd.quote;
      if (Math.abs(Math.log(mid / api)) <= Math.log(1 + AGREE)) return mid;
      last = `the quotes say ${mid}, the Price API ${api}`;
    } catch (e) { last = (e as Error).message; }
    await new Promise((r) => setTimeout(r, 3_000));
  }
  throw new Error(`Couldn't get a steady market price from Jupiter (${last}). Set MARKET_PRICE to give one yourself.`);
}
