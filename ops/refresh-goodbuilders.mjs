// Refresh Ops from Blockscout while Dune is unavailable.
// node --env-file=.env.local ops/refresh-goodbuilders.mjs [--save] [--resume]
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { calculateGoodBuilders, calculateWindow, whitelistEventsFromPage, isCreatedContract, PROJECT, START, IDENTITY, GD, STABLECOINS, WHITELIST_ADDED } from "../app/lib/goodbuildersCalculation.mjs";

const BASE = "https://celo.blockscout.com";
const PATH = new URL("../artifacts/goodbuilders-chain.json", import.meta.url);
const WL_PATH = new URL("../artifacts/goodbuilders-whitelist.json", import.meta.url);
const REPORT_PATH = new URL("../artifacts/goodbuilders-report.json", import.meta.url);
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function api(url, timeoutMs = 30_000, attempts = 6) {
  for (let attempt = 0; attempt < attempts; attempt++) {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) }).catch(() => null);
    if (response?.status === 429) throw new Error("Blockscout rate limit reached; resume after the provider's limit resets.");
    if (response?.ok) {
      const body = await response.json().catch(() => null);
      if (body && !/too many requests|rate limit/i.test(body.message ?? "")) return body;
    }
    await pause(1000 * (attempt + 1));
  }
  throw new Error(`Blockscout request failed: ${url}`);
}
const address = value => value?.hash?.toLowerCase() ?? null;
async function pages(path, params, cutoff) {
  const rows = [];
  let cursor = params;
  const seen = new Set();
  for (let page = 0; page < 10_000; page++) {
    const query = new URLSearchParams(cursor).toString();
    if (seen.has(query)) throw new Error(`Repeated pagination cursor: ${path}`);
    seen.add(query);
    const body = await api(`${BASE}${path}?${query}`);
    if (!Array.isArray(body.items)) throw new Error(`Missing items: ${path}`);
    let past = false;
    for (const row of body.items) {
      if (row.block_number == null && row.timestamp == null) continue; // pending tx
      const ms = Date.parse(row.timestamp);
      if (!Number.isFinite(ms) || !Number.isSafeInteger(row.block_number)) throw new Error(`Invalid mined record: ${path}`);
      if (ms < START) { past = true; continue; }
      if (row.block_number <= cutoff.block) rows.push(row);
    }
    if (past || !body.next_page_params) return rows;
    if (!body.items.length) throw new Error(`Empty page with more results: ${path}`);
    cursor = { ...params, ...body.next_page_params };
    await pause(150);
  }
  throw new Error(`Pagination limit exceeded: ${path}`);
}

async function collect() {
  const blocks = await api(`${BASE}/api/v2/blocks?type=block`);
  const head = blocks.items?.[0];
  if (!Number.isSafeInteger(head?.height) || !Number.isFinite(Date.parse(head.timestamp))) throw new Error("Cannot establish snapshot block");
  const cutoff = { block: head.height, measuredAt: head.timestamp };
  const txs = new Map(), transfers = new Map(), stableTransfers = new Map(), contracts = new Set();
  const stablecoins = new Set(STABLECOINS);
  const note = value => {
    if (value && typeof value.is_contract !== "boolean") throw new Error("Missing counterparty contract classification");
    if (value?.is_contract) contracts.add(address(value));
  };
  for (const project of PROJECT) {
    for (const row of await pages(`/api/v2/addresses/${project}/transactions`, {}, cutoff)) {
      note(row.from); note(row.to);
      if (!row.hash || !["ok", "error"].includes(row.status)) throw new Error("Invalid transaction identity or status");
      txs.set(row.hash, { id: row.hash, ms: Date.parse(row.timestamp), from: address(row.from), to: address(row.to), ok: row.status === "ok" });
    }
    // One pass over every ERC-20 transfer: G$ feeds transfers and volume,
    // stablecoins (MiniPay payments) count only as interactions.
    for (const row of await pages(`/api/v2/addresses/${project}/token-transfers`, { type: "ERC-20" }, cutoff)) {
      const token = (row.token?.address_hash ?? row.token?.address ?? "").toLowerCase();
      if (stablecoins.has(token)) {
        note(row.from); note(row.to);
        const hash = row.transaction_hash ?? row.tx_hash;
        if (!hash || row.log_index == null) throw new Error("Incomplete stablecoin transfer");
        const id = `${hash}:${row.log_index}`;
        stableTransfers.set(id, { id, ms: Date.parse(row.timestamp), from: address(row.from), to: address(row.to), token });
        continue;
      }
      if (token !== GD) continue;
      note(row.from); note(row.to);
      const hash = row.transaction_hash ?? row.tx_hash;
      if (!hash || row.log_index == null || !/^\d+$/.test(row.total?.value ?? "") || Number(row.total?.decimals) !== 18) {
        throw new Error("Incomplete G$ transfer; refusing to publish partial volume");
      }
      const id = `${hash}:${row.log_index}`;
      transfers.set(id, { id, ms: Date.parse(row.timestamp), from: address(row.from), to: address(row.to), rawValue: row.total.value });
    }
    console.error(`${project.slice(0, 10)}: ${txs.size} transactions, ${transfers.size} G$ transfers, ${stableTransfers.size} stablecoin transfers`);
  }
  return { ...cutoff, transactions: [...txs.values()], transfers: [...transfers.values()], stableTransfers: [...stableTransfers.values()], contracts: [...contracts] };
}

