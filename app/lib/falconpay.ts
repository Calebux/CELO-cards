import { randomBytes } from "node:crypto";

// Airtime-only FalconPay client, ported from Jara (src/lib/providers/falconpay.ts).
//   GET  /api/bills/services?product=airtime     billers (one per network)
//   GET  /api/bills/quote?…                       price + short-lived quote_token
//   POST /api/bills/pay                           200 done/accepted, 202 in flight, 422 declined
//   GET  /api/bills/status?reference=…            authoritative status; settled:false = not yet known
// Auth: x-api-key: sk_test_… (sandbox) or sk_live_… (production).
//
// The one rule that matters: only a provider that says nothing was delivered
// makes a purchase "failed". A timeout, an HTTP error or an unsettled answer is
// "pending" and is resolved through the saved reference — never by buying again.

export const NETWORKS = ["mtn", "airtel", "glo", "9mobile"] as const;
export type Network = (typeof NETWORKS)[number];
export type TopupState = "success" | "pending" | "failed" | "not_found";
export type TopupResult = { state: TopupState; reference: string; providerStatus?: string; message?: string };

const NETWORK_MATCH: Record<Network, RegExp> = {
  mtn: /\bmtn\b/i,
  airtel: /\bairtel\b/i,
  glo: /\bglo\b/i,
  "9mobile": /9mobile|etisalat|t2/i,
};
const DONE = /^(completed|successful|success|delivered)$/i;
const FAILED = /^(failed|declined|reversed|refunded|cancelled)$/i;

type FalconResponse<T> = { success?: boolean; message?: string; error?: string; data?: T };
type Service = { service_id: string; name: string };
type BillData = { reference?: string; status?: string; settled?: boolean };

export function isNetwork(value: unknown): value is Network {
  return typeof value === "string" && (NETWORKS as readonly string[]).includes(value);
}

/** A Nigerian mobile number in local 11-digit form (0803…), or null. This is the Nigeria-only gate. */
export function normalizeNigerianPhone(input: unknown): string | null {
  if (typeof input !== "string") return null;
  const digits = input.replace(/[\s\-()]/g, "").replace(/^\+/, "");
  const local = digits.startsWith("234") ? `0${digits.slice(3)}` : digits;
  return /^0[789][01]\d{8}$/.test(local) ? local : null;
}

export function falconPayConfigured(): boolean {
  return Boolean(process.env.FALCONPAY_API_KEY);
}

export function falconPayLive(): boolean {
  return (process.env.FALCONPAY_API_KEY ?? "").startsWith("sk_live_");
}

export function createAirtimeReference(): string {
  return `AO-${Date.now()}-${randomBytes(5).toString("hex")}`;
}

let services: { list: Service[]; at: number } | null = null;

async function request<T>(method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 20_000): Promise<{ status: number; json: FalconResponse<T> }> {
  const apiKey = process.env.FALCONPAY_API_KEY;
  if (!apiKey) throw new Error("FALCONPAY_API_KEY is not set");
  const baseUrl = falconPayLive() ? "https://payment.falconpay.ng/v1" : "https://sandbox.falconpay.ng/v1";
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "x-api-key": apiKey, "content-type": "application/json", accept: "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  let json: FalconResponse<T> = {};
  try {
    json = text ? (JSON.parse(text) as FalconResponse<T>) : {};
  } catch {
    json = { message: `Non-JSON response: ${text.slice(0, 160)}` };
  }
  return { status: res.status, json };
}

async function airtimeServiceId(network: Network): Promise<string> {
  if (!services || Date.now() - services.at > 30 * 60_000) {
    const { status, json } = await request<Service[]>("GET", "/api/bills/services?product=airtime");
    if (status !== 200 || !Array.isArray(json.data)) throw new Error(`FalconPay services HTTP ${status}: ${json.message ?? ""}`);
    services = { list: json.data, at: Date.now() };
  }
  const found = services.list.find((s) => NETWORK_MATCH[network].test(s.service_id) || NETWORK_MATCH[network].test(s.name));
  if (!found) throw new Error(`FalconPay has no airtime biller for ${network}`);
  return found.service_id;
}

/** Quote, then pay. Anything that fails before /bills/pay is sent spent nothing, so it is a clean failure. */
export async function buyAirtime(input: { network: Network; phone: string; amount: number; reference: string }): Promise<TopupResult> {
  const { reference } = input;
  let body: Record<string, unknown>;
  try {
    const serviceId = await airtimeServiceId(input.network);
    const q = new URLSearchParams({ product: "airtime", service_id: serviceId, amount: String(input.amount) });
    const quote = await request<{ face_amount: number; amount_to_be_debited: number; quote_token: string; quote_exp: number }>("GET", `/api/bills/quote?${q}`);
    const qd = quote.json.data;
    if (quote.status !== 200 || !qd?.quote_token) {
      return { state: "failed", reference, message: quote.json.message || "Could not price this purchase" };
    }
    body = {
      reference,
      product: "airtime",
      service_id: serviceId,
      amount: qd.face_amount,
      customer_id: input.phone,
      face_amount: qd.face_amount,
      net_amount: qd.amount_to_be_debited,
      quote_exp: qd.quote_exp,
      quote_token: qd.quote_token,
    };
  } catch (err) {
    return { state: "failed", reference, message: err instanceof Error ? err.message : "FalconPay unavailable" };
  }

  let res: { status: number; json: FalconResponse<BillData> };
  try {
    res = await request<BillData>("POST", "/api/bills/pay", body, 15_000);
  } catch {
    // Sent, but no answer: it may still go through. Resolve by status later.
    return { state: "pending", reference, message: "No response from FalconPay yet" };
  }
  const d = res.json.data ?? {};
  const base = { reference, providerStatus: d.status, message: res.json.message ?? res.json.error };
  if (d.settled === false || (d.reference && d.reference !== reference)) return { ...base, state: "pending" };
  if (res.status === 202 || res.status === 409) return { ...base, state: "pending" };
  if (res.status === 200 || res.status === 422) {
    if (d.status && FAILED.test(d.status)) return { ...base, state: "failed" };
    if (res.status === 200 && d.status && DONE.test(d.status)) return { ...base, state: "success" };
  }
  return { ...base, state: "pending" }; // An HTTP error alone never proves nothing was delivered.
}

export async function airtimeStatus(reference: string): Promise<TopupResult> {
  const { status, json } = await request<BillData>("GET", `/api/bills/status?reference=${encodeURIComponent(reference)}`);
  if (status === 404) return { state: "not_found", reference, message: json.message };
  if (status !== 200 || !json.data) return { state: "pending", reference, message: json.message };
  const d = json.data;
  const base = { reference, providerStatus: d.status, message: json.message };
  if (d.settled === false || (d.reference && d.reference !== reference)) return { ...base, state: "pending" };
  if (d.status && FAILED.test(d.status)) return { ...base, state: "failed" };
  if (d.status && DONE.test(d.status)) return { ...base, state: "success" };
  return { ...base, state: "pending" };
}
