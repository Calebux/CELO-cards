"use client";

import { createConfig, custom, fallback, http } from "wagmi";
import { celo } from "wagmi/chains";
import { getMiniPayProvider, miniPayConnector } from "./minipay";

export const miniPayWalletConfig = createConfig({
  chains: [celo], connectors: [miniPayConnector],
  transports: { [celo.id]: fallback([
    custom({ async request({ method, params }: { method: string; params?: unknown[] }) {
      const provider = getMiniPayProvider();
      if (!provider) throw new Error("MiniPay wallet is still loading.");
      return provider.request({ method: method as never, params: params as never });
    } }),
    http(process.env.NEXT_PUBLIC_ALCHEMY_RPC_URL),
  ]) },
});
