"use client";

import { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import { useMiniPayMode } from "../lib/premiumPayments";

const WebProviders = dynamic(() => import("./PortraitWebProviders"), { ssr: false });
const MiniPayProviders = dynamic(() => import("./PortraitMiniPayProviders"), { ssr: false });

export default function PortraitProviders({ children }: { children: React.ReactNode }) {
  const miniPay = useMiniPayMode();
  const [ready, setReady] = useState(false);
  useEffect(() => setReady(true), []);
  if (!ready) return <p role="status">Loading Action Order…</p>;
  const Providers = miniPay ? MiniPayProviders : WebProviders;
  return <Providers>{children}</Providers>;
}
