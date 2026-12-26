"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { Transaction, TransactionBuilder, rpc } from "@stellar/stellar-sdk";
import { sendAndWait, usdcBalance } from "../../common/account.ts";
import { UNIT, formatAmount } from "../../common/amounts.ts";
import { FILLED, OPEN, type Order, connectContract } from "../../common/contract.ts";
import { assertOnlyTrustlines, paysUsdc } from "../../common/faucet.ts";
import { NETWORK_PASSPHRASE, RPC_URL, explorer } from "../../common/network.ts";
import { fetchXlmPrice } from "../../common/price.ts";
import deployment from "../../deployments/testnet.json";
import { Problem, earned, marketNote, overpays, plainError, readOrderForm, short, showPrice, suggestPrice } from "../lib/view.ts";
import { connectWallet, signWith } from "../lib/wallet.ts";

type Row = { id: number; order: Order; value: bigint };
type Notice = { bad: boolean; text: string };

const server = new rpc.Server(RPC_URL);

// Reading needs no signature, so one connection serves every refresh.
let reading: ReturnType<typeof connectContract> | undefined;
function reader() {
  reading ??= connectContract(deployment.contractId).catch((error) => {
    reading = undefined;
    throw error;
  });
  return reading;
}

/** The connected account's orders, newest first, with what each open one is worth now. */
async function readOrders(owner: string): Promise<Row[]> {
  const contract = await reader();
  const ids = Array.from({ length: await contract.count() }, (_, i) => i + 1);
  const all = await Promise.all(ids.map(async (id) => ({ id, order: await contract.getOrder(id) })));
  const mine = all.filter(({ order }) => order.owner === owner).reverse();
  return Promise.all(
    mine.map(async (row) => ({ ...row, value: row.order.status === OPEN ? await contract.value(row.id) : 0n })),
  );
}

