"use client";

import { playerFetch, configurePlayerAuth } from "./playerFetch";

// WalletSync — mounts once inside Providers.
// • In MiniPay WebView: auto-connects via the injected provider (no modal)
// • Everywhere: keeps gameStore.playerAddress + playerName in sync with wagmi address

import { useEffect, useSyncExternalStore } from "react";
import { useAccount, useConnect, useConnectors, useConfig } from "wagmi";
import { useGameStore } from "./gameStore";
import { isRedirectModeDevice, reportAuthFailure, reportResumeTiming } from "./authTelemetry";
import { getMiniPayConnector, isMiniPay } from "./minipay";
import { useRef } from "react";
import type { CardProgressPayload } from "./cardProgress";
import { celo } from "wagmi/chains";
import {
  getWeb3AuthResuming,
  hasWeb3AuthSessionHint,
  isWeb3AuthSignInInFlight,
  setWeb3AuthResuming,
  subscribeWeb3AuthResuming,
} from "./web3authSession";
import { retryWeb3AuthAuthorization } from "./web3authResume";
import { getAccount } from "@wagmi/core";
import { connectWallet } from "./connectWallet";

// True while a restored Web3Auth session is being re-attached to wagmi after an
// OAuth redirect. Lets the sign-in button show progress instead of looking dead.
export function useWeb3AuthResuming(): boolean {
  return useSyncExternalStore(subscribeWeb3AuthResuming, getWeb3AuthResuming, () => false);
}

// Once per page load, NOT once per mount.
//
// This was a useRef, which resets whenever WalletSync remounts — every route
// change. A second resume then started while the first was still running, both
// called connectAsync, and wagmi rejected the later one with "already pending".
// That is 30 of the recorded resume failures, against 2 successful resumes.
let web3AuthResumeAttempted = false;

