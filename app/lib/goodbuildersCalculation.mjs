// Implements the four saved docs/dune-goodbuilders-*-asis.sql definitions
// against explorer records. Provider indexing can still differ from Dune.
export const START = Date.parse("2026-06-30T00:00:00Z");
export const GD = "0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a";
export const IDENTITY = "0xc361a6e67822a0edc17d899227dd9fc50bd62f42";
export const WHITELIST_ADDED = "0xee1504a83b6d4a361f4c1dc78ab59bfa30d6a3b6612c403e86bb01ef2984295f";
export const PROJECT = [
  "0xb18978895de20bb4c7b79307c0ecbf28744f37c7", "0xc032b8efca84eacfe38a432ac30ca3684854981b",
  "0x445fce73fa5b87ca9ff84e4fabd27f26aee92cfb", "0xe9d61b9a0cbb6ef53af1ad63a9e16ca33869f44d",
  "0x473df985d05a0b635706e58ac8e7452dcc3e9a01", "0x8475ca3d129b9d69716b3dcab73a5e0306eaa9c1",
  "0x80b10a44b0ea03473707660bc5767099710bbfe0", "0xba37dd0890afc659a25331871319f66e7eba3522",
  "0xbea347eebdb3dcb0bd1fec287561504804f4ba4b",
];
// Stablecoins players pay with (MiniPay sales, passes, black market). A
// transfer of one to or from our addresses is an interaction, so the payer
// counts as a wallet, but it never enters the G$ transfer or volume figures.
export const STABLECOINS = [
  "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e", // USDT
  "0xceba9300f2b948710d2653dd7b07f33a8b32118c", // USDC
  "0x765de816845861e75a25fca122bb6898b8b1282a", // cUSD / USDm
];
const P = new Set(PROJECT);
const DAY = 86_400_000;
const day = ms => new Date(ms).toISOString().slice(0, 10);
const ZERO = "0x0000000000000000000000000000000000000000";
// Mints and burns (from/to the zero address) are not a user interacting.
const userOf = row => { const w = P.has(row.to) ? row.from : P.has(row.from) ? row.to : null; return w === ZERO ? null : w; };
const distinct = rows => new Set(rows).size;

/** Dune excludes creation_traces, not EIP-7702 delegated EOAs.
 * @param {{is_contract: boolean, proxy_type?: string|null, creation_transaction_hash?: string|null, creator_address_hash?: string|null}} account
 */
export function isCreatedContract(account) {
  if (account.creation_transaction_hash || account.creator_address_hash) return true;
  return account.is_contract && account.proxy_type !== "eip7702";
}

/** Normalize explorer whitelist events, including old logs with no transaction hash.
 * @param {any[]} logs
 * @param {string} wallet
 * @param {number} cutoffBlock
 */
export function whitelistEventsFromPage(logs, wallet, cutoffBlock) {
  const topic = `0x${wallet.slice(2).padStart(64, "0")}`;
  return logs.flatMap(log => {
    if (log.address?.hash?.toLowerCase() !== IDENTITY || !log.topics?.includes(topic)) {
      throw new Error(`Whitelist filter mismatch: ${wallet}`);
    }
    // The explorer matches the supplied topic in any position, including
    // unrelated admin events. Dune selects only WhitelistedAdded's topic1.
    if (log.topics[0] !== WHITELIST_ADDED || log.topics[1] !== topic) return [];
    const height = log.block_number, ms = Date.parse(log.block_timestamp);
    if (!Number.isSafeInteger(height) || !Number.isSafeInteger(ms) || !Number.isSafeInteger(log.index)) {
      throw new Error(`Invalid whitelist event: ${wallet}`);
    }
    // Block number + log index uniquely identifies a log; older explorer
    // records can legitimately omit transaction_hash, which the SQL doesn't use.
    return height <= cutoffBlock ? [{ wallet, ms, id: `${height}:${log.index}` }] : [];
  });
}

/**
 * @param {{block: number, measuredAt: string,
 * transactions: {id: string, ms: number, from: string|null, to: string|null, ok: boolean}[],
 * transfers: {id: string, ms: number, from: string|null, to: string|null, rawValue: string}[],
 * contracts: string[], whitelist: {wallet: string, ms: number, id: string}[]}} input
 */
