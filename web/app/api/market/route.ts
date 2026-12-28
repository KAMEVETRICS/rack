// Live XLM/USDC candles (Stellar Horizon mainnet SDEX), 24h ticker (CoinGecko), and Blend v2 testnet reserve stats.
import { type BlendPoolStats, fetchBlendReserve } from "../../../lib/blend.ts";
import {
  type Candle,
  type HorizonTradeAgg,
  TIMEFRAMES,
  type Timeframe,
  aggregateCandles,
  parseHorizonCandles,
  parseTimeframe,
} from "../../../lib/candles.ts";

export type { Candle, Timeframe };

export type MarketSnapshot = {
  price: number | null;
  change24h: number | null;
  volume24h: number | null;
  candles: Candle[];
  candleSource: "Stellar DEX" | "CoinGecko";
  blend: BlendPoolStats | null;
  tf: Timeframe;
  updatedAt: number;
};

// Circle's mainnet USDC on Stellar for live XLM/USDC SDEX trade_aggregations.
const MAINNET_USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const SLOW_TTL_MS = 60_000;

type Ticker = { price: number | null; change24h: number | null; volume24h: number | null };

const candleCache = new Map<Timeframe, { candles: Candle[]; source: "Stellar DEX" | "CoinGecko"; expires: number }>();
let tickerCache: { data: Ticker; expires: number } | undefined;
let blendCache: { data: BlendPoolStats | null; expires: number } | undefined;

async function readTickerCached(now: number): Promise<Ticker> {
  if (tickerCache && tickerCache.expires > now) return tickerCache.data;
  try {
    const res = await fetch(
      "https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true",
      { cache: "no-store", headers: { accept: "application/json" }, signal: AbortSignal.timeout(6000) },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        stellar?: { usd?: unknown; usd_24h_change?: unknown; usd_24h_vol?: unknown };
      } | null;
      const xlm = json?.stellar;
      const fresh: Ticker = {
        price: typeof xlm?.usd === "number" && xlm.usd > 0 ? xlm.usd : null,
        change24h: typeof xlm?.usd_24h_change === "number" ? xlm.usd_24h_change : null,
        volume24h: typeof xlm?.usd_24h_vol === "number" && xlm.usd_24h_vol >= 0 ? xlm.usd_24h_vol : null,
      };
      if (fresh.price !== null) {
        tickerCache = { data: fresh, expires: now + SLOW_TTL_MS };
        return fresh;
      }
    }
  } catch {
    // Fall back to previous ticker or candle close below.
  }
  return tickerCache?.data ?? { price: null, change24h: null, volume24h: null };
}

async function readHorizonCandles(tf: Timeframe): Promise<Candle[]> {
  const spec = TIMEFRAMES.find((t) => t.id === tf)!;
  const url =
    `https://horizon.stellar.org/trade_aggregations` +
    `?base_asset_type=native` +
    `&counter_asset_type=credit_alphanum4` +
    `&counter_asset_code=USDC` +
    `&counter_asset_issuer=${MAINNET_USDC_ISSUER}` +
    `&resolution=${spec.horizonMs}` +
    `&limit=${spec.fetchLimit}` +
    `&order=desc`;
  try {
    const res = await fetch(url, { cache: "no-store", headers: { accept: "application/json" }, signal: AbortSignal.timeout(7000) });
    if (!res.ok) return [];
    const json = (await res.json()) as { _embedded?: { records?: HorizonTradeAgg[] } } | null;
    const parsed = parseHorizonCandles(json?._embedded?.records ?? []);
    if (tf === "4h") return aggregateCandles(parsed, 4 * 3_600_000).slice(-60);
    return parsed;
  } catch {
    return [];
  }
}

async function readCoinGeckoFallback(tf: Timeframe): Promise<Candle[]> {
  const days = tf === "1d" ? 30 : tf === "4h" ? 7 : 1;
  try {
    const res = await fetch(`https://api.coingecko.com/api/v3/coins/stellar/ohlc?vs_currency=usd&days=${days}`, {
      cache: "no-store",
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return [];
    const raw = (await res.json()) as unknown;
    if (!Array.isArray(raw)) return [];
    const out: Candle[] = [];
    for (const row of raw) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const [time, open, high, low, close] = row;
      if (
        typeof time === "number" &&
        typeof open === "number" &&
        typeof high === "number" &&
        typeof low === "number" &&
        typeof close === "number"
      ) {
        out.push({ time, open, high, low, close });
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function readCandlesCached(tf: Timeframe, now: number): Promise<{ candles: Candle[]; source: "Stellar DEX" | "CoinGecko" }> {
  const spec = TIMEFRAMES.find((t) => t.id === tf)!;
  const hit = candleCache.get(tf);
  if (hit && hit.expires > now) return { candles: hit.candles, source: hit.source };

  const horizon = await readHorizonCandles(tf);
  if (horizon.length > 0) {
    candleCache.set(tf, { candles: horizon, source: "Stellar DEX", expires: now + spec.cacheMs });
    return { candles: horizon, source: "Stellar DEX" };
  }

  const gecko = await readCoinGeckoFallback(tf);
  if (gecko.length > 0) {
    candleCache.set(tf, { candles: gecko, source: "CoinGecko", expires: now + SLOW_TTL_MS });
    return { candles: gecko, source: "CoinGecko" };
  }

  return hit ? { candles: hit.candles, source: hit.source } : { candles: [], source: "Stellar DEX" };
}

async function readBlendCached(now: number): Promise<BlendPoolStats | null> {
  if (blendCache && blendCache.expires > now) return blendCache.data;
  const fresh = await fetchBlendReserve();
  if (fresh || !blendCache) {
    blendCache = { data: fresh, expires: now + SLOW_TTL_MS };
  }
  return blendCache.data;
}

export async function GET(request: Request): Promise<Response> {
  const tf = parseTimeframe(new URL(request.url).searchParams.get("tf"));
  const now = Date.now();

  const [ticker, candleRes, blend] = await Promise.all([
    readTickerCached(now),
    readCandlesCached(tf, now),
    readBlendCached(now),
  ]);

  const price = ticker.price ?? candleRes.candles.at(-1)?.close ?? null;
  const data: MarketSnapshot = {
    price,
    change24h: ticker.change24h,
    volume24h: ticker.volume24h,
    candles: candleRes.candles,
    candleSource: candleRes.source,
    blend,
    tf,
    updatedAt: now,
  };
  return Response.json(data);
}
