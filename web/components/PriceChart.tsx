"use client";

import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { type Candle, TIMEFRAMES, type Timeframe } from "../lib/candles.ts";
import { formatApy } from "../lib/view.ts";

export type OpenOrderLine = { id: number; price: number };
export type LadderLine = { index: number; price: number };

type Props = {
  candles: Candle[];
  tf: Timeframe;
  onTfChange: (tf: Timeframe) => void;
  source?: string;
  market: number;
  targetPrice?: number;
  targetTooHigh?: boolean;
  ladderLines?: LadderLine[];
  apyPct?: number | null;
  openOrders?: OpenOrderLine[];
  onPickPrice?: (price: number) => void;
  loading?: boolean;
};

const PAD_L = 14;
const PAD_R = 70;
const PAD_T = 36;
const PAD_B = 28;

function fmtPrice(p: number): string {
  if (!Number.isFinite(p)) return "—";
  if (p >= 10) return p.toFixed(2);
  if (p >= 1) return p.toFixed(3);
  return p.toFixed(4);
}

function fmtTime(ms: number, tf: Timeframe): string {
  const d = new Date(ms);
  if (tf === "1m" || tf === "5m" || tf === "15m" || tf === "1h") {
    return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return d.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function PriceChart({
  candles,
  tf,
  onTfChange,
  source = "Stellar DEX",
  market,
  targetPrice,
  targetTooHigh,
  ladderLines,
  apyPct,
  openOrders = [],
  onPickPrice,
  loading,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 720, h: 380 });
  const [hoverIdx, setHoverIdx] = useState<number>();
  const [hoverY, setHoverY] = useState<number>();

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const update = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 120 && rect.height > 120) {
        setSize({ w: Math.round(rect.width), h: Math.round(rect.height) });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const W = size.w;
  const H = size.h;
  const PLOT_W = Math.max(100, W - PAD_L - PAD_R);
  const PLOT_H = Math.max(100, H - PAD_T - PAD_B);

  const { minP, maxP, targetPinned } = useMemo(() => {
    if (candles.length === 0) {
      const p = market > 0 ? market : 0.11;
      return { minP: p * 0.9, maxP: p * 1.1, targetPinned: null as "low" | "high" | null };
    }

    // Use candle bodies plus trimmed wicks so single-stroop SDEX dust trades never squish the chart.
    const closes = candles.map((c) => c.close).sort((a, b) => a - b);
    const median = closes[Math.floor(closes.length / 2)]!;
    const maxWickDev = tf === "1d" ? 0.35 : tf === "4h" ? 0.18 : 0.06;

    const vals: number[] = [];
    for (const c of candles) {
      vals.push(c.open, c.close);
      if (Math.abs(c.low - median) / median <= maxWickDev) vals.push(c.low);
      if (Math.abs(c.high - median) / median <= maxWickDev) vals.push(c.high);
    }
    if (market > 0 && Math.abs(market - median) / median <= maxWickDev) vals.push(market);

    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    const naturalSpan = Math.max(hi - lo, median * 0.0025);
    let pinned: "low" | "high" | null = null;

    if (targetPrice && targetPrice > 0) {
      if (targetPrice < lo - naturalSpan * 2) {
        pinned = "low";
      } else if (targetPrice > hi + naturalSpan * 2) {
        pinned = "high";
      } else {
        lo = Math.min(lo, targetPrice);
        hi = Math.max(hi, targetPrice);
      }
    }

    if (hi - lo < median * 0.002) {
      lo = median * 0.999;
      hi = median * 1.001;
    }
    const padTop = (hi - lo) * 0.12;
    const padBot = (hi - lo) * (pinned === "low" ? 0.28 : 0.12);
    return { minP: Math.max(0.0001, lo - padBot), maxP: hi + padTop, targetPinned: pinned };
  }, [candles, market, targetPrice, tf]);

  const priceToY = (p: number) => PAD_T + ((maxP - p) / (maxP - minP)) * PLOT_H;
  const yToPrice = (y: number) => maxP - ((y - PAD_T) / PLOT_H) * (maxP - minP);

  const activeCandle = hoverIdx !== undefined ? candles[hoverIdx] : candles.at(-1);
  const priceTicks = useMemo(() => {
    const count = 6;
    return Array.from({ length: count }, (_, i) => maxP - ((maxP - minP) * i) / (count - 1));
  }, [minP, maxP]);

  const timeTicks = useMemo(() => {
    if (candles.length < 2) return [];
    const steps = Math.min(5, candles.length - 1);
    return Array.from({ length: steps + 1 }, (_, i) => {
      const idx = Math.round((i * (candles.length - 1)) / steps);
      return { idx, time: candles[idx]!.time };
    });
  }, [candles]);

  function handleMove(event: MouseEvent<SVGSVGElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (x < PAD_L || x > W - PAD_R || y < PAD_T || y > H - PAD_B) {
      setHoverIdx(undefined);
      setHoverY(undefined);
      return;
    }
    setHoverY(y);
    if (candles.length > 0) {
      const idx = Math.min(candles.length - 1, Math.max(0, Math.floor(((x - PAD_L) / PLOT_W) * candles.length)));
      setHoverIdx(idx);
    }
  }

  function handleClick() {
    if (!onPickPrice || hoverY === undefined) return;
    const picked = yToPrice(hoverY);
    if (picked > 0 && (!(market > 0) || picked < market)) {
      onPickPrice(picked);
    }
  }

  const marketY = market > 0 ? Math.min(H - PAD_B, Math.max(PAD_T, priceToY(market))) : undefined;
  const targetY =
    targetPrice !== undefined && targetPrice > 0
      ? targetPinned === "low"
        ? H - PAD_B - 14
        : targetPinned === "high"
          ? PAD_T + 14
          : priceToY(targetPrice)
      : undefined;

  const stepX = candles.length > 0 ? PLOT_W / candles.length : PLOT_W;
  const candleW = Math.max(3, Math.min(10, stepX * 0.62));
  const hoverPrice = hoverY !== undefined ? yToPrice(hoverY) : undefined;

  const candleDelta = activeCandle ? activeCandle.close - activeCandle.open : 0;
  const candlePct = activeCandle && activeCandle.open > 0 ? (candleDelta / activeCandle.open) * 100 : 0;
  const tfLabel = TIMEFRAMES.find((t) => t.id === tf)?.label ?? tf;

  const targetPrefix = targetPinned === "low" ? "↓ " : targetPinned === "high" ? "↑ " : "";
  const targetLeftLabel = targetPrice ? `${targetPrefix}Limit Buy ${fmtPrice(targetPrice)}` : "";
  const targetApyLabel = targetTooHigh ? "Above Market" : `APY ${formatApy(apyPct)}`;
  const leftTagW = Math.max(122, targetLeftLabel.length * 7.2 + 20);
  const rightTagW = Math.max(96, targetApyLabel.length * 7.6 + 20);

  return (
    <div className="chart-shell">
      <div className="chart-toolbar">
        <div className="tf-group" role="group" aria-label="Chart timeframe">
          {TIMEFRAMES.map((item) => (
            <button
              key={item.id}
              type="button"
              className={tf === item.id ? "tf-btn active" : "tf-btn"}
              onClick={() => onTfChange(item.id)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <span className="chart-hint">Click below market to set target price</span>
      </div>

      <div className="chart-stage" ref={stageRef}>
        {activeCandle && (
          <div className="ohlc-bar">
            <span className="ohlc-pair">
              XLM / USDC · {source} · {tfLabel}
            </span>
            <span>
              O <strong className={candleDelta >= 0 ? "up" : "down"}>{fmtPrice(activeCandle.open)}</strong>
            </span>
            <span>
              H <strong className={candleDelta >= 0 ? "up" : "down"}>{fmtPrice(activeCandle.high)}</strong>
            </span>
            <span>
              L <strong className={candleDelta >= 0 ? "up" : "down"}>{fmtPrice(activeCandle.low)}</strong>
            </span>
            <span>
              C <strong className={candleDelta >= 0 ? "up" : "down"}>{fmtPrice(activeCandle.close)}</strong>
            </span>
            <span className={candleDelta >= 0 ? "up" : "down"}>
              {candleDelta >= 0 ? "+" : ""}
              {candlePct.toFixed(2)}%
            </span>
          </div>
        )}

        {candles.length === 0 ? (
          <div className="chart-empty">
            {loading ? "Loading live XLM/USDC market candles…" : "Market chart is temporarily unavailable."}
          </div>
        ) : (
          <svg
            className="chart-svg"
            width={W}
            height={H}
            viewBox={`0 0 ${W} ${H}`}
            onMouseMove={handleMove}
            onMouseLeave={() => {
              setHoverIdx(undefined);
              setHoverY(undefined);
            }}
            onClick={handleClick}
            role="img"
            aria-label="XLM to USDC price chart"
          >
            <defs>
              <clipPath id="candlePlotClip">
                <rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} />
              </clipPath>
            </defs>
            {/* Gridlines & right price axis (skip ticks colliding with active price pills) */}
            {priceTicks.map((tick, idx) => {
              const y = priceToY(tick);
              const collidesMarket = marketY !== undefined && Math.abs(y - marketY) < 16;
              const collidesTarget = targetY !== undefined && Math.abs(y - targetY) < 16;
              const collidesHover = hoverY !== undefined && Math.abs(y - hoverY) < 16;
              return (
                <g key={idx}>
                  <line x1={PAD_L} y1={y} x2={W - PAD_R} y2={y} stroke="#112232" strokeWidth="1" />
                  {!collidesMarket && !collidesTarget && !collidesHover && (
                    <text x={W - PAD_R + 8} y={y + 4} fill="#668096" fontSize="11" fontFamily="inherit">
                      {fmtPrice(tick)}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Vertical gridlines & bottom time axis */}
            {timeTicks.map(({ idx, time }) => {
              const x = PAD_L + (idx + 0.5) * stepX;
              return (
                <g key={idx}>
                  <line x1={x} y1={PAD_T} x2={x} y2={H - PAD_B} stroke="#0e1d2b" strokeWidth="1" />
                  <text x={x} y={H - 8} textAnchor="middle" fill="#668096" fontSize="10.5" fontFamily="inherit">
                    {fmtTime(time, tf)}
                  </text>
                </g>
              );
            })}

            {/* Existing user open orders in range */}
            {openOrders
              .filter((o) => o.price >= minP && o.price <= maxP)
              .map((o) => {
                const y = priceToY(o.price);
                return (
                  <g key={o.id}>
                    <line
                      x1={PAD_L}
                      y1={y}
                      x2={W - PAD_R}
                      y2={y}
                      stroke="rgba(0, 211, 134, 0.45)"
                      strokeWidth="1"
                      strokeDasharray="3 4"
                    />
                    <rect x={PAD_L + 4} y={y - 16} width="82" height="15" rx="3" fill="#0b2824" stroke="#00d386" strokeWidth="0.7" />
                    <text x={PAD_L + 10} y={y - 5} fill="#00d386" fontSize="10" fontWeight="600">
                      #{o.id} @ {fmtPrice(o.price)}
                    </text>
                  </g>
                );
              })}

            {/* Candlesticks (clipped to plot bounds so dust wicks never escape axis) */}
            <g clipPath="url(#candlePlotClip)">
              {candles.map((c, idx) => {
                const cx = PAD_L + (idx + 0.5) * stepX;
                const up = c.close >= c.open;
                const color = up ? "#00d386" : "#f0445c";
                const highY = priceToY(c.high);
                const lowY = priceToY(c.low);
                const bodyTop = priceToY(Math.max(c.open, c.close));
                const bodyBot = priceToY(Math.min(c.open, c.close));
                const bodyH = Math.max(1.5, bodyBot - bodyTop);
                return (
                  <g key={c.time}>
                    <line x1={cx} y1={highY} x2={cx} y2={lowY} stroke={color} strokeWidth="1.2" />
                    <rect
                      x={cx - candleW / 2}
                      y={bodyTop}
                      width={candleW}
                      height={bodyH}
                      fill={color}
                      rx="1"
                      opacity={hoverIdx === idx ? 1 : 0.92}
                    />
                  </g>
                );
              })}
            </g>

            {/* Hover crosshair */}
            {hoverY !== undefined && hoverIdx !== undefined && (
              <g pointerEvents="none">
                <line
                  x1={PAD_L}
                  y1={hoverY}
                  x2={W - PAD_R}
                  y2={hoverY}
                  stroke="rgba(125, 150, 170, 0.35)"
                  strokeDasharray="3 3"
                />
                <line
                  x1={PAD_L + (hoverIdx + 0.5) * stepX}
                  y1={PAD_T}
                  x2={PAD_L + (hoverIdx + 0.5) * stepX}
                  y2={H - PAD_B}
                  stroke="rgba(125, 150, 170, 0.25)"
                  strokeDasharray="3 3"
                />
                {hoverPrice !== undefined && (
                  <>
                    <rect x={W - PAD_R + 3} y={hoverY - 10} width="62" height="20" rx="3" fill="#1b3145" />
                    <text x={W - PAD_R + 34} y={hoverY + 4} textAnchor="middle" fill="#eff6fc" fontSize="11" fontWeight="600">
                      {fmtPrice(hoverPrice)}
                    </text>
                  </>
                )}
              </g>
            )}

            {/* Current Market Price Line & Tag */}
            {marketY !== undefined && (
              <g pointerEvents="none">
                <line
                  x1={PAD_L}
                  y1={marketY}
                  x2={W - PAD_R}
                  y2={marketY}
                  stroke="#f0445c"
                  strokeWidth="1"
                  strokeDasharray="2 3"
                />
                <rect x={W - PAD_R + 3} y={marketY - 10} width="62" height="20" rx="3" fill="#f0445c" />
                <text x={W - PAD_R + 34} y={marketY + 4} textAnchor="middle" fill="#ffffff" fontSize="11" fontWeight="700">
                  {fmtPrice(market)}
                </text>
              </g>
            )}

            {/* Target Limit Price Dashed Line OR Earn Ladder Rungs */}
            {ladderLines && ladderLines.length > 0 ? (
              <g pointerEvents="none">
                {ladderLines.map((rung, idx) => {
                  const inRange = rung.price >= minP && rung.price <= maxP;
                  // Keep out-of-range ladder rungs stacked cleanly at bottom of short-TF charts.
                  const y = inRange ? priceToY(rung.price) : H - PAD_B - 14 - (ladderLines.length - 1 - idx) * 20;
                  const label = `${inRange ? "" : "↓ "}Rung ${rung.index} · ${fmtPrice(rung.price)}`;
                  const tagW = Math.max(108, label.length * 7 + 18);
                  return (
                    <g key={rung.index}>
                      <line
                        x1={PAD_L}
                        y1={y}
                        x2={W - PAD_R}
                        y2={y}
                        stroke="#4fd1ff"
                        strokeWidth="1.15"
                        strokeDasharray="5 5"
                        opacity={inRange ? 0.9 : 0.55}
                      />
                      <rect x={PAD_L + 10} y={y - 9} width={tagW} height="18" rx="3" fill="#0b1622" stroke="#4fd1ff" strokeWidth="0.9" />
                      <text x={PAD_L + 10 + tagW / 2} y={y + 3.5} textAnchor="middle" fill="#eff6fc" fontSize="10" fontWeight="700">
                        {label}
                      </text>
                      {inRange && (
                        <>
                          <rect x={W - PAD_R + 3} y={y - 9} width="62" height="18" rx="3" fill="#163248" stroke="#4fd1ff" strokeWidth="0.7" />
                          <text x={W - PAD_R + 34} y={y + 3.5} textAnchor="middle" fill="#eff6fc" fontSize="10" fontWeight="700">
                            {fmtPrice(rung.price)}
                          </text>
                        </>
                      )}
                    </g>
                  );
                })}
              </g>
            ) : (
              targetY !== undefined &&
              targetPrice !== undefined && (
                <g pointerEvents="none">
                  <line
                    x1={PAD_L}
                    y1={targetY}
                    x2={W - PAD_R}
                    y2={targetY}
                    stroke={targetTooHigh ? "#f0445c" : "#eff6fc"}
                    strokeWidth="1.3"
                    strokeDasharray="6 5"
                    opacity={targetPinned ? 0.7 : 1}
                  />
                  <rect
                    x={PAD_L + 10}
                    y={targetY - 12}
                    width={leftTagW}
                    height="24"
                    rx="4"
                    fill="#0b1622"
                    stroke={targetTooHigh ? "#f0445c" : "#4fd1ff"}
                    strokeWidth="1"
                  />
                  <text x={PAD_L + 10 + leftTagW / 2} y={targetY + 4} textAnchor="middle" fill="#eff6fc" fontSize="11" fontWeight="700">
                    {targetLeftLabel}
                  </text>
                  <rect
                    x={PAD_L + 14 + leftTagW}
                    y={targetY - 12}
                    width={rightTagW}
                    height="24"
                    rx="4"
                    fill={targetTooHigh ? "#2c1119" : "#eff6fc"}
                  />
                  <text
                    x={PAD_L + 14 + leftTagW + rightTagW / 2}
                    y={targetY + 4}
                    textAnchor="middle"
                    fill={targetTooHigh ? "#ff7d91" : "#06131d"}
                    fontSize="11"
                    fontWeight="700"
                  >
                    {targetApyLabel}
                  </text>
                  <rect
                    x={W - PAD_R + 3}
                    y={targetY - 10}
                    width="62"
                    height="20"
                    rx="3"
                    fill={targetTooHigh ? "#f0445c" : "#eff6fc"}
                  />
                  <text
                    x={W - PAD_R + 34}
                    y={targetY + 4}
                    textAnchor="middle"
                    fill={targetTooHigh ? "#ffffff" : "#06131d"}
                    fontSize="11"
                    fontWeight="700"
                  >
                    {fmtPrice(targetPrice)}
                  </text>
                </g>
              )
            )}
          </svg>
        )}
      </div>
    </div>
  );
}
