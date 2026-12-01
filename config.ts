// Edit this file, nothing else.

// The token you're LPing.
export const BASE_MINT = "PASTE_YOUR_TOKEN_MINT_HERE";

// USDC. For a TOKEN/SOL pool use So11111111111111111111111111111111111111112 and set SYMBOLS.quote to "SOL".
export const QUOTE_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";

// only used in logs
export const SYMBOLS = { base: "TOKEN", quote: "USDC" };

// % below and above the market price at the moment the pool opens
export const RANGE = {
  below: 15,
  above: 15,
  shape: "spot" as "spot" | "curve" | "bidask" | "bins", // same idea as Meteora's Spot / Curve / Bid-Ask
  concentration: 0.5, // curve and bidask only. 0 = flat, 1 = tight around the price
  spreadBps: 50,      // your edge on every fill, stays in the pool
};

// Total deposit, in the quote token. open-range splits it between the two sides.
export const DEPOSIT_VALUE = 1_000;