export function WalletSync() {
  const config = useConfig();
  useEffect(() => { configurePlayerAuth(config); }, [config]);
  const { address, isConnected } = useAccount();
  const { connectAsync } = useConnect();
  const connectors = useConnectors();
  const setPlayerAddress = useGameStore((s) => s.setPlayerAddress);
  const setPlayerName = useGameStore((s) => s.setPlayerName);
  const hydrateCardProgress = useGameStore((s) => s.hydrateCardProgress);
  const hydrateUnlockedCards = useGameStore((s) => s.hydrateUnlockedCards);
  const clearCardProgress = useGameStore((s) => s.clearCardProgress);
  const playerName = useGameStore((s) => s.playerName);
  const progressAddressRef = useRef<string | null>(null);
  // Resume state lives at module scope (see web3AuthResumeAttempted) rather
  // than in a ref, so it survives the remounts that were starting second
  // resumes on top of running ones.

  useEffect(() => {
    if (!isMiniPay() || isConnected) return;

    let cancelled = false;
    let inFlight = false;
    let attempts = 0;
    const connector = getMiniPayConnector();

    const ensureConnected = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        await connectAsync({ connector });
      } catch {
        // Provider injection can lag inside MiniPay WebViews; retry below.
      } finally {
        inFlight = false;
      }
    };

    void ensureConnected();

    const retry = window.setInterval(() => {
      if (cancelled || isConnected) {
        window.clearInterval(retry);
        return;
      }
      attempts += 1;
      if (attempts > 8) {
        window.clearInterval(retry);
        return;
      }
      void ensureConnected();
    }, 1500);

    return () => {
      cancelled = true;
      window.clearInterval(retry);
    };
  }, [connectAsync, isConnected]);

  useEffect(() => {
    if (typeof window === "undefined") return;
    if (isMiniPay() || (isConnected && address)) {
      web3AuthResumeAttempted = false;
      return;
    }
    // Runs on every web page INCLUDING the landing "/": a mobile OAuth sign-in
    // uses redirect uxMode and returns to the page it started from (usually "/"),
    // and this effect is what re-attaches the restored Web3Auth session to wagmi
    // so the account is recognised immediately — no manual second sign-in on
    // another page. Gated by the session hint, so anonymous visitors never load
    // the Web3Auth SDK on the landing.
    if (web3AuthResumeAttempted) return;
    if (!hasWeb3AuthSessionHint()) return;
    // A live sign-in writes the hint before opening the login, so without this
    // the resume treats someone still on Google's screen as a returning user
    // and races their own attempt. Do not mark it attempted — this effect
    // should run normally once the interactive attempt is over.
    if (isWeb3AuthSignInInFlight()) return;

    const web3AuthConnector = connectors.find((connector) => connector.id === "web3auth");
    if (!web3AuthConnector) return;

    web3AuthResumeAttempted = true;
    let watchdog = 0;

    void (async () => {
      // Returning from an OAuth redirect on mobile, this has to pull the ~1.3 MB
      // SDK and await init() before it can re-attach — several seconds. Flag it
      // so the wallet UI can say so instead of sitting on "SIGN IN", which reads
      // as broken and makes people tap it.
      const startedAt = Date.now();
      setWeb3AuthResuming(true);
      // Watchdog: whatever stalls — a hung connect, an SDK that never loads —
      // the header must not sit on SIGNING IN forever. Falling back to SIGN IN
      // is honest and leaves the user a working tap.
      watchdog = window.setTimeout(() => setWeb3AuthResuming(false), 25_000);
      try {
        // Modal v10's init() may resolve just before redirect rehydration sets
        // `connected`. Do not delete the session hint on that first temporary
        // false; poll the existing instance without opening the login modal.
        const authorized = await retryWeb3AuthAuthorization(
          () => web3AuthConnector.isAuthorized(),
          {
            // The first check is swallowed whole by the SDK download and init(),
            // and Web3Auth only sets `connected` once redirect rehydration
            // finishes AFTER init() resolves. The default 10 x 750ms therefore
            // left barely six seconds of real polling, which a phone loses — the
            // poll gave up, the user tapped, and the now-ready fast path
            // connected instantly. That is exactly the reported symptom, so give
            // the redirect path a much longer runway.
            attempts: isRedirectModeDevice() ? 30 : 10,
            // Stop polling the moment the user starts a real sign-in, so the poll
            // can never outlive the window this resume was meant for.
            shouldAbort: isWeb3AuthSignInInFlight,
          },
        );
        if (isWeb3AuthSignInInFlight()) return;
        if (!authorized) {
          // Deliberately does NOT clear the session hint. Exhausting the poll is
          // not evidence the session is gone — usually it means rehydration was
          // slower than we waited. Dropping the hint here is the worse error of
          // the two: a stale hint costs one wasted SDK load on a later visit,
          // whereas a wrongly-dropped hint disables auto-resume permanently and
          // guarantees the user has to tap SIGN IN on every future load.
          reportResumeTiming(false, Date.now() - startedAt);
          return;
        }
        // Re-check immediately before connecting: the poll can take seconds, and
        // a second connect landing on top of a live OAuth handshake is what
        // breaks the googleapis.com token exchange.
        if (isWeb3AuthSignInInFlight()) return;
        // React's isConnected value belongs to the render that started this
        // poll. Read the live store so a completed sign-in is not repeated, or
        // another wallet selected while polling is not replaced by recovery.
        const currentAccount = getAccount(config);
        if (currentAccount.status === "connected" && currentAccount.address) return;
        await connectWallet(config, web3AuthConnector, celo.id, { resume: true });
        // Record how long it took even on success: a resume that lands after
        // the user has already tapped SIGN IN is still a failed experience, and
        // only real-device timings show whether that gap is 2s or 12s.
        reportResumeTiming(true, Date.now() - startedAt);
      } catch (e) {
        // Keep the hint after SDK/network failures so a later load can retry.
        reportAuthFailure("resume", e);
        reportResumeTiming(false, Date.now() - startedAt);
      } finally {
        window.clearTimeout(watchdog);
        setWeb3AuthResuming(false);
      }
    })();

    // No cleanup on purpose. Re-attaching the wallet is app-global work, not
    // this mount's work, and the resume takes ~10s on a phone. Tearing it down
    // on unmount meant that tapping PLAY during those seconds aborted the
    // resume outright — the user was still signed in, and the app had just
    // stopped trying to notice. The watchdog and the finally both clear the
    // resuming flag, so nothing can be left hanging.
  }, [address, config, connectors, isConnected]);

  useEffect(() => {
    setPlayerAddress(address ?? null);
  }, [address, setPlayerAddress]);

  useEffect(() => {
    if (!address) {
      setPlayerName("");
      return;
    }
    let cancelled = false;
    // `mp` tells the server which surface this wallet plays on. Sent from here
    // and nowhere else: this is the connected wallet, so the tag lands on the
    // right address — a name lookup for someone else must not tag them.
    void playerFetch(`/api/username?address=${address.toLowerCase()}&mp=${isMiniPay() ? "1" : "0"}&t=${Date.now()}`)
      .then((r) => r.json())
      .then((d: { username?: string | null }) => {
        if (!cancelled) setPlayerName(d.username ?? "");
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [address, setPlayerName]);

  useEffect(() => {
    if (!address) {
      return;
    }

    const lower = address.toLowerCase();
    const switchedWallet = progressAddressRef.current !== lower;
    progressAddressRef.current = lower;
    if (switchedWallet) {
      clearCardProgress();
    }

    let cancelled = false;

    // Premium card ownership is server-authoritative, but the client kept its
    // own copy in localStorage — so clearing local progress (a different wallet
    // on the same device, a new browser) made paid-for cards disappear with no
    // way back, even though the server record was intact. Restore it here, the
    // same way card progress is restored.
    void fetch(`/api/black-market/purchase?address=${lower}&t=${Date.now()}`, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((data: { owned?: string[] } | null) => {
        if (cancelled || !data?.owned) return;
        hydrateUnlockedCards(data.owned);
      })
      .catch(() => {});

    void fetch(`/api/card-progress?address=${lower}&t=${Date.now()}`, { cache: "no-store" })
      .then((response) => response.ok ? response.json() : null)
      .then((data: CardProgressPayload | null) => {
        if (cancelled || !data) return;
        hydrateCardProgress({
          attunedCardIds: data.attunedCardIds ?? [],
          cardPerformance: data.cardPerformance ?? {},
          updatedAt: data.updatedAt ?? 0,
        });
      })
      .catch(() => {});

    return () => {
      cancelled = true;
    };
  }, [address, clearCardProgress, hydrateCardProgress, hydrateUnlockedCards]);

  return null;
}
