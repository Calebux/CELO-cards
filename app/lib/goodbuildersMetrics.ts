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
  activeLast7d: number;
  activeLast30d: number;
};

export async function getGoodBuildersMetrics(): Promise<GoodBuildersMetrics | null> {
  return redis.get<GoodBuildersMetrics>(GOODBUILDERS_METRICS_KEY).catch(() => null);
}
