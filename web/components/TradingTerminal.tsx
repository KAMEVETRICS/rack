"use client";

import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Transaction, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { sendAndWait, usdcBalance } from "../../common/account.ts";
import { UNIT, formatAmount } from "../../common/amounts.ts";
import { FILLED, OPEN, connectContract } from "../../common/contract.ts";
import { assertOnlyTrustlines, paysUsdc } from "../../common/faucet.ts";
import { BLEND_POOL, NETWORK_PASSPHRASE, RPC_URL, explorer } from "../../common/network.ts";
import deployment from "../../deployments/testnet.json";
import type { MarketSnapshot, Timeframe } from "../app/api/market/route.ts";
import type { OrderReceiptDto } from "../app/api/receipts/route.ts";
import { planLadder } from "../lib/ladder.ts";
import { type OrderRow, readAllOrders } from "../lib/orders.ts";
import {
  Problem,
  assessOrderHealth,
  discountPercent,
  earned,
  effectiveEntryPrice,
  estimateYieldUsdc,
  formatApy,
  formatCompactUsd,
  overpays,
  plainError,
  priceForDiscount,
  readOrderForm,
  short,
  showPrecisePrice,
  showPrice,
  suggestPrice,
} from "../lib/view.ts";
import {
  type ConnectedWallet,
  connectWallet,
  disconnectWallet,
  getConnectedWallet,
  signWith,
} from "../lib/wallet.ts";
import { PriceChart } from "./PriceChart.tsx";
import { ReceiptModal } from "./ReceiptModal.tsx";
import { TopNav } from "./TopNav.tsx";

type Notice = { bad: boolean; text: string; from?: "form" | "read" };
type OrderTab = "open" | "history" | "book" | "settlements";
type TicketMode = "single" | "ladder";

const server = new rpc.Server(RPC_URL);
const DISCOUNT_PRESETS = [1, 2, 5, 10, 20];
const BALANCE_PRESETS = [25, 50, 75, 100];
const LADDER_RUNG_CHOICES = [2, 3, 4, 5];
const LADDER_RANGE_PRESETS = [
  { label: "-2% → -10%", top: 2, bottom: 10 },
  { label: "-5% → -15%", top: 5, bottom: 15 },
  { label: "-5% → -25%", top: 5, bottom: 25 },
];
const HORIZONS = [
  { days: 1, label: "1D" },
  { days: 7, label: "7D" },
  { days: 30, label: "30D" },
];

