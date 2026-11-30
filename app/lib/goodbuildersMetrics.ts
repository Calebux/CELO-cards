import { redis } from "./redis";

// Written by `npm run ops:refresh`, using current Blockscout records and the
// saved Dune query definitions, including historical WhitelistedAdded events.
// The scan is too long for a request, so Ops reads its last complete snapshot.
export const GOODBUILDERS_METRICS_KEY = "ops:goodbuilders:metrics";

export type GoodBuildersMetrics = {
  source?: "blockscout";
  definitionVersion?: "goodbuilders-s4-events-v1";
  snapshotBlock?: number;
  calculatedAt?: string;
  measuredAt: string;
  seasonStart: string;
  contracts: number;
  wallets: number;
  verifiedWallets: number;
  onboarded: number;
  transactions: number;
  gdTransfers: number;
  gdVolume: number;
  /** Stablecoin payments to/from our addresses: count as interactions, not G$ volume. */
  stablecoinTransfers?: number;
  activeLast7d: number;
  activeLast30d: number;
  /** Our own agent wallets, left out of `season` (they are counted above). */
  agentWallets?: number;
  /** Same definitions from the season start on, agent wallets removed. */
  season?: GoodBuildersSeason;
};

export type GoodBuildersSeason = {
  from: string;
  realWallets: number;
  realVerified: number;
  activeWallets: number;
  activeVerified: number;
  newWallets: number;
  newVerified: number;
  newlyVerified: number;
  onboarded: number;
  transactions: number;
  gdTransfers: number;
  gdVolume: number;
  /** Stablecoin payments to/from our addresses: count as interactions, not G$ volume. */
  stablecoinTransfers?: number;
};

export async function getGoodBuildersMetrics(): Promise<GoodBuildersMetrics | null> {
  return redis.get<GoodBuildersMetrics>(GOODBUILDERS_METRICS_KEY).catch(() => null);
}
