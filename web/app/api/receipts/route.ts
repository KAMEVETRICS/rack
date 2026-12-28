// Reads on-chain Placed, Filled, and Cancelled events from our deployed Soroban contract to power settlement receipts.
import { rpc, scValToNative } from "@stellar/stellar-sdk";
import { RPC_URL } from "../../../../common/network.ts";
import deployment from "../../../../deployments/testnet.json";

export type OrderReceiptDto = {
  id: number;
  placedTx?: string;
  placedAt?: string;
  kind?: "filled" | "cancelled";
  settledTx?: string;
  settledAt?: string;
  filler?: string;
  xlmAmount?: string;
  usdcToFiller?: string;
  interestToOwner?: string;
  usdcReturned?: string;
};

const CACHE_TTL_MS = 15_000;
const server = new rpc.Server(RPC_URL);

const receipts = new Map<number, OrderReceiptDto>();
let lastCursor: string | undefined;
let lastSyncAt = 0;
let syncing: Promise<void> | undefined;

function toStr(value: unknown): string | undefined {
  if (typeof value === "bigint" || typeof value === "number") return value.toString();
  return undefined;
}

function recordEvent(ev: rpc.Api.EventResponse) {
  try {
    const topics = ev.topic.map((t) => scValToNative(t));
    const kind = topics[0];
    const id = Number(topics[1]);
    if (!Number.isInteger(id) || id <= 0) return;

    const current: OrderReceiptDto = receipts.get(id) ?? { id };
    const val = (scValToNative(ev.value) ?? {}) as Record<string, unknown>;

    if (kind === "placed") {
      current.placedTx = ev.txHash;
      current.placedAt = ev.ledgerClosedAt;
    } else if (kind === "filled") {
      current.kind = "filled";
      current.settledTx = ev.txHash;
      current.settledAt = ev.ledgerClosedAt;
      current.filler = typeof topics[2] === "string" ? topics[2] : undefined;
      current.xlmAmount = toStr(val.xlm_amount);
      current.usdcToFiller = toStr(val.usdc_to_filler);
      current.interestToOwner = toStr(val.interest_to_owner);
    } else if (kind === "cancelled") {
      current.kind = "cancelled";
      current.settledTx = ev.txHash;
      current.settledAt = ev.ledgerClosedAt;
      current.usdcReturned = toStr(val.usdc_returned);
    }
    receipts.set(id, current);
  } catch {
    // Ignore unrelated or malformed events.
  }
}

async function syncReceipts(): Promise<void> {
  let usedCursor = false;
  try {
    const health = await server.getHealth();
    let cursor = lastCursor;
    usedCursor = cursor !== undefined;
    // Scan forward in bounded RPC pages from the retained window (or from lastCursor on incremental syncs).
    for (let page = 0; page < 18; page++) {
      const res = await server.getEvents(
        cursor
          ? { cursor, filters: [{ type: "contract", contractIds: [deployment.contractId] }], limit: 100 }
          : { startLedger: health.oldestLedger, filters: [{ type: "contract", contractIds: [deployment.contractId] }], limit: 100 },
      );
      for (const ev of res.events) recordEvent(ev);
      if (!res.cursor || res.cursor === cursor) {
        if (res.cursor) lastCursor = res.cursor;
        break;
      }
      cursor = res.cursor;
      lastCursor = cursor;
      if (res.events.length === 0 && page >= 14) break;
    }
    lastSyncAt = Date.now();
  } catch {
    // If a stored cursor fell behind the RPC retention window, reset so the next sync recovers cleanly.
    if (usedCursor) lastCursor = undefined;
  }
}

export async function GET(): Promise<Response> {
  const now = Date.now();
  if (now - lastSyncAt > CACHE_TTL_MS) {
    syncing ??= syncReceipts().finally(() => {
      syncing = undefined;
    });
    await syncing;
  }
  const out: Record<string, OrderReceiptDto> = {};
  for (const [id, receipt] of receipts.entries()) {
    out[String(id)] = receipt;
  }
  return Response.json({ receipts: out, updatedAt: lastSyncAt });
}
