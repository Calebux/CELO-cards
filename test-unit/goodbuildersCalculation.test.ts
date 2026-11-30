import assert from "node:assert/strict";
import test from "node:test";
import { calculateGoodBuilders, calculateWindow, whitelistEventsFromPage, isCreatedContract, PROJECT, START, IDENTITY, WHITELIST_ADDED } from "../app/lib/goodbuildersCalculation.mjs";

const DAY = 86400000;
const A = "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const B = "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const C = "0xcccccccccccccccccccccccccccccccccccccccc";
type Input = Parameters<typeof calculateGoodBuilders>[0];
const tx = (id: string, wallet: string, ms: number, ok = true) => ({ id, from: wallet, to: PROJECT[0], ms, ok });
const wl = (id: string, wallet: string, ms: number) => ({ id, wallet, ms });
const run = (over: Partial<Input> = {}) => calculateGoodBuilders({
  block: 1000, measuredAt: new Date(START + 40 * DAY).toISOString(),
  transactions: [], transfers: [], contracts: [], whitelist: [], ...over,
});

test("delegated EOAs remain users, while created and self-destructed contracts are excluded", () => {
  assert.equal(isCreatedContract({ is_contract: true, proxy_type: "eip7702" }), false);
  assert.equal(isCreatedContract({ is_contract: true, proxy_type: "eip1967" }), true);
  assert.equal(isCreatedContract({ is_contract: false, creation_transaction_hash: "0xcreation" }), true);
  assert.equal(isCreatedContract({ is_contract: false }), false);
});

test("historical logs without a transaction hash still prove whitelisting", () => {
  const topic = `0x${A.slice(2).padStart(64, "0")}`;
  const events = whitelistEventsFromPage([{
    address: { hash: IDENTITY }, block_number: 100, index: 2,
    block_timestamp: new Date(START).toISOString(), transaction_hash: "",
    topics: [WHITELIST_ADDED, topic],
  }], A, 100);
  assert.deepEqual(events, [{ wallet: A, ms: START, id: "100:2" }]);
});

test("topic matches in unrelated admin events are ignored and future logs excluded", () => {
  const topic = `0x${A.slice(2).padStart(64, "0")}`;
  const events = whitelistEventsFromPage([
    { address: { hash: IDENTITY }, topics: ["0xother", "0xprevious", topic] },
    { address: { hash: IDENTITY }, topics: [WHITELIST_ADDED, topic], block_number: 101, index: 0, block_timestamp: new Date(START).toISOString() },
  ], A, 100);
  assert.deepEqual(events, []);
});

test("onboarding uses every historical whitelist event, not the latest authentication", () => {
  const report = run({
    transactions: [tx("t1", A, START + DAY + 1000)],
    whitelist: [wl("w1", A, START + DAY), wl("w2", A, START + 30 * DAY)],
  });
  assert.equal(report.metrics.onboarded, 1);
  assert.equal(report.metrics.verifiedWallets, 1);
});

test("24-hour onboarding boundaries are inclusive and failed calls do not qualify", () => {
  const at = START + DAY;
  const report = run({
    transactions: [tx("t1", A, at), tx("t2", B, at + DAY), tx("t3", C, at + DAY + 1)],
    whitelist: [wl("w1", A, at), wl("w2", B, at), wl("w3", C, at)],
  });
  assert.equal(report.metrics.onboarded, 2);
  assert.equal(run({ transactions: [tx("t1", A, at, false)], whitelist: [wl("w1", A, at)] }).metrics.onboarded, 0);
});

test("season verified total includes historical verification but daily counts require verification by the earliest touch", () => {
  const at = START + DAY;
  const report = run({
    transactions: [tx("t1", A, at), tx("t2", A, at + 2000), tx("t3", B, at)],
    whitelist: [wl("w1", A, at + 1000), wl("w2", B, START - DAY)],
  });
  assert.equal(report.metrics.verifiedWallets, 2);
  assert.equal(report.daily.find(row => row.day === "2026-07-01")?.dauWhitelisted, 1);
});

test("wallet counts exclude contracts and project addresses but retain bots and failed calls", () => {
  const report = run({
    transactions: [tx("t1", A, START, false), tx("t2", B, START), tx("t3", PROJECT[1], START)],
    contracts: [B],
  });
  assert.equal(report.metrics.wallets, 1);
  assert.equal(report.metrics.transactions, 3);
});

test("contract creation transactions listed by the explorer do not count as direct project transactions", () => {
  const report = run({ transactions: [
    { id: "deployment", from: A, to: null, ms: START, ok: true },
    tx("interaction", A, START),
  ] });
  assert.equal(report.metrics.transactions, 1);
  assert.equal(report.metrics.wallets, 1);
});

test("onboarding uses the SQL's broader population including contract counterparties", () => {
  const report = run({ transactions: [tx("t1", A, START)], contracts: [A], whitelist: [wl("w1", A, START)] });
  assert.equal(report.metrics.wallets, 0);
  assert.equal(report.metrics.onboarded, 1);
});