// Fallback for wallets whose v2 lookup hangs: the legacy endpoint filters
// WhitelistedAdded (topic0) AND the wallet (topic1) server-side, so the result
// is small and the 1,000-row cap never applies to a single wallet.
async function whitelistLegacy(wallet, block) {
  const topic = `0x${wallet.slice(2).padStart(64, "0")}`;
  const body = await api(`${BASE}/api?module=logs&action=getLogs&address=${IDENTITY}&fromBlock=0&toBlock=${block}` +
    `&topic0=${WHITELIST_ADDED}&topic1=${topic}&topic0_1_opr=and`, 120_000, 3);
  if (body.status !== "1" && !/no logs found/i.test(body.message ?? "")) throw new Error(`Legacy whitelist lookup failed: ${wallet}`);
  const rows = Array.isArray(body.result) ? body.result : [];
  if (rows.length >= 1000) throw new Error(`Legacy whitelist result capped: ${wallet}`);
  return rows.filter(log => log.topics?.[0] === WHITELIST_ADDED && log.topics?.[1] === topic && Number(log.blockNumber) <= block)
    .map(log => ({ wallet, ms: Number(log.timeStamp) * 1000, id: `${Number(log.blockNumber)}:${Number(log.logIndex)}` }));
}

async function whitelistFor(wallet, block) {
  try { return await whitelistV2(wallet, block); }
  catch (error) {
    console.error(`v2 history failed for ${wallet}, using legacy logs: ${error.message}`);
    return whitelistLegacy(wallet, block);
  }
}

async function whitelistV2(wallet, block) {
  const topic = `0x${wallet.slice(2).padStart(64, "0")}`;
  let cursor = { topic };
  const events = [], seen = new Set();
  for (let page = 0; page < 100; page++) {
    const query = new URLSearchParams(cursor).toString();
    if (seen.has(query)) throw new Error(`Repeated whitelist cursor: ${wallet}`);
    seen.add(query);
    // V2 supports indexed-topic lookups and cursor pagination, unlike the
    // legacy endpoint's tiny anonymous quota and 1,000-record result cap.
    const body = await api(`${BASE}/api/v2/addresses/${IDENTITY}/logs?${query}`, 60_000, 3);
    if (!Array.isArray(body.items)) throw new Error(`Missing whitelist history: ${wallet}`);
    events.push(...whitelistEventsFromPage(body.items, wallet, block));
    if (!body.next_page_params) return events;
    if (!body.items.length) throw new Error(`Empty whitelist page: ${wallet}`);
    cursor = { topic, ...body.next_page_params };
  }
  throw new Error(`Whitelist pagination limit exceeded: ${wallet}`);
}

