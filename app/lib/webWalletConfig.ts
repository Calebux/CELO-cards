"use client";
import { createConfig, createStorage, fallback, http } from "wagmi";
import { celo, celoAlfajores } from "wagmi/chains";
import { injected } from "wagmi/connectors";
import { createWeb3AuthConnector } from "./web3auth";

export const webWalletConfig = createConfig({
  chains: [celo, celoAlfajores],
  ssr: true,
  storage: createStorage({ key: "ao-wagmi", storage: {
    getItem(key) { try { return window.localStorage.getItem(key); } catch { return null; } },
    setItem(key, value) { try { window.localStorage.setItem(key, value); } catch { /* Private browsing may disallow storage. */ } },
    removeItem(key) { try { window.localStorage.removeItem(key); } catch { /* No persisted session to clear. */ } },
  } }),
  transports: {
    // Alchemy first, public Forno as fallback — a transient Alchemy 429 (e.g. a
    // burst of concurrent Web3Auth signups exceeding the free tier) fails over
    // instead of breaking sign-in. The web path previously had no fallback.
    [celo.id]: fallback([
      http(process.env.NEXT_PUBLIC_ALCHEMY_RPC_URL),
      http("https://forno.celo.org"),
    ]),
    [celoAlfajores.id]: http(),
  },
  // miniPayConnector is intentionally excluded — it lives only in MiniPayProviders.
  // Including it here caused web3auth's MetaMask SDK to fire metamask:// deeplinks
  // inside MiniPay's WebView whenever the web config was evaluated.
  connectors: [createWeb3AuthConnector(), injected()],
});
