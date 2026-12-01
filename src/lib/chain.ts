import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { ComputeBudgetProgram, Connection, Keypair, PublicKey, Transaction, sendAndConfirmTransaction, type TransactionInstruction } from "@solana/web3.js";
import bs58 from "bs58";
import { priceToQ32, q32ToPrice } from "@hadron-fi/sdk-v2";
import { BASE_MINT, QUOTE_MINT } from "../../config";

if (!process.env.RPC_URL) throw new Error("Set RPC_URL in .env (copy .env.example to .env)");
export const connection = new Connection(process.env.RPC_URL, "confirmed");

// Owns the pool and signs everything. A range doesn't need a crank.
export const admin = loadKey(process.env.KEYPAIR ?? "~/.config/solana/id.json");

export interface Token { mint: PublicKey; tokenProgram: PublicKey; decimals: number }

// Token program and decimals come from chain, so Token-2022 mints work too.
async function mintInfo(address: string, name: string): Promise<Token> {
  let mint: PublicKey;
  try { mint = new PublicKey(address); } catch { throw new Error(`${name} in config.ts isn't a mint address: ${address}`); }
  const account = await connection.getAccountInfo(mint);
  if (!account) throw new Error(`${name} ${address} isn't on the cluster RPC_URL points at`);
  return { mint, tokenProgram: account.owner, decimals: account.data[44] }; // same offset in SPL and Token-2022
}
export const base = await mintInfo(BASE_MINT, "BASE_MINT");
export const quote = await mintInfo(QUOTE_MINT, "QUOTE_MINT");
export const decimals = { base: base.decimals, quote: quote.decimals };

// One tx per group, in order, each confirmed before the next.
export async function send(groups: TransactionInstruction[] | TransactionInstruction[][], signers: Keypair[]) {
  const list = (Array.isArray(groups[0]) ? groups : [groups]) as TransactionInstruction[][];
  const priority = ComputeBudgetProgram.setComputeUnitPrice({ microLamports: Number(process.env.PRIORITY_MICROLAMPORTS ?? 20_000) });
  for (const ixs of list) {
    // "Simulation failed" means the RPC rejected it before sending, usually because the node hasn't caught
    // up with the previous group yet. Safe to retry. Timeouts aren't retried, that tx could still land.
    for (let attempt = 0; ; attempt++) {
      try {
        const signature = await sendAndConfirmTransaction(connection, new Transaction().add(priority, ...ixs), signers);
        console.log("  sent", signature);
        break;
      } catch (e) {
        if (attempt >= 2 || !/Simulation failed/.test((e as Error).message)) throw e;
        console.log(`  the RPC's check failed (${(e as Error).message.split("\n")[1]?.trim() ?? "simulation"}); nothing was sent, trying again`);
        await new Promise((r) => setTimeout(r, 2_000));
      }
    }
  }
}

// Refuses a price that Q32 can't hold within 1bp at these decimals.
export function priceQ32(price: number) {
  const q = priceToQ32(price, decimals);
  if (Math.abs(q32ToPrice(q, decimals) / price - 1) > 1e-4) throw new Error(`${price} can't be posted within 1 bp at these decimals`);
  return q;
}

export const toTokens = (atoms: bigint, tokenDecimals: number) => Number(atoms) / 10 ** tokenDecimals;
export const fmt = (x: number, digits = 4) => x.toLocaleString("en-US", { maximumFractionDigits: digits });
// significant digits, otherwise memecoin prices print as 0
export const fmtPrice = (x: number) => x.toLocaleString("en-US", { maximumSignificantDigits: 6 });

// KEYPAIR can be a keypair file (CLI JSON array or base58) or a raw base58 secret key like Phantom exports.
function loadKey(value: string) {
  const v = value.trim();
  if (/^[1-9A-HJ-NP-Za-km-z]{80,90}$/.test(v)) return Keypair.fromSecretKey(bs58.decode(v));
  const text = readFileSync(v.replace(/^~(?=\/)/, homedir()), "utf8").trim();
  return Keypair.fromSecretKey(text.startsWith("[") ? Uint8Array.from(JSON.parse(text)) : bs58.decode(text));
}
