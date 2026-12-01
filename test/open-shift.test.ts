// goLiveAtMarket slides a paused range by up to 1% as it opens. Check it trades at the new price and that a
// taker can never round-trip it for a profit.
import { it, expect } from "vitest";
import { bench, makePool, swap } from "./bench";
import { PoolState, priceToQ32, type RangeDesign } from "@hadron-fi/sdk-v2";

for (const d of [-0.01, -0.003, 0.003, 0.01]) {
  it(`range written at 150, opened with the price shifted ${d * 100}% in one transaction`, async () => {
    const b = bench(300);
    const dec = { base: 9, quote: 6 };
    const m = await makePool(b, { dec, mid: 150, quoting: "admin" });
    const pool = m.pool, admin = b.admin;
    const range: RangeDesign = { use: "range", price: 150, low: 142.5, high: 157.5, shape: "curve", concentration: 0.5, spreadBps: 25 };
    const { deposit } = pool.rangeDeposit(range, { value: { quote: 20 } });
    expect(await b.sendAs(await pool.set(admin.publicKey, range, { poolAuthority: admin.publicKey, deposit: { authority: admin.publicKey, ...deposit } }), [admin])).toBe("ok");
    await pool.refetchStates();
    const target = 150 * (1 + d);
    const goLive = [pool.updateMidprice(admin.publicKey, { midpriceQ32: priceToQ32(target, dec), sequence: pool.nextOracleSequence() }), pool.setPoolState(admin.publicKey, { newState: PoolState.Initialized })];
    const pv = await pool.preview([goLive]);
    expect(pv.ok).toBe(true);
    expect(await b.sendAs([goLive], [admin])).toBe("ok");
    const s = await pool.snapshot();
    const buy1 = await swap(b, m, "buy", 0.5) as number; await swap(b, m, "sell", Math.floor(buy1 * 1e9) / 1e9);
    const s2 = await pool.snapshot();
    // taker should lose on every round trip
    let worst = -Infinity;
    for (const usd of [1, 3, 5, 8]) {
      const got = await swap(b, m, "buy", usd) as number; const back = await swap(b, m, "sell", Math.floor(got * 1e9) / 1e9) as number;
      worst = Math.max(worst, back / usd - 1);
      const sold = await swap(b, m, "sell", Math.floor((usd / target) * 1e9) / 1e9) as number; const rebought = await swap(b, m, "buy", Math.floor(sold * 1e6) / 1e6) as number;
      worst = Math.max(worst, rebought / (Math.floor((usd / target) * 1e9) / 1e9) - 1);
    }
    const s3 = await pool.snapshot();
    console.log(`shift ${(d * 100).toFixed(1)}%: rangePrice ${s.rangePrice?.toFixed(4)} (target ${target.toFixed(4)}), offCurve ${s.rangeOffCurve?.toFixed(5)} → ${s3.rangeOffCurve?.toFixed(5)}, first buy at ${(0.5 / buy1).toFixed(4)}, best round trip for a taker ${(worst * 1e4).toFixed(1)} bps, preview warnings: ${pv.warnings.length}`);
    expect(Math.abs(s.rangePrice! / target - 1)).toBeLessThan(2e-4);
    expect(worst).toBeLessThan(0); // never profitable
  }, 60_000);
}
