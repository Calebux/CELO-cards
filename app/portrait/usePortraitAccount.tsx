"use client";

import { createContext, useContext, useEffect, useRef, useState } from "react";
import { useAccount, useBalance, useConnectors, useConfig, useDisconnect, useReadContract } from "wagmi";
import { connectWallet } from "../lib/connectWallet";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { celo } from "wagmi/chains";
import { GDOLLAR_ABI, GDOLLAR_CONTRACT, IDENTITY_ABI, IDENTITY_CONTRACT } from "../lib/gooddollar";
import { useGameStore } from "../lib/gameStore";
import { playerFetch } from "../lib/playerFetch";
import { useWeb3AuthResuming } from "../lib/wallet";
import { friendlyTxError, isUserRejectedTx } from "../lib/txErrors";
import { MINIPAY_STABLECOINS, useMiniPayStablecoin } from "../lib/stablecoins";
import { usePortraitClaim } from "./usePortraitClaim";

async function readJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Couldn't load your account. Please retry.");
  return data as T;
}

// Keep token amounts as integers: rounding up can imply funds the player cannot spend.
function displayBalance(value: bigint | undefined, places: number, failed: boolean, decimals = 18) {
  if (failed || value === undefined) return "—";
  const unit = 10n ** BigInt(decimals);
  const fraction = (value % unit / (10n ** BigInt(decimals - places))).toString().padStart(places, "0");
  if (value > 0n && value < 10n ** BigInt(decimals - places)) return `<0.${"0".repeat(places - 1)}1`;
  return `${(value / unit).toLocaleString("en-US")}.${fraction}`;
}

