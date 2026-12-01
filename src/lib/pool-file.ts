// pool.json sits next to config.ts and remembers the pool between commands.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { PublicKey } from "@solana/web3.js";
import { Hadron } from "@hadron-fi/sdk-v2";
import { connection, decimals } from "./chain";

export const POOL_FILE = fileURLToPath(new URL("../../pool.json", import.meta.url));

export interface Saved {
  poolAddress: string;
  range?: { price: number; low: number; high: number }; // last range written
  opened?: { base: number; quote: number };              // balances right after open-range
  flows?: { base: number; quote: number };               // your own adds (+) and removes (-) since, so status can tell them apart from fills
  sellOnly?: boolean;                                    // set by close-bids, later changes keep the bids closed
}

export function readSaved(): Saved {
  if (!existsSync(POOL_FILE)) throw new Error("No pool.json: run create-pool first");
  return JSON.parse(readFileSync(POOL_FILE, "utf8"));
}
export const save = (patch: Partial<Saved>) => writeFileSync(POOL_FILE, JSON.stringify({ ...readSaved(), ...patch }, null, 2));

export function recordFlow(base: number, quote: number) {
  const f = readSaved().flows ?? { base: 0, quote: 0 };
  save({ flows: { base: f.base + base, quote: f.quote + quote } });
}

export async function loadPool() {
  return Hadron.load(connection, new PublicKey(readSaved().poolAddress), { decimals });
}
