"use client";

import dynamic from "next/dynamic";
import { useEffect, useState } from "react";
import { isMiniPay } from "../lib/minipayRuntime";
import s from "./support.module.css";

// Detect MiniPay before importing the web wallet stack. Deep links into this
// route must not initialize Web3Auth, request signatures or open MetaMask.
const WebSupport = dynamic(() => import("./SupportWeb"), { ssr: false, loading: () => <p role="status">Loading your wallet…</p> });
export default function SupportEntry() {
  const [mode, setMode] = useState<"loading" | "web" | "minipay">("loading");
  useEffect(() => { setMode(isMiniPay() ? "minipay" : "web"); }, []);
  return <main className={s.page}>{mode === "web" ? <WebSupport /> : <div className={s.blocked}>{mode === "loading" ? <p role="status">Loading Action Order…</p> : <><h1>RETURN TO YOUR ARENA</h1><p>This feature is available in the web version of Action Order.</p><a href="/">Back to the game</a></>}</div>}</main>;
}