export function calculateGoodBuilders(input) {
  const cutoff = Date.parse(input.measuredAt);
  if (!Number.isFinite(cutoff) || cutoff < START || !Number.isSafeInteger(input.block)) throw new Error("Invalid snapshot cutoff");
  const inWindow = row => row.ms >= START && row.ms <= cutoff && (P.has(row.from) || P.has(row.to));
  const txs = [...new Map(input.transactions.filter(inWindow).map(row => [row.id, row])).values()];
  const transfers = [...new Map(input.transfers.filter(inWindow).map(row => [row.id, row])).values()];
  const stable = [...new Map((input.stableTransfers ?? []).filter(inWindow).map(row => [row.id, row])).values()];
  const contracts = new Set(input.contracts);
  const touches = [
    ...txs.map(row => ({ wallet: userOf(row), ms: row.ms, ok: row.ok })),
    ...transfers.map(row => ({ wallet: userOf(row), ms: row.ms, ok: true })),
    ...stable.map(row => ({ wallet: userOf(row), ms: row.ms, ok: true })),
  ];
  const users = touches.filter(row => row.wallet && !P.has(row.wallet) && !contracts.has(row.wallet));
  const whitelist = [...new Map(input.whitelist.filter(row => row.ms <= cutoff).map(row => [row.id, row])).values()];
  const firstWhitelist = new Map();
  for (const event of whitelist) {
    firstWhitelist.set(event.wallet, Math.min(firstWhitelist.get(event.wallet) ?? Infinity, event.ms));
  }
  const dailyUsers = new Map();
  const successfulTouches = new Map();
  for (const row of users) {
    const d = day(row.ms);
    if (!dailyUsers.has(d)) dailyUsers.set(d, new Map());
    const entries = dailyUsers.get(d);
    entries.set(row.wallet, Math.min(entries.get(row.wallet) ?? Infinity, row.ms));
  }
  // Unlike the DAU queries, the onboarding SQL does not exclude smart contracts
  // or project addresses. Keep the join population faithful to that query.
  for (const row of touches) {
    if (!row.ok || !row.wallet) continue;
    if (!successfulTouches.has(row.wallet)) successfulTouches.set(row.wallet, []);
    successfulTouches.get(row.wallet).push(row.ms);
  }
  const onboarded = new Set(), onboardedByDay = new Map();
  for (const event of whitelist) {
    if (event.ms < START) continue;
    if (!(successfulTouches.get(event.wallet) ?? []).some(ms => ms >= event.ms && ms <= event.ms + DAY)) continue;
    onboarded.add(event.wallet);
    const d = day(event.ms);
    if (!onboardedByDay.has(d)) onboardedByDay.set(d, new Set());
    onboardedByDay.get(d).add(event.wallet);
  }
  const wallets = new Set(users.map(row => row.wallet));
  let volume = 0, inflow = 0, outflow = 0;
  const dailyVolume = new Map(), dailyTransactions = new Map();
  for (const row of txs) dailyTransactions.set(day(row.ms), (dailyTransactions.get(day(row.ms)) ?? 0) + 1);
  for (const row of transfers) {
    if (!/^\d+$/.test(row.rawValue)) throw new Error("Invalid G$ transfer amount");
    const amount = Number(row.rawValue) / 1e18; // Same CAST(value AS DOUBLE) / 1e18 as Dune.
    if (!Number.isFinite(amount)) throw new Error("Non-finite G$ transfer amount");
    volume += amount;
    if (P.has(row.to) && !P.has(row.from)) inflow += amount;
    if (P.has(row.from) && !P.has(row.to)) outflow += amount;
    const d = day(row.ms), totals = dailyVolume.get(d) ?? { transfers: 0, volume: 0 };
    totals.transfers++; totals.volume += amount; dailyVolume.set(d, totals);
  }
  const active = days => distinct(users.filter(row => day(row.ms) >= day(cutoff - (days - 1) * DAY)).map(row => row.wallet));
  const daily = [];
  for (let ms = START; ms <= cutoff; ms += DAY) {
    const d = day(ms), entries = dailyUsers.get(d) ?? new Map();
    daily.push({
      day: d, dau: entries.size,
      dauWhitelisted: [...entries].filter(([wallet, earliest]) => (firstWhitelist.get(wallet) ?? Infinity) <= earliest).length,
      onboarded: onboardedByDay.get(d)?.size ?? 0,
      transactions: dailyTransactions.get(d) ?? 0,
      gdTransfers: dailyVolume.get(d)?.transfers ?? 0,
      gdVolume: dailyVolume.get(d)?.volume ?? 0,
    });
  }
  return {
    metrics: {
      source: "blockscout", definitionVersion: "goodbuilders-s4-events-v1",
      measuredAt: input.measuredAt, calculatedAt: new Date().toISOString(), snapshotBlock: input.block,
      seasonStart: day(START), contracts: PROJECT.length,
      wallets: wallets.size,
      verifiedWallets: [...wallets].filter(wallet => firstWhitelist.has(wallet)).length,
      onboarded: onboarded.size,
      transactions: txs.length, gdTransfers: transfers.length, gdVolume: volume,
      stablecoinTransfers: stable.length,
      activeLast7d: active(7), activeLast30d: active(30),
    },
    gdInflow: inflow, gdOutflow: outflow, gdNetFlow: inflow - outflow,
    whitelistEvents: whitelist.length,
    daily: daily.reverse(),
  };
}

