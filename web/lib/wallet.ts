// Multi-wallet Stellar connection powered by Stellar Wallets Kit (Varial, Albedo, xBull, LOBSTR, Hana, Rabet).
// Loaded lazily in the browser so SSR and initial hydration stay clean.
import type { SwkAppTheme } from "@creit.tech/stellar-wallets-kit/types";
import { NETWORK_PASSPHRASE } from "../../common/network.ts";
import { Problem, walletError } from "./view.ts";

export type ConnectedWallet = { address: string; walletName: string };

const MODAL_THEME: SwkAppTheme = {
  background: "#0a1520",
  "background-secondary": "#101f2d",
  "foreground-strong": "#eff6fc",
  foreground: "#d4e3ef",
  "foreground-secondary": "#7d96aa",
  primary: "#4fd1ff",
  "primary-foreground": "#06131d",
  transparent: "transparent",
  lighter: "#16293b",
  light: "#1b3145",
  "light-gray": "#243d54",
  gray: "#7d96aa",
  danger: "#f0445c",
  border: "#1e3447",
  shadow: "0 24px 60px rgba(0, 0, 0, 0.65)",
  "border-radius": "12px",
  "font-family": '"Instrument Sans Variable", system-ui, sans-serif',
};

type KitClass = typeof import("@creit.tech/stellar-wallets-kit/sdk").StellarWalletsKit;

let kitPromise: Promise<KitClass> | undefined;

async function getKit(): Promise<KitClass> {
  if (typeof window === "undefined") {
    throw new Problem("Wallet connection is only available in the browser.");
  }
  if (!kitPromise) {
    kitPromise = (async () => {
      const [
        { StellarWalletsKit },
        { Networks },
        { VarialModule },
        { AlbedoModule },
        { xBullModule },
        { LobstrModule },
        { HanaModule },
        { RabetModule },
      ] = await Promise.all([
        import("@creit.tech/stellar-wallets-kit/sdk"),
        import("@creit.tech/stellar-wallets-kit/types"),
        import("@creit.tech/stellar-wallets-kit/modules/varial"),
        import("@creit.tech/stellar-wallets-kit/modules/albedo"),
        import("@creit.tech/stellar-wallets-kit/modules/xbull"),
        import("@creit.tech/stellar-wallets-kit/modules/lobstr"),
        import("@creit.tech/stellar-wallets-kit/modules/hana"),
        import("@creit.tech/stellar-wallets-kit/modules/rabet"),
      ]);
      StellarWalletsKit.init({
        network: Networks.TESTNET,
        theme: MODAL_THEME,
        modules: [
          new VarialModule(),
          new AlbedoModule(),
          new xBullModule(),
          new LobstrModule(),
          new HanaModule(),
          new RabetModule(),
        ],
      });
      return StellarWalletsKit;
    })().catch((error) => {
      kitPromise = undefined;
      throw error;
    });
  }
  return kitPromise;
}

function isModalClosed(error: unknown): boolean {
  const message = (error as { message?: string } | null)?.message ?? "";
  return /closed the modal/i.test(message);
}

/** Returns the active wallet session if already connected in this browser tab. */
export async function getConnectedWallet(): Promise<ConnectedWallet | undefined> {
  if (!kitPromise) return undefined;
  try {
    const kit = await kitPromise;
    const { address } = await kit.getAddress();
    if (!address) return undefined;
    return { address, walletName: kit.selectedModule.productName };
  } catch {
    return undefined;
  }
}

/** Opens the Stellar Wallets Kit picker and connects on Testnet. Returns undefined if the user closes the modal. */
export async function connectWallet(): Promise<ConnectedWallet | undefined> {
  const kit = await getKit();
  let address: string;
  try {
    ({ address } = await kit.authModal());
  } catch (error) {
    if (isModalClosed(error)) return undefined;
    throw walletError(error);
  }
  const walletName = kit.selectedModule.productName;
  // Wallets like Varial/xBull report their selected network; web signers like Albedo take the network at signing time.
  try {
    const { networkPassphrase } = await kit.getNetwork();
    if (networkPassphrase && networkPassphrase !== NETWORK_PASSPHRASE) {
      await kit.disconnect();
      throw new Problem(`Your ${walletName} wallet is on another network. Switch it to Test Net, then connect again.`);
    }
  } catch (error) {
    if (error instanceof Problem) throw error;
    const code = (error as { code?: unknown } | null)?.code;
    // code -3 means the wallet module does not implement getNetwork() (e.g. Albedo, LOBSTR).
    if (code !== -3) throw walletError(error);
  }
  return { address, walletName };
}

export async function disconnectWallet(): Promise<void> {
  if (!kitPromise) return;
  const kit = await kitPromise;
  await kit.disconnect();
}

export const signWith = (address: string) => async (xdr: string) => {
  const kit = await getKit();
  try {
    return await kit.signTransaction(xdr, {
      networkPassphrase: NETWORK_PASSPHRASE,
      address,
    });
  } catch (error) {
    throw walletError(error);
  }
};
