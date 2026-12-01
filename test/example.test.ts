// Runs the real commands against LiteSVM with the deployed program and the published SDK. Only the RPC is
// faked (Connection and sendAndConfirmTransaction are pointed at the local chain). Prices come from
// MARKET_PRICE / MARKET_PRICE_SEQUENCE instead of Jupiter.
//
// Each scenario gets its own copy of config.ts + src/ under test/runs/, because vitest caches compiled files
// by path and we edit config.ts mid-test.
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair, PublicKey, type Transaction } from "@solana/web3.js";
import { AccountLayout, NATIVE_MINT, MintLayout, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { Hadron, HadronError, Interpolation, PoolState, Side, SizeMode, createWsolAtaInstruction, toAtoms, wrapSolInstructions } from "@hadron-fi/sdk-v2";
import { bench, plantMint, plantTokens, tokenBalance, type Bench } from "./bench";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const RUNS = path.join(ROOT, "test", "runs");
let EX = "", runs = 0;
const g = globalThis as any;

vi.mock("@solana/web3.js", async (orig) => {
  const real: any = await orig();
  function Connection() { return (globalThis as any).__b.connection; }
  async function sendAndConfirmTransaction(_c: unknown, tx: Transaction, signers: any[]) {
    const b: Bench = (globalThis as any).__b;
    // test hook: pretend the RPC rejected it in simulation (lagging node), nothing sent
    if ((globalThis as any).__failSims > 0) { (globalThis as any).__failSims--; throw new Error("Simulation failed. \nMessage: Transaction simulation failed: Error processing Instruction 4: custom program error: 0x19. \nLogs: []"); }
    const need = new Set(tx.instructions.flatMap((ix) => ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())));
    need.add(signers[0].publicKey.toBase58());
    const missing = [...need].filter((k) => !signers.some((s) => s.publicKey.toBase58() === k));
    if (missing.length) throw new Error(`Signature verification failed: missing ${missing[0]}`);
    tx.feePayer = signers[0].publicKey;
    tx.recentBlockhash = b.svm.latestBlockhash();
    tx.sign(...signers); // throws on an extra signer, same as web3.js
    const r: any = b.svm.sendTransaction(tx);
    b.svm.expireBlockhash();
    if (typeof r.err === "function") {
      const m = /Custom\((\d+)\)/.exec(r.toString());
      throw new Error(m ? `${HadronError[Number(m[1])]}(${m[1]})` : r.toString().slice(0, 300));
    }
    await (globalThis as any).__afterTx?.();
    return "sig" + Math.random().toString(36).slice(2, 10);
  }
  return { ...real, Connection, sendAndConfirmTransaction };
});

interface Ctx { b: Bench; mintX: PublicKey; mintY: PublicKey; sol: boolean; dec: { base: number; quote: number }; logs: string[] }

// most USDC tests: TOKEN at 150, ±10%, curve 0.6, 10 bps, $1,000
const USDC_CONFIG = (t: string) => t
  .replace("below: 15,", "below: 10,").replace("above: 15,", "above: 10,")
  .replace('shape: "spot" as', 'shape: "curve" as').replace("concentration: 0.5,", "concentration: 0.6,")
  .replace("spreadBps: 50,", "spreadBps: 10,");