export default function Page() {
  const [address, setAddress] = useState<string>();
  const [balance, setBalance] = useState<bigint>();
  const [rows, setRows] = useState<Row[]>();
  const [amount, setAmount] = useState("10");
  const [price, setPrice] = useState("");
  const [market, setMarket] = useState(Number.NaN);
  const [busy, setBusy] = useState<string>();
  const [notice, setNotice] = useState<Notice>();

  const form = readOrderForm(amount, price);
  const limit = "problem" in form ? undefined : (form.usdc * UNIT) / form.xlm;
  const tooDear = limit !== undefined && overpays(limit, market);

  const latestRead = useRef(0);
  const refresh = useCallback(async (owner: string) => {
    const read = ++latestRead.current;
    const [held, orders] = await Promise.all([usdcBalance(server, owner), readOrders(owner)]);
    // A slower, older read must not replace a newer one.
    if (read !== latestRead.current) return;
    setBalance(held ?? 0n);
    setRows(orders);
  }, []);

  // Earnings grow on the network, so read them again every few seconds.
  useEffect(() => {
    if (!address) return;
    const read = () => refresh(address).catch((error) => setNotice({ bad: true, text: plainError(error) }));
    read();
    const timer = setInterval(read, 10_000);
    return () => clearInterval(timer);
  }, [address, refresh]);

  useEffect(() => {
    const read = () => fetchXlmPrice().then(setMarket);
    read();
    const timer = setInterval(read, 60_000);
    return () => clearInterval(timer);
  }, []);

  /** Runs one action, saying what it is waiting for and then how it went. */
  async function run(waiting: string, action: () => Promise<string>) {
    setBusy(waiting);
    setNotice(undefined);
    try {
      setNotice({ bad: false, text: await action() });
    } catch (error) {
      setNotice({ bad: true, text: plainError(error) });
    } finally {
      setBusy(undefined);
    }
  }

  function connect() {
    run("Waiting for your wallet", async () => {
      const account = await connectWallet();
      setAddress(account);
      return "Wallet connected.";
    });
  }

  function claim(owner: string) {
    run("Getting test USDC. Confirm in your wallet when it asks", async () => {
      const response = await fetch(`/api/faucet?address=${owner}`);
      const body = (await response.json()) as { xdr?: string; problem?: string };
      if (!body.xdr) throw new Problem(body.problem ?? "The test faucet did not answer.");
      const built = TransactionBuilder.fromXDR(body.xdr, NETWORK_PASSPHRASE) as Transaction;
      // The faucet wrote this transaction, so check it before asking the wallet to sign.
      assertOnlyTrustlines(built, owner);
      if (!paysUsdc(built, owner)) {
        throw new Problem(
          "Blend's faucet only gives test USDC to an account with no USDC trustline. Remove the trustline in your wallet, or use another testnet account.",
        );
      }
      const { signedTxXdr, error } = await signWith(owner)(body.xdr);
      if (error) throw new Error(error.message);
      await sendAndWait(server, TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASE) as Transaction);
      await refresh(owner);
      return "Test USDC is in your wallet.";
    });
  }

  const orderContract = (owner: string) =>
    connectContract(deployment.contractId, { publicKey: owner, signTransaction: signWith(owner) });

  function place(event: FormEvent) {
    event.preventDefault();
    if (!address || tooDear) return;
    if ("problem" in form) return setNotice({ bad: true, text: form.problem });
    if ((balance ?? 0n) < form.usdc) {
      return setNotice({ bad: true, text: `This order needs ${short(form.usdc)} test USDC and you have ${short(balance ?? 0n)}.` });
    }
    run("Placing your order. Confirm it in your wallet", async () => {
      const { id } = await (await orderContract(address)).place(form.usdc, form.xlm);
      await refresh(address);
      return `Order ${id} placed. Its USDC is now earning on Blend.`;
    });
  }

  function cancel(owner: string, id: number) {
    run(`Cancelling order ${id}. Confirm it in your wallet`, async () => {
      await (await orderContract(owner)).cancel(id);
      await refresh(owner);
      return `Order ${id} cancelled. Your USDC and its interest are back in your wallet.`;
    });
  }

  return (
    <main>
      <header>
        <p className="name">Limit orders that earn</p>
        <div className="wallet">
          <span className="muted">Stellar testnet</span>
          {address ? (
            <a href={explorer("account", address)} title={address}>
              {address.slice(0, 4)}…{address.slice(-4)}
            </a>
          ) : (
            <button type="button" onClick={connect} disabled={!!busy}>
              Connect Varial
            </button>
          )}
        </div>
      </header>

      <h1>Name your price for XLM. Your USDC earns while it waits.</h1>

      <form onSubmit={place} noValidate>
        <p className="sentence">
          <span>
            Spend{" "}
            <input aria-label="USDC to spend" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />{" "}
            USDC on XLM
          </span>{" "}
          <span>
            at{" "}
            <input aria-label="Price per XLM, in USDC" inputMode="decimal" placeholder={suggestPrice(market)} value={price} onChange={(e) => setPrice(e.target.value)} />{" "}
            USDC each.
          </span>
        </p>
        <div className="preview">
          {"problem" in form ? (
            <p className="muted">{price ? form.problem : "Type a price to see how much XLM you get."}</p>
          ) : (
            <>
              <p>You get {short(form.xlm)} XLM when the order fills, plus the interest.</p>
              <p className={tooDear ? "bad" : "muted"}>{marketNote(limit!, market)}</p>
            </>
          )}
        </div>
        <div className="actions">
          <button type="submit" disabled={!address || !!busy || tooDear}>
            Place order
          </button>
          {!address && <span className="muted">Connect Varial, formerly Freighter, to place it.</span>}
          {busy && <span role="status">{busy}…</span>}
        </div>
      </form>

      {notice && (
        <p className={notice.bad ? "notice bad" : "notice"} role="status">
          {notice.text}
        </p>
      )}

      {address && balance !== undefined && (
        <div className="funds">
          <p>{balance === 0n ? "You have no test USDC yet." : `You have ${short(balance)} test USDC.`}</p>
          {balance === 0n && (
            <button type="button" onClick={() => claim(address)} disabled={!!busy}>
              Get test USDC
            </button>
          )}
        </div>
      )}

      {address && (
        <section>
          <h2>Your orders</h2>
          {rows === undefined && <p className="muted">Reading your orders…</p>}
          {rows?.length === 0 && <p className="muted">No orders yet. Place one above and it starts earning.</p>}
          {!!rows?.length && (
            <ul className="orders">
              {rows.map(({ id, order, value }) => (
                <li key={id}>
                  <div>
                    <p className="terms">
                      {short(order.xlm_amount)} XLM at {showPrice(order.usdc_amount, order.xlm_amount)} USDC each
                    </p>
                    <p className="muted">
                      {order.status === OPEN && `Order ${id} is waiting with ${short(order.usdc_amount)} USDC.`}
                      {order.status === FILLED && `Order ${id} filled. The XLM is in your wallet.`}
                      {order.status !== OPEN && order.status !== FILLED && `Order ${id} cancelled. Your USDC came back with its interest.`}
                    </p>
                  </div>
                  {order.status === OPEN && (
                    <>
                      <div className="earned">
                        <strong>{formatAmount(earned(value, order.usdc_amount))}</strong>
                        <span>USDC earned so far</span>
                      </div>
                      <button type="button" className="quiet" onClick={() => cancel(address, id)} disabled={!!busy}>
                        Cancel order
                      </button>
                    </>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      <footer>
        <p>
          Your USDC is lent on Blend while the order waits. Anyone can fill it by sending you the XLM, and you can cancel
          it yourself. If Blend has lent all its USDC out, both wait until some comes back. Interest changes with what
          borrowers pay, so nothing here is a promised rate.
        </p>
        <p>
          Test money only. <a href={explorer("contract", deployment.contractId)}>See the contract on Stellar Expert</a>.
        </p>
      </footer>
    </main>
  );
}
