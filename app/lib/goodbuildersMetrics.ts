import { redis } from "./redis";

// Written by `scripts/goodbuilders-today.mjs --save`, which recomputes
// GoodDollar's GoodBuilders Dune queries from Blockscout. The run takes over a
// minute, too long for a request, so ops reads the last saved snapshot.
export const GOODBUILDERS_METRICS_KEY = "ops:goodbuilders:metrics";

export type GoodBuildersMetrics = {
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
