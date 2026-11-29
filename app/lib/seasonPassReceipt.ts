import type { PremiumPaymentCurrency } from "./premiumPayments";

export type SeasonPassReceipt = {
  address: `0x${string}`;
  txHash: `0x${string}`;
  plan: "weekly" | "monthly" | "season";
  currency: PremiumPaymentCurrency;
};

const receipts = new Map<string, SeasonPassReceipt>();
// Survives modal close/reopen while the wallet is still showing its confirmation.
export const activePassPurchases = new Set<string>();
const key = (address: string) => `ao-pending-pass:${address.toLowerCase()}`;

export function readPassReceipt(address: string): SeasonPassReceipt | null {
  const cached = receipts.get(key(address));
  if (cached) return cached;
  const raw = localStorage.getItem(key(address));
  if (!raw) return null;
  const receipt = JSON.parse(raw) as SeasonPassReceipt;
  if (receipt.address?.toLowerCase() !== address.toLowerCase()
    || !/^0x[0-9a-f]{64}$/i.test(receipt.txHash)
    || !["weekly", "monthly", "season"].includes(receipt.plan)
    || !["gdollar", "celo", "usdt", "usdc", "cusd"].includes(receipt.currency)) {
    throw new Error("Your saved pass payment could not be read. Contact support before paying again.");
  }
  return receipt;
}

export function checkPassStorage(address: string) {
  const probe = `${key(address)}:check`;
  try { localStorage.setItem(probe, "1"); localStorage.removeItem(probe); }
  catch { throw new Error("Enable browser storage before paying so your payment can be recovered."); }
}

export function savePassReceipt(receipt: SeasonPassReceipt) {
  receipts.set(key(receipt.address), receipt);
  localStorage.setItem(key(receipt.address), JSON.stringify(receipt));
}

export function clearPassReceipt(receipt: SeasonPassReceipt) {
  // Remove storage first: if it fails, retrying the same receipt remains safe.
  localStorage.removeItem(key(receipt.address));
  receipts.delete(key(receipt.address));
}

export async function confirmPassReceipt(receipt: SeasonPassReceipt, signal: AbortSignal): Promise<number> {
  for (let attempt = 0; attempt < 60; attempt++) {
    signal.throwIfAborted();
    let response: Response | undefined;
    try {
      response = await fetch("/api/season-pass", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify(receipt), signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
      });
    } catch { signal.throwIfAborted(); }
    if (response?.ok) {
      const data = await response.json();
      if (data.success !== true || !Number.isFinite(data.expiry)) throw new Error("Couldn’t verify pass activation. Retry confirmation.");
      return data.expiry;
    }
    if (response && response.status !== 404 && response.status !== 429 && response.status < 500) {
      const data = await response.json().catch(() => ({}));
      throw new Error(data.error || "Pass activation failed. Retry confirmation or contact support.");
    }
    await new Promise<void>((resolve, reject) => {
      const abort = () => { clearTimeout(timer); reject(signal.reason); };
      const timer = setTimeout(() => { signal.removeEventListener("abort", abort); resolve(); }, 3000);
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
    });
  }
  throw new Error("Confirmation is taking longer than expected. Retry confirmation to check the same payment.");
}