function setup(opts: { sol?: boolean; config?: (t: string) => string; baseDecimals?: number; baseTokens?: bigint } = {}): Ctx {
  const b = bench(300); // some protocol fee so takers pay one, the rate doesn't matter
  g.__b = b; g.__afterTx = undefined; g.__failSims = 0;
  const sol = !!opts.sol;
  const mintX = Keypair.generate().publicKey;
  const decX = opts.baseDecimals ?? 9;
  plantMint(b, mintX, decX);
  let mintY: PublicKey;
  if (sol) {
    mintY = NATIVE_MINT;
    const data = Buffer.alloc(MintLayout.span);
    MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 0n, decimals: 9, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, data);
    b.svm.setAccount(NATIVE_MINT, { lamports: 1_000_000_000, data, owner: TOKEN_PROGRAM_ID, executable: false });
  } else {
    mintY = Keypair.generate().publicKey;
    plantMint(b, mintY, 6);
    plantTokens(b, mintY, b.admin.publicKey, 100_000n * 10n ** 6n);
    plantTokens(b, mintY, b.trader.publicKey, 10n ** 20n);
  }
  plantTokens(b, mintX, b.admin.publicKey, (opts.baseTokens ?? 1_000n) * 10n ** BigInt(decX));
  plantTokens(b, mintX, b.trader.publicKey, 10n ** 20n);

  fs.mkdirSync(RUNS, { recursive: true });
  EX = path.join(RUNS, `run-${process.pid}-${++runs}`);
  fs.rmSync(EX, { recursive: true, force: true });
  fs.mkdirSync(EX);
  fs.cpSync(path.join(ROOT, "src"), path.join(EX, "src"), { recursive: true });
  let cfg = fs.readFileSync(path.join(ROOT, "config.ts"), "utf8").replace("PASTE_YOUR_TOKEN_MINT_HERE", mintX.toBase58())
    .replace('QUOTE_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"', `QUOTE_MINT = "${mintY.toBase58()}"`);
  if (sol) cfg = cfg.replace('quote: "USDC"', 'quote: "SOL"').replace("DEPOSIT_VALUE = 1_000", "DEPOSIT_VALUE = 5");
  fs.writeFileSync(path.join(EX, "config.ts"), (opts.config ?? ((t) => t))(cfg));
  fs.writeFileSync(path.join(EX, "admin-keypair.json"), JSON.stringify([...b.admin.secretKey]));
  process.env.RPC_URL = "http://litesvm";
  process.env.KEYPAIR = path.join(EX, "admin-keypair.json");
  return { b, mintX, mintY, sol, dec: { base: decX, quote: sol ? 9 : 6 }, logs: [] };
}

// edit config.ts like a user would (in a fresh copy, see the note at the top)
function editConfig(edit: (t: string) => string) {
  const next = path.join(RUNS, `run-${process.pid}-${++runs}`);
  fs.cpSync(EX, next, { recursive: true });
  fs.writeFileSync(path.join(next, "config.ts"), edit(fs.readFileSync(path.join(EX, "config.ts"), "utf8")));
  process.env.KEYPAIR = path.join(next, "admin-keypair.json");
  EX = next;
}

// like `npm run <cmd> -- <args>`. market is the price it sees, or a comma separated sequence
async function run(c: Ctx, cmd: string, args: string[] = [], market: number | string = c.sol ? 0.5 : 150) {
  vi.resetModules();
  delete process.env.MARKET_PRICE; delete process.env.MARKET_PRICE_SEQUENCE;
  if (typeof market === "number") process.env.MARKET_PRICE = String(market); else process.env.MARKET_PRICE_SEQUENCE = market;
  process.argv = ["node", cmd, ...args];
  const out: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...a) => { out.push(a.join(" ")); });
  try { await import(/* @vite-ignore */ path.join(EX, "src", "commands", `${cmd}.ts`)); }
  finally { spy.mockRestore(); }
  c.logs.push(`$ ${cmd} ${args.join(" ")}`, ...out);
  return out.join("\n");
}

const saved = () => JSON.parse(fs.readFileSync(path.join(EX, "pool.json"), "utf8"));
async function poolOf(c: Ctx) {
  const pool = await Hadron.load(c.b.connection, new PublicKey(saved().poolAddress), { decimals: c.dec });
  return pool;
}
const snap = async (c: Ctx) => (await poolOf(c)).snapshot();

