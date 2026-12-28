"use client";

import { formatAmount } from "../../common/amounts.ts";
import { FILLED, type Order } from "../../common/contract.ts";
import { explorer } from "../../common/network.ts";
import type { OrderReceiptDto } from "../app/api/receipts/route.ts";
import { effectiveEntryPrice, short, showPrecisePrice } from "../lib/view.ts";

type Props = {
  id: number;
  order: Order;
  receipt?: OrderReceiptDto;
  onClose: () => void;
};

function toBigInt(raw?: string): bigint | undefined {
  if (!raw) return undefined;
  try {
    return BigInt(raw);
  } catch {
    return undefined;
  }
}

export function ReceiptModal({ id, order, receipt, onClose }: Props) {
  const isFilled = order.status === FILLED;
  const usdcReturned = toBigInt(receipt?.usdcReturned);
  const interest = isFilled
    ? toBigInt(receipt?.interestToOwner)
    : usdcReturned !== undefined
      ? usdcReturned > order.usdc_amount
        ? usdcReturned - order.usdc_amount
        : 0n
      : undefined;

  const netCost = interest !== undefined && order.usdc_amount > interest ? order.usdc_amount - interest : order.usdc_amount;
  const origLimit = Number(order.usdc_amount) / Number(order.xlm_amount);
  const effPrice =
    isFilled && interest !== undefined
      ? effectiveEntryPrice(order.usdc_amount, interest, order.xlm_amount)
      : undefined;

  return (
    <div className="modal-backdrop" onClick={onClose} role="dialog" aria-modal="true" aria-labelledby="receipt-title">
      <div className="receipt-modal" onClick={(e) => e.stopPropagation()}>
        <div className="receipt-head">
          <div>
            <span className={isFilled ? "status-tag filled" : "status-tag cancelled"}>
              {isFilled ? "Order Filled" : "Order Cancelled"}
            </span>
            <h3 id="receipt-title">Settlement Receipt · Order #{id}</h3>
          </div>
          <button type="button" className="modal-close" onClick={onClose} aria-label="Close receipt">
            ×
          </button>
        </div>

        <dl className="receipt-rows">
          {isFilled && (
            <div>
              <dt>Purchased</dt>
              <dd className="mono">{short(order.xlm_amount)} XLM</dd>
            </div>
          )}
          <div>
            <dt>Original deposit</dt>
            <dd className="mono">{short(order.usdc_amount)} USDC</dd>
          </div>
          <div>
            <dt>Blend interest earned</dt>
            <dd className="mono up">
              {interest !== undefined ? `+${formatAmount(interest)} USDC` : "Outside RPC event window"}
            </dd>
          </div>
          {isFilled ? (
            <>
              <div>
                <dt>Effective cost</dt>
                <dd className="mono">{interest !== undefined ? `${formatAmount(netCost)} USDC` : "—"}</dd>
              </div>
              <div>
                <dt>Original limit price</dt>
                <dd className="mono">${showPrecisePrice(origLimit)}</dd>
              </div>
              <div>
                <dt className="up">Effective entry price</dt>
                <dd className="mono up">{effPrice !== undefined ? `$${showPrecisePrice(effPrice)}` : "—"}</dd>
              </div>
            </>
          ) : (
            <div>
              <dt className="up">Total USDC returned</dt>
              <dd className="mono up">
                {usdcReturned !== undefined ? `${formatAmount(usdcReturned)} USDC` : "Outside RPC event window"}
              </dd>
            </div>
          )}
          {receipt?.settledAt && (
            <div>
              <dt>Settled at</dt>
              <dd className="mono">{new Date(receipt.settledAt).toLocaleString()}</dd>
            </div>
          )}
        </dl>

        {interest !== undefined && (
          <div className="receipt-callout">
            {isFilled
              ? interest > 0n
                ? `You saved ${formatAmount(interest)} USDC by earning Blend v2 interest while you waited.`
                : "Order filled immediately before additional Blend interest accrued."
              : interest > 0n
                ? `Your deposit came back with +${formatAmount(interest)} USDC earned on Blend while it waited.`
                : "Your full USDC deposit returned (cancelled before additional Blend interest accrued)."}
          </div>
        )}

        <div className="receipt-links">
          {receipt?.settledTx && (
            <a href={explorer("tx", receipt.settledTx)} target="_blank" rel="noreferrer" className="receipt-link">
              View {isFilled ? "fill" : "cancel"} tx on Stellar Expert ↗
            </a>
          )}
          {receipt?.placedTx && (
            <a href={explorer("tx", receipt.placedTx)} target="_blank" rel="noreferrer" className="receipt-link muted">
              View placement tx ↗
            </a>
          )}
          {!receipt?.settledTx && (
            <span className="muted">
              Original limit: ${showPrecisePrice(origLimit)} · On-chain event retained for 7 days on testnet RPC.
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
