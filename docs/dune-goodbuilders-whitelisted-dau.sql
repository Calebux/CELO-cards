-- GoodBuilders S4: Whitelisted Active Users — Action Order
--
-- Their template with our addresses filled in, plus one addition: a team
-- exclusion. The template has none, and without it our own treasury and
-- deployer count as active users every time they move G$.
--
-- WHY THE TREASURIES ARE IN project_contracts
--   The template matches on `to`/`from` and never requires the address be a
--   contract, so an EOA works. Prize payouts are plain G$ transfers from the
--   treasury, so listing it turns every prize recipient into a counted
--   whitelisted active user. That is the single biggest source of real users
--   this query can see for us — roughly 100 player wallets.
--
-- WHAT THIS QUERY CANNOT SEE FOR US
--   It reads celo.transactions, not events. Our 191 sponsored signups were
--   sent by the deployer via signUpFor(player), so the transaction's `from` is
--   the deployer and the player never appears. Those players are visible in
--   the SignedUp *event*, which an event-based metric would pick up, but not
--   here. Only a wallet that itself signed a transaction, or was a party to a
--   G$ transfer with one of our addresses, is counted.

WITH project_contracts AS (
    SELECT address
    FROM (VALUES
        -- Game contracts
        (0xb18978895de20bb4c7b79307c0ecbf28744f37c7),  -- KnockOrderSignups
        (0xc032b8efca84eacfe38a432ac30ca3684854981b),  -- GDollarSeasonPassRegistry v2
        (0x445fce73fa5b87ca9ff84e4fabd27f26aee92cfb),  -- Season pass (CELO)
        (0xe9d61b9a0cbb6ef53af1ad63a9e16ca33869f44d),  -- MatchRegistry
        (0x473df985d05a0b635706e58ac8e7452dcc3e9a01),  -- KnockOrderArenaV2 (current)
        (0x8475ca3d129b9d69716b3dcab73a5e0306eaa9c1),  -- KnockOrderArenaV2 (superseded)
        (0x80b10a44b0ea03473707660bc5767099710bbfe0),  -- KnockOrderArena v1
        -- Treasuries: prizes out, card and pass payments in
        (0xba37dd0890afc659a25331871319f66e7eba3522),  -- treasury
        (0xbea347eebdb3dcb0bd1fec287561504804f4ba4b)   -- treasury (MiniPay)
    ) AS t(address)
),

-- Ours, never players. The deployer owns the contracts and the treasuries pay
-- prizes; counting them as active users is the easiest thing here for a
-- reviewer to catch.
team AS (
    SELECT address
    FROM (VALUES
        (0x0067378592a4d0ccc3146dba13137e21589921ed),  -- deployer / contract owner
        (0xba37dd0890afc659a25331871319f66e7eba3522),  -- treasury
        (0xbea347eebdb3dcb0bd1fec287561504804f4ba4b)   -- treasury (MiniPay)
    ) AS t(address)
),

tx_users AS (
    SELECT
        block_date,
        block_time,
        CASE
            WHEN t."to" IN (SELECT address FROM project_contracts) THEN t."from"
            WHEN t."from" IN (SELECT address FROM project_contracts) THEN t."to"
        END AS user_address
    FROM celo.transactions t
    WHERE (
        t."to" IN (SELECT address FROM project_contracts)
        OR t."from" IN (SELECT address FROM project_contracts)
    )
    AND t.block_date >= DATE '2026-06-30'
),

gd_transfer_users AS (
    SELECT
        DATE(evt_block_time) AS block_date,
        evt_block_time AS block_time,
        CASE
            WHEN "to" IN (SELECT address FROM project_contracts) THEN "from"
            WHEN "from" IN (SELECT address FROM project_contracts) THEN "to"
        END AS user_address
    FROM erc20_celo.evt_Transfer
    WHERE contract_address = 0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a
    AND (
        "to" IN (SELECT address FROM project_contracts)
        OR "from" IN (SELECT address FROM project_contracts)
    )
    AND evt_block_time >= TIMESTAMP '2026-06-30'
),

all_users AS (
    SELECT block_date, block_time, user_address FROM tx_users
    UNION
    SELECT block_date, block_time, user_address FROM gd_transfer_users
),

filtered_users AS (
    SELECT
        a.block_date,
        a.user_address,
        MIN(a.block_time) AS earliest_time
    FROM all_users a
    WHERE a.user_address IS NOT NULL
    AND a.user_address NOT IN (SELECT address FROM project_contracts)
    AND a.user_address NOT IN (SELECT address FROM team)   -- added
    AND a.user_address NOT IN (
        SELECT address FROM celo.creation_traces
    )
    GROUP BY a.block_date, a.user_address
),

user_whitelist AS (
    SELECT
        varbinary_substring(topic1, 13, 20) AS user_address,
        MIN(block_time) AS whitelist_time
    FROM celo.logs
    WHERE contract_address = 0xc361a6e67822a0edc17d899227dd9fc50bd62f42
    AND topic0 = 0xee1504a83b6d4a361f4c1dc78ab59bfa30d6a3b6612c403e86bb01ef2984295f
    GROUP BY 1
)

SELECT
    NULL AS block_date,
    COUNT(DISTINCT f.user_address) AS dau_whitelisted
FROM filtered_users f
INNER JOIN user_whitelist w ON f.user_address = w.user_address

UNION ALL

SELECT
    f.block_date,
    COUNT(DISTINCT CASE
        WHEN w.whitelist_time <= f.earliest_time THEN f.user_address
    END) AS dau_whitelisted
FROM filtered_users f
INNER JOIN user_whitelist w ON f.user_address = w.user_address
GROUP BY f.block_date

ORDER BY block_date DESC NULLS FIRST