function useAccountController(miniPay: boolean) {
  const { address, isConnected, isConnecting, isReconnecting } = useAccount();
  const current = useRef(address); current.current = address;
  const connectors = useConnectors();
  const config = useConfig();
  const { disconnectAsync } = useDisconnect();
  const resuming = useWeb3AuthResuming();
  const [error, setError] = useState("");
  const [signing, setSigning] = useState(false);
  const connecting = useRef(false);
  const queryClient = useQueryClient();
  const playerName = useGameStore(s => s.playerName);
  const enabled = !!address && isConnected;
  const webEnabled = enabled && !miniPay;
  const stable = useMiniPayStablecoin(address, enabled && miniPay);
  const ownership = useQuery({
    queryKey: ["portrait-ownership", address?.toLowerCase()], enabled,
    queryFn: () => readJson<{ owned: string[] }>(`/api/black-market/purchase?address=${address}`),
  });
  const service = useQuery({ queryKey: ["portrait-market-ready"], retry: false,
    queryFn: () => readJson<{ ready: boolean }>("/api/black-market/purchase?checkout=1"),
  });
  const pass = useQuery({
    queryKey: ["portrait-season-pass", address?.toLowerCase()],
    enabled: enabled && !!service.data?.ready && !service.isError,
    retry: false, refetchInterval: 30_000,
    queryFn: () => readJson<{ active: boolean; expiry: number | null; plan: string | null; freeGamesLeft: number }>(`/api/season-pass?address=${address}`),
  });
  const balance = useBalance({ address, chainId: celo.id, query: { enabled: webEnabled, refetchInterval: 30_000 } });
  const gdollar = useReadContract({ address: GDOLLAR_CONTRACT, abi: GDOLLAR_ABI, functionName: "balanceOf", args: address ? [address] : undefined, chainId: celo.id, query: { enabled: webEnabled, refetchInterval: 30_000 } });
  const identity = useReadContract({ address: IDENTITY_CONTRACT, abi: IDENTITY_ABI, functionName: "getWhitelistedRoot", args: address ? [address] : undefined, chainId: celo.id, query: { enabled: webEnabled, staleTime: 0, refetchOnWindowFocus: true } });
  const verified = identity.isError || identity.data === undefined ? undefined : identity.data !== "0x0000000000000000000000000000000000000000";
  const dailyClaim = usePortraitClaim(address, webEnabled, verified, !!service.data?.ready && !service.isError);
  useEffect(() => { setError(""); }, [address]);

  const signIn = async (kind: "web3auth" | "injected" = "web3auth") => {
    if (miniPay) return;
    if (connecting.current) return;
    const connector = connectors.find(item => item.id === kind);
    if (!connector) { setError("No browser wallet found. Use email or social sign-in."); return; }
    connecting.current = true; setSigning(true); setError("");
    try { await connectWallet(config, connector, celo.id); }
    catch (e) { setError(isUserRejectedTx(e) ? "Sign-in cancelled. You can try again whenever you're ready." : friendlyTxError(e, "Couldn't sign in. Please retry.")); }
    finally { connecting.current = false; setSigning(false); }
  };
  const saveName = async (name: string) => {
    const owner = address;
    if (!owner) throw new Error("Sign in to save your player name.");
    if (!service.data?.ready) throw new Error("Account saving is unavailable in this local environment.");
    const response = await playerFetch("/api/username", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ address: owner, username: name, minipay: miniPay }) });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error ?? "Couldn't save your name.");
    if (current.current !== owner) throw new Error("Your account changed. Reopen your profile.");
    useGameStore.getState().setPlayerName(data.username);
  };
  const refresh = async () => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["portrait-ownership", address?.toLowerCase()] }),
      queryClient.invalidateQueries({ queryKey: ["portrait-season-pass", address?.toLowerCase()] }),
      ...(miniPay ? [stable.refresh()] : [balance.refetch(), gdollar.refetch(), identity.refetch(), ...(verified ? [dailyClaim.refresh()] : [])]), service.refetch(),
    ]);
  };
  return {
    miniPay, preferredStable: stable.preferred,
    stableBalances: MINIPAY_STABLECOINS.map(coin => ({ ...coin, display: displayBalance(enabled ? stable.balances[coin.key] : undefined, 2, false, coin.decimals), status: stable.balances[coin.key] !== undefined ? "Balance" : stable.failed ? "Unavailable" : "Loading" })),
    address, connected: enabled, playerName: enabled ? playerName : "", signIn, busy: signing || isConnecting || isReconnecting || resuming, error, setError,
    disconnect: async () => { try { await disconnectAsync(); } catch { setError("Couldn't disconnect. Please retry."); } },
    owned: enabled ? ownership.data?.owned ?? [] : [], ownershipLoading: enabled && ownership.isPending, ownershipError: enabled && ownership.isError,
    verified, verificationError: identity.isError, dailyClaim,
    celoBalance: displayBalance(enabled ? balance.data?.value : undefined, 3, balance.isError),
    gdollarBalance: displayBalance(enabled ? gdollar.data : undefined, 2, gdollar.isError),
    celoBalanceStatus: balance.isError ? "Unavailable" : balance.isPending ? "Loading" : "Balance",
    gdollarBalanceStatus: gdollar.isError ? "Unavailable" : gdollar.isPending ? "Loading" : "Balance",
    serviceReady: !!service.data?.ready && !service.isError, serviceLoading: service.isPending, serviceError: service.error?.message,
    pass: enabled && service.data?.ready && !service.isError && !pass.isError ? pass.data : undefined,
    passLoading: pass.isPending, passError: pass.isError, refreshPass: pass.refetch,
    saveName, refresh,
  };
}

const AccountContext = createContext<ReturnType<typeof useAccountController> | null>(null);
export function PortraitAccountProvider({ children, miniPay = false }: { children: React.ReactNode; miniPay?: boolean }) {
  const account = useAccountController(miniPay);
  return <AccountContext.Provider value={account}>{children}</AccountContext.Provider>;
}
export function usePortraitAccount() {
  const account = useContext(AccountContext);
  if (!account) throw new Error("Portrait account provider is missing");
  return account;
}