function receiptInterest(row: OrderRow, receipt?: OrderReceiptDto): bigint | undefined {
  if (!receipt) return undefined;
  try {
    if (row.order.status === FILLED && receipt.interestToOwner !== undefined) {
      return BigInt(receipt.interestToOwner);
    }
    if (row.order.status !== OPEN && receipt.usdcReturned !== undefined) {
      const ret = BigInt(receipt.usdcReturned);
      return ret > row.order.usdc_amount ? ret - row.order.usdc_amount : 0n;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function TradingTerminal() {
  const [bannerOpen, setBannerOpen] = useState(true);
  const [wallet, setWallet] = useState<ConnectedWallet>();
  const [balance, setBalance] = useState<bigint>();
  const [allOrders, setAllOrders] = useState<OrderRow[]>();
  const [receipts, setReceipts] = useState<Record<string, OrderReceiptDto>>({});
  const [selectedReceipt, setSelectedReceipt] = useState<OrderRow>();
  const [marketData, setMarketData] = useState<MarketSnapshot>();
  const [chartTf, setChartTf] = useState<Timeframe>("5m");
  const [horizonDays, setHorizonDays] = useState(30);
  const [mode, setMode] = useState<TicketMode>("single");

  // Single limit inputs
  const [amount, setAmount] = useState("10");
  const [price, setPrice] = useState("");
  const [pctInput, setPctInput] = useState("");

  // Earn Ladder inputs
  const [ladderBudget, setLadderBudget] = useState("30");
  const [ladderTop, setLadderTop] = useState("");
  const [ladderBottom, setLadderBottom] = useState("");
  const [ladderCount, setLadderCount] = useState(3);

  const [activeTab, setActiveTab] = useState<OrderTab>("open");
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<Notice>();

  const market = marketData?.price ?? Number.NaN;
  const blend = marketData?.blend ?? null;

  // Single order validation
  const form = readOrderForm(amount, price);
  const limit = "problem" in form ? undefined : (form.usdc * UNIT) / form.xlm;
  const targetPriceNum = limit !== undefined ? Number(limit) / Number(UNIT) : Number(price);
  const hasValidTarget = Number.isFinite(targetPriceNum) && targetPriceNum > 0;
  const tooDear = limit !== undefined && overpays(limit, market);
  const discount = limit !== undefined ? discountPercent(limit, market) : Number.NaN;
  const sliderDiscount = Number.isFinite(discount) ? Math.min(30, Math.max(1, discount)) : 10;

  // Ladder validation
  const ladder = useMemo(
    () => planLadder(ladderBudget, ladderTop, ladderBottom, ladderCount, market),
    [ladderBudget, ladderTop, ladderBottom, ladderCount, market],
  );
  const ladderValid = !("problem" in ladder);

  // Restore wallet session if connected before navigating here.
  useEffect(() => {
    getConnectedWallet().then((active) => {
      if (active) setWallet(active);
    });
  }, []);

  // Poll live Stellar DEX OHLC candles + CoinGecko 24h stats + Blend v2 testnet reserve data.
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch(`/api/market?tf=${chartTf}`)
        .then((res) => (res.ok ? (res.json() as Promise<MarketSnapshot>) : undefined))
        .then((snap) => {
          if (!cancelled && snap) setMarketData(snap);
        })
        .catch(() => {});
    load();
    const intervalMs = chartTf === "1m" || chartTf === "5m" ? 20_000 : 60_000;
    const timer = setInterval(load, intervalMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [chartTf]);

  // Seed default prices once live market loads, if the user hasn't typed yet.
  const seededPrice = useRef(false);
  useEffect(() => {
    if (seededPrice.current || !(market > 0)) return;
    seededPrice.current = true;
    if (price === "") {
      const initial = priceForDiscount(market, 10);
      if (initial) {
        setPrice(initial);
        setPctInput("10.0");
      }
    }
    if (ladderTop === "") setLadderTop(priceForDiscount(market, 5));
    if (ladderBottom === "") setLadderBottom(priceForDiscount(market, 15));
  }, [market, price, ladderTop, ladderBottom]);

  const loadReceipts = useCallback(async () => {
    try {
      const res = await fetch("/api/receipts");
      if (!res.ok) return;
      const body = (await res.json()) as { receipts?: Record<string, OrderReceiptDto> };
      if (body.receipts) setReceipts(body.receipts);
    } catch {
      // Non-fatal: orders still display even if event receipts fail.
    }
  }, []);

  const latestRead = useRef(0);
  const refresh = useCallback(
    async (owner?: string) => {
      const read = ++latestRead.current;
      const [held, orders] = await Promise.all([
        owner ? usdcBalance(server, owner) : Promise.resolve(undefined),
        readAllOrders(),
      ]);
      if (read !== latestRead.current) return;
      if (owner) setBalance(held ?? 0n);
      setAllOrders(orders);
      setNotice((current) => (current?.from === "read" ? undefined : current));
      void loadReceipts();
    },
    [loadReceipts],
  );

  // Refresh contract orders & balance every 10s so Blend earnings tick up live.
  useEffect(() => {
    const owner = wallet?.address;
    const read = () => refresh(owner).catch((error) => setNotice({ bad: true, text: plainError(error), from: "read" }));
    read();
    const timer = setInterval(read, 10_000);
    return () => clearInterval(timer);
  }, [wallet?.address, refresh]);

  const myOpenOrders = useMemo(
    () => (allOrders ?? []).filter((r) => wallet && r.order.owner === wallet.address && r.order.status === OPEN),
    [allOrders, wallet],
  );
  const myHistory = useMemo(
    () => (allOrders ?? []).filter((r) => wallet && r.order.owner === wallet.address && r.order.status !== OPEN),
    [allOrders, wallet],
  );
  const contractOpenOrders = useMemo(
    () => (allOrders ?? []).filter((r) => r.order.status === OPEN),
    [allOrders],
  );
  const recentSettlements = useMemo(
    () => (allOrders ?? []).filter((r) => r.order.status !== OPEN).slice(0, 15),
    [allOrders],
  );

  // Default to All Open Orders / Recent Settlements when disconnected so visitors see live on-chain activity immediately.
  useEffect(() => {
    if (!wallet && (activeTab === "open" || activeTab === "history")) {
      setActiveTab(contractOpenOrders.length > 0 ? "book" : "settlements");
    }
  }, [wallet, activeTab, contractOpenOrders.length]);

  const chartOrderLines = useMemo(
    () =>
      myOpenOrders.map(({ id, order }) => ({
        id,
        price: Number(order.usdc_amount) / Number(order.xlm_amount),
      })),
    [myOpenOrders],
  );

  const ladderChartLines = useMemo(() => {
    if (mode !== "ladder" || "problem" in ladder) return undefined;
    return ladder.rungs.map((r) => ({ index: r.index, price: r.limitPrice }));
  }, [mode, ladder]);

  const clearFormNotice = () => setNotice((current) => (current?.from === "form" ? undefined : current));

  function editPrice(value: string) {
    seededPrice.current = true;
    setPrice(value);
    const num = Number(value);
    if (market > 0 && Number.isFinite(num) && num > 0) {
      setPctInput((100 * (1 - num / market)).toFixed(2));
    } else {
      setPctInput("");
    }
    clearFormNotice();
  }

  function editDiscountPct(value: string) {
    seededPrice.current = true;
    setPctInput(value);
    const pct = Number(value);
    if (market > 0 && Number.isFinite(pct) && pct > 0 && pct < 100) {
      setPrice(priceForDiscount(market, pct));
    }
    clearFormNotice();
  }

  function applyDiscountPreset(pct: number) {
    seededPrice.current = true;
    setPctInput(pct.toFixed(1));
    if (market > 0) setPrice(priceForDiscount(market, pct));
    clearFormNotice();
  }

  function applyLadderRange(topPct: number, bottomPct: number) {
    seededPrice.current = true;
    if (market > 0) {
      setLadderTop(priceForDiscount(market, topPct));
      setLadderBottom(priceForDiscount(market, bottomPct));
    }
    clearFormNotice();
  }

  function editAmount(value: string) {
    if (mode === "ladder") setLadderBudget(value);
    else setAmount(value);
    clearFormNotice();
  }

  function applyBalancePct(pct: number) {
    if (!balance || balance <= 0n) return;
    const raw = (balance * BigInt(pct)) / 100n;
    editAmount(short(raw));
  }

  async function run(waiting: string, action: () => Promise<string | undefined>) {
    setBusy(waiting);
    setNotice(undefined);
    try {
      const msg = await action();
      if (msg) setNotice({ bad: false, text: msg });
    } catch (error) {
      setNotice({ bad: true, text: plainError(error) });
    } finally {
      setBusy(undefined);
    }
  }

  function handleConnect() {
    run("Waiting for your wallet", async () => {
      const connected = await connectWallet();
      if (!connected) return undefined;
      setWallet(connected);
      setBalance(undefined);
      setActiveTab("open");
      return `${connected.walletName} connected.`;
    });
  }

  function handleDisconnect() {
    run("Disconnecting wallet", async () => {
      await disconnectWallet();
      setWallet(undefined);
      setBalance(undefined);
      setActiveTab("book");
      return "Wallet disconnected.";
    });
  }

  function claim(owner: string) {
    run("Getting test USDC — confirm in your wallet", async () => {
      const response = await fetch("/api/faucet", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ address: owner }),
      });
      const body = (await response.json()) as { xdr?: string; problem?: string };
      if (!body.xdr) throw new Problem(body.problem ?? "The test faucet did not answer.");
      const built = TransactionBuilder.fromXDR(body.xdr, NETWORK_PASSPHRASE);
      if (!(built instanceof Transaction)) {
        throw new Problem("The test faucet sent an unexpected transaction type; refusing to sign.");
      }
      assertOnlyTrustlines(built, owner);
      if (!paysUsdc(built, owner)) {
        throw new Problem(
          "Blend's faucet only gives test USDC to an account with no USDC trustline. Remove the trustline in your wallet, or use another testnet account.",
        );
      }
      const { signedTxXdr } = await signWith(owner)(body.xdr);
      const signed = TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASE);
      if (!(signed instanceof Transaction)) {
        throw new Problem("Your wallet returned an unexpected transaction type.");
      }
      await sendAndWait(server, signed);
      await refresh(owner);
      return "Test USDC is in your wallet.";
    });
  }

  const orderContract = (owner: string) =>
    connectContract(deployment.contractId, { publicKey: owner, signTransaction: signWith(owner) });

  function place(event: FormEvent) {
    event.preventDefault();
    if (!wallet) {
      handleConnect();
      return;
    }
    if (blend?.status === "Frozen") {
      return setNotice({ bad: true, text: "Blend pool is currently frozen, so new orders are paused.", from: "form" });
    }

    const owner = wallet.address;

    if (mode === "ladder") {
      if ("problem" in ladder) return setNotice({ bad: true, text: ladder.problem, from: "form" });
      if (balance !== undefined && balance < ladder.totalUsdc) {
        return setNotice({
          bad: true,
          text: `This ${ladder.rungs.length}-rung ladder needs ${short(ladder.totalUsdc)} test USDC and you have ${short(balance)}.`,
          from: "form",
        });
      }
      run(`Placing rung 1 of ${ladder.rungs.length} — confirm in your wallet`, async () => {
        const client = await orderContract(owner);
        const placedIds: number[] = [];
        try {
          for (const rung of ladder.rungs) {
            setBusy(`Placing rung ${rung.index} of ${ladder.rungs.length} — confirm in your wallet`);
            const { id } = await client.place(rung.usdc, rung.xlm);
            placedIds.push(id);
            await refresh(owner);
          }
        } catch (error) {
          if (placedIds.length > 0) {
            await refresh(owner);
            setActiveTab("open");
            throw new Problem(
              `Placed ${placedIds.length} of ${ladder.rungs.length} rungs (${placedIds.map((id) => `#${id}`).join(", ")}). Stopped: ${plainError(error)}`,
            );
          }
          throw error;
        }
        setActiveTab("open");
        return `Placed ${placedIds.length}-rung Earn Ladder (${placedIds.map((id) => `#${id}`).join(", ")}). Every rung is now earning on Blend v2.`;
      });
      return;
    }

    if (tooDear) return;
    if ("problem" in form) return setNotice({ bad: true, text: form.problem, from: "form" });
    if (balance !== undefined && balance < form.usdc) {
      return setNotice({
        bad: true,
        text: `This order needs ${short(form.usdc)} test USDC and you have ${short(balance)}.`,
        from: "form",
      });
    }
    run("Placing your order — confirm in your wallet", async () => {
      const { id } = await (await orderContract(owner)).place(form.usdc, form.xlm);
      await refresh(owner);
      setActiveTab("open");
      return `Order #${id} placed. Its USDC is now earning on Blend v2.`;
    });
  }

  function cancel(owner: string, id: number) {
    run(`Cancelling order #${id} — confirm in your wallet`, async () => {
      await (await orderContract(owner)).cancel(id);
      await refresh(owner);
      return `Order #${id} cancelled. Your USDC and interest are back in your wallet.`;
    });
  }

  const priceError =
    tooDear
      ? `Target must be below Market (${market > 0 ? `$${market.toFixed(4)}` : "live price"}).`
      : price && "problem" in form && /price/i.test(form.problem)
        ? form.problem
        : undefined;

  const activeDepositStroops =
    mode === "ladder" ? (ladderValid ? ladder.totalUsdc : 0n) : "problem" in form ? 0n : form.usdc;

  const estEarn =
    activeDepositStroops > 0n && blend
      ? estimateYieldUsdc(activeDepositStroops, blend.supplyApyPct, horizonDays)
      : Number.NaN;

  const plannedHealth = useMemo(() => {
    if (activeDepositStroops <= 0n || !blend) return undefined;
    return assessOrderHealth(activeDepositStroops, activeDepositStroops, blend);
  }, [activeDepositStroops, blend]);

  const balancePct = useMemo(() => {
    if (!balance || balance <= 0n || activeDepositStroops <= 0n) return 0;
    return Math.min(100, Math.round(Number((activeDepositStroops * 100n) / balance)));
  }, [balance, activeDepositStroops]);

  const curveTargetX = useMemo(() => {
    const d = mode === "ladder" && ladderValid && market > 0 ? 100 * (1 - ladder.avgPrice / market) : discount;
    if (!Number.isFinite(d)) return 100;
    return Math.min(280, Math.max(32, 160 - d * 4.2));
  }, [mode, ladder, ladderValid, market, discount]);

  const displayedRows =
    activeTab === "open"
      ? myOpenOrders
      : activeTab === "history"
        ? myHistory
        : activeTab === "book"
          ? contractOpenOrders
          : recentSettlements;

  const isClosedTab = activeTab === "history" || activeTab === "settlements";

  return (
    <div className="terminal-page">
      {bannerOpen && (
        <div className="info-banner">
          <span>
            Stellar Testnet · Earn Limit &amp; Earn Ladder orders supply waiting USDC to Blend v2 ·{" "}
            <a href={explorer("contract", deployment.contractId)} target="_blank" rel="noreferrer">
              Inspect contract ↗
            </a>
          </span>
          <button type="button" className="banner-close" onClick={() => setBannerOpen(false)} aria-label="Dismiss banner">
            ×
          </button>
        </div>
      )}

      <TopNav
        active="trade"
        wallet={wallet}
        balance={balance}
        busy={busy}
        onConnect={handleConnect}
        onDisconnect={handleDisconnect}
        onClaim={wallet ? () => claim(wallet.address) : undefined}
      />

      <div className="terminal-grid">
        {/* LEFT COLUMN: PAIR HEADER + LIVE STELLAR DEX CANDLESTICK CHART */}
        <section className="panel chart-panel">
          <div className="pair-header">
            <div className="pair-badge">
              <span className="xlm-icon" aria-hidden="true">
                ✦
              </span>
              <div>
                <div className="pair-name">XLM / USDC</div>
                <div className="pair-sub">Stellar Spot Limit</div>
              </div>
            </div>

            <div className="pair-stats">
              <div className="stat-item">
                <span className="stat-label">Market</span>
                <strong className="stat-val">{market > 0 ? `$${market.toFixed(4)}` : "—"}</strong>
              </div>
              <div className="stat-item">
                <span className="stat-label">24h Change</span>
                <strong
                  className={
                    marketData?.change24h === null || marketData?.change24h === undefined
                      ? "stat-val"
                      : marketData.change24h >= 0
                        ? "stat-val up"
                        : "stat-val down"
                  }
                >
                  {marketData?.change24h !== null && marketData?.change24h !== undefined
                    ? `${marketData.change24h >= 0 ? "+" : ""}${marketData.change24h.toFixed(2)}%`
                    : "—"}
                </strong>
              </div>
              <div className="stat-item">
                <span className="stat-label">24h Volume</span>
                <strong className="stat-val">
                  {marketData?.volume24h ? formatCompactUsd(marketData.volume24h) : "—"}
                </strong>
              </div>
              <div className="stat-item">
                <span className="stat-label">Blend Pool</span>
                <strong
                  className={
                    blend?.status === "Active"
                      ? "stat-val up"
                      : blend?.status === "Frozen"
                        ? "stat-val down"
                        : "stat-val warn"
                  }
                >
                  {blend ? `${blend.status} · ${blend.utilizationPct.toFixed(1)}%` : "—"}
                </strong>
              </div>
              <div className="stat-item">
                <span className="stat-label">Blend Free USDC</span>
                <strong className="stat-val">{blend ? formatCompactUsd(blend.availableUsdc) : "—"}</strong>
              </div>
            </div>
          </div>

          <PriceChart
            candles={marketData?.candles ?? []}
            tf={chartTf}
            onTfChange={setChartTf}
            source={marketData?.candleSource}
            market={market}
            targetPrice={mode === "single" && hasValidTarget ? targetPriceNum : undefined}
            targetTooHigh={mode === "single" && tooDear}
            ladderLines={ladderChartLines}
            apyPct={blend?.supplyApyPct}
            openOrders={chartOrderLines}
            onPickPrice={(p) => {
              const formatted = Number(p.toPrecision(4)).toString();
              if (mode === "single") {
                editPrice(formatted);
              } else {
                const topNum = Number(ladderTop);
                if (Number.isFinite(topNum) && p < topNum) setLadderBottom(formatted);
                else setLadderTop(formatted);
                clearFormNotice();
              }
            }}
            loading={!marketData}
          />
        </section>

        {/* CENTER COLUMN: LIVE BLEND YIELD & ORDER / LADDER PREVIEW */}
        <section className="panel yield-panel">
          <div className="yield-head">
            <span className="xlm-icon sm" aria-hidden="true">
              ✦
            </span>
            <h2>
              {mode === "ladder" ? `XLM ${ladderCount}-Rung Ladder` : `XLM ${horizonDays}D · Blend v2`}
            </h2>
          </div>

          <div className="apy-hero">
            <span className="apy-label">BLEND SUPPLY APY</span>
            <div className="apy-big">{formatApy(blend?.supplyApyPct)}</div>
            <div className="earn-chip">
              <span>{horizonDays}D Est. Earn</span>
              <strong>
                {Number.isFinite(estEarn)
                  ? estEarn < 0.0001 && estEarn > 0
                    ? "<0.0001 USDC"
                    : `+${estEarn.toFixed(4)} USDC`
                  : "N/A"}
              </strong>
            </div>
            <p className="apy-note">
              {activeDepositStroops > 0n
                ? "Variable testnet rate — unfilled USDC keeps earning independently."
                : "Enter an amount and price to preview variable yield."}
            </p>
          </div>

          {mode === "ladder" && ladderValid ? (
            <div className="ladder-preview">
              <div className="ladder-preview-head">
                <span>Rung</span>
                <span>Target</span>
                <span>Budget</span>
                <span>XLM</span>
              </div>
              {ladder.rungs.map((r) => (
                <div key={r.index} className="ladder-preview-row mono">
                  <span className="rung-tag">R{r.index}</span>
                  <span>${r.limitPrice.toFixed(4)}</span>
                  <span>{short(r.usdc)}</span>
                  <span className="up">{short(r.xlm)}</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="curve-box" aria-hidden="true">
              <svg viewBox="0 0 320 112" className="curve-svg">
                <defs>
                  <linearGradient id="curveFill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={tooDear ? "#f0445c" : "#4fd1ff"} stopOpacity="0.16" />
                    <stop offset="100%" stopColor="#0a1520" stopOpacity="0" />
                  </linearGradient>
                </defs>
                <line x1="16" y1="90" x2="304" y2="90" stroke="#1e3447" strokeWidth="1" />
                <path
                  d="M 18 90 C 80 89, 112 20, 160 20 C 208 20, 240 89, 302 90"
                  fill="url(#curveFill)"
                  stroke="#526c82"
                  strokeWidth="1.2"
                  strokeDasharray="3 4"
                />
                <line x1="160" y1="20" x2="160" y2="90" stroke="#7d96aa" strokeWidth="1" strokeDasharray="3 3" />
                <circle cx="160" cy="90" r="3" fill="#7d96aa" />
                {hasValidTarget && market > 0 && (
                  <>
                    <line
                      x1={curveTargetX}
                      y1="26"
                      x2={curveTargetX}
                      y2="90"
                      stroke={tooDear ? "#f0445c" : "#00d386"}
                      strokeWidth="1.5"
                      strokeDasharray="3 3"
                    />
                    <circle cx={curveTargetX} cy="90" r="4.5" fill={tooDear ? "#f0445c" : "#00d386"} />
                  </>
                )}
              </svg>
              <div className="curve-caption">
                <span>{market > 0 ? `$${market.toFixed(4)} Market` : "Live Market"}</span>
                {Number.isFinite(discount) && (
                  <span className={tooDear ? "down" : "up"}>
                    {tooDear ? `${Math.abs(discount).toFixed(1)}% above` : `${discount.toFixed(1)}% below`}
                  </span>
                )}
              </div>
            </div>
          )}

          <dl className="kv-list">
            {mode === "ladder" ? (
              <>
                <div>
                  <dt className="up">Avg Entry Price</dt>
                  <dd>{ladderValid ? `$${ladder.avgPrice.toFixed(4)}` : "—"}</dd>
                </div>
                <div>
                  <dt>Total Receive</dt>
                  <dd className="up">{ladderValid ? `${short(ladder.totalXlm)} XLM + yield` : "—"}</dd>
                </div>
                <div>
                  <dt>Independent Orders</dt>
                  <dd>{ladderCount} on-chain</dd>
                </div>
              </>
            ) : (
              <>
                <div>
                  <dt className="up">Limit Buy XLM</dt>
                  <dd>{hasValidTarget ? `$${targetPriceNum.toFixed(4)}` : "—"}</dd>
                </div>
                <div>
                  <dt>You Receive</dt>
                  <dd className="up">{"problem" in form ? "—" : `${short(form.xlm)} XLM + yield`}</dd>
                </div>
                <div>
                  <dt>Keeper Margin</dt>
                  <dd>0.30%</dd>
                </div>
              </>
            )}
            <div>
              <dt>Liquidity Health</dt>
              <dd>
                {plannedHealth ? (
                  <span className={`health-inline ${plannedHealth.level}`} title={plannedHealth.detail}>
                    {plannedHealth.label}
                  </span>
                ) : (
                  "—"
                )}
              </dd>
            </div>
          </dl>
        </section>

        {/* RIGHT COLUMN: ORDER TICKET (EARN LIMIT & EARN LADDER) */}
        <section className="panel ticket-panel">
          <form onSubmit={place} noValidate className="ticket-form">
            <div className="side-tabs" role="tablist" aria-label="Order mode">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "single"}
                className={mode === "single" ? "side-tab buy active" : "side-tab"}
                onClick={() => {
                  setMode("single");
                  clearFormNotice();
                }}
              >
                Earn Limit
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "ladder"}
                className={mode === "ladder" ? "side-tab ladder active" : "side-tab"}
                onClick={() => {
                  setMode("ladder");
                  clearFormNotice();
                }}
              >
                Earn Ladder
              </button>
            </div>

            <div className="horizon-tabs" role="group" aria-label="Yield estimate horizon">
              {HORIZONS.map((h) => (
                <button
                  key={h.days}
                  type="button"
                  className={horizonDays === h.days ? "horizon-btn active" : "horizon-btn"}
                  onClick={() => setHorizonDays(h.days)}
                >
                  {h.label}
                </button>
              ))}
            </div>

            {mode === "single" ? (
              <>
                {/* Target Price + % below Market */}
                <div className="field-pair">
                  <label className="field">
                    <span className="field-label">Target Price</span>
                    <div className={priceError ? "input-box error" : "input-box"}>
                      <input
                        aria-label="Price per XLM, in USDC"
                        inputMode="decimal"
                        placeholder={suggestPrice(market)}
                        value={price}
                        onChange={(e) => editPrice(e.target.value)}
                      />
                      <span className="unit">USDC</span>
                    </div>
                  </label>

                  <label className="field">
                    <span className="field-label">% below Market</span>
                    <div className="input-box">
                      <input
                        aria-label="Percent below market price"
                        inputMode="decimal"
                        placeholder="10.0"
                        value={pctInput}
                        onChange={(e) => editDiscountPct(e.target.value)}
                        disabled={!(market > 0)}
                      />
                      <span className="unit">%</span>
                    </div>
                  </label>
                </div>

                {priceError && <p className="inline-error">{priceError}</p>}

                {/* Discount Slider + Chips */}
                <div className="slider-block">
                  <input
                    type="range"
                    className="cyan-slider"
                    min={1}
                    max={30}
                    step={0.5}
                    value={sliderDiscount}
                    onChange={(e) => applyDiscountPreset(Number(e.target.value))}
                    disabled={!(market > 0)}
                    aria-label="Target discount below market"
                  />
                  <div className="slider-scale">
                    <span>1%</span>
                    <span>30%</span>
                  </div>
                  <div className="chip-row">
                    {DISCOUNT_PRESETS.map((pct) => {
                      const active = Number.isFinite(discount) && Math.abs(discount - pct) < 0.25;
                      return (
                        <button
                          key={pct}
                          type="button"
                          className={active ? "preset-chip active" : "preset-chip"}
                          onClick={() => applyDiscountPreset(pct)}
                          disabled={!(market > 0)}
                        >
                          {pct}%
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Amount USDC + Receive XLM */}
                <div className="field-pair">
                  <label className="field">
                    <span className="field-label">Amount (USDC)</span>
                    <div className="input-box">
                      <input
                        aria-label="USDC to spend"
                        inputMode="decimal"
                        placeholder="10"
                        value={amount}
                        onChange={(e) => editAmount(e.target.value)}
                      />
                      <span className="unit">USDC</span>
                    </div>
                  </label>

                  <div className="field">
                    <span className="field-label">Receive (XLM)</span>
                    <div className="input-box readonly">
                      <span className="readonly-val">{"problem" in form ? "0" : short(form.xlm)}</span>
                      <span className="unit">XLM</span>
                    </div>
                  </div>
                </div>
              </>
            ) : (
              <>
                {/* EARN LADDER CONTROLS */}
                <div className="field-pair">
                  <label className="field">
                    <span className="field-label">Top Price</span>
                    <div className={!ladderValid && /top price/i.test(ladder.problem) ? "input-box error" : "input-box"}>
                      <input
                        aria-label="Ladder top price in USDC"
                        inputMode="decimal"
                        placeholder={priceForDiscount(market, 5) || "0.108"}
                        value={ladderTop}
                        onChange={(e) => {
                          seededPrice.current = true;
                          setLadderTop(e.target.value);
                          clearFormNotice();
                        }}
                      />
                      <span className="unit">USDC</span>
                    </div>
                  </label>

                  <label className="field">
                    <span className="field-label">Bottom Price</span>
                    <div className={!ladderValid && /bottom price/i.test(ladder.problem) ? "input-box error" : "input-box"}>
                      <input
                        aria-label="Ladder bottom price in USDC"
                        inputMode="decimal"
                        placeholder={priceForDiscount(market, 15) || "0.097"}
                        value={ladderBottom}
                        onChange={(e) => {
                          seededPrice.current = true;
                          setLadderBottom(e.target.value);
                          clearFormNotice();
                        }}
                      />
                      <span className="unit">USDC</span>
                    </div>
                  </label>
                </div>

                {!ladderValid && (ladderTop || ladderBottom) && <p className="inline-error">{ladder.problem}</p>}

                <div className="chip-row">
                  {LADDER_RANGE_PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="preset-chip"
                      onClick={() => applyLadderRange(preset.top, preset.bottom)}
                      disabled={!(market > 0)}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>

                <div className="field-pair">
                  <label className="field">
                    <span className="field-label">Total Budget</span>
                    <div className="input-box">
                      <input
                        aria-label="Total USDC budget for ladder"
                        inputMode="decimal"
                        placeholder="30"
                        value={ladderBudget}
                        onChange={(e) => editAmount(e.target.value)}
                      />
                      <span className="unit">USDC</span>
                    </div>
                  </label>

                  <div className="field">
                    <span className="field-label">Rungs (orders)</span>
                    <div className="chip-row compact">
                      {LADDER_RUNG_CHOICES.map((n) => (
                        <button
                          key={n}
                          type="button"
                          className={ladderCount === n ? "preset-chip active" : "preset-chip"}
                          onClick={() => {
                            setLadderCount(n);
                            clearFormNotice();
                          }}
                        >
                          {n}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </>
            )}

            {/* Wallet Balance Slider + % Chips */}
            <div className="slider-block">
              <div className="bal-header">
                <span>Available</span>
                <span>{balance !== undefined ? `${short(balance)} test USDC` : wallet ? "Reading…" : "—"}</span>
              </div>
              <input
                type="range"
                className="cyan-slider"
                min={0}
                max={100}
                step={1}
                value={balancePct}
                onChange={(e) => applyBalancePct(Number(e.target.value))}
                disabled={!balance || balance <= 0n}
                aria-label="Percent of USDC balance"
              />
              <div className="chip-row">
                {BALANCE_PRESETS.map((pct) => (
                  <button
                    key={pct}
                    type="button"
                    className={balancePct === pct && balance && balance > 0n ? "preset-chip active" : "preset-chip"}
                    onClick={() => applyBalancePct(pct)}
                    disabled={!balance || balance <= 0n}
                  >
                    {pct}%
                  </button>
                ))}
              </div>
            </div>

            {/* Live Blend Liquidity Guard */}
            {plannedHealth && plannedHealth.level !== "ready" && plannedHealth.level !== "unknown" && (
              <p className={`pool-guard ${plannedHealth.level}`}>
                <strong>{plannedHealth.label}:</strong> {plannedHealth.detail}
              </p>
            )}

            {/* Primary CTA */}
            {!wallet ? (
              <button type="button" className="btn-primary" onClick={handleConnect} disabled={!!busy}>
                {busy ? `${busy}…` : "Connect wallet"}
              </button>
            ) : (
              <div className="cta-stack">
                {balance === 0n && (
                  <button type="button" className="btn-secondary" onClick={() => claim(wallet.address)} disabled={!!busy}>
                    Get test USDC from Blend faucet
                  </button>
                )}
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={!!busy || blend?.status === "Frozen" || (mode === "single" ? tooDear : !ladderValid)}
                >
                  {busy
                    ? `${busy}…`
                    : mode === "ladder"
                      ? `Place ${ladderCount}-rung Earn Ladder`
                      : "Place earning limit order"}
                </button>
              </div>
            )}

            {mode === "ladder" && (
              <p className="ladder-footnote">
                Each rung is placed as an independent Soroban order ({ladderCount} wallet confirmations) so unfilled
                rungs keep earning Blend interest separately.
              </p>
            )}

            {notice && (
              <p className={notice.bad ? "ticket-notice bad" : "ticket-notice"} role="status">
                {notice.text}
              </p>
            )}
          </form>
        </section>
      </div>

      {/* BOTTOM ORDERS DOCK */}
      <section className="panel orders-dock">
        <div className="dock-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "open"}
            className={activeTab === "open" ? "dock-tab active" : "dock-tab"}
            onClick={() => setActiveTab("open")}
          >
            Your Open Orders <span className="tab-count">{myOpenOrders.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "history"}
            className={activeTab === "history" ? "dock-tab active" : "dock-tab"}
            onClick={() => setActiveTab("history")}
          >
            Your History <span className="tab-count">{myHistory.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "book"}
            className={activeTab === "book" ? "dock-tab active" : "dock-tab"}
            onClick={() => setActiveTab("book")}
          >
            All Open Orders <span className="tab-count">{contractOpenOrders.length}</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "settlements"}
            className={activeTab === "settlements" ? "dock-tab active" : "dock-tab"}
            onClick={() => setActiveTab("settlements")}
          >
            Recent Settlements <span className="tab-count">{recentSettlements.length}</span>
          </button>
        </div>

        <div className="dock-body">
          {allOrders === undefined ? (
            <p className="dock-empty">Reading live orders from Stellar testnet…</p>
          ) : !wallet && (activeTab === "open" || activeTab === "history") ? (
            <p className="dock-empty">
              Connect a Stellar wallet to see your orders, or inspect <strong>All Open Orders</strong> and{" "}
              <strong>Recent Settlements</strong> live on testnet.
            </p>
          ) : displayedRows.length === 0 ? (
            <p className="dock-empty">
              {activeTab === "open"
                ? "No open orders yet. Place a single limit order or an Earn Ladder on the right."
                : activeTab === "history"
                  ? "No filled or cancelled orders for this wallet yet."
                  : activeTab === "book"
                    ? "No open orders on the shared testnet contract right now."
                    : "No recent settled orders found."}
            </p>
          ) : (
            <div className="table-wrap">
              <table className="orders-table">
                <thead>
                  <tr>
                    <th>Order</th>
                    <th>Owner</th>
                    <th>Deposit</th>
                    <th>{isClosedTab ? "Limit / Eff. Entry" : "Target / Eff. Price"}</th>
                    <th>Receive (XLM)</th>
                    <th>Blend Interest</th>
                    <th>{isClosedTab ? "Outcome" : "Liquidity Health"}</th>
                    <th className="align-right">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {displayedRows.map((row) => {
                    const { id, order, value } = row;
                    const isMine = wallet?.address === order.owner;
                    const isOpen = order.status === OPEN;
                    const receipt = receipts[String(id)];
                    const interest = isOpen ? earned(value, order.usdc_amount) : receiptInterest(row, receipt);
                    const health = isOpen ? assessOrderHealth(value, order.usdc_amount, blend) : undefined;
                    const eff =
                      interest !== undefined && interest > 0n && (isOpen || order.status === FILLED)
                        ? effectiveEntryPrice(order.usdc_amount, interest, order.xlm_amount)
                        : undefined;
                    return (
                      <tr key={id}>
                        <td className="mono">#{id}</td>
                        <td className="mono">
                          <a href={explorer("account", order.owner)} target="_blank" rel="noreferrer">
                            {isMine ? "You" : `${order.owner.slice(0, 4)}…${order.owner.slice(-4)}`}
                          </a>
                        </td>
                        <td className="mono">{short(order.usdc_amount)} USDC</td>
                        <td className="mono">
                          <div>
                            $
                            {eff !== undefined
                              ? showPrecisePrice(Number(order.usdc_amount) / Number(order.xlm_amount))
                              : showPrice(order.usdc_amount, order.xlm_amount)}
                          </div>
                          {eff !== undefined && <div className="eff-sub up">Eff. ${showPrecisePrice(eff)}</div>}
                        </td>
                        <td className="mono">{short(order.xlm_amount)} XLM</td>
                        <td className={interest !== undefined && interest >= 0n ? "mono up" : "mono muted"}>
                          {interest !== undefined ? `+${formatAmount(interest)} USDC` : "Settled"}
                        </td>
                        <td>
                          {isOpen && health ? (
                            <span className={`health-pill ${health.level}`} title={health.detail}>
                              <span className="health-dot" />
                              {health.label}
                            </span>
                          ) : (
                            <span className={order.status === FILLED ? "status-tag filled" : "status-tag cancelled"}>
                              {order.status === FILLED ? "Filled" : "Cancelled"}
                            </span>
                          )}
                        </td>
                        <td className="align-right">
                          {isOpen ? (
                            isMine && wallet ? (
                              <button
                                type="button"
                                className="btn-cancel"
                                onClick={() => cancel(wallet.address, id)}
                                disabled={!!busy}
                              >
                                Cancel
                              </button>
                            ) : (
                              <span className="muted">—</span>
                            )
                          ) : (
                            <button
                              type="button"
                              className="btn-receipt"
                              onClick={() => setSelectedReceipt(row)}
                            >
                              Receipt
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {selectedReceipt && (
        <ReceiptModal
          id={selectedReceipt.id}
          order={selectedReceipt.order}
          receipt={receipts[String(selectedReceipt.id)]}
          onClose={() => setSelectedReceipt(undefined)}
        />
      )}

      {/* BOTTOM STATUS BAR */}
      <footer className="status-bar">
        <div className="status-left">
          <span className="op-pill">
            <span className="dot" />
            Operational · Stellar Testnet
          </span>
          <a href={explorer("contract", deployment.contractId)} target="_blank" rel="noreferrer">
            Order Contract
          </a>
          <a href={explorer("contract", BLEND_POOL)} target="_blank" rel="noreferrer">
            Blend v2 Pool
          </a>
        </div>
        <div className="status-right">
          <span>Test tokens only · Variable Blend interest · Subject to pool liquidity · Unaudited</span>
        </div>
      </footer>
    </div>
  );
}
