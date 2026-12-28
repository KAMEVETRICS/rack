"use client";

import Link from "next/link";
import { explorer } from "../../common/network.ts";
import { short } from "../lib/view.ts";
import type { ConnectedWallet } from "../lib/wallet.ts";

type Props = {
  active: "overview" | "trade";
  wallet?: ConnectedWallet;
  balance?: bigint;
  busy?: string;
  onConnect?: () => void;
  onDisconnect?: () => void;
  onClaim?: () => void;
};

export function TopNav({ active, wallet, balance, busy, onConnect, onDisconnect, onClaim }: Props) {
  return (
    <header className="topbar">
      <div className="topbar-left">
        <Link href="/" className="brand">
          <svg className="brand-mark" viewBox="0 0 28 28" fill="none" aria-hidden="true">
            <rect x="2" y="2" width="24" height="24" rx="7" stroke="currentColor" strokeWidth="1.8" />
            <path d="M8 18.5L13 13.5L16 16.5L20.5 10" stroke="#00d386" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="20.5" cy="10" r="2" fill="#4fd1ff" />
          </svg>
          <span>Rack</span>
        </Link>
        <nav className="topnav" aria-label="Primary">
          <Link href="/" className={active === "overview" ? "nav-link active" : "nav-link"}>
            Overview
          </Link>
          <Link href="/trade" className={active === "trade" ? "nav-link active" : "nav-link"}>
            Trade
          </Link>
        </nav>
      </div>

      <div className="topbar-right">
        <span className="net-pill">
          <span className="dot" />
          Testnet
        </span>

        {wallet && balance !== undefined && (
          <div className="bal-pill">
            <span className="bal-val">{short(balance)} USDC</span>
            {balance === 0n && onClaim && (
              <button type="button" className="faucet-chip" onClick={onClaim} disabled={!!busy}>
                Get test USDC
              </button>
            )}
          </div>
        )}

        {wallet ? (
          <div className="wallet-pill">
            <span className="wallet-name">{wallet.walletName}</span>
            <a
              href={explorer("account", wallet.address)}
              target="_blank"
              rel="noreferrer"
              className="wallet-addr"
              title={wallet.address}
            >
              {wallet.address.slice(0, 4)}…{wallet.address.slice(-4)}
            </a>
            {onDisconnect && (
              <button
                type="button"
                className="wallet-disconnect"
                onClick={onDisconnect}
                disabled={!!busy}
                aria-label="Disconnect wallet"
                title="Disconnect wallet"
              >
                ×
              </button>
            )}
          </div>
        ) : onConnect ? (
          <button type="button" className="btn-connect" onClick={onConnect} disabled={!!busy}>
            Connect wallet
          </button>
        ) : (
          <Link href="/trade" className="btn-connect">
            Launch app
          </Link>
        )}
      </div>
    </header>
  );
}