/**
 * The same population as calculateGoodBuilders, from `fromMs` on, with the
 * given wallets (our own agents) left out. Used for the season block on Ops.
 * @param {Parameters<typeof calculateGoodBuilders>[0]} input
 * @param {number} fromMs
 * @param {Set<string>} excluded lower-case wallet addresses
 */
export function calculateWindow(input, fromMs, excluded) {
  const cutoff = Date.parse(input.measuredAt);
  const contracts = new Set(input.contracts);
  const dedupe = rows => [...new Map(rows.map(row => [row.id, row])).values()];
  const ours = row => P.has(row.from) || P.has(row.to);
  const txs = dedupe(input.transactions).filter(row => ours(row) && row.ms >= START && row.ms <= cutoff);
  const transfers = dedupe(input.transfers).filter(row => ours(row) && row.ms >= START && row.ms <= cutoff);
  const stable = dedupe(input.stableTransfers ?? []).filter(row => ours(row) && row.ms >= START && row.ms <= cutoff);
  const touches = [
    ...txs.map(row => ({ wallet: userOf(row), ms: row.ms, ok: row.ok, kind: "tx", value: 0 })),
    ...transfers.map(row => ({ wallet: userOf(row), ms: row.ms, ok: true, kind: "gd", value: Number(row.rawValue) / 1e18 })),
    ...stable.map(row => ({ wallet: userOf(row), ms: row.ms, ok: true, kind: "stable", value: 0 })),
  ].filter(row => row.wallet && !P.has(row.wallet) && !contracts.has(row.wallet) && !excluded.has(row.wallet));
  const firstTouch = new Map();
  for (const row of touches) firstTouch.set(row.wallet, Math.min(firstTouch.get(row.wallet) ?? Infinity, row.ms));
  const whitelist = dedupe(input.whitelist).filter(row => row.ms <= cutoff);
  const everWhitelisted = new Set(whitelist.map(row => row.wallet));
  const whitelistedInWindow = new Set(whitelist.filter(row => row.ms >= fromMs).map(row => row.wallet));
  const all = new Set(touches.map(row => row.wallet));
  const inWindow = touches.filter(row => row.ms >= fromMs);
  const active = new Set(inWindow.map(row => row.wallet));
  const fresh = [...active].filter(wallet => firstTouch.get(wallet) >= fromMs);
  const okTimes = new Map();
  for (const row of touches) if (row.ok) (okTimes.get(row.wallet) ?? okTimes.set(row.wallet, []).get(row.wallet)).push(row.ms);
  const onboarded = new Set(whitelist
    .filter(event => event.ms >= fromMs && !excluded.has(event.wallet)
      && (okTimes.get(event.wallet) ?? []).some(ms => ms >= event.ms && ms <= event.ms + DAY))
    .map(event => event.wallet));
  return {
    from: new Date(fromMs).toISOString(),
    realWallets: all.size,
    realVerified: [...all].filter(wallet => everWhitelisted.has(wallet)).length,
    activeWallets: active.size,
    activeVerified: [...active].filter(wallet => everWhitelisted.has(wallet)).length,
    newWallets: fresh.length,
    newVerified: fresh.filter(wallet => everWhitelisted.has(wallet)).length,
    newlyVerified: fresh.filter(wallet => whitelistedInWindow.has(wallet)).length,
    onboarded: onboarded.size,
    transactions: inWindow.filter(row => row.kind === "tx").length,
    gdTransfers: inWindow.filter(row => row.kind === "gd").length,
    stablecoinTransfers: inWindow.filter(row => row.kind === "stable").length,
    gdVolume: inWindow.reduce((sum, row) => sum + row.value, 0),
  };
}
