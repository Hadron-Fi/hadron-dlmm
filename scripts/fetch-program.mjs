// Downloads the deployed Hadron program to test/hadron.so for the LiteSVM tests.
// Uses RPC_URL if it's set, otherwise public mainnet.
//
// Programdata is a 45 byte header, the ELF, then zero padding. We cut at the end of the section header table
// (e_shoff + e_shentsize * e_shnum). Don't just strip trailing zeros, that can eat into the table and
// LiteSVM won't load the program.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { PublicKey } from "@solana/web3.js";

const RPC = process.env.RPC_URL || "https://api.mainnet-beta.solana.com";
const PROGRAM = "HADRoNbLovyqhCsocfYQYB7QdfCAAinN9HTePvBCVDQ8";

async function account(address) {
  const r = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getAccountInfo", params: [address, { encoding: "base64" }] }) });
  const v = (await r.json()).result?.value;
  if (!v) throw new Error(`no account ${address} on ${RPC}`);
  return Buffer.from(v.data[0], "base64");
}

const program = await account(PROGRAM);           // [u32 tag = 2][programdata address]
const programData = new PublicKey(program.subarray(4, 36)).toBase58();
const data = await account(programData);          // [u32 tag = 3][u64 slot][33 byte option<authority>]
const elf = data.subarray(45);
if (elf.readUInt32BE(0) !== 0x7f454c46) throw new Error("not an ELF after the 45-byte header");
const end = Number(elf.readBigUInt64LE(0x28)) + elf.readUInt16LE(0x3a) * elf.readUInt16LE(0x3c);
const so = elf.subarray(0, end);
mkdirSync(new URL("../test/", import.meta.url), { recursive: true });
writeFileSync(new URL("../test/hadron.so", import.meta.url), so);
console.log(`test/hadron.so: ${so.length} bytes, sha256 ${createHash("sha256").update(so).digest("hex")} (programdata ${programData})`);
