"use client";

import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useConfig, usePublicClient, useReadContract, useSwitchChain, useWriteContract } from "wagmi";
import { getAccount } from "wagmi/actions";
import { celo } from "wagmi/chains";
import { formatUnits, type Address, type Hash } from "viem";
import { UBISCHEME_ABI, UBISCHEME_CONTRACT } from "../lib/gooddollar";
import { friendlyTxError, isUserRejectedTx } from "../lib/txErrors";
import { useGameStore } from "../lib/gameStore";

// Lives with the account provider so changing tabs cannot lose an open wallet
// prompt or a submitted claim. MiniPay never enables these contract reads.
export function usePortraitClaim(address: Address | undefined, enabled: boolean, verified: boolean | undefined, canSubmit: boolean) {
  const config = useConfig();
  const cache = useQueryClient();
  const publicClient = usePublicClient({ chainId: celo.id });
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const entitlement = useReadContract({
    address: UBISCHEME_CONTRACT, abi: UBISCHEME_ABI, functionName: "checkEntitlement",
    args: address ? [address] : undefined, chainId: celo.id,
    query: { enabled: enabled && verified === true, retry: 1, refetchInterval: 30_000, refetchOnWindowFocus: true, staleTime: 0 },
  });
  const [submitted, setSubmitted] = useState<{ owner: Address; hash: Hash } | null>(null);
  const [error, setError] = useState<{ owner: Address; message: string } | null>(null);
  const [signing, setSigning] = useState(false);
  const locked = useRef(false);
  const handled = useRef<Hash | null>(null);
  // Read the raw receipt: Wagmi's wrapper throws on reverts, which would make
  // a mined failure indistinguishable from an RPC timeout awaiting confirmation.
  const receipt = useQuery({
    queryKey: ["portrait-daily-claim-receipt", celo.id, submitted?.hash],
    enabled: enabled && !!submitted && !!publicClient, retry: false,
    queryFn: () => publicClient!.waitForTransactionReceipt({ hash: submitted!.hash, timeout: 60_000 }),
  });
  const ownReceipt = submitted?.owner.toLowerCase() === address?.toLowerCase();
  const confirmed = ownReceipt && receipt.data?.status === "success";
  const reverted = ownReceipt && receipt.data?.status === "reverted";
  const pending = ownReceipt && !!submitted && !receipt.data;
  useEffect(() => {
    if (!enabled || !confirmed || !submitted || handled.current === submitted.hash) return;
    handled.current = submitted.hash;
    useGameStore.getState().markOnboardingStep("verify_claim");
    void cache.invalidateQueries({ queryKey: ["readContract"] });
    void cache.invalidateQueries({ queryKey: ["balance"] });
  }, [enabled, confirmed, submitted, cache]);

  const claim = async () => {
    if (!enabled || !canSubmit || !address || verified !== true || entitlement.isError || !entitlement.data || locked.current || pending) return;
    const owner = address;
    locked.current = true; setSigning(true); setError(null);
    try {
      if (getAccount(config).chainId !== celo.id) await switchChainAsync({ chainId: celo.id });
      if (getAccount(config).address?.toLowerCase() !== owner.toLowerCase()) throw new Error("Your account changed. Check your claim from the current wallet.");
      // Recheck before opening the wallet: another tab/wallet may have claimed.
      const fresh = await entitlement.refetch();
      if (fresh.isError || fresh.data === undefined) throw new Error("Couldn't check your daily G$. Please retry.");
      if (fresh.data === 0n) return;
      if (getAccount(config).address?.toLowerCase() !== owner.toLowerCase()) return;
      const hash = await writeContractAsync({ account: owner, address: UBISCHEME_CONTRACT, abi: UBISCHEME_ABI, functionName: "claim", chainId: celo.id });
      handled.current = null;
      setSubmitted({ owner, hash });
    } catch (cause) {
      setError({ owner, message: isUserRejectedTx(cause) ? "Claim cancelled. Your daily G$ is still available." : friendlyTxError(cause, "Couldn't submit your claim. Please retry.") });
    } finally { locked.current = false; setSigning(false); }
  };
  const amount = !entitlement.isError && entitlement.data !== undefined ? entitlement.data : undefined;
  const exact = amount && amount > 0n ? formatUnits(amount, 18) : null;
  // Truncate instead of rounding up an on-chain entitlement.
  const display = exact ? amount! < 10n ** 16n ? "<0.01" : exact.split(".")[0] + "." + (exact.split(".")[1] ?? "").padEnd(2, "0").slice(0, 2) : null;
  return {
    amount, display, loading: entitlement.isPending, failed: entitlement.isError,
    refresh: entitlement.refetch, claim, signing, pending, confirmed, reverted,
    receiptError: ownReceipt && receipt.isError, checkReceipt: receipt.refetch,
    error: error?.owner.toLowerCase() === address?.toLowerCase() ? error?.message : "",
  };
}