// taker trade: buy spends `amount` quote, sell sells `amount` TOKEN. Returns the output or the error
async function trade(c: Ctx, side: "buy" | "sell", amount: number): Promise<number | string> {
  const pool = await poolOf(c), trader = c.b.trader;
  const isX = side === "sell";
  const amountIn = toAtoms(amount, isX ? c.dec.base : c.dec.quote);
  const pre: any[] = [];
  if (c.sol && !isX) pre.push(...wrapSolInstructions(trader.publicKey, amountIn));
  if (c.sol && isX) pre.push(createWsolAtaInstruction(trader.publicKey));
  const outMint = isX ? c.mintY : c.mintX;
  const outAta = getAssociatedTokenAddressSync(outMint, trader.publicKey, true);
  const before = tokenBalance(c.b, outAta);
  const r = await c.b.sendAs([...pre, pool.swap(trader.publicKey, { isX, amountIn, minOut: 0n })], [trader]);
  if (r !== "ok") return r;
  return Number(tokenBalance(c.b, outAta) - before) / 10 ** (isX ? c.dec.quote : c.dec.base);
}
const buyAt = async (c: Ctx, q: number) => { const got = await trade(c, "buy", q); return typeof got === "number" ? q / got : got; };
const sellAt = async (c: Ctx, tokens: number) => { const got = await trade(c, "sell", tokens); return typeof got === "number" ? got / tokens : got; };
// buy then sell straight back, must never profit. Returns back / in
async function roundTrip(c: Ctx, q: number) {
  const got = (await trade(c, "buy", q)) as number;
  expect(typeof got).toBe("number");
  const back = (await trade(c, "sell", Math.floor(got * 1e9) / 1e9)) as number;
  expect(typeof back).toBe("number");
  expect(back).toBeLessThan(q);
  return back / q;
}
const askNow = async (c: Ctx) => {
  const pool = await poolOf(c), s = await pool.snapshot();
  const total = s.balances.base * (s.rangePrice ?? s.price) + s.balances.quote;
  return (await pool.preview([])).book.find((l) => l.side === "ask" && l.quote >= total * 1e-4)?.price ?? NaN;
};
const admin = (c: Ctx) => c.b.admin.publicKey;
const wallet = (c: Ctx, mint: PublicKey) => tokenBalance(c.b, getAssociatedTokenAddressSync(mint, admin(c), true));

