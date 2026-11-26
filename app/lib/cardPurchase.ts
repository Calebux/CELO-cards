import { parseUnits } from "viem";
import type { PremiumPaymentCurrency } from "./premiumPayments";

// The catalogue's point price is authoritative. Keep every surface and the
// server on exactly the same conversion (these are game prices, not FX quotes).
export const cardCeloAmount = (points: number) => parseUnits((points / 1000).toFixed(6), 18);
export const cardGdollarAmount = (points: number) => parseUnits((points * 0.08).toFixed(6), 18);
export const cardStableAmount = (points: number, decimals: number) => parseUnits((points / 1000 * 0.08).toFixed(6), decimals);

export type CardPurchase = {
  address: `0x${string}`;
  playerName: string | null;
  cardId: string;
  currency: PremiumPaymentCurrency;
  pricePoints: number;
  txHash: string;
};

export async function registerPremiumPurchase(payload: CardPurchase) {
  let lastError = "Payment verification failed.";
  for (let attempt = 0; attempt < 6; attempt++) {
    const response = await fetch("/api/black-market/purchase", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({})) as { ok?: boolean; error?: string; pending?: boolean };
    if (response.ok && data.ok) return;
    lastError = data.error ?? lastError;
    if (data.pending || response.status === 402 || response.status === 404) {
      if (attempt < 5) await new Promise(resolve => setTimeout(resolve, 1800));
      continue;
    }
    throw new Error(lastError);
  }
  throw new Error(lastError);
}
