"use client";

import type { Config } from "wagmi";
import { getAccount, getWalletClient } from "wagmi/actions";
import { isMiniPay } from "./minipayRuntime";
import { PLAYER_AUTH_DOMAIN, PLAYER_AUTH_TYPES, playerAuthMessage, playerAuthTransactionData, type PlayerChallenge } from "./playerAuthMessage";

let config: Config | null = null;
let inFlight: Promise<void> | null = null;
let gameplayInFlight: Promise<void> | null = null;
export function configurePlayerAuth(value: Config) { config = value; }

async function authenticate() {
  if (!config) throw new Error("Your account is still connecting. Please retry.");
  const address = getAccount(config).address;
  if (!address) throw new Error("Connect your account first");
  const headers = { "Content-Type": "application/json", "x-ao-request": "1" };
  const response = await fetch(`/api/player-auth?address=${address}`, { headers, cache: "no-store" });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error ?? "Could not confirm your account");
  if (data.authenticated) return;
  const challenge = data.challenge as PlayerChallenge;
  if (challenge.address !== address.toLowerCase() || challenge.origin !== window.location.origin) throw new Error("Invalid account challenge");
  const wallet = await getWalletClient(config, { chainId: 42220 });
  let proof: { signature: string } | { txHash: string };
  if (isMiniPay()) {
    // Triggered only by a protected action, never by wallet auto-connect.
    if (!window.confirm("Confirm this account to protect your profile, cards and reward claims. This sends zero tokens to yourself; a small network fee applies. Confirmation lasts 12 hours.")) {
      throw new Error("Account confirmation cancelled");
    }
    const { MINIPAY_STABLECOINS } = await import("./stablecoins");
    const { createPublicClient, http, erc20Abi } = await import("viem");
    const { celo } = await import("viem/chains");
    const reader = createPublicClient({ chain: celo, transport: http() });
    const balances = await Promise.all(MINIPAY_STABLECOINS.map(async coin => ({
      coin, balance: await reader.readContract({ address: coin.address, abi: erc20Abi, functionName: "balanceOf", args: [address] }).catch(() => 0n),
    })));
    balances.sort((a, b) => {
      const x = a.balance * 10n ** BigInt(18 - a.coin.decimals);
      const y = b.balance * 10n ** BigInt(18 - b.coin.decimals);
      return x > y ? -1 : x < y ? 1 : 0;
    });
    proof = { txHash: await wallet.request({ method: "eth_sendTransaction", params: [{ from: address, to: balances[0].coin.address,
      data: playerAuthTransactionData(challenge), value: "0x0" }] }) };
  } else {
    proof = { signature: await wallet.signTypedData({ account: address, domain: PLAYER_AUTH_DOMAIN, types: PLAYER_AUTH_TYPES,
      primaryType: "AccountSession", message: playerAuthMessage(challenge) }) };
  }
  for (let i = 0; i < 30; i++) {
    if (getAccount(config).address?.toLowerCase() !== address.toLowerCase()) throw new Error("Account changed. Please retry.");
    const result = await fetch("/api/player-auth", { method: "POST", headers, body: JSON.stringify(proof) });
    const body = await result.json();
    if (body.authenticated) return;
    if (result.status !== 202) throw new Error(body.error ?? "Account confirmation failed");
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
  throw new Error("Account confirmation is still pending. Please retry shortly.");
}

let gameplayReady = false;

async function connectGameplay() {
  if (!config) throw new Error("Your account is still connecting. Please retry.");
  const address = getAccount(config).address;
  if (!address) throw new Error("Connect your account first");
  const response = await fetch("/api/gameplay-session", { method: "POST", headers: { "Content-Type": "application/json", "x-ao-request": "1" }, body: JSON.stringify({ address }) });
  if (!response.ok) throw new Error((await response.json()).error ?? "Could not connect to the arena");
  if (getAccount(config).address?.toLowerCase() !== address.toLowerCase()) throw new Error("Account changed. Please retry.");
}

/** Gameplay connects silently. Asset/account actions keep wallet verification. */
export async function playerFetch(input: string, init?: RequestInit): Promise<Response> {
  const headers = new Headers(init?.headers);
  headers.set("x-ao-request", "1");
  const options = { ...init, headers };
  // Match calls: make sure this browser has its game session before the server
  // binds a match, so the match outlives the 12h account confirmation.
  if (input.startsWith("/api/match") && !gameplayReady) {
    if (!gameplayInFlight) gameplayInFlight = connectGameplay().finally(() => { gameplayInFlight = null; });
    await gameplayInFlight.then(() => { gameplayReady = true; }, () => {});
  }
  const response = await fetch(input, options);
  if (response.status === 403) {
    const denied = (await response.clone().json().catch(() => null))?.code;
    if (denied !== "GAMEPLAY_SESSION_MISMATCH") return response;
    // The match is bound to an earlier session of this account. Confirming the
    // account (a signature) proves ownership and unlocks it.
    if (!inFlight) inFlight = authenticate().finally(() => { inFlight = null; });
    await inFlight;
    return fetch(input, options);
  }
  if (response.status !== 401) return response;
  const code = (await response.clone().json().catch(() => null))?.code;
  if (code === "GAMEPLAY_SESSION_REQUIRED") {
    if (!gameplayInFlight) gameplayInFlight = connectGameplay().finally(() => { gameplayInFlight = null; });
    await gameplayInFlight;
    return fetch(input, options);
  }
  if (code !== "PLAYER_AUTH_REQUIRED") return response;
  if (!inFlight) inFlight = authenticate().finally(() => { inFlight = null; });
  await inFlight;
  return fetch(input, options);
}
