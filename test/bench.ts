// Local LiteSVM chain with the deployed Hadron program (test/hadron.so, see npm run fetch-program), a fee
// config, test mints and funded keys. Nothing here touches mainnet.
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { LiteSVM, FeatureSet } from "litesvm";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { AccountLayout, MintLayout, NATIVE_MINT, TOKEN_PROGRAM_ID, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { FEE_CONFIG_SIZE, HADRON_PROGRAM_ID, Hadron, HadronError, PoolState, getFeeConfigAddress, priceToQ32, toAtoms } from "@hadron-fi/sdk-v2";
import type { Decimals, PoolSetup } from "@hadron-fi/sdk-v2";

export const SO = process.env.HADRON_SO ?? fileURLToPath(new URL("./hadron.so", import.meta.url));
if (!fs.existsSync(SO)) throw new Error("test/hadron.so is missing: run npm run fetch-program first");

export interface Bench {
  svm: LiteSVM; connection: Connection;
  payer: Keypair; admin: Keypair; crank: Keypair; trader: Keypair; monitor: Keypair; feeRecipient: PublicKey;
  sendAs(ixs: TransactionInstruction[] | TransactionInstruction[][], signers: Keypair[]): Promise<string>;
  send(ixs: TransactionInstruction[] | TransactionInstruction[][], signers?: Keypair[]): Promise<string>;
  warp(slots: number): void;
  slot(): bigint;
}

function errorName(text: string): string {
  const m = /Custom\((\d+)\)/i.exec(text);
  if (m) { const n = Number(m[1]); return `${HadronError[n] ?? "Custom"}(${n})`; }
  return text.slice(0, 200);
}

export function bench(feePpm = 0): Bench {
  const svm = LiteSVM.default().withFeatureSet(FeatureSet.allEnabled()).withSigverify(false).withBuiltins().withSysvars().withDefaultPrograms().withLamports(1_000_000_000_000_000n);
  svm.addProgramFromFile(HADRON_PROGRAM_ID, SO);
  svm.warpToSlot(380_000_000n); // mainnet-like: a new pool's creation price is recorded at slot 0, so it's stale from birth
  const payer = Keypair.generate(), admin = Keypair.generate(), crank = Keypair.generate(), trader = Keypair.generate(), feeAdmin = Keypair.generate(), monitor = Keypair.generate();
  const feeRecipient = Keypair.generate().publicKey;
  for (const k of [payer, admin, crank, trader, monitor]) svm.airdrop(k.publicKey, 1_000_000_000_000n);
  const [feePda, bump] = getFeeConfigAddress(HADRON_PROGRAM_ID);
  const fee = Buffer.alloc(FEE_CONFIG_SIZE);
  fee[0] = 1; fee.writeUInt32LE(feePpm, 1); fee[5] = bump; fee[6] = 2; // V2, our own fee admin
  feeAdmin.publicKey.toBuffer().copy(fee, 8); feeRecipient.toBuffer().copy(fee, 40);
  svm.setAccount(feePda, { lamports: 1_000_000_000, data: fee, owner: HADRON_PROGRAM_ID, executable: false });

  const info = (k: PublicKey) => { const a = svm.getAccount(k); return a ? { data: Buffer.from(a.data), owner: new PublicKey(a.owner), lamports: Number(a.lamports), executable: a.executable } : null; };
  const connection = {
    getAccountInfo: async (k: PublicKey) => info(k),
    getBalance: async (k: PublicKey) => Number(svm.getBalance(k) ?? 0n),
    getTokenAccountBalance: async (k: PublicKey) => {
      const a = svm.getAccount(k);
      if (!a) throw new Error("could not find account");
      return { value: { amount: AccountLayout.decode(Buffer.from(a.data).subarray(0, 165)).amount.toString() } };
    },
    getMultipleAccountsInfo: async (ks: PublicKey[]) => ks.map(info),
    getSlot: async () => Number(svm.getClock().slot),
    getEpochInfo: async () => ({ epoch: Number(svm.getClock().epoch) }),
    getLatestBlockhash: async () => ({ blockhash: svm.latestBlockhash(), lastValidBlockHeight: 0 }),
    simulateTransaction: async (tx: { message: { recentBlockhash: string } }) => {
      tx.message.recentBlockhash = svm.latestBlockhash();
      const r: any = svm.simulateTransaction(tx as never);
      const meta = r.meta();
      const err = typeof r.err === "function" ? (() => { const m = /Custom\((\d+)\)/.exec(String(r.err())); const i = /index: (\d+)|\((\d+),/.exec(String(r.err())); return m ? { InstructionError: [Number(i?.[1] ?? i?.[2] ?? 0), { Custom: Number(m[1]) }] } : { other: String(r.err()) }; })() : null;
      return { value: { err, unitsConsumed: Number(meta.computeUnitsConsumed()), logs: meta.logs() } };
    },
  } as unknown as Connection;

  const all = [payer, admin, crank, trader, monitor];
  const self = {
    svm, connection, payer, admin, crank, trader, monitor, feeRecipient,
    // first signer pays. Missing signers fail like they would on a real cluster
    async sendAs(ixs: TransactionInstruction[] | TransactionInstruction[][], signers: Keypair[]) {
      const groups = Array.isArray(ixs[0]) ? (ixs as TransactionInstruction[][]) : [ixs as TransactionInstruction[]];
      for (let i = 0; i < groups.length; i++) {
        const need = new Set(groups[i].flatMap((ix) => ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())));
        const have = new Set(signers.map((k) => k.publicKey.toBase58()));
        const missing = [...need].filter((k) => !have.has(k));
        if (missing.length) return `group ${i + 1}/${groups.length}: missing signer ${missing.map((k) => k.slice(0, 6)).join(", ")}`;
        const tx = new Transaction().add(...groups[i]);
        tx.feePayer = signers[0].publicKey; tx.recentBlockhash = svm.latestBlockhash();
        tx.sign(...signers.filter((s, j) => j === 0 || need.has(s.publicKey.toBase58())));
        const r: any = svm.sendTransaction(tx);
        svm.expireBlockhash();
        if (typeof r.err === "function") return `group ${i + 1}/${groups.length}: ${errorName(r.toString())}`;
      }
      return "ok";
    },
    async send(ixs: TransactionInstruction[] | TransactionInstruction[][], signers: Keypair[] = all) {
      const groups = Array.isArray(ixs[0]) ? (ixs as TransactionInstruction[][]) : [ixs as TransactionInstruction[]];
      for (let i = 0; i < groups.length; i++) {
        const tx = new Transaction().add(...groups[i]);
        tx.feePayer = payer.publicKey; tx.recentBlockhash = svm.latestBlockhash();
        const want = new Set(groups[i].flatMap((ix) => ix.keys.filter((k) => k.isSigner).map((k) => k.pubkey.toBase58())));
        tx.sign(payer, ...signers.filter((s) => s !== payer && want.has(s.publicKey.toBase58())));
        const r: any = svm.sendTransaction(tx);
        svm.expireBlockhash();
        if (typeof r.err === "function") return `group ${i + 1}/${groups.length}: ${errorName(r.toString())}`;
      }
      return "ok";
    },
    warp(slots: number) { svm.warpToSlot(svm.getClock().slot + BigInt(slots)); },
    slot() { return svm.getClock().slot; },
  };
  return self as Bench;
}

export function plantMint(b: Bench, mint: PublicKey, decimals: number) {
  const data = Buffer.alloc(MintLayout.span);
  MintLayout.encode({ mintAuthorityOption: 1, mintAuthority: b.payer.publicKey, supply: 10n ** 30n, decimals, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, data);
  b.svm.setAccount(mint, { lamports: 1_000_000_000, data, owner: TOKEN_PROGRAM_ID, executable: false });
}
export function plantTokens(b: Bench, mint: PublicKey, owner: PublicKey, amount: bigint) {
  const ata = getAssociatedTokenAddressSync(mint, owner, true);
  const data = Buffer.alloc(AccountLayout.span);
  AccountLayout.encode({ mint, owner, amount, delegateOption: 0, delegate: PublicKey.default, state: 1, isNativeOption: 0, isNative: 0n, delegatedAmount: 0n, closeAuthorityOption: 0, closeAuthority: PublicKey.default }, data);
  b.svm.setAccount(ata, { lamports: 2_039_280, data, owner: TOKEN_PROGRAM_ID, executable: false });
  return ata;
}
export function tokenBalance(b: Bench, account: PublicKey): bigint {
  const a = b.svm.getAccount(account);
  return a ? AccountLayout.decode(Buffer.from(a.data)).amount : 0n;
}

export interface Made { pool: Hadron; mintX: PublicKey; mintY: PublicKey; dec: Decimals }

// Hadron.initialize with `setup`, same as create-pool, then load it
export async function makePool(b: Bench, o: { dec: Decimals; mid: number; maxCurvePoints?: number; maxPrefabSlots?: number; setup?: PoolSetup; quoting?: "crank" | "admin"; quoteNative?: boolean }): Promise<Made> {
  const mintX = Keypair.generate().publicKey, mintY = o.quoteNative ? NATIVE_MINT : Keypair.generate().publicKey;
  plantMint(b, mintX, o.dec.base);
  if (o.quoteNative) { if (!b.svm.getAccount(NATIVE_MINT)) { const data = Buffer.alloc(MintLayout.span); MintLayout.encode({ mintAuthorityOption: 0, mintAuthority: PublicKey.default, supply: 0n, decimals: 9, isInitialized: true, freezeAuthorityOption: 0, freezeAuthority: PublicKey.default }, data); b.svm.setAccount(NATIVE_MINT, { lamports: 1_000_000_000, data, owner: TOKEN_PROGRAM_ID, executable: false }); } }
  else plantMint(b, mintY, o.dec.quote);
  for (const owner of [b.admin.publicKey, b.trader.publicKey]) { plantTokens(b, mintX, owner, 10n ** 24n); if (!o.quoteNative) plantTokens(b, mintY, owner, 10n ** 24n); }
  const { instructions, poolAddress } = Hadron.initialize(b.payer.publicKey, {
    mintX, mintY, authority: b.admin.publicKey, initialMidpriceQ32: priceToQ32(o.mid, o.dec),
    maxCurvePoints: o.maxCurvePoints ?? 32, maxPrefabSlots: o.maxPrefabSlots ?? 2,
    setup: { ...(o.quoting === "admin" ? {} : { quotingAuthority: b.crank.publicKey }), feeRecipient: b.feeRecipient, ...(o.setup ?? {}) },
  });
  const r = await b.send(instructions);
  if (r !== "ok") throw new Error(`create: ${r}`);
  const pool = await Hadron.load(b.connection, poolAddress, { decimals: o.dec });
  return { pool, mintX, mintY, dec: o.dec };
}

// taker swap: output in tokens, or the error string
export async function swap(b: Bench, m: Made, side: "sell" | "buy", amount: number): Promise<number | string> {
  const isX = side === "sell";
  const amountIn = toAtoms(amount, isX ? m.dec.base : m.dec.quote);
  await m.pool.refetchStates();
  const ix = m.pool.swap(b.trader.publicKey, { isX, amountIn, minOut: 0n });
  const outAta = getAssociatedTokenAddressSync(isX ? m.mintY : m.mintX, b.trader.publicKey, true);
  const before = tokenBalance(b, outAta);
  const r = await b.send([ix], [b.trader]);
  if (r !== "ok") return r;
  const got = tokenBalance(b, outAta) - before;
  return Number(got) / 10 ** (isX ? m.dec.quote : m.dec.base);
}

export async function openPool(b: Bench, m: Made) {
  return b.send([m.pool.setPoolState(b.admin.publicKey, { newState: PoolState.Initialized })]);
}
export { fs };
