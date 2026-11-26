-- GoodBuilders S4: Whitelisted Active Users — Action Order, ALL SOURCES
--
-- The template (docs/dune-goodbuilders-whitelisted-dau.sql) returns 401.
-- Measured directly against Celo, the real figure is 417, and the difference is
-- not an argument about definitions — it is two gaps in the template's scope:
--
--   1. ITS TRANSFER CTE ONLY LOOKS AT G$. MiniPay players pay for season passes
--      and premium cards in USDT or USDC, straight to the MiniPay treasury.
--      19 whitelisted wallets (17 USDT, 2 USDC) have no other on-chain contact
--      with us, so the template cannot see them at all.
--   2. IT LISTS 9 OF OUR ADDRESSES. The tournament treasury and the superseded
--      G$ season-pass registry are missing.
--
-- Everything else is the template unchanged, including the team exclusion from
-- our variant. Measured 2026-09-22: 417 distinct whitelisted wallets, 115 of
-- them whitelisted right now, 110 agent wallets among the counterparties and
-- none of those whitelisted. All 417 were active inside the season window.

WITH project_contracts AS (
    SELECT address
    FROM (VALUES
        -- Game contracts
        (0xb18978895de20bb4c7b79307c0ecbf28744f37c7),  -- KnockOrderSignups
        (0xc032b8efca84eacfe38a432ac30ca3684854981b),  -- GDollarSeasonPassRegistry v2
        (0xce2fd638a4c7f2a56944fdce92d3e1f8d28ffb7a),  -- GDollarSeasonPassRegistry v1  (added)
        (0x445fce73fa5b87ca9ff84e4fabd27f26aee92cfb),  -- Season pass (CELO)
        (0xe9d61b9a0cbb6ef53af1ad63a9e16ca33869f44d),  -- MatchRegistry
        (0x473df985d05a0b635706e58ac8e7452dcc3e9a01),  -- KnockOrderArenaV2 (current)
        (0x8475ca3d129b9d69716b3dcab73a5e0306eaa9c1),  -- KnockOrderArenaV2 (superseded)
        (0x80b10a44b0ea03473707660bc5767099710bbfe0),  -- KnockOrderArena v1
        -- Treasuries: prizes out, card and pass payments in
        (0xba37dd0890afc659a25331871319f66e7eba3522),  -- treasury
        (0xbea347eebdb3dcb0bd1fec287561504804f4ba4b),  -- treasury (MiniPay)
        (0xab664aecf07cacef6176c845b0a38ff2f1bc8f63)   -- tournament treasury        (added)
    ) AS t(address)
),

-- The tokens players actually pay in. G$ alone misses every MiniPay stablecoin
-- payment, which is where the 19 invisible wallets live.
payment_tokens AS (
    SELECT address
    FROM (VALUES
        (0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a),  -- G$
        (0x48065fbbe25f71c9282ddf5e1cd6d6a887483d5e),  -- USDT   (added)
        (0xceba9300f2b948710d2653dd7b07f33a8b32118c),  -- USDC   (added)
        (0x765de816845861e75a25fca122bb6898b8b1282a)   -- cUSD   (added)
    ) AS t(address)
),

team AS (
    SELECT address
    FROM (VALUES
        (0x0067378592a4d0ccc3146dba13137e21589921ed),  -- deployer / contract owner
        (0xba37dd0890afc659a25331871319f66e7eba3522),  -- treasury
        (0xbea347eebdb3dcb0bd1fec287561504804f4ba4b),  -- treasury (MiniPay)
        (0xab664aecf07cacef6176c845b0a38ff2f1bc8f63)   -- tournament treasury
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

token_transfer_users AS (
    SELECT
        DATE(evt_block_time) AS block_date,
        evt_block_time AS block_time,
        CASE
            WHEN "to" IN (SELECT address FROM project_contracts) THEN "from"
            WHEN "from" IN (SELECT address FROM project_contracts) THEN "to"
        END AS user_address
    FROM erc20_celo.evt_Transfer
    WHERE contract_address IN (SELECT address FROM payment_tokens)
    AND (
        "to" IN (SELECT address FROM project_contracts)
        OR "from" IN (SELECT address FROM project_contracts)
    )
    AND evt_block_time >= TIMESTAMP '2026-06-30'
),

all_users AS (
    SELECT block_date, block_time, user_address FROM tx_users
    UNION
    SELECT block_date, block_time, user_address FROM token_transfer_users
),

filtered_users AS (
    SELECT
        a.block_date,
        a.user_address,
        MIN(a.block_time) AS earliest_time
    FROM all_users a
    WHERE a.user_address IS NOT NULL
    AND a.user_address NOT IN (SELECT address FROM project_contracts)
    AND a.user_address NOT IN (SELECT address FROM team)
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
