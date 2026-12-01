import type { TransactionInstruction } from "@solana/web3.js";
import { Interpolation, PoolState, Side, type Hadron, type RangeDesign } from "@hadron-fi/sdk-v2";
import { RANGE } from "../../config";
import { admin, decimals, priceQ32, send, toTokens } from "./chain";
import { loadPool, readSaved, recordFlow, save } from "./pool-file";
import { readyForWithdraw, unwrap, wrapFor } from "./sol";

export type Bounds = { low: number; high: number };

export const boundsAround = (price: number): Bounds => ({ low: price * (1 - RANGE.below / 100), high: price * (1 + RANGE.above / 100) });

// A range around the price expects both tokens. If the pool is (nearly) all one token we build a one-sided
// ladder from the price instead: up if it's all TOKEN, down if it's all quote. Otherwise the quotes jump.
export function rangeFor(price: number, holds: { base: number; quote: number }, bounds: Bounds): RangeDesign {
  const r: RangeDesign = { use: "range", price, low: bounds.low, high: bounds.high, shape: RANGE.shape, concentration: RANGE.concentration, spreadBps: RANGE.spreadBps };
  const total = holds.base * price + holds.quote;
  if (holds.quote <= total * 1e-4) return { ...r, low: price };
  if (holds.base * price <= total * 1e-4) return { ...r, high: price };
  return r;
}

export function savedBounds(): Bounds {
  const r = readSaved().range;
  if (!r) throw new Error("pool.json has no range yet: run open-range");
  return { low: r.low, high: r.high };
}

export const bidsClosed = (pool: Hadron) => pool.getActiveCurves().priceBid.numPoints === 0;

// Empty bid curve over the live slot. Sells fail with error 25, asks aren't touched.
export function closeBidsIx(pool: Hadron): TransactionInstruction {
  return pool.setCurve(admin.publicKey, {
    side: Side.Bid,
    defaultInterpolation: Interpolation.Linear,
    points: [],
    slot: pool.curveMeta.activePriceBidSlot,
  });
}

// Current price, before spread. snapshot().rangePrice is null once bids are closed, so then we read it off
// the ask curve: the step the pool is on at its current quote balance.
export async function livePrice(pool: Hadron) {
  await pool.refetchStates();
  const s = await pool.snapshot();
  if (s.rangePrice !== null) return s.rangePrice;
  const points = pool.getActiveCurves().riskAsk.points;
  if (points.length < 2) throw new Error("This pool isn't a range");
  const step = [...points].reverse().find((p) => p.amountIn <= s.raw.vaultY) ?? points[0];
  return (pool.getMidprice() / (Number(step.priceFactorQ32) / 2 ** 32)) * 10 ** (decimals.base - decimals.quote);
}

// past this we re-centre instead of sliding the whole range
export const MAX_SHIFT = 0.01;

// Opens a paused range at a fresh price in one tx: updateMidprice + swaps on. Every bin is priced off the
// mid, so moving the mid moves the whole range with it. Pool state is read first and the price last, so the
// tx goes out right after the quote. Returns { recentre } if the price is too far from the written range.
export async function goLiveAtMarket(pool: Hadron, getPrice: () => Promise<number>) {
  await pool.refetchStates();
  const { price: anchor } = await pool.snapshot();
  const now = await livePrice(pool);
  const sequence = pool.nextOracleSequence();
  const target = await getPrice();
  const shift = target / now;
  if (Math.abs(shift - 1) > MAX_SHIFT) return { recentre: target };
  await send([[
    pool.updateMidprice(admin.publicKey, { midpriceQ32: priceQ32(anchor * shift), sequence }),
    pool.setPoolState(admin.publicKey, { newState: PoolState.Initialized }),
  ]], [admin]);
  const r = readSaved().range;
  if (r) save({ range: { price: target, low: r.low * shift, high: r.high * shift } });
  return { price: target, shiftBps: Math.log(shift) * 10_000 };
}

interface Now { pool: Hadron; price: number; holds: { base: number; quote: number }; vault: { x: bigint; y: bigint } }
interface Change {
  design: RangeDesign;
  bounds?: Bounds; // what to save for later changes (design may be clipped to one side)
  deposit?: { amountX: bigint; amountY: bigint };
  withdraw?: { amountX: bigint; amountY: bigint };
}

// Every live change goes through here: swaps off, rebuild on the balances the pool actually has, send,
// re-close bids if sell-only, swaps back on.
// The pause matters most for sell-only pools. Their price sits at the high, so a rewrite with bids open even
// briefly would let anyone sell TOKEN into the pool above market.
export async function changeLive(build: (now: Now) => Change | Promise<Change>, options: { sellOnly?: boolean } = {}) {
  const pool = await loadPool();
  const sellOnly = options.sellOnly ?? readSaved().sellOnly;
  const wasOn = (await pool.snapshot()).state === PoolState.Initialized;
  if (wasOn) await send([pool.setPoolState(admin.publicKey, { newState: PoolState.RejectSwaps })], [admin]);
  const resume = () => send([pool.setPoolState(admin.publicKey, { newState: PoolState.Initialized })], [admin]);

  let groups: TransactionInstruction[][], change: Change;
  try {
    const price = await livePrice(pool);
    const s = await pool.snapshot();
    change = await build({ pool, price, holds: s.balances, vault: { x: s.raw.vaultX, y: s.raw.vaultY } });
    const { design, deposit, withdraw } = change;
    if (!(design.low <= design.price && design.price <= design.high)) {
      throw new Error(`${design.price} is outside the range (${design.low} to ${design.high}). Re-centre: npm run update-range -- market`);
    }
    groups = await pool.set(admin.publicKey, design, {
      poolAuthority: admin.publicKey,
      ...(deposit && { deposit: { authority: admin.publicKey, ...deposit } }),
      ...(withdraw && { withdraw: { authority: admin.publicKey, ...withdraw } }),
    });
    const check = await pool.preview(groups);
    if (!check.ok) throw new Error(JSON.stringify(check.errors));
  } catch (e) {
    if (wasOn) await resume(); // nothing sent yet
    throw e;
  }

  try {
    if (change.deposit) await wrapFor(change.deposit.amountX, change.deposit.amountY);
    if (change.withdraw) await readyForWithdraw();
    await send(groups, [admin]);
    const d = change.deposit, w = change.withdraw;
    if (d) recordFlow(toTokens(d.amountX, decimals.base), toTokens(d.amountY, decimals.quote));
    if (w) recordFlow(-toTokens(w.amountX, decimals.base), -toTokens(w.amountY, decimals.quote));
    const b = change.bounds ?? (readSaved().range ? savedBounds() : { low: change.design.low, high: change.design.high });
    save({ range: { price: change.design.price, low: b.low, high: b.high } });
    if (sellOnly) {
      await pool.refetchStates();
      await send([closeBidsIx(pool)], [admin]);
    }
  } catch (e) {
    throw new Error(`${(e as Error).message}\nSwaps are off. Fix the problem and run this again, or npm run resume.`);
  }
  if (wasOn) await resume();
  if (change.withdraw) await unwrap();
}
