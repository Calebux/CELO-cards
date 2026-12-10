import assert from "node:assert/strict";
import test from "node:test";

// Only the refusals are tested: they return before anything is written, and the
// unit suite runs against the real .env.local Redis.
test("goodcash webhook: refuses everything until the secret is set", async () => {
  const saved = process.env.GOODCASH_WEBHOOK_SECRET;
  delete process.env.GOODCASH_WEBHOOK_SECRET;
  try {
    const { handleGoodCashWebhook } = await import("../app/lib/goodcash");
    const r = await handleGoodCashWebhook("{}", "t=1,v1=00");
    assert.equal(r.status, 503);
  } finally {
    if (saved !== undefined) process.env.GOODCASH_WEBHOOK_SECRET = saved;
  }
});

test("goodcash webhook: a bad or missing signature is rejected", async () => {
  const saved = process.env.GOODCASH_WEBHOOK_SECRET;
  process.env.GOODCASH_WEBHOOK_SECRET = "whsec_test_only";
  try {
    const { handleGoodCashWebhook } = await import("../app/lib/goodcash");
    const body = JSON.stringify({ id: "evt_1", type: "cashout.paid", data: { wallet: "0x" + "1".repeat(40), amountG: 1000 } });
    assert.equal((await handleGoodCashWebhook(body, null)).status, 400);
    assert.equal((await handleGoodCashWebhook(body, `t=${Math.floor(Date.now() / 1000)},v1=${"0".repeat(64)}`)).status, 400);
  } finally {
    if (saved === undefined) delete process.env.GOODCASH_WEBHOOK_SECRET; else process.env.GOODCASH_WEBHOOK_SECRET = saved;
  }
});
