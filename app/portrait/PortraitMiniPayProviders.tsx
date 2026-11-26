"use client";

import { WagmiProvider } from "wagmi";
import { miniPayWalletConfig } from "../lib/miniPayWalletConfig";
import PortraitAccountProviders from "./PortraitAccountProviders";

export default function PortraitMiniPayProviders({ children }: { children: React.ReactNode }) {
  return <WagmiProvider config={miniPayWalletConfig}><PortraitAccountProviders miniPay>{children}</PortraitAccountProviders></WagmiProvider>;
}
