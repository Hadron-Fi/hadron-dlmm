// TOKEN/SOL support. Pools hold wSOL, so SOL gets wrapped before deposits and unwrapped after withdrawals.
import { NATIVE_MINT, createCloseAccountInstruction, getAssociatedTokenAddressSync } from "@solana/spl-token";
import { createWsolAtaInstruction, wrapSolInstructions } from "@hadron-fi/sdk-v2";
import { admin, base, connection, quote, send, toTokens, type Token } from "./chain";

export const SOL_RESERVE = 50_000_000n; // 0.05 SOL always left in the wallet for fees and rent

export const isSol = (t: Token) => t.mint.equals(NATIVE_MINT);
export const poolHasSol = isSol(base) || isSol(quote);
const wsolAta = () => getAssociatedTokenAddressSync(NATIVE_MINT, admin.publicKey);

async function tokenBalance(t: Token) {
  const ata = getAssociatedTokenAddressSync(t.mint, admin.publicKey, false, t.tokenProgram);
  const b = await connection.getTokenAccountBalance(ata).catch(() => null);
  return BigInt(b?.value.amount ?? 0);
}

// Spendable atoms. For SOL that's wSOL plus native SOL above the reserve.
export async function available(t: Token) {
  if (!isSol(t)) return tokenBalance(t);
  const lamports = BigInt(await connection.getBalance(admin.publicKey));
  return (await tokenBalance(t)) + (lamports > SOL_RESERVE ? lamports - SOL_RESERVE : 0n);
}

export async function checkWallet(amountX: bigint, amountY: bigint, symbols: { base: string; quote: string }) {
  for (const [t, need, symbol] of [[base, amountX, symbols.base], [quote, amountY, symbols.quote]] as const) {
    const have = await available(t);
    if (have < need) throw new Error(`Your wallet has ${toTokens(have, t.decimals)} ${symbol} to put in${isSol(t) ? " (keeping 0.05 SOL for fees)" : ""}; this needs ${toTokens(need, t.decimals)}`);
  }
}

// wraps just the shortfall, in its own tx
export async function wrapFor(amountX: bigint, amountY: bigint) {
  const need = (isSol(base) ? amountX : 0n) + (isSol(quote) ? amountY : 0n);
  if (need === 0n) return;
  const held = await tokenBalance(isSol(base) ? base : quote);
  if (need > held) await send([wrapSolInstructions(admin.publicKey, need - held)], [admin]);
}

// withdrawals pay into the wSOL account, so it has to exist first
export async function readyForWithdraw() {
  if (poolHasSol && !(await connection.getAccountInfo(wsolAta()))) await send([createWsolAtaInstruction(admin.publicKey)], [admin]);
}

// closing the wSOL account hands everything back as SOL
export async function unwrap() {
  if (!poolHasSol || !(await connection.getAccountInfo(wsolAta()))) return;
  await send([createCloseAccountInstruction(wsolAta(), admin.publicKey, admin.publicKey)], [admin]);
}
