const PRICE_URL = "https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd";
const STELLAR_DEX_URL =
  "https://horizon.stellar.org/trade_aggregations" +
  "?base_asset_type=native" +
  "&counter_asset_type=credit_alphanum4" +
  "&counter_asset_code=USDC" +
  "&counter_asset_issuer=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN" +
  "&resolution=300000&limit=1&order=desc";

/** The XLM price in US dollars from CoinGecko, or NaN when the feed fails or answers nonsense. */
export async function fetchXlmPrice(fetcher: (url: string) => Promise<Response> = fetch): Promise<number> {
  try {
    const response = await fetcher(PRICE_URL);
    if (!response.ok) return Number.NaN;
    const price = ((await response.json()) as { stellar?: { usd?: unknown } } | null)?.stellar?.usd;
    return typeof price === "number" && price > 0 ? price : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

/** Latest XLM/USDC trade price from Stellar's native mainnet DEX, or NaN if unreachable. */
export async function fetchStellarDexPrice(fetcher: (url: string) => Promise<Response> = fetch): Promise<number> {
  try {
    const response = await fetcher(STELLAR_DEX_URL);
    if (!response.ok) return Number.NaN;
    const json = (await response.json()) as { _embedded?: { records?: Array<{ close?: unknown }> } } | null;
    const close = Number(json?._embedded?.records?.[0]?.close);
    return Number.isFinite(close) && close > 0 ? close : Number.NaN;
  } catch {
    return Number.NaN;
  }
}

/**
 * Cross-checks primary (CoinGecko USD) against a secondary (Stellar DEX USDC) price.
 * Refuses to return a price (returns NaN) if both respond and diverge by more than `maxDivergencePct`%.
 */
export function verifiedPrice(primary: number, secondary: number, maxDivergencePct = 5): number {
  const hasPrimary = Number.isFinite(primary) && primary > 0;
  const hasSecondary = Number.isFinite(secondary) && secondary > 0;
  if (!hasPrimary) return Number.NaN;
  if (!hasSecondary) return primary;
  const divergencePct = (Math.abs(primary - secondary) / secondary) * 100;
  if (divergencePct > maxDivergencePct) return Number.NaN;
  return primary;
}
