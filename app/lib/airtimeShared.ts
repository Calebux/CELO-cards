// Shared by the airtime streak cards (client) — no server imports.

export const AIRTIME_NETWORKS = [
  { id: "mtn", label: "MTN" },
  { id: "airtel", label: "Airtel" },
  { id: "glo", label: "Glo" },
  { id: "9mobile", label: "9mobile" },
] as const;

export type AirtimeClaimStatus = "queued" | "sending" | "pending" | "sent" | "failed" | "waived";

export type AirtimeView = {
  /** The play-streak ladder; the welcome reward is `welcome` (null when off). */
  enabled: boolean;
  today: string;
  streak: { count: number; lastDay: string; longest: number; playedToday: boolean; alive: boolean };
  milestones: { day: number; ngn: number; reached: boolean; claim: { status: AirtimeClaimStatus } | null }[];
  welcome: { ngn: number; hasPass: boolean; claim: { status: AirtimeClaimStatus } | null } | null;
};

/** Must match WELCOME_MILESTONE on the server. */
export const WELCOME_MILESTONE = 1;

export function claimLabel(status: AirtimeClaimStatus): string {
  if (status === "sent") return "Sent";
  if (status === "waived") return "Not eligible";
  return "On its way";
}

/** The first milestone reached but not yet collected, if any. */
export function nextClaimable(view: AirtimeView) {
  return view.milestones.find((m) => m.reached && !m.claim) ?? null;
}

export function streakHint(view: AirtimeView): string {
  const next = view.milestones.find((m) => !m.reached);
  if (!next) return "Every reward unlocked. Keep your streak going!";
  const left = next.day - view.streak.count;
  if (view.streak.playedToday) return left <= 1 ? `Play again tomorrow to unlock ₦${next.ngn} airtime.` : `Come back tomorrow · ${left} more days to ₦${next.ngn} airtime.`;
  return left <= 1 ? `Finish a House match today to unlock ₦${next.ngn} airtime.` : `Finish a House match today · ${left} days to ₦${next.ngn} airtime.`;
}
