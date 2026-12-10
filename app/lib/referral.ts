import { redis } from "./redis";

// Points are no longer paid here: an applied code is only PENDING until the
// invitee is verified, new and has finished a match. See lib/referralLedger.
const MAX_REFERRALS_PER_ADDRESS = 50;
/** Same key lib/referralLedger reads; not imported, so the profile page can import this file. */
const PENDING_SET = "referral:pending";

export type ReferralData = {
  code: string;           // unique code for this address
  referredBy: string | null; // address that referred this user (null if none)
  referrals: string[];    // addresses this user has referred
  totalBonusEarned: number;
  /** When this user took the invite (ms). Missing on referrals applied before
   *  the ledger existed, which were paid at apply time. */
  referredAt?: number;
};

/**
 * The original code: the first 8 hex chars of the address.
 *
 * Kept because ~112 of these are already in the wild and must keep resolving,
 * and because it is still the fallback shape for a record written before codes
 * were minted. New codes come from `mintReferralCode` instead — a code derived
 * from the address is a wallet address in disguise, which is both guessable and
 * the reason referrals cannot be shown in some surfaces.
 */
export function addressToCode(address: string): string {
  return address.toLowerCase().replace("0x", "").slice(0, 8);
}

/**
 * Characters that survive being read aloud, retyped, or squinted at in a
 * screenshot. No 0/o, 1/l/i — a referral code gets copied by hand often enough
 * that the ambiguous pairs are worth losing.
 */
const CODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
const CODE_LENGTH = 8;

function randomCode(): string {
  // Web Crypto, not node:crypto — this module is imported by the profile page
  // too, and a `node:` scheme cannot be bundled for the browser.
  const bytes = new Uint8Array(CODE_LENGTH);
  globalThis.crypto.getRandomValues(bytes);
  let out = "";
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  }
  return out;
}

export async function getReferral(address: string): Promise<ReferralData> {
  const addr = address.toLowerCase();
  const data = await redis.get<ReferralData>(`referral:${addr}`);
  if (data) return data;
  return {
    code: addressToCode(addr),
    referredBy: null,
    referrals: [],
    totalBonusEarned: 0,
  };
}

/**
 * Take an invite: record who invited this user, and when. Nothing is paid
 * here. The invite is pending until lib/referralLedger counts it.
 *
 * First invite wins: a user who already took one can't switch to another.
 */
export async function applyReferral(
  newUserAddress: string,
  referralCode: string
): Promise<{ ok: boolean; error?: string; referrerAddress?: string }> {
  const newAddr = newUserAddress.toLowerCase();

  const referrerAddr = await redis.get<string>(`referral-code:${referralCode.toLowerCase()}`);
  if (!referrerAddr) {
    return { ok: false, error: "Invalid referral code" };
  }
  if (referrerAddr === newAddr) {
    return { ok: false, error: "Cannot refer yourself" };
  }

  // NX lock so two tabs applying different codes at once can't both win.
  const locked = await redis.set(`referral:apply-lock:${newAddr}`, referrerAddr, { nx: true, ex: 60 * 60 * 24 * 365 });
  const newUserData = await getReferral(newAddr);
  if (newUserData.referredBy || locked === null) {
    return { ok: false, error: "Already used a referral code" };
  }

  const referrerData = await getReferral(referrerAddr);
  if (referrerData.referrals.length >= MAX_REFERRALS_PER_ADDRESS) {
    await redis.del(`referral:apply-lock:${newAddr}`);
    return { ok: false, error: "Referrer has reached their referral limit" };
  }

  const now = Date.now();
  newUserData.referredBy = referrerAddr;
  newUserData.referredAt = now;
  referrerData.referrals = [...referrerData.referrals, newAddr];

  await Promise.all([
    redis.set(`referral:${newAddr}`, newUserData, { ex: 60 * 60 * 24 * 365 }),
    redis.set(`referral:${referrerAddr}`, referrerData, { ex: 60 * 60 * 24 * 365 }),
    redis.zadd(PENDING_SET, { nx: true }, { score: now, member: newAddr }),
  ]);

  return { ok: true, referrerAddress: referrerAddr };
}

/**
 * Make sure this address has a shareable code, and that every code it has ever
 * had still resolves. Call on first profile load.
 *
 * The address-derived code is mapped too, always: codes already shared in a
 * chat or on a poster keep working forever, whatever the record says today.
 */
export async function registerReferralCode(address: string): Promise<string> {
  const addr = address.toLowerCase();
  const legacy = addressToCode(addr);
  const YEAR = 60 * 60 * 24 * 365;

  // The legacy mapping is kept alive regardless — see above.
  await redis.set(`referral-code:${legacy}`, addr, { ex: YEAR });

  const existing = await redis.get<ReferralData>(`referral:${addr}`);
  if (existing?.code && existing.code !== legacy) {
    await redis.set(`referral-code:${existing.code}`, addr, { ex: YEAR });
    return existing.code;
  }

  // Mint one. SET NX settles collisions: whoever writes the key owns the code.
  for (let attempt = 0; attempt < 5; attempt++) {
    const code = randomCode();
    const won = await redis.set(`referral-code:${code}`, addr, { nx: true, ex: YEAR });
    if (won === null) continue;

    const data = existing ?? {
      code,
      referredBy: null,
      referrals: [],
      totalBonusEarned: 0,
    };
    data.code = code;
    await redis.set(`referral:${addr}`, data, { ex: YEAR });
    return code;
  }

  // Five collisions in a row is not going to happen, but falling back to the
  // legacy code beats leaving the caller without one.
  return legacy;
}

/** Where a shared referral link points. */
export const REFERRAL_PARAM = "ref";

/**
 * The full link to share. Falls back to the production host so a link built on
 * a preview deploy still sends people somewhere real.
 */
export function referralLink(code: string): string {
  const base = (process.env.NEXT_PUBLIC_APP_URL || "https://www.actionorder.xyz").replace(/\/$/, "");
  return `${base}/?${REFERRAL_PARAM}=${encodeURIComponent(code)}`;
}

/** Name of the cookie a shared link leaves behind. Defined in lib/referralPark
 *  so the browser half and the server half cannot drift apart. */
export { REFERRAL_COOKIE } from "./referralPark";

/**
 * Finish a referral the server can see but the client may not have completed.
 *
 * The browser component spends a parked code the moment a wallet connects, but
 * it only exists in the app provider tree — a player who connects and never
 * navigates there would keep the code parked forever. Any route that already
 * knows the address can call this instead, and applyReferral is idempotent, so
 * both paths racing is harmless.
 *
 * Returns the code it spent, so the caller can clear the cookie.
 */
export async function spendReferralCookie(
  cookieValue: string | undefined,
  address: string,
): Promise<string | null> {
  const code = cookieValue?.trim().toLowerCase();
  if (!code || code.length < 6 || code.length > 32) return null;

  const existing = await getReferral(address);
  if (existing.referredBy) return code; // already referred — clear it anyway

  const result = await applyReferral(address, code);
  if (result.ok) {
    await redis.incr("referral:applied:link").catch(() => {});
  }
  // Clear on refusal too: an invalid or self-referring code will never work,
  // and carrying it around means retrying it on every request.
  return code;
}
