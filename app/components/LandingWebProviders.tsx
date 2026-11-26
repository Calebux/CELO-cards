"use client";

import dynamic from "next/dynamic";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { WalletSync } from "../lib/wallet";
import { webWalletConfig as config } from "../lib/webWalletConfig";

const UsernameModal = dynamic(() => import("./UsernameModal").then(m => ({ default: m.UsernameModal })), { ssr: false });
const VerifyPromptModal = dynamic(() => import("./VerifyPromptModal").then(m => ({ default: m.VerifyPromptModal })), { ssr: false });
const ReverifyModal = dynamic(() => import("./ReverifyModal").then(m => ({ default: m.ReverifyModal })), { ssr: false });


const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, gcTime: 5 * 60_000, retry: 1 },
  },
});

export function LandingWebProviders({ children }: { children: React.ReactNode }) {
  return (
    <WagmiProvider config={config}>
      <QueryClientProvider client={queryClient}>
        <WalletSync />
        <UsernameModal />
        <VerifyPromptModal />
        <ReverifyModal />
        {children}
      </QueryClientProvider>
    </WagmiProvider>
  );
}
