// Timeframe definitions and candle helpers for Stellar Horizon trade_aggregations (XLM/USDC).
export type Timeframe = "1m" | "5m" | "15m" | "1h" | "4h" | "1d";

export type Candle = { time: number; open: number; high: number; low: number; close: number };

export const TIMEFRAMES: { id: Timeframe; label: string; horizonMs: number; fetchLimit: number; cacheMs: number }[] = [
  { id: "1m", label: "1m", horizonMs: 60_000, fetchLimit: 72, cacheMs: 15_000 },
  { id: "5m", label: "5m", horizonMs: 300_000, fetchLimit: 72, cacheMs: 15_000 },
  { id: "15m", label: "15m", horizonMs: 900_000, fetchLimit: 72, cacheMs: 30_000 },
  { id: "1h", label: "1h", horizonMs: 3_600_000, fetchLimit: 72, cacheMs: 60_000 },
  { id: "4h", label: "4h", horizonMs: 3_600_000, fetchLimit: 200, cacheMs: 60_000 },
  { id: "1d", label: "1D", horizonMs: 86_400_000, fetchLimit: 60, cacheMs: 60_000 },
];

export function parseTimeframe(raw: string | null): Timeframe {
  const lower = (raw ?? "").toLowerCase();
  const hit = TIMEFRAMES.find((t) => t.id === lower);
  return hit ? hit.id : "5m";
}

export type HorizonTradeAgg = {
  timestamp?: string;
  open?: string;
  high?: string;
  low?: string;
  close?: string;
};

/** Parses newest-first Horizon trade_aggregation records into chronological OHLC candles. */
export function parseHorizonCandles(records: HorizonTradeAgg[]): Candle[] {
  const out: Candle[] = [];
  for (const r of records) {
    const time = Number(r.timestamp);
    const open = Number(r.open);
    const high = Number(r.high);
    const low = Number(r.low);
    const close = Number(r.close);
    if (
      Number.isFinite(time) &&
      open > 0 &&
      high > 0 &&
      low > 0 &&
      close > 0 &&
      high >= low
    ) {
      out.push({ time, open, high, low, close });
    }
  }
  out.sort((a, b) => a.time - b.time);
  return out;
}

/** Rolls chronological candles up into fixed millisecond buckets (used to build 4h candles from 1h). */
export function aggregateCandles(candles: Candle[], bucketMs: number): Candle[] {
  if (candles.length === 0 || !(bucketMs > 0)) return [];
  const buckets = new Map<number, Candle>();
  for (const c of candles) {
    const start = Math.floor(c.time / bucketMs) * bucketMs;
    const prev = buckets.get(start);
    if (!prev) {
      buckets.set(start, { time: start, open: c.open, high: c.high, low: c.low, close: c.close });
    } else {
      prev.high = Math.max(prev.high, c.high);
      prev.low = Math.min(prev.low, c.low);
      prev.close = c.close;
    }
  }
  return Array.from(buckets.values()).sort((a, b) => a.time - b.time);
}