test("duplicate project scans do not double count transactions or internal transfers", () => {
  const transaction = tx("t1", PROJECT[1], START);
  const internal = { id: "t1:0", from: PROJECT[0], to: PROJECT[1], ms: START, rawValue: "1500000000000000000" };
  const external = { id: "t1:1", from: PROJECT[0], to: A, ms: START, rawValue: "250000000000000000" };
  const report = run({ transactions: [transaction, transaction], transfers: [internal, internal, external] });
  assert.equal(report.metrics.transactions, 1);
  assert.equal(report.metrics.gdTransfers, 2);
  assert.equal(report.metrics.gdVolume, 1.75);
  assert.equal(report.gdOutflow, 0.25);
  assert.equal(report.gdInflow, 0);
});

test("outbound G$ recipients count as users and their transfers can qualify for onboarding", () => {
  const report = run({ transfers: [{ id: "g1", from: PROJECT[0], to: A, ms: START, rawValue: "1000000000000000000" }], whitelist: [wl("w1", A, START)] });
  assert.equal(report.metrics.wallets, 1);
  assert.equal(report.metrics.onboarded, 1);
});

test("season and fixed snapshot cutoffs exclude outside activity and future verification", () => {
  const report = run({
    measuredAt: new Date(START + DAY).toISOString(),
    transactions: [tx("t0", A, START - 1), tx("t1", B, START), tx("t2", C, START + DAY + 1)],
    whitelist: [wl("w1", B, START + DAY + 1)],
  });
  assert.equal(report.metrics.wallets, 1);
  assert.equal(report.metrics.transactions, 1);
  assert.equal(report.metrics.verifiedWallets, 0);
});

test("repeat onboardings count once in season total but on each qualifying cohort day", () => {
  const report = run({
    transactions: [tx("t1", A, START), tx("t2", A, START + DAY)],
    whitelist: [wl("w1", A, START), wl("w2", A, START + DAY)],
  });
  assert.equal(report.metrics.onboarded, 1);
  assert.equal(report.daily.reduce((sum, row) => sum + row.onboarded, 0), 2);
});

test("7/30-day activity counts unique wallets across UTC dates, not sums of DAU", () => {
  const report = run({
    transactions: [tx("t1", A, START + 39 * DAY), tx("t2", A, START + 40 * DAY), tx("t3", B, START + 11 * DAY), tx("t4", C, START + 10 * DAY)],
  });
  assert.equal(report.metrics.activeLast7d, 1);
  assert.equal(report.metrics.activeLast30d, 2);
  assert.equal(report.metrics.wallets, 3);
});

test("season window counts new, returning and onboarded wallets, without agents", () => {
  const from = START + 20 * DAY;
  const input: Input = {
    block: 1000, measuredAt: new Date(START + 40 * DAY).toISOString(), contracts: [], transfers: [],
    transactions: [
      tx("1", A, START + 5 * DAY), tx("2", A, from + DAY),   // returning, verified before
      tx("3", B, from + 2 * DAY + 1000),                     // new, verified in window, onboarded
      tx("4", C, from + 3 * DAY),                            // agent
    ],
    whitelist: [wl("w1", A, START + DAY), wl("w2", B, from + 2 * DAY), wl("w3", C, from)],
  };
  const season = calculateWindow(input, from, new Set([C]));
  assert.equal(season.realWallets, 2);
  assert.equal(season.realVerified, 2);
  assert.equal(season.activeWallets, 2);
  assert.equal(season.newWallets, 1);
  assert.equal(season.newVerified, 1);
  assert.equal(season.newlyVerified, 1);
  assert.equal(season.onboarded, 1);
  assert.equal(season.transactions, 2);
});

test("stablecoin payments make a wallet count as interacted, without touching G$ figures", async () => {
  const { STABLECOINS } = await import("../app/lib/goodbuildersCalculation.mjs");
  const pay = { id: "0xpay:0", from: A, to: PROJECT[7], ms: START + 5 * DAY, token: STABLECOINS[0] };
  const report = run({ stableTransfers: [pay] } as Partial<Input>);
  assert.equal(report.metrics.wallets, 1);
  assert.equal(report.metrics.gdTransfers, 0);
  assert.equal(report.metrics.gdVolume, 0);
  assert.equal(report.metrics.stablecoinTransfers, 1);
  const season = calculateWindow({ block: 1000, measuredAt: new Date(START + 40 * DAY).toISOString(), transactions: [], transfers: [], stableTransfers: [pay], contracts: [], whitelist: [] } as Input, START, new Set());
  assert.equal(season.activeWallets, 1);
  assert.equal(season.gdTransfers, 0);
  assert.equal(season.transactions, 0);
  assert.equal(season.stablecoinTransfers, 1);
});

test("mints and burns through the zero address never count as a wallet", () => {
  const zero = "0x0000000000000000000000000000000000000000";
  const report = run({ stableTransfers: [{ id: "0xmint:0", from: zero, to: PROJECT[7], ms: START + DAY, token: "0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e" }] } as Partial<Input>);
  assert.equal(report.metrics.wallets, 0);
});