describe("the example's commands, on the deployed program", () => {
  beforeEach(() => { vi.restoreAllMocks(); });

  it("TOKEN/USDC: open at the market, both ways, close bids, sell up only, reopen at the market, exit", async () => {
    const c = setup({ config: USDC_CONFIG });
    await run(c, "create-pool");
    expect((await snap(c)).state).toBe(PoolState.RejectSwaps);
    expect(String(await buyAt(c, 10))).toMatch(/\(\d+\)/);

    await run(c, "open-range");
    await expect(run(c, "open-range")).rejects.toThrow(/already open/);
    let s = await snap(c);
    expect(s.state).toBe(PoolState.Initialized);
    expect(Math.abs(s.rangePrice! / 150 - 1)).toBeLessThan(1e-6);
    expect(saved().range.low).toBeCloseTo(135, 6); expect(saved().range.high).toBeCloseTo(165, 6);
    const b0 = (await buyAt(c, 20)) as number, s0 = (await sellAt(c, 0.1)) as number;
    expect(b0).toBeGreaterThan(150); expect(b0).toBeLessThan(150 * 1.002);
    expect(s0).toBeLessThan(150); expect(s0).toBeGreaterThan(150 * 0.998);
    expect(await run(c, "status")).toMatch(/trading both ways/);

    const before = await poolOf(c);
    expect(await run(c, "close-bids")).toMatch(/Bids closed/);
    expect(await run(c, "close-bids")).toMatch(/already closed/);
    const after = await poolOf(c);
    expect(after.getActiveCurves().priceBid.numPoints).toBe(0);
    expect(after.getActiveCurves().riskAsk).toEqual(before.getActiveCurves().riskAsk); // the asks are exactly what they were
    expect(String(await sellAt(c, 0.1))).toMatch(/PrefabSlotNotInitialized\(25\)/);

    const rally: number[] = [];
    for (let i = 0; i < 6; i++) rally.push((await buyAt(c, 60)) as number);
    for (let i = 1; i < rally.length; i++) expect(rally[i]).toBeGreaterThan(rally[i - 1]);
    const top = rally[rally.length - 1];
    expect(top).toBeGreaterThan(152);
    expect(String(await sellAt(c, 0.5))).toMatch(/\(25\)/); // a dip: nothing is bought back
    expect((await buyAt(c, 1)) as number).toBeGreaterThanOrEqual(top * 0.999); // and the ask doesn't come down
    const st = await run(c, "status");
    expect(st).toMatch(/bids closed, selling only/); expect(st).toMatch(/traded  sold/);

    await expect(run(c, "reopen-bids", ["170"], 148)).rejects.toThrow(/more than 5% from the market/);
    await run(c, "reopen-bids", [], 148); // at the market: below the high the pool sold up to
    s = await snap(c);
    expect(Math.abs(s.rangePrice! / 148 - 1)).toBeLessThan(1e-4);
    const sellBack = (await sellAt(c, 0.05)) as number;
    expect(sellBack).toBeLessThan(148); expect(sellBack).toBeGreaterThan(148 * 0.998);
    expect(await run(c, "status", [], 148)).toMatch(/trading both ways/);

    await run(c, "close-bids");
    const { raw } = await snap(c);
    const [wX, wY] = [wallet(c, c.mintX), wallet(c, c.mintY)];
    await run(c, "exit");
    expect(wallet(c, c.mintX) - wX).toBe(raw.vaultX);
    expect(wallet(c, c.mintY) - wY).toBe(raw.vaultY);
    expect(fs.readdirSync(EX).some((f) => /^pool\..+\.closed\.json$/.test(f))).toBe(true);
  }, 120_000);

  it("opens at a price read a moment before going live: shifts up to 1%, re-centres past it", async () => {
    // the market moves 0.8% while the range is written: one transaction moves it and opens
    let c = setup({ config: USDC_CONFIG });
    await run(c, "create-pool");
    await run(c, "open-range", [], "150,151.2");
    let s = await snap(c);
    expect(s.state).toBe(PoolState.Initialized);
    expect(Math.abs(s.rangePrice! / 151.2 - 1)).toBeLessThan(2e-4);
    expect(saved().range.low).toBeCloseTo(135 * 1.008, 3); expect(saved().range.high).toBeCloseTo(165 * 1.008, 3);
    for (const q of [5, 20, 200]) await roundTrip(c, q);

    // it moves 3.3%: re-centred (swaps still off), then opened
    c = setup({ config: USDC_CONFIG });
    await run(c, "create-pool");
    expect(await run(c, "open-range", [], "150,155,155")).toMatch(/re-centring/);
    s = await snap(c);
    expect(s.state).toBe(PoolState.Initialized);
    expect(Math.abs(s.rangePrice! / 155 - 1)).toBeLessThan(2e-4);
    expect(saved().range.low).toBeCloseTo(139.5, 3); expect(saved().range.high).toBeCloseTo(170.5, 3);

    // --paused, then resume at the market; a price more than 1% away is refused
    c = setup({ config: USDC_CONFIG });
    await run(c, "create-pool");
    await run(c, "open-range", ["--paused"]);
    expect((await snap(c)).state).toBe(PoolState.RejectSwaps);
    await expect(run(c, "resume", ["155"])).rejects.toThrow(/more than 1%/);
    expect((await snap(c)).state).toBe(PoolState.RejectSwaps);
    await run(c, "resume", ["market"], 150.9);
    s = await snap(c);
    expect(s.state).toBe(PoolState.Initialized);
    expect(Math.abs(s.rangePrice! / 150.9 - 1)).toBeLessThan(2e-4);
    for (const q of [5, 50]) await roundTrip(c, q);
  }, 120_000);

  it("live changes trading both ways: widen, re-centre, add, remove, pause/resume; status P&L ignores your own moves", async () => {
    const c = setup({ config: USDC_CONFIG });
    await run(c, "create-pool");
    await run(c, "open-range");
    expect(await run(c, "status")).toMatch(/traded  nothing yet/);
    await trade(c, "buy", 100); await trade(c, "sell", 0.3);
    const p0 = (await snap(c)).rangePrice!;
    const traded0 = (await run(c, "status")).split("\n").find((l) => l.startsWith("traded"));

    editConfig((t) => t.replace("below: 10,", "below: 20,").replace("above: 10,", "above: 20,"));
    await run(c, "update-range", [], p0);
    let s = await snap(c);
    expect(Math.abs(s.rangePrice! / p0 - 1)).toBeLessThan(1e-4);
    expect(saved().range.low).toBeCloseTo(p0 * 0.8, 2); expect(saved().range.high).toBeCloseTo(p0 * 1.2, 2);
    expect(s.rangeOffCurve!).toBeGreaterThanOrEqual(0);
    await roundTrip(c, 50);

    await expect(run(c, "update-range", ["500"])).rejects.toThrow(/more than 5% from the market/);
    await run(c, "update-range", ["147"], 148);
    s = await snap(c);
    expect(Math.abs(s.rangePrice! / 147 - 1)).toBeLessThan(1e-4);

    // add and remove: holdings move by the right amounts, the price doesn't, and status's "traded" line doesn't change
    const t1 = (await run(c, "status", [], 147)).split("\n").find((l) => l.startsWith("traded"));
    s = await snap(c);
    const pA = s.rangePrice!, b0 = s.balances;
    await expect(run(c, "add", ["10000000"])).rejects.toThrow(/Your wallet has/);
    await run(c, "add", ["300"]);
    s = await snap(c);
    expect(Math.abs((s.balances.base - b0.base) * pA + (s.balances.quote - b0.quote) - 300)).toBeLessThan(3);
    expect(Math.abs(s.rangePrice! / pA - 1)).toBeLessThan(1e-4);
    const { raw } = s;
    const [wX, wY] = [wallet(c, c.mintX), wallet(c, c.mintY)];
    await run(c, "remove", ["25"]);
    expect(wallet(c, c.mintX) - wX).toBe((raw.vaultX * 2500n) / 10_000n);
    expect(wallet(c, c.mintY) - wY).toBe((raw.vaultY * 2500n) / 10_000n);
    s = await snap(c);
    expect(Math.abs(s.rangePrice! / pA - 1)).toBeLessThan(1e-4);
    expect(s.rangeOffCurve!).toBeGreaterThanOrEqual(0);
    const t2 = (await run(c, "status", [], 147)).split("\n").find((l) => l.startsWith("traded"));
    expect(t2).toBe(t1);
    expect(traded0).toMatch(/traded  sold/);
    await roundTrip(c, 50);
    await expect(run(c, "remove", ["100"])).rejects.toThrow(/use exit/);

    await run(c, "pause");
    expect(String(await buyAt(c, 5))).toMatch(/\(\d+\)/);
    await run(c, "update-range", [], 147);
    expect((await snap(c)).state).toBe(PoolState.RejectSwaps); // a change while paused stays paused
    expect(await run(c, "pause")).toMatch(/already off/);
    await run(c, "resume");
    expect(typeof (await buyAt(c, 5))).toBe("number");
    await run(c, "exit");
  }, 120_000);

  it("live changes selling only: widen, take-profits, add (TOKEN only), remove; swaps on ⇒ bids closed after every transaction", async () => {
    const c = setup({ config: (t) => USDC_CONFIG(t).replace("DEPOSIT_VALUE = 1_000", "DEPOSIT_VALUE = 10_000") });
    await run(c, "create-pool");
    await run(c, "open-range");
    await run(c, "close-bids");
    let checked = 0;
    g.__afterTx = async () => {
      const p = await Hadron.load(c.b.connection, new PublicKey(saved().poolAddress), { decimals: c.dec });
      if ((await p.snapshot()).state === PoolState.Initialized) expect(p.getActiveCurves().priceBid.numPoints, "bids open while swaps on").toBe(0);
      checked++;
    };
    const rally: number[] = [];
    for (let i = 0; i < 6; i++) rally.push((await buyAt(c, 600)) as number);
    const lastStep = rally[5] - rally[4];

    // raise the top: the same ask, but each $ bought moves the price further (less TOKEN sold per step up)
    let a0 = await askNow(c);
    const p = (await snap(c)).rangePrice ?? a0;
    editConfig((t) => t.replace("above: 10,", "above: 26,"));
    await run(c, "update-range", [], p);
    let a1 = await askNow(c);
    expect(a1).toBeGreaterThanOrEqual(a0 * (1 - 1e-4)); expect(a1).toBeLessThan(a0 * (1 + 1e-3));
    expect(String(await sellAt(c, 0.1))).toMatch(/\(25\)/);
    const q1 = (await buyAt(c, 600)) as number, q2 = (await buyAt(c, 600)) as number;
    expect(q2 - q1).toBeGreaterThan(lastStep);

    // take profits: every USDC to the wallet, the ask where it was, still selling
    let s = await snap(c);
    const yBefore = s.raw.vaultY, wY = wallet(c, c.mintY);
    a0 = await askNow(c);
    await run(c, "take-profits");
    expect(wallet(c, c.mintY) - wY).toBe(yBefore);
    s = await snap(c);
    expect(s.raw.vaultY).toBe(0n);
    a1 = await askNow(c);
    expect(a1).toBeGreaterThanOrEqual(a0 * (1 - 1e-4)); expect(a1).toBeLessThan(a0 * (1 + 1e-3));
    const t1 = (await buyAt(c, 40)) as number, t2 = (await buyAt(c, 40)) as number;
    expect(t2).toBeGreaterThan(t1);

    // add $200 while selling only: TOKEN only
    s = await snap(c);
    const v = { x: s.raw.vaultX, y: s.raw.vaultY };
    a0 = await askNow(c);
    await run(c, "add", ["200"]);
    s = await snap(c);
    expect(s.raw.vaultY).toBe(v.y);
    expect((Number(s.raw.vaultX - v.x) / 1e9) * a0).toBeGreaterThan(195);
    expect(String(await sellAt(c, 0.1))).toMatch(/\(25\)/);
    await run(c, "remove", ["50"]);
    expect(String(await sellAt(c, 0.1))).toMatch(/\(25\)/);
    expect(typeof (await buyAt(c, 20))).toBe("number");

    // a change that stopped partway (bids rewritten open, swaps off): resume closes them before reopening
    g.__afterTx = undefined;
    const pool = await poolOf(c);
    const flat = pool.setCurve(admin(c), { side: Side.Bid, defaultInterpolation: Interpolation.Linear, sizeMode: SizeMode.Virtual, points: [{ amountIn: 0n, priceFactor: 1 }, { amountIn: 2n ** 64n - 1n, priceFactor: 1 }], slot: pool.curveMeta.activePriceBidSlot });
    expect(await c.b.sendAs([pool.setPoolState(admin(c), { newState: PoolState.RejectSwaps }), flat], [c.b.admin])).toBe("ok");
    expect(await run(c, "status")).toMatch(/bids are open/);
    await run(c, "resume");
    expect((await poolOf(c)).getActiveCurves().priceBid.numPoints).toBe(0);
    expect(String(await sellAt(c, 0.1))).toMatch(/\(25\)/);
    expect(checked).toBeGreaterThan(10);
    await run(c, "exit");
  }, 120_000);

  it("TOKEN/SOL: wraps SOL in, trades both ways, sells only, adds, removes, takes profits, exits with SOL back and no wSOL left", async () => {
    const c = setup({ sol: true });
    const wsol = getAssociatedTokenAddressSync(NATIVE_MINT, admin(c));
    const lamports = () => c.b.svm.getBalance(admin(c))!;
    const FEES = 1_000_000n; // 0.001 SOL: a change's own transaction fees
    await run(c, "create-pool");
    const sol0 = lamports();
    await run(c, "open-range");
    let s = await snap(c);
    expect(s.state).toBe(PoolState.Initialized);
    expect(Math.abs(s.rangePrice! / 0.5 - 1)).toBeLessThan(1e-6);
    expect(s.balances.base * 0.5 + s.balances.quote).toBeGreaterThan(4.99); // 5 SOL of value went in
    expect(Number(sol0 - lamports()) / 1e9).toBeGreaterThan(s.balances.quote); // the SOL side came from the wallet's SOL
    await roundTrip(c, 0.2);
    await run(c, "close-bids");
    expect(String(await sellAt(c, 1))).toMatch(/\(25\)/);
    for (let i = 0; i < 3; i++) await buyAt(c, 0.3);

    await run(c, "add", ["1"]); // 1 SOL of TOKEN, selling only
    s = await snap(c);
    const solBeforeRemove = lamports(), yRemoved = (s.raw.vaultY * 2500n) / 10_000n;
    await run(c, "remove", ["25"]);
    expect(c.b.svm.getAccount(wsol)).toBeNull(); // unwrapped
    expect(lamports() - solBeforeRemove).toBeGreaterThan(yRemoved - FEES); // the SOL came back (less the change's fees)
    s = await snap(c);
    const yTaken = s.raw.vaultY, solBeforeTake = lamports();
    await run(c, "take-profits");
    expect(c.b.svm.getAccount(wsol)).toBeNull();
    expect(lamports() - solBeforeTake).toBeGreaterThan(yTaken - FEES);
    expect((await snap(c)).raw.vaultY).toBe(0n);
    expect(typeof (await buyAt(c, 0.2))).toBe("number"); // still selling
    expect(await run(c, "status")).toMatch(/SOL/);

    s = await snap(c);
    const solBeforeExit = lamports(), x0 = wallet(c, c.mintX);
    await run(c, "exit");
    expect(c.b.svm.getAccount(wsol)).toBeNull();
    expect(lamports() - solBeforeExit).toBeGreaterThan(s.raw.vaultY); // its SOL, plus the pool's rent (far more than the fees)
    expect(wallet(c, c.mintX) - x0).toBe(s.raw.vaultX);
  }, 120_000);

  it("send: a group whose RPC check fails (nothing sent) is tried again; three in a row gives up and changes nothing", async () => {
    const c = setup({ config: USDC_CONFIG });
    await run(c, "create-pool");
    g.__failSims = 1;
    expect(await run(c, "open-range")).toMatch(/nothing was sent, trying again/);
    expect((await snap(c)).state).toBe(PoolState.Initialized);
    g.__failSims = 3;
    await expect(run(c, "pause")).rejects.toThrow(/Simulation failed/);
    expect((await snap(c)).state).toBe(PoolState.Initialized);
    g.__failSims = 0;
  }, 120_000);

  // regression: open-range used to size the opening range off 1 TOKEN + 1 USDC, which at memecoin prices is
  // basically all USDC, so it wrote a bid-only range. Hit this live on a $0.00007 token.
  for (const [quoteName, sol, P, buy, sell] of [["USDC", false, 0.0000674, 20, 100_000], ["SOL", true, 0.0000009, 0.1, 100_000]] as const) {
    it(`a memecoin priced in ${quoteName} (${P}, 6 decimals) opens with both sides`, async () => {
      const c = setup({ sol, baseDecimals: 6, baseTokens: 100_000_000n });
      await run(c, "create-pool", [], P);
      await run(c, "open-range", [], P);
      const s = await snap(c);
      expect(s.state).toBe(PoolState.Initialized);
      expect(Math.abs(s.rangePrice! / P - 1)).toBeLessThan(1e-4);
      const value = s.balances.base * P + s.balances.quote;
      expect(value).toBeGreaterThan((sol ? 5 : 1000) * 0.99);
      expect(s.balances.base * P / value).toBeGreaterThan(0.3); // TOKEN to sell up the range
      expect(s.balances.quote / value).toBeGreaterThan(0.3);    // and quote to bid with
      expect(Math.abs(saved().range.low / (P * 0.85) - 1)).toBeLessThan(1e-4); expect(Math.abs(saved().range.high / (P * 1.15) - 1)).toBeLessThan(1e-4);
      const b0 = (await buyAt(c, buy)) as number, s0 = (await sellAt(c, sell)) as number;
      expect(b0).toBeGreaterThan(P); expect(b0).toBeLessThan(P * 1.01);
      expect(s0).toBeLessThan(P); expect(s0).toBeGreaterThan(P * 0.99);
      await run(c, "close-bids", [], P);
      expect(String(await sellAt(c, sell))).toMatch(/\(25\)/);
      const r1 = (await buyAt(c, buy * 5)) as number, r2 = (await buyAt(c, buy * 5)) as number;
      expect(r2).toBeGreaterThan(r1);
      await run(c, "exit", [], P);
    }, 120_000);
  }

  it("exit closes a pool that never opened: right after create, and with its range written but swaps off", async () => {
    let c = setup({ config: USDC_CONFIG });
    await run(c, "create-pool");
    expect(await run(c, "exit")).toMatch(/already withdrawn|Closed/);
    expect(fs.readdirSync(EX).some((f) => /^pool\..+\.closed\.json$/.test(f))).toBe(true);

    c = setup({ config: USDC_CONFIG });
    await run(c, "create-pool");
    await run(c, "open-range", ["--paused"]);
    const { raw } = await snap(c);
    const [wX, wY] = [wallet(c, c.mintX), wallet(c, c.mintY)];
    await run(c, "exit");
    expect(wallet(c, c.mintX) - wX).toBe(raw.vaultX);
    expect(wallet(c, c.mintY) - wY).toBe(raw.vaultY);
  }, 120_000);
});
