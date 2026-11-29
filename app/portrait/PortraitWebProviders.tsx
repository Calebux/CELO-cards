"use client";

import { WagmiProvider } from "wagmi";
import { webWalletConfig } from "../lib/webWalletConfig";
import PortraitAccountProviders from "./PortraitAccountProviders";

export default function PortraitWebProviders({ children }: { children: React.ReactNode }) {
  return <WagmiProvider config={webWalletConfig}><PortraitAccountProviders miniPay={false}>{children}</PortraitAccountProviders></WagmiProvider>;
}
