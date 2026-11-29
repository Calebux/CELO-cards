"use client";

import { playerFetch } from "../lib/playerFetch";

import { useState, useEffect, useLayoutEffect, useRef } from "react";
import {
  useWriteContract,
  useWaitForTransactionReceipt,
  useAccount,
  useReadContract,
  useSendTransaction,
  useConnect,
  useSwitchChain,
} from "wagmi";
import { celo } from "wagmi/chains";
import { parseUnits, formatUnits } from "viem";
import { CUSD_CONTRACT, ERC20_ABI, TREASURY_ADDRESS, TREASURY_MINIPAY_ADDRESS, USDT_CONTRACT, USDC_CONTRACT } from "../lib/cusd";
import { useMiniPayStablecoin } from "../lib/stablecoins";
import { ARENA_ADDRESS, ARENA_ABI, APPROVE_ABI, matchIdToBytes32 } from "../lib/arena";
import { ARENA_V2_ACTIVE, ARENA_V2_ADDRESS, ARENA_V2_ABI } from "../lib/arenaV2";
import { WAGERS_ENABLED } from "../lib/wagerConfig";
import { GDOLLAR_CONTRACT, GDOLLAR_ABI, GDOLLAR_COLOR } from "../lib/gooddollar";
import { useGameStore } from "../lib/gameStore";
import { getMiniPayAddress, getMiniPayConnector, getMiniPayWriteOverrides, isMiniPay, sendMiniPayNativeTransaction } from "../lib/minipay";
import { DESIGN_W, DESIGN_H } from "../lib/designConstants";
import { useGameFrameScale } from "../lib/mobile";
import { getInitialMiniPayMode, MINIPAY_STABLECOIN_EXPLAINER, MINIPAY_STABLECOIN_SHORT, useMiniPayMode } from "../lib/premiumPayments";
import { friendlyTxError } from "../lib/txErrors";
import { useMatchActionAuth } from "../lib/useMatchActionAuth";

type Props = {
  onConfirmed: () => void;
  onSkip: () => void;
  lockedAmountRaw?: string; // bigint string from server; joiner must match host
  lockedCurrency?: Currency;
};

type Step = "idle" | "approving" | "approved" | "entering" | "done" | "error";
type Currency = "cusd" | "celo" | "gdollar" | "usdt" | "usdc";

const USE_CONTRACT = ARENA_ADDRESS !== "0x0000000000000000000000000000000000000000";

const CURRENCY_CONFIG: Record<Currency, { label: string; color: string; symbol: string; decimals: number }> = {
  cusd:    { label: "USDm",    color: "#56a4cb",     symbol: "USDm", decimals: 18 },
  celo:    { label: "CELO",    color: "#f9c846",     symbol: "CELO", decimals: 18 },
  gdollar: { label: "G$",      color: GDOLLAR_COLOR, symbol: "G$", decimals: 18 },
  usdt:    { label: "USDT",    color: "#26a17b",     symbol: "USDT", decimals: 6 },
  usdc:    { label: "USDC",    color: "#2775CA",     symbol: "USDC", decimals: 6 },
};

// Stablecoins usable inside MiniPay — direct treasury transfers, no contract calls
const MP_STABLES: readonly Currency[] = ["usdt", "usdc", "cusd"];
const MP_STABLE_TOKEN: Record<string, `0x${string}`> = {
  usdt: USDT_CONTRACT,
  usdc: USDC_CONTRACT,
  cusd: CUSD_CONTRACT,
};

