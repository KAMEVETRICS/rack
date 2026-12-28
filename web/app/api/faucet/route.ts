// Asks Blend's testnet faucet for a transaction that gives an account test tokens.
// The page inspects that transaction before asking the wallet to sign; nothing is signed here.
import { StrKey, rpc } from "@stellar/stellar-sdk";
import { ensureFunded } from "../../../../common/account.ts";
import { FAUCET_URL, RPC_URL } from "../../../../common/network.ts";

const ADDRESS_WINDOW_MS = 60_000;
const IP_WINDOW_MS = 5 * 60_000;
const MAX_IP_REQUESTS = 10;
const MAX_GLOBAL_REQUESTS = 30;
const MAX_TRACKED = 500;

const recentByAddress = new Map<string, number>();
const recentByIp = new Map<string, number[]>();
let recentGlobal: number[] = [];

const problem = (status: number, message: string, headers?: HeadersInit) =>
  Response.json({ problem: message }, { status, headers });

function pruneOld<K>(map: Map<K, unknown>, maxEntries: number) {
  if (map.size <= maxEntries) return;
  const oldest = map.keys().next().value;
  if (oldest !== undefined) map.delete(oldest);
}

/** Resets in-memory rate limits (used in tests). */
export function resetFaucetRateLimits() {
  recentByAddress.clear();
  recentByIp.clear();
  recentGlobal = [];
}

function clientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || request.headers.get("x-real-ip")?.trim() || "local";
}

function checkRateLimit(address: string, ip: string, now = Date.now()): string | undefined {
  const lastAddr = recentByAddress.get(address);
  if (lastAddr !== undefined && now - lastAddr < ADDRESS_WINDOW_MS) {
    return "Please wait a minute before asking the faucet for this account again.";
  }

  const hits = (recentByIp.get(ip) ?? []).filter((t) => now - t < IP_WINDOW_MS);
  if (hits.length >= MAX_IP_REQUESTS) {
    return "Too many faucet requests from this connection. Try again in a few minutes.";
  }

  recentGlobal = recentGlobal.filter((t) => now - t < IP_WINDOW_MS);
  if (recentGlobal.length >= MAX_GLOBAL_REQUESTS) {
    return "The faucet proxy is temporarily busy. Try again in a few minutes.";
  }

  hits.push(now);
  recentGlobal.push(now);
  recentByIp.set(ip, hits);
  recentByAddress.set(address, now);
  pruneOld(recentByIp, MAX_TRACKED);
  pruneOld(recentByAddress, MAX_TRACKED);
  return undefined;
}

export async function GET(): Promise<Response> {
  return problem(405, "Use POST to request test USDC from the faucet.", { Allow: "POST" });
}

export async function POST(request: Request): Promise<Response> {
  let address = "";
  try {
    const body = (await request.json()) as { address?: unknown } | null;
    if (typeof body?.address === "string") address = body.address.trim();
  } catch {
    return problem(400, "Send a JSON body with your Stellar account address.");
  }

  if (!StrKey.isValidEd25519PublicKey(address)) {
    return problem(400, "That is not a Stellar account address.");
  }

  const limited = checkRateLimit(address, clientIp(request));
  if (limited) return problem(429, limited);

  try {
    // A brand new wallet needs test XLM before it can hold anything.
    await ensureFunded(new rpc.Server(RPC_URL), address);
    const response = await fetch(`${FAUCET_URL}?userId=${address}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(8_000),
    });
    if (!response.ok) return problem(502, "The test faucet refused the request. Try again in a minute.");
    return Response.json({ xdr: (await response.text()).trim() });
  } catch {
    return problem(502, "The test faucet could not be reached. Try again in a minute.");
  }
}
