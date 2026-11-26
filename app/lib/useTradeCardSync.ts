"use client";

import { playerFetch } from "./playerFetch";

import { useEffect } from "react";
import { useGameStore } from "./gameStore";

type TradeSyncResponse = {
  owned?: string[];
};

export function useTradeCardSync(address: string | undefined) {
  const { unlockedPremiumCards, hydrateUnlockedCards } = useGameStore();

  useEffect(() => {
    if (!address) return;
    let cancelled = false;
    playerFetch(`/api/trade?address=${address.toLowerCase()}&view=grants`)
      .then((r) => (r.ok ? r.json() as Promise<TradeSyncResponse> : null))
      .then((data) => {
        if (!cancelled && data?.owned) hydrateUnlockedCards(data.owned);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [address, unlockedPremiumCards, hydrateUnlockedCards]);
}
