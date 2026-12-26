// Asks Blend's testnet faucet for a transaction that gives an account test tokens.
// The page reads that transaction and has the wallet sign it; nothing is signed here.
import { StrKey, rpc } from "@stellar/stellar-sdk";
import { ensureFunded } from "../../../../common/account.ts";
import { FAUCET_URL, RPC_URL } from "../../../../common/network.ts";

const problem = (status: number, message: string) => Response.json({ problem: message }, { status });

export async function GET(request: Request): Promise<Response> {
  const address = new URL(request.url).searchParams.get("address") ?? "";
  if (!StrKey.isValidEd25519PublicKey(address)) return problem(400, "That is not a Stellar account address.");
  try {
    // A brand new wallet needs test XLM before it can hold anything.
    await ensureFunded(new rpc.Server(RPC_URL), address);
    const response = await fetch(`${FAUCET_URL}?userId=${address}`, { cache: "no-store" });
    if (!response.ok) return problem(502, "The test faucet refused the request. Try again in a minute.");
    return Response.json({ xdr: (await response.text()).trim() });
  } catch {
    return problem(502, "The test faucet could not be reached. Try again in a minute.");
  }
}
