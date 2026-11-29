"use client";

import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WalletSync } from "../lib/wallet";
import { PortraitAccountProvider } from "./usePortraitAccount";

export default function PortraitAccountProviders({ children, miniPay }: { children: React.ReactNode; miniPay: boolean }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: 1 } } }));
  return <QueryClientProvider client={client}><WalletSync /><PortraitAccountProvider miniPay={miniPay}>{children}</PortraitAccountProvider></QueryClientProvider>;
}
