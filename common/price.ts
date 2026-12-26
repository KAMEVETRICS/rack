const PRICE_URL = "https://api.coingecko.com/api/v3/simple/price?ids=stellar&vs_currencies=usd";

/** The XLM price in US dollars, or NaN when the feed fails or answers nonsense. */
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
