"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { OPEN } from "../../common/contract.ts";
import { BLEND_POOL, explorer } from "../../common/network.ts";
import deployment from "../../deployments/testnet.json";
import type { MarketSnapshot } from "./api/market/route.ts";
import { TopNav } from "../components/TopNav.tsx";
import { type OrderRow, readAllOrders } from "../lib/orders.ts";
import { formatApy, formatCompactUsd, short } from "../lib/view.ts";
import { type ConnectedWallet, connectWallet, disconnectWallet, getConnectedWallet } from "../lib/wallet.ts";

export default function LandingPage() {
  const [wallet, setWallet] = useState<ConnectedWallet>();
  const [busy, setBusy] = useState<string>();
  const [marketData, setMarketData] = useState<MarketSnapshot>();
  const [orders, setOrders] = useState<OrderRow[]>();

  useEffect(() => {
    getConnectedWallet().then((active) => {
      if (active) setWallet(active);
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/market?tf=15m")
      .then((res) => (res.ok ? (res.json() as Promise<MarketSnapshot>) : undefined))
      .then((snap) => {
        if (!cancelled && snap) setMarketData(snap);
      })
      .catch(() => {});
    readAllOrders()
      .then((rows) => {
        if (!cancelled) setOrders(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  async function handleConnect() {
    setBusy("Connecting");
    try {
      const connected = await connectWallet();
      if (connected) setWallet(connected);
    } catch {
      // Wallet errors surface on /trade where actions execute.
    } finally {
      setBusy(undefined);
    }
  }

  async function handleDisconnect() {
    await disconnectWallet();
    setWallet(undefined);
  }

  const stats = useMemo(() => {
    const all = orders ?? [];
    const open = all.filter((r) => r.order.status === OPEN);
    const activeUsdc = open.reduce((sum, r) => sum + (r.value > 0n ? r.value : r.order.usdc_amount), 0n);
    return { total: all.length, openCount: open.length, activeUsdc };
  }, [orders]);

  const market = marketData?.price ?? null;
  const blend = marketData?.blend ?? null;
  const sampleTarget = market ? market * 0.9 : null;

  return (
    <div className="landing-page">
      <TopNav
        active="overview"
        wallet={wallet}
        busy={busy}
        onConnect={handleConnect}
        onDisconnect={handleDisconnect}
      />

      <main className="landing-main">
        {/* HERO */}
        <section className="hero">
          <div className="hero-copy">
            <div className="eyebrow">
              <span className="dot" />
              Live on Stellar Testnet · Soroban + Blend v2
            </div>
            <h1>Yield-powered XLM accumulation on Stellar.</h1>
            <p className="hero-lead">
              Set a single buy price with <strong>Earn Limit</strong> or split your budget across a price range with{" "}
              <strong>Earn Ladder</strong>. Every waiting USDC is supplied to Blend v2 automatically, earning variable
              lending interest until your target fills or you cancel.
            </p>
            <div className="hero-ctas">
              <Link href="/trade" className="btn-hero-primary">
                Launch trading terminal →
              </Link>
              <a
                href={explorer("contract", deployment.contractId)}
                target="_blank"
                rel="noreferrer"
                className="btn-hero-secondary"
              >
                Inspect Soroban contract ↗
              </a>
            </div>
            <p className="wallet-strip">
              Connect with <strong>Varial</strong>, <strong>Albedo</strong>, <strong>xBull</strong>,{" "}
              <strong>LOBSTR</strong>, <strong>Hana</strong>, or <strong>Rabet</strong>.
            </p>
          </div>

          {/* LIVE TERMINAL PREVIEW CARD */}
          <div className="hero-card">
            <div className="hero-card-head">
              <div className="pair-badge">
                <span className="xlm-icon sm" aria-hidden="true">
                  ✦
                </span>
                <div>
                  <div className="pair-name">XLM / USDC</div>
                  <div className="pair-sub">
                    Blend v2 · {blend ? `${blend.status} (${blend.utilizationPct.toFixed(1)}% util)` : "Testnet Pool"}
                  </div>
                </div>
              </div>
              <span className="hero-price-pill">{market ? `$${market.toFixed(4)}` : "Live feed"}</span>
            </div>

            <div className="hero-apy-block">
              <span className="apy-label">LIVE BLEND SUPPLY APY</span>
              <div className="apy-big">{formatApy(blend?.supplyApyPct)}</div>
              <span className="hero-apy-sub">Variable testnet borrower interest on waiting USDC</span>
            </div>

            <div className="hero-mini-chart" aria-hidden="true">
              <svg viewBox="0 0 360 104" className="hero-svg">
                <line x1="8" y1="24" x2="352" y2="24" stroke="#132536" strokeWidth="1" />
                <line x1="8" y1="54" x2="352" y2="54" stroke="#132536" strokeWidth="1" />
                <line x1="8" y1="84" x2="352" y2="84" stroke="#132536" strokeWidth="1" />
                {[
                  [28, 30, 48, true],
                  [52, 36, 52, false],
                  [76, 32, 48, true],
                  [100, 24, 42, true],
                  [124, 26, 44, false],
                  [148, 34, 48, false],
                  [172, 28, 42, true],
                  [196, 20, 36, true],
                  [220, 24, 40, false],
                  [244, 30, 46, false],
                  [268, 24, 38, true],
                  [292, 18, 34, true],
                  [316, 22, 38, false],
                ].map(([x, top, bot, up], idx) => (
                  <g key={idx}>
                    <line
                      x1={x as number}
                      y1={(top as number) - 5}
                      x2={x as number}
                      y2={(bot as number) + 5}
                      stroke={up ? "#00d386" : "#f0445c"}
                      strokeWidth="1.4"
                    />
                    <rect
                      x={(x as number) - 4.5}
                      y={top as number}
                      width="9"
                      height={(bot as number) - (top as number)}
                      rx="1"
                      fill={up ? "#00d386" : "#f0445c"}
                    />
                  </g>
                ))}
                {/* Ladder rungs preview */}
                <line x1="8" y1="62" x2="352" y2="62" stroke="#4fd1ff" strokeWidth="1" strokeDasharray="4 4" opacity="0.7" />
                <line x1="8" y1="78" x2="352" y2="78" stroke="#eff6fc" strokeWidth="1.2" strokeDasharray="5 4" />
                <rect x="14" y="66" width="132" height="22" rx="4" fill="#0a1520" stroke="#4fd1ff" strokeWidth="1" />
                <text x="24" y="81" fill="#eff6fc" fontSize="10.5" fontWeight="700">
                  Earn Ladder {sampleTarget ? `$${sampleTarget.toFixed(4)}` : "-10%"}
                </text>
                <rect x="150" y="66" width="94" height="22" rx="4" fill="#00d386" />
                <text x="197" y="81" textAnchor="middle" fill="#06131d" fontSize="10.5" fontWeight="700">
                  Earning USDC
                </text>
              </svg>
            </div>

            <div className="hero-card-foot">
              <div>
                <span>Orders placed</span>
                <strong>{orders ? stats.total : "--"}</strong>
              </div>
              <div>
                <span>Open now</span>
                <strong className="up">{orders ? stats.openCount : "--"}</strong>
              </div>
              <div>
                <span>Active USDC</span>
                <strong>{orders ? `${short(stats.activeUsdc)} USDC` : "--"}</strong>
              </div>
            </div>
          </div>
        </section>

        {/* LIVE METRICS STRIP */}
        <section className="metrics-strip" aria-label="Live testnet metrics">
          <div className="metric-card">
            <span className="metric-label">XLM / USDC Market</span>
            <strong className="metric-val">{market ? `$${market.toFixed(4)}` : "--"}</strong>
            <span
              className={
                marketData?.change24h === null || marketData?.change24h === undefined
                  ? "metric-sub"
                  : marketData.change24h >= 0
                    ? "metric-sub up"
                    : "metric-sub down"
              }
            >
              {marketData?.change24h !== null && marketData?.change24h !== undefined
                ? `${marketData.change24h >= 0 ? "+" : ""}${marketData.change24h.toFixed(2)}% (24h CoinGecko)`
                : "Live market price"}
            </span>
          </div>

          <div className="metric-card">
            <span className="metric-label">Blend v2 Supply APY</span>
            <strong className="metric-val up">{formatApy(blend?.supplyApyPct)}</strong>
            <span className="metric-sub">
              {blend ? `${blend.status} · ${blend.utilizationPct.toFixed(1)}% utilization` : "On-chain testnet pool"}
            </span>
          </div>

          <div className="metric-card">
            <span className="metric-label">Blend Free Liquidity</span>
            <strong className="metric-val">{blend ? formatCompactUsd(blend.availableUsdc) : "--"}</strong>
            <span className="metric-sub">Immediately withdrawable USDC on Blend</span>
          </div>

          <div className="metric-card">
            <span className="metric-label">Testnet Contract Orders</span>
            <strong className="metric-val">{orders ? `${stats.total} total` : "--"}</strong>
            <span className="metric-sub">
              {orders ? `${stats.openCount} open · receipts live on-chain` : "Live Soroban contract state"}
            </span>
          </div>
        </section>

        {/* PRODUCT MODES */}
        <section className="section-block">
          <div className="section-head">
            <span className="section-kicker">LIVE ON TESTNET</span>
            <h2>Built for USDC holders accumulating XLM on dips.</h2>
          </div>

          <div className="steps-grid">
            <article className="step-card">
              <span className="step-num">01 · EARN LIMIT</span>
              <h3>Single-price yielding orders</h3>
              <p>
                Pick your USDC deposit and target XLM price. The Soroban contract supplies your USDC to Blend v2 in the
                same transaction. Anyone can fill atomically by delivering your exact XLM, and you get XLM plus 100% of
                the accrued Blend interest.
              </p>
            </article>

            <article className="step-card">
              <span className="step-num">02 · EARN LADDER</span>
              <h3>Multi-rung dip accumulation</h3>
              <p>
                No need to call the exact bottom. Pick a buying range, budget, and 2–5 rungs. Each level becomes an
                independent Soroban order with its own Blend shares, so unfilled lower rungs keep earning even after
                upper levels fill.
              </p>
            </article>

            <article className="step-card">
              <span className="step-num">03 · HEALTH &amp; RECEIPTS</span>
              <h3>Live liquidity checks &amp; effective entry</h3>
              <p>
                Every open order displays real-time Blend liquidity health against pool status and free cash. Every
                filled or cancelled order produces an on-chain settlement receipt showing exact Blend interest earned
                and your lower effective XLM entry price.
              </p>
            </article>
          </div>
        </section>

        {/* COMPARISON + V2 ROADMAP */}
        <section className="section-block">
          <div className="section-head">
            <span className="section-kicker">ARCHITECTURE &amp; ROADMAP</span>
            <h2>Simple, oracle-free core today, with a clear path to higher returns.</h2>
          </div>

          <div className="compare-grid">
            <div className="compare-card highlight-card">
              <h3>Shipped today (Testnet v1)</h3>
              <ul>
                <li>Single-sided USDC → XLM limit orders and 2–5 rung Earn Ladders on Blend v2</li>
                <li>Oracle-free Soroban contract checks exact token amounts only</li>
                <li>Permissionless atomic fills + live Stellar DEX 1m–1D candlestick chart</li>
                <li>Real-time Blend pool status / liquidity health badges and on-chain settlement receipts</li>
                <li>Multi-wallet support via Stellar Wallets Kit (Varial, Albedo, xBull, LOBSTR, Hana, Rabet)</li>
              </ul>
            </div>

            <div className="compare-card muted-card">
              <h3>Next upgrades (V2 roadmap)</h3>
              <ul>
                <li>
                  <strong>Multi-pool Blend routing:</strong> select the best active Blend pool per order using status,
                  utilization, and available-liquidity caps
                </li>
                <li>
                  <strong>Conditional BLND rewards:</strong> track &amp; harvest supplier emissions automatically when
                  active on mainnet USDC reserves
                </li>
                <li>
                  <strong>Competitive execution rebates:</strong> let fillers compete to return part of the fill spread
                  to order owners
                </li>
                <li>
                  <strong>Opt-in Range Orders mode:</strong> hybrid Blend → Aquarius / SushiSwap V3 concentrated
                  liquidity as a separate risk-disclosed mode
                </li>
              </ul>
            </div>
          </div>
        </section>

        {/* TRANSPARENT LIMITS & BOTTOM CTA */}
        <section className="limits-banner">
          <div>
            <h3>Honest testnet scope &amp; risks</h3>
            <p>
              Testnet only and unaudited. Supports USDC → XLM buy orders with no partial fills yet. Withdrawals depend
              on Blend pool solvency and available USDC liquidity. If borrowers utilize 100% of Blend&apos;s USDC
              reserve, fills and cancels wait until liquidity returns. Order storage persists for 120 days before
              needing restoration.
            </p>
          </div>
          <Link href="/trade" className="btn-hero-primary">
            Open trading terminal →
          </Link>
        </section>
      </main>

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
          <span>Stellar Hacks: Full Orbit · Built with Soroban SDK &amp; Blend v2</span>
        </div>
      </footer>
    </div>
  );
}
