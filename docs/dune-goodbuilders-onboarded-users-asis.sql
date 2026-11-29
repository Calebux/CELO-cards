-- GoodBuilders S4: Onboarded Users
-- Matches pipeline metric: users_table.csv -> project_onboarded_users
--
-- Definition: Wallets that passed GoodDollar identity verification
-- (WhitelistedAdded event) AND whose first on-chain interaction
-- within 24 hours was with this project's contracts.
--
-- Note: The pipeline attributes competitively (first project touched wins).
-- This query checks a single project in isolation, so may show +1/-1
-- differences where a user touched another project first.
--
-- Parameters: Replace addresses in project_contracts with your own.

WITH project_contracts AS (
    SELECT address
    FROM (VALUES
        (0xb18978895de20bb4c7b79307c0ecbf28744f37c7),
        (0xc032b8efca84eacfe38a432ac30ca3684854981b),
        (0x445fce73fa5b87ca9ff84e4fabd27f26aee92cfb),
        (0xe9d61b9a0cbb6ef53af1ad63a9e16ca33869f44d),
        (0x473df985d05a0b635706e58ac8e7452dcc3e9a01),
        (0x8475ca3d129b9d69716b3dcab73a5e0306eaa9c1),
        (0x80b10a44b0ea03473707660bc5767099710bbfe0),
        (0xba37dd0890afc659a25331871319f66e7eba3522),
        (0xbea347eebdb3dcb0bd1fec287561504804f4ba4b)
    ) AS t(address)
),

-- All user interactions: direct txs + G$ transfers
project_interactions AS (
    SELECT
        block_time,
        CASE
            WHEN "to" IN (SELECT address FROM project_contracts) THEN "from"
            WHEN "from" IN (SELECT address FROM project_contracts) THEN "to"
        END AS user_address
    FROM celo.transactions
    WHERE (
        "to" IN (SELECT address FROM project_contracts)
        OR "from" IN (SELECT address FROM project_contracts)
    )
    AND block_date >= DATE '2026-06-30' -- S4 season start
    AND success = true

    UNION ALL

    SELECT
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
    AND evt_block_time >= TIMESTAMP '2026-06-30' -- S4 season start
),

-- Whitelist events in the season window
whitelist AS (
    SELECT
        varbinary_substring(topic1, 13, 20) AS user_address,
        block_time AS whitelist_time,
        DATE(block_time) AS whitelist_date
    FROM celo.logs
    WHERE contract_address = 0xc361a6e67822a0edc17d899227dd9fc50bd62f42 -- GoodDollar Identity contract
    AND topic0 = 0xee1504a83b6d4a361f4c1dc78ab59bfa30d6a3b6612c403e86bb01ef2984295f -- WhitelistedAdded(address)
    AND block_date >= DATE '2026-06-30' -- S4 season start
),

-- Join: user was whitelisted and had ANY interaction within 24h after
onboarded AS (
    SELECT DISTINCT
        w.user_address,
        w.whitelist_date AS cohort_date
    FROM whitelist w
    INNER JOIN project_interactions i
        ON i.user_address = w.user_address
        AND i.block_time >= w.whitelist_time
        AND i.block_time <= w.whitelist_time + INTERVAL '24' HOUR
    WHERE i.user_address IS NOT NULL
),

-- Generate all dates in the season window
all_dates AS (
    SELECT CAST(d AS DATE) AS cohort_date
    FROM UNNEST(SEQUENCE(DATE '2026-06-30', CURRENT_DATE, INTERVAL '1' DAY)) AS t(d)
)

-- Season total (deduplicated across entire period)
SELECT
    NULL AS cohort_date,
    COUNT(DISTINCT user_address) AS onboarded_users
FROM onboarded

UNION ALL

SELECT
    ad.cohort_date,
    COALESCE(o.onboarded_users, 0) AS onboarded_users
FROM all_dates ad
LEFT JOIN (
    SELECT cohort_date, COUNT(DISTINCT user_address) AS onboarded_users
    FROM onboarded
    GROUP BY cohort_date
) o ON ad.cohort_date = o.cohort_date

ORDER BY cohort_date DESC NULLS FIRST