await mkdir(new URL("../artifacts/", import.meta.url), { recursive: true });
const chain = process.argv.includes("--resume") ? JSON.parse(await readFile(PATH, "utf8")) : await collect();
// Explorer's is_contract also includes EIP-7702 EOAs. Resolve those before
// applying the creation_traces exclusion used by the saved Dune query.
chain.observedContracts ??= [...chain.contracts];
chain.contractDetails ??= {};
for (let i = 0; i < chain.observedContracts.length; i += 3) {
  const batch = chain.observedContracts.slice(i, i + 3).filter(a => !chain.contractDetails[a]);
  const details = await Promise.all(batch.map(async a => {
    const info = await api(`${BASE}/api/v2/addresses/${a}`);
    if (address(info) !== a || typeof info.is_contract !== "boolean") throw new Error(`Invalid contract classification: ${a}`);
    return [a, { is_contract: info.is_contract, proxy_type: info.proxy_type,
      creation_transaction_hash: info.creation_transaction_hash, creator_address_hash: info.creator_address_hash }];
  }));
  for (const [a, info] of details) chain.contractDetails[a] = info;
  if (batch.length) await pause(1000);
}
chain.contracts = chain.observedContracts.filter(a => isCreatedContract(chain.contractDetails[a]));
await writeFile(PATH, JSON.stringify(chain));
if (process.argv.includes("--classify-only")) {
  console.log(JSON.stringify({ contracts: chain.contracts.length, delegatedWallets: chain.observedContracts.filter(a => !chain.contracts.includes(a)) }));
  process.exit(0);
}
const projects = new Set(PROJECT);
const candidates = [...new Set([...chain.transactions, ...chain.transfers, ...(chain.stableTransfers ?? [])].map(row =>
  projects.has(row.to) ? row.from : projects.has(row.from) ? row.to : null).filter(w => w && w !== "0x0000000000000000000000000000000000000000"))];
let cache = { block: chain.block, wallets: {} };
if (process.argv.includes("--resume")) {
  const saved = await readFile(WL_PATH, "utf8").then(JSON.parse).catch(() => null);
  if (saved?.block === chain.block) cache = saved;
}
// Keep requests below the explorer's public rate limit and save progress.
const failed = [];
for (let i = 0; i < candidates.length; i += 6) {
  const batch = candidates.slice(i, i + 6).filter(wallet => !Object.hasOwn(cache.wallets, wallet));
  const results = await Promise.allSettled(batch.map(async wallet => [wallet, await whitelistFor(wallet, chain.block)]));
  for (const [index, result] of results.entries()) {
    if (result.status === "fulfilled") {
      const [wallet, events] = result.value;
      cache.wallets[wallet] = events;
    } else {
      failed.push(batch[index]);
      console.error(`History failed for ${batch[index]}: ${result.reason.message}`);
    }
  }
  await writeFile(WL_PATH, JSON.stringify(cache));
  console.error(`Whitelist event histories: ${Object.keys(cache.wallets).length}/${candidates.length}`);
  if (batch.length) await pause(2000);
}
if (failed.length) throw new Error(`${failed.length} whitelist histories incomplete; no metrics saved. Retry with --resume.`);
const report = calculateGoodBuilders({ ...chain, whitelist: Object.values(cache.wallets).flat() });
// Season block: our own agent wallets come from their keys in .env.local
// (AGENT_ADDRESSES lives only in Vercel), so this runs here, not in a request.
const { privateKeyToAccount } = await import("viem/accounts");
const agents = new Set();
for (const [key, value] of Object.entries(process.env)) {
  if (!/^BOT_WALLET_\d+_KEY$/.test(key) || !value) continue;
  try { agents.add(privateKeyToAccount(value.startsWith("0x") ? value : `0x${value}`).address.toLowerCase()); } catch {}
}
const seasonFrom = Date.parse(process.env.OPS_SEASON_START ?? "2026-11-16T00:00:00+01:00");
const input = { ...chain, whitelist: Object.values(cache.wallets).flat() };
report.metrics.agentWallets = agents.size;
report.metrics.season = calculateWindow(input, seasonFrom, agents);
await writeFile(REPORT_PATH, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (process.argv.includes("--save")) {
  const { Redis } = await import("@upstash/redis");
  const redis = new Redis({ url: process.env.UPSTASH_REDIS_REST_URL, token: process.env.UPSTASH_REDIS_REST_TOKEN });
  await redis.set("ops:goodbuilders:metrics", report.metrics);
  console.error("Saved current chain snapshot to Ops.");
}