export function WagerModal({ onConfirmed, onSkip, lockedAmountRaw, lockedCurrency }: Props) {
  const isMp = useMiniPayMode();
  const wrapRef = useRef<HTMLDivElement>(null);
  const pendingAddressRef = useRef<`0x${string}` | null>(null);
  const { address, isConnected, chainId } = useAccount();
  const setWager            = useGameStore((s) => s.setWager);
  const matchId             = useGameStore((s) => s.matchId);
  const playerRole          = useGameStore((s) => s.playerRole);
  const setWagerAmountInput = useGameStore((s) => s.setWagerAmountInput);
  const signMatchAction = useMatchActionAuth();

  const formatLockedAmount = (raw?: string, rawCurrency?: Currency) => {
    if (!raw) return null;
    try {
      return formatUnits(BigInt(raw), CURRENCY_CONFIG[rawCurrency ?? "cusd"].decimals);
    } catch {
      return null;
    }
  };

  const [step, setStep]         = useState<Step>("idle");
  const [errMsg, setErrMsg]     = useState("");
  // Wagers are escrow-only (USDT/USDC/USDm through ArenaV2); default to USDT.
  const [currency, setCurrency] = useState<Currency>(() => lockedCurrency ?? "usdt");
  const [amountInput, setAmountInput] = useState(formatLockedAmount(lockedAmountRaw, lockedCurrency ?? "usdt") ?? "0.01");

  useGameFrameScale(wrapRef);

  const { writeContractAsync }  = useWriteContract();
  const { sendTransactionAsync } = useSendTransaction();
  const { connectAsync } = useConnect();
  const { switchChainAsync } = useSwitchChain();
  const [txHash, setTxHash]     = useState<`0x${string}` | undefined>();

  useEffect(() => {
    pendingAddressRef.current = address ?? null;
  }, [address]);

  useEffect(() => {
    if (lockedCurrency) setCurrency(lockedCurrency);
    const formatted = formatLockedAmount(lockedAmountRaw, lockedCurrency ?? currency);
    if (formatted) setAmountInput(formatted);
  }, [currency, lockedAmountRaw, lockedCurrency]);

  // Keep the selection within the escrow-backed stablecoins (web + MiniPay),
  // and default to the user's preferred one (highest balance) until they pick.
  const stable = useMiniPayStablecoin(address, isConnected);
  const manualCurrencyRef = useRef(false);
  useLayoutEffect(() => {
    if (!lockedCurrency && !MP_STABLES.includes(currency)) {
      setCurrency("usdt");
    }
  }, [currency, lockedCurrency]);
  useEffect(() => {
    if (lockedCurrency || manualCurrencyRef.current || !stable.loaded) return;
    setCurrency(stable.preferred.key);
  }, [lockedCurrency, stable.loaded, stable.preferred.key]);

  // Web stablecoin staking approves the ArenaV2 escrow, then calls enterMatch
  // (atomic credit). Read the selected token's allowance for ArenaV2 so we can
  // skip the approve when it's already sufficient. MiniPay uses a one-tap
  // transfer and doesn't need this.
  const stableToken = MP_STABLE_TOKEN[currency];
  const { data: allowance } = useReadContract({
    address: stableToken,
    abi: APPROVE_ABI,
    functionName: "allowance",
    args: address ? [address, ARENA_V2_ADDRESS] : undefined,
    query: { enabled: !!address && !!stableToken && !isMp && ARENA_V2_ACTIVE },
  });

  const { isSuccess: txSuccess } = useWaitForTransactionReceipt({ hash: txHash });
  const miniPayCurrencyMismatch = isMp && !!lockedCurrency && !MP_STABLES.includes(lockedCurrency);

  // After approve confirms → move to entering (cUSD only)
  useEffect(() => {
    if (txSuccess && step === "approving") {
      setStep("approved");
    }
  }, [txSuccess, step]);

  // Parse amount input to bigint (18 decimals). Returns 0n on invalid input.
  const parsedAmount = (): bigint => {
    try {
      const val = amountInput.trim();
      if (!val || isNaN(Number(val)) || Number(val) <= 0) return 0n;
      return parseUnits(val as `${number}`, CURRENCY_CONFIG[currency].decimals);
    } catch {
      return 0n;
    }
  };

  // Register wager TX + amount with the match server
  const registerWagerOnServer = async (hash: `0x${string}`, activeAddress: `0x${string}` | null) => {
    if (!matchId || !playerRole || !activeAddress) return null;
    const wagerAmount = parsedAmount().toString();
    const payload = {
      address: activeAddress.toLowerCase(),
      wagerTx: hash,
      wagerAmount,
      wagerCurrency: currency,
    };
    const matchAuth = await signMatchAction({
      address: activeAddress,
      matchId,
      role: playerRole,
      action: "wager",
      payload,
    });
    const res = await playerFetch(`/api/match/${matchId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "wager",
        role: playerRole,
        address: activeAddress,
        wagerTx: hash,
        wagerAmount,
        wagerCurrency: currency,
        matchAuth,
      }),
    });
    if (res.ok) return null;
    try {
      const data = await res.json() as { error?: string };
      return data.error ?? "Failed to register wager on the match server.";
    } catch {
      return "Failed to register wager on the match server.";
    }
  };

  // After enterMatch confirms → done
  useEffect(() => {
    if (!(txSuccess && step === "entering" && txHash)) return;
    let cancelled = false;
    void (async () => {
      const error = await registerWagerOnServer(txHash, pendingAddressRef.current);
      if (cancelled) return;
      if (error) {
        setErrMsg(error);
        setStep("error");
        return;
      }
      setStep("done");
      setWager(true, txHash, currency);
      setWagerAmountInput(amountInput);
      onConfirmed();
    })();
    return () => {
      cancelled = true;
    };
  }, [amountInput, currency, onConfirmed, setWager, setWagerAmountInput, step, txHash, txSuccess]); // eslint-disable-line react-hooks/exhaustive-deps

  // Once the ArenaV2 approve confirms → automatically call enterMatch.
  useEffect(() => {
    if (step !== "approved") return;
    const addr = pendingAddressRef.current ?? address;
    if (addr) void handleEnterMatchV2(addr as `0x${string}`);
  }, [step]); // eslint-disable-line react-hooks/exhaustive-deps

  const ensureWalletReady = async () => {
    if (isMiniPay()) {
      const miniPayAddress = await getMiniPayAddress();
      if (!miniPayAddress) {
        throw new Error("MiniPay wallet not available.");
      }
      pendingAddressRef.current = miniPayAddress as `0x${string}`;
      return miniPayAddress as `0x${string}`;
    }

    let activeAddress = address;
    let activeChainId = chainId;
    let connected = isConnected;

    if (!connected && isMiniPay()) {
      const connector = getMiniPayConnector();
      const result = await connectAsync({ connector, chainId: celo.id });
      activeAddress = result.accounts[0] as `0x${string}` | undefined;
      activeChainId = result.chainId;
      connected = true;
    }

    if (!connected || !activeAddress) {
      throw new Error(isMp ? "MiniPay wallet is still loading. Try again in a moment." : "Connect your wallet first.");
    }

    if (activeChainId !== celo.id) {
      await switchChainAsync({ chainId: celo.id });
      activeChainId = celo.id;
    }

    if (activeChainId !== celo.id) {
      throw new Error("Switch to Celo and try again.");
    }

    pendingAddressRef.current = activeAddress;
    return activeAddress;
  };

  const handlePay = async () => {
    setErrMsg("");
    let activeAddress: `0x${string}`;
    try {
      activeAddress = await ensureWalletReady();
    } catch (e) {
      setErrMsg(friendlyTxError(e, "Wallet not connected."));
      setStep("error");
      return;
    }

    if (currency === "gdollar") {
      await handleGDollarTransfer(activeAddress);
      return;
    }

    // Stablecoin direct transfers: USDT/USDC always; USDm (cusd) too when in
    // MiniPay — the arena approve/enter flow is web-only.
    // All wager stablecoins (USDT/USDC/USDm) stake into the ArenaV2 escrow.
    if (MP_STABLES.includes(currency)) {
      // MiniPay: one-tap plain transfer (approve+enter is web-only). Web: the
      // trustless enterMatch path — approve then enterMatch credit the stake in
      // a single on-chain step, so a stake can never land in escrow un-attributed,
      // and a repeat stake for the same match reverts instead of double-charging.
      if (isMp || !ARENA_V2_ACTIVE) {
        await handleStableTransfer(activeAddress);
      } else {
        await handleStableStake(activeAddress);
      }
      return;
    }

    if (currency === "celo") {
      if (!USE_CONTRACT) {
        await handleDirectCeloTransfer(activeAddress);
      } else {
        await handleEnterMatchWithCelo(activeAddress);
      }
      return;
    }

    // cUSD path
    if (!USE_CONTRACT) {
      await handleDirectTransfer(activeAddress);
      return;
    }

    const alreadyApproved = (allowance ?? 0n) >= parsedAmount();
    if (alreadyApproved) {
      setStep("approved");
    } else {
      await handleApprove(activeAddress);
    }
  };

  // ── Stablecoins (USDT/USDC/USDm): direct ERC-20 transfer into the verified
  // KnockOrderArenaV2 escrow. The match server attributes the stake on-chain
  // (recordStake) and the winner is paid out of the contract (completeMatch).
  const handleStableTransfer = async (activeAddress: `0x${string}`) => {
    const amt = parsedAmount();
    if (amt === 0n) { setErrMsg("Enter a valid stake amount."); return; }
    const token = MP_STABLE_TOKEN[currency];
    if (!token) { setErrMsg("Unsupported currency."); setStep("error"); return; }
    const stakeDestination = ARENA_V2_ACTIVE ? ARENA_V2_ADDRESS : TREASURY_MINIPAY_ADDRESS;
    setStep("entering");
    try {
      const hash = await writeContractAsync({
          address: token,
          abi: ERC20_ABI,
          functionName: "transfer",
          args: [stakeDestination, amt],
          account: activeAddress,
          chainId: celo.id,
          ...getMiniPayWriteOverrides(),
        });
      setTxHash(hash);
    } catch (e) {
      setErrMsg(friendlyTxError(e, `${CURRENCY_CONFIG[currency].symbol} transfer failed.`));
      setStep("error");
    }
  };

  // ── Web stablecoins (USDT/USDC/USDm): trustless ArenaV2 stake ─────────────
  // approve → enterMatch. enterMatch does the transferFrom AND credits the stake
  // to this match in the SAME transaction, so the funds are never sitting in the
  // escrow unattributed, and a second stake for the same match reverts on-chain
  // ("already staked") rather than silently charging again.
  const handleStableStake = async (activeAddress: `0x${string}`) => {
    const amt = parsedAmount();
    if (amt === 0n) { setErrMsg("Enter a valid stake amount."); return; }
    if (!stableToken) { setErrMsg("Unsupported currency."); setStep("error"); return; }
    if (!matchId) { setErrMsg("No match ID."); setStep("error"); return; }
    pendingAddressRef.current = activeAddress;
    if ((allowance ?? 0n) >= amt) {
      await handleEnterMatchV2(activeAddress);
    } else {
      await handleApproveV2(activeAddress);
    }
  };

  const handleApproveV2 = async (activeAddress: `0x${string}`) => {
    const amt = parsedAmount();
    if (!stableToken || amt === 0n) { setErrMsg("Enter a valid stake amount."); setStep("error"); return; }
    setStep("approving");
    try {
      const hash = await writeContractAsync({
        address: stableToken,
        abi: APPROVE_ABI,
        functionName: "approve",
        args: [ARENA_V2_ADDRESS, amt],
        account: activeAddress,
        chainId: celo.id,
      });
      setTxHash(hash);
    } catch (e) {
      setErrMsg(friendlyTxError(e, "Approve failed."));
      setStep("error");
    }
  };

  const handleEnterMatchV2 = async (activeAddress: `0x${string}`) => {
    const amt = parsedAmount();
    if (!stableToken || amt === 0n) { setErrMsg("Enter a valid stake amount."); setStep("error"); return; }
    if (!matchId) { setErrMsg("No match ID."); setStep("error"); return; }
    setStep("entering");
    try {
      const hash = await writeContractAsync({
        address: ARENA_V2_ADDRESS,
        abi: ARENA_V2_ABI,
        functionName: "enterMatch",
        args: [matchIdToBytes32(matchId), stableToken, amt],
        account: activeAddress,
        chainId: celo.id,
      });
      setTxHash(hash);
    } catch (e) {
      setErrMsg(friendlyTxError(e, "Stake failed."));
      setStep("error");
    }
  };

  // ── G$: direct ERC-20 transfer to treasury ────────────────────────────────
  const handleGDollarTransfer = async (activeAddress: `0x${string}`) => {
    const TREASURY = TREASURY_ADDRESS;
    const amt = parsedAmount();
    if (amt === 0n) { setErrMsg("Enter a valid stake amount."); return; }
    setStep("entering");
    try {
      const hash = await writeContractAsync({
        address: GDOLLAR_CONTRACT,
        abi: GDOLLAR_ABI,
        functionName: "transfer",
        args: [TREASURY, amt],
        account: activeAddress,
        chainId: celo.id,
      });
      setTxHash(hash);
    } catch (e) {
      setErrMsg(friendlyTxError(e, "G$ transfer failed."));
      setStep("error");
    }
  };

  // ── cUSD: approve ────────────────────────────────────────────────────────
  const handleApprove = async (activeAddress: `0x${string}`) => {
    const amt = parsedAmount();
    if (amt === 0n) { setErrMsg("Enter a valid stake amount."); return; }
    setStep("approving");
    try {
      const hash = await writeContractAsync({
        address: CUSD_CONTRACT,
        abi: APPROVE_ABI,
        functionName: "approve",
        args: [ARENA_ADDRESS, amt],
        account: activeAddress,
        chainId: celo.id,
      });
      setTxHash(hash);
    } catch (e) {
      setErrMsg(friendlyTxError(e, "Approve failed."));
      setStep("error");
    }
  };

  // ── CELO: enterMatchWithCelo ──────────────────────────────────────────────
  const handleEnterMatchWithCelo = async (activeAddress: `0x${string}`) => {
    if (!matchId) { setErrMsg("No match ID."); setStep("error"); return; }
    const amt = parsedAmount();
    if (amt === 0n) { setErrMsg("Enter a valid stake amount."); return; }
    setStep("entering");
    try {
      const hash = await writeContractAsync({
        address: ARENA_ADDRESS,
        abi: ARENA_ABI,
        functionName: "enterMatchWithCelo",
        args: [matchIdToBytes32(matchId)],
        value: amt,
        account: activeAddress,
        chainId: celo.id,
      });
      setTxHash(hash);
    } catch (e) {
      setErrMsg(friendlyTxError(e, "Transaction failed."));
      setStep("error");
    }
  };

  // ── Fallbacks (no contract deployed) ─────────────────────────────────────
  const handleDirectTransfer = async (activeAddress: `0x${string}`) => {
    const TREASURY = TREASURY_ADDRESS;
    const amt = parsedAmount();
    if (amt === 0n) { setErrMsg("Enter a valid stake amount."); return; }
    setStep("entering");
    try {
      const hash = await writeContractAsync({
        address: CUSD_CONTRACT,
        abi: ERC20_ABI,
        functionName: "transfer",
        args: [TREASURY, amt],
        account: activeAddress,
        chainId: celo.id,
      });
      setTxHash(hash);
    } catch (e) {
      setErrMsg(friendlyTxError(e, "Transaction failed."));
      setStep("error");
    }
  };

  const handleDirectCeloTransfer = async (activeAddress: `0x${string}`) => {
    const TREASURY = TREASURY_ADDRESS;
    const amt = parsedAmount();
    if (amt === 0n) { setErrMsg("Enter a valid stake amount."); return; }
    setStep("entering");
    try {
      const hash = isMiniPay()
        ? await sendMiniPayNativeTransaction({
            from: activeAddress,
            to: TREASURY,
            value: amt,
            gas: 21000n,
            data: "0x",
          })
        : await sendTransactionAsync({
            to: TREASURY,
            value: amt,
            account: activeAddress,
            chainId: celo.id,
          });
      setTxHash(hash);
    } catch (e) {
      setErrMsg(friendlyTxError(e, "Transaction failed."));
      setStep("error");
    }
  };

  const busy = ["approving", "approved", "entering"].includes(step);

  const statusLabel = () => {
    if (step === "approving") return "Approving USDm spend…";
    if (step === "approved")  return "Approval confirmed — entering match…";
    if (step === "entering")  return currency === "celo" ? "Waiting for confirmation…" : `Sending ${CURRENCY_CONFIG[currency].symbol}…`;
    return null;
  };

  const cfg = CURRENCY_CONFIG[currency];
  const currencyDecimals = cfg.decimals;
  const stakeAmt = parsedAmount();
  const wagerDisplay = `${amountInput || "0"} ${cfg.symbol}`;
  const dualPayoutDisplay = stakeAmt > 0n
    ? `${formatUnits(stakeAmt * 2n * 9000n / 10000n, currencyDecimals)} ${cfg.symbol}`
    : `— ${cfg.symbol}`;

  const payoutNote = `If opponent also stakes, winner takes ${dualPayoutDisplay}`;

  // ── Wagers coming soon — never show a stake flow. On MiniPay always, and on
  //    web whenever wagers are disabled server-side (the default). ───────────
  if (isMp || !WAGERS_ENABLED) {
    return (
      <div style={{ position: "fixed", inset: 0, zIndex: 200, backgroundColor: "rgba(5, 5, 16, 0.85)", backdropFilter: "blur(8px)", overflow: "hidden" }}>
        <div ref={wrapRef}
        data-ao-frame="" style={{ width: DESIGN_W, height: DESIGN_H, position: "absolute", top: 0, left: 0, transformOrigin: "top left", display: "flex", alignItems: "center", justifyContent: "center" }}>
          <div style={{ position: "relative", width: 420, background: "rgba(15, 23, 42, 0.95)", border: "2px solid #56a4cb", borderRadius: 8, padding: "40px 40px 32px", boxShadow: "0 0 40px rgba(86,164,203,0.3)", fontFamily: "var(--font-space-grotesk), sans-serif", textAlign: "center" }}>
            <div style={{ fontSize: 34, marginBottom: 14 }}>⚡</div>
            <h2 style={{ fontSize: 22, fontWeight: 800, color: "#f1f5f9", textTransform: "uppercase", letterSpacing: -0.5, margin: "0 0 12px" }}>
              Wagers Coming Soon
            </h2>
            <p style={{ fontSize: 13, color: "#9ca3af", lineHeight: 1.6, margin: "0 0 22px" }}>
              Staked matches aren&apos;t available yet. Play for free — winners
              currently receive rewards through our Telegram support after
              sharing proof of their win.
            </p>
            <button
              onClick={onSkip}
              style={{ width: "100%", minHeight: 48, borderRadius: 6, cursor: "pointer", background: "linear-gradient(135deg, #56a4cb, #b9e7f4)", border: "none", fontSize: 13, fontWeight: 800, color: "#000", letterSpacing: 1.5, textTransform: "uppercase", fontFamily: "inherit" }}
            >
              Play Free Match →
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── Default wager view ────────────────────────────────────────────────────
  return (
    <div style={{
      position: "fixed", inset: 0, zIndex: 200,
      backgroundColor: "rgba(5, 5, 16, 0.85)",
      backdropFilter: "blur(8px)",
      overflow: "hidden",
    }}>
      <div ref={wrapRef}
        data-ao-frame="" style={{ width: DESIGN_W, height: DESIGN_H, position: "absolute", top: 0, left: 0, transformOrigin: "top left", display: "flex", alignItems: "center", justifyContent: "center" }}>
        <div style={{
          position: "relative", width: 420,
          background: "rgba(15, 23, 42, 0.95)",
          border: `2px solid ${cfg.color}`,
          borderRadius: 8,
          padding: "40px 40px 32px",
          boxShadow: `0 0 40px ${cfg.color}50`,
          fontFamily: "var(--font-space-grotesk), sans-serif",
          transition: "border-color 0.2s, box-shadow 0.2s",
        }}>
        {/* Scanline */}
        <div style={{ position: "absolute", top: -1, left: -1, right: -1, height: 2, backgroundColor: cfg.color, transition: "background-color 0.2s" }} />

        {/* Corner accents */}
        <div style={{ position: "absolute", top: -10, left: -10, width: 24, height: 24, borderLeft: "1.5px solid #b9e7f4", borderTop: "1.5px solid #b9e7f4" }} />
        <div style={{ position: "absolute", top: -10, right: -10, width: 24, height: 24, borderRight: "1.5px solid #b9e7f4", borderTop: "1.5px solid #b9e7f4" }} />
        <div style={{ position: "absolute", bottom: -10, left: -10, width: 24, height: 24, borderLeft: "1.5px solid #b9e7f4", borderBottom: "1.5px solid #b9e7f4" }} />
        <div style={{ position: "absolute", bottom: -10, right: -10, width: 24, height: 24, borderRight: "1.5px solid #b9e7f4", borderBottom: "1.5px solid #b9e7f4" }} />

        <p style={{ fontSize: 10, fontWeight: 700, letterSpacing: 4, color: "#6b7280", textTransform: "uppercase", marginBottom: 10 }}>
          Match Wager
        </p>
        <h2 style={{ fontSize: 28, fontWeight: 800, color: "#f1f5f9", textTransform: "uppercase", letterSpacing: -0.5, margin: "0 0 16px" }}>
          Enter the Arena
        </h2>

        {/* Currency selector */}
        <div style={{ display: "flex", gap: 8, marginBottom: 20 }}>
          {[...MP_STABLES].map((c) => {
            const cc = CURRENCY_CONFIG[c];
            const disabledByLock = !!lockedCurrency && lockedCurrency !== c;
            return (
              <button
                key={c}
                onClick={() => { if (!busy && !disabledByLock) { manualCurrencyRef.current = true; setCurrency(c); setErrMsg(""); setStep("idle"); } }}
                disabled={busy || disabledByLock}
                style={{
                  flex: 1, padding: isMp ? "40px 0" : "8px 0",
                  background: currency === c ? `${cc.color}26` : "rgba(255,255,255,0.03)",
                  border: `1.5px solid ${currency === c ? cc.color : "#334155"}`,
                  borderRadius: 6, cursor: busy || disabledByLock ? "not-allowed" : "pointer",
                  fontSize: 12, fontWeight: 700,
                  color: currency === c ? cc.color : disabledByLock ? "rgba(107,114,128,0.35)" : "#6b7280",
                  opacity: disabledByLock ? 0.45 : 1,
                  letterSpacing: 1.5, textTransform: "uppercase",
                  fontFamily: "inherit",
                  transition: "all 0.15s",
                }}
              >
                {cc.label}
              </button>
            );
          })}
        </div>

        {miniPayCurrencyMismatch && (
          <div style={{
            marginBottom: 12, padding: "10px 14px",
            background: "rgba(248,113,113,0.08)",
            border: "1px solid rgba(248,113,113,0.3)",
            borderRadius: 6,
          }}>
            <span style={{ fontSize: 11, color: "#f87171", fontWeight: 700, letterSpacing: 0.3 }}>
              This match uses a currency MiniPay doesn&apos;t support. Ask the host to recreate it with a stablecoin stake (USDT, USDC, or USDm).
            </span>
          </div>
        )}

        {isMp && !miniPayCurrencyMismatch && (
          <div style={{
            marginBottom: 12, padding: "10px 14px",
            background: "rgba(38,161,123,0.08)",
            border: "1px solid rgba(38,161,123,0.3)",
            borderRadius: 6,
          }}>
            <span style={{ fontSize: 11, color: "#34d399", fontWeight: 700, letterSpacing: 0.3 }}>
              {MINIPAY_STABLECOIN_EXPLAINER}
            </span>
          </div>
        )}

        {/* Stake amount input */}
        <div style={{ marginBottom: 20 }}>
          <div style={{ fontSize: 9, fontWeight: 700, letterSpacing: 2.5, color: "#6b7280", textTransform: "uppercase", marginBottom: 8 }}>
            {lockedAmountRaw ? "Host's Stake (must match)" : "Your Stake Amount"}
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: 0, border: `1.5px solid ${lockedAmountRaw ? "#334155" : cfg.color}`, borderRadius: 6, overflow: "hidden" }}>
            <input
              type="number"
              min="0"
              step="0.001"
              value={amountInput}
              onChange={(e) => { if (!busy && !lockedAmountRaw) setAmountInput(e.target.value); }}
              disabled={busy || !!lockedAmountRaw}
              style={{
                flex: 1, padding: isMp ? "28px 14px" : "10px 14px",
                background: "rgba(0,0,0,0.4)",
                border: "none", outline: "none",
                fontSize: 18, fontWeight: 700, color: lockedAmountRaw ? "#6b7280" : "#f1f5f9",
                fontFamily: "inherit",
              }}
            />
            <div style={{ padding: isMp ? "28px 14px" : "10px 14px", background: "rgba(255,255,255,0.04)", fontSize: 13, fontWeight: 700, color: cfg.color, letterSpacing: 1 }}>
              {cfg.symbol}
            </div>
          </div>
          {lockedAmountRaw && (
            <p style={{ fontSize: 11, color: "#6b7280", margin: "6px 0 0", letterSpacing: 0.3 }}>
              Amount and token are set by the match host.
            </p>
          )}
          {isMp && !lockedAmountRaw && (
            <p style={{ fontSize: 11, color: "#6b7280", margin: "6px 0 0", letterSpacing: 0.3 }}>
              {MINIPAY_STABLECOIN_SHORT}
            </p>
          )}
        </div>

        {/* Wager breakdown */}
        <div style={{
          background: "rgba(17,10,24,0.6)", border: "1px solid #334155",
          borderRadius: 8, padding: "16px 20px", marginBottom: 24,
          display: "flex", flexDirection: "column", gap: 8,
        }}>
          {[
            { label: "Your entry fee",       value: wagerDisplay,    color: cfg.color },
            { label: "Platform fee (10% each)", value: "from both sides", color: "#6b7280" },
            { label: "Win vs wagered opponent", value: currency === "gdollar" ? `~${dualPayoutDisplay} (streamed)` : dualPayoutDisplay, color: "#4ade80" },
            { label: "Win uncontested",       value: wagerDisplay,    color: "#94a3b8" },
          ].map(({ label, value, color }) => (
            <div key={label} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontSize: 12, color: "#6b7280", letterSpacing: 0.5 }}>{label}</span>
              <span style={{ fontSize: 13, fontWeight: 700, color }}>{value}</span>
            </div>
          ))}
        </div>

        {/* Status */}
        {statusLabel() && (
          <p style={{ fontSize: 12, color: "#b9e7f4", textAlign: "center", marginBottom: 16 }}>
            {statusLabel()}
          </p>
        )}
        {step === "error" && (
          <p style={{ fontSize: 11, color: "#f87171", textAlign: "center", marginBottom: 16, wordBreak: "break-word" }}>
            {errMsg || "Transaction failed."}
          </p>
        )}

        {/* Pay button */}
        <button
          onClick={() => void handlePay()}
          disabled={busy || miniPayCurrencyMismatch}
          style={{
            width: "100%", padding: isMp ? "36px 0" : "14px 0", marginBottom: 12,
            background: busy ? `${cfg.color}40` : `${cfg.color}18`,
            border: `1.5px solid ${cfg.color}`,
            borderRadius: 6, cursor: busy || miniPayCurrencyMismatch ? "not-allowed" : "pointer",
            display: "flex", alignItems: "center", justifyContent: "center", gap: 10,
            transition: "all 0.2s",
            opacity: miniPayCurrencyMismatch ? 0.5 : 1,
          }}
        >
          <span className="material-icons" style={{ fontSize: 18, color: cfg.color }}>
            {busy ? "hourglass_empty" : currency === "gdollar" ? "stream" : "payments"}
          </span>
          <span style={{ fontSize: 14, fontWeight: 700, color: "#fff", textTransform: "uppercase", letterSpacing: 3 }}>
            {busy ? "Processing…" : `Stake ${amountInput || "0"} ${cfg.symbol}`}
          </span>
        </button>

        {/* Back / Cancel */}
        <button
          onClick={onSkip}
          disabled={busy}
          style={{
            width: "100%", padding: isMp ? "38px 0" : "10px 0", marginTop: 4,
            background: "transparent",
            border: "1px solid rgba(255,255,255,0.08)",
            borderRadius: 5,
            cursor: busy ? "not-allowed" : "pointer",
            fontSize: 11, fontWeight: 700, color: "#475569",
            letterSpacing: 2, textTransform: "uppercase",
            fontFamily: "inherit",
            transition: "color 0.15s",
          }}
        >
          ← Back
        </button>
      </div>
    </div>
  </div>
);
}
