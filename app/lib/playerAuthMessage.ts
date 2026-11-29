import { encodeFunctionData, erc20Abi, keccak256, toHex } from "viem";

export const PLAYER_SESSION_SECONDS = 12 * 60 * 60;
export const PLAYER_CHALLENGE_SECONDS = 5 * 60;
export type PlayerChallenge = { address: `0x${string}`; nonce: string; origin: string; issuedAt: number };
export const PLAYER_AUTH_DOMAIN = { name: "Action Order Account", version: "1", chainId: 42220 } as const;
export const PLAYER_AUTH_TYPES = { AccountSession: [
  { name: "wallet", type: "address" }, { name: "site", type: "string" },
  { name: "purpose", type: "string" }, { name: "nonce", type: "string" },
  { name: "issuedAt", type: "uint256" }, { name: "expiresAt", type: "uint256" },
] } as const;

export function playerAuthMessage(c: PlayerChallenge) {
  return {
    wallet: c.address, site: c.origin,
    purpose: "Manage my Action Order profile, card trades and reward claims for 12 hours. No token spending approval.",
    nonce: c.nonce, issuedAt: BigInt(c.issuedAt),
    expiresAt: BigInt(c.issuedAt + PLAYER_CHALLENGE_SECONDS * 1000),
  };
}

// MiniPay ownership proof: a zero-token transfer to oneself carrying this
// browser's single-use challenge. Plain old payments are never login proofs.
export function playerAuthTransactionData(c: PlayerChallenge): `0x${string}` {
  const transfer = encodeFunctionData({ abi: erc20Abi, functionName: "transfer", args: [c.address, 0n] });
  const binding = keccak256(toHex(JSON.stringify(["Action Order account session v1", c.address, c.origin, c.nonce, c.issuedAt])));
  return `${transfer}${binding.slice(2)}`;
}
