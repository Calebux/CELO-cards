-- GoodBuilders S4: Daily Active Users (DAU)
-- Matches pipeline metric: users_table.csv -> dau column
--
-- Definition: Distinct EOA wallets that sent or received any transaction
-- involving the project's registered contract addresses on a given day.
-- Excludes smart contracts and other project addresses.
--
-- Parameters: Replace the addresses in project_contracts with your own.
-- Replace date range as needed.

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

-- Direct transactions (any token, any call)
tx_users AS (
    SELECT
        block_date,
        CASE
            WHEN t."to" IN (SELECT address FROM project_contracts) THEN t."from"
            WHEN t."from" IN (SELECT address FROM project_contracts) THEN t."to"
        END AS user_address
    FROM celo.transactions t
    WHERE (
        t."to" IN (SELECT address FROM project_contracts)
        OR t."from" IN (SELECT address FROM project_contracts)
    )
    AND t.block_date >= DATE '2026-06-30' -- S4 season start
    AND t.block_date <= CURRENT_DATE
),

-- G$ (GoodDollar) token transfers involving project contracts
gd_transfer_users AS (
    SELECT
        DATE(evt_block_time) AS block_date,
        CASE
            WHEN "to" IN (SELECT address FROM project_contracts) THEN "from"
            WHEN "from" IN (SELECT address FROM project_contracts) THEN "to"
        END AS user_address
    FROM erc20_celo.evt_Transfer
    WHERE contract_address = 0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a -- G$ token on Celo
    AND (
        "to" IN (SELECT address FROM project_contracts)
        OR "from" IN (SELECT address FROM project_contracts)
    )
    AND evt_block_time >= TIMESTAMP '2026-06-30' -- S4 season start
),

-- Combine all user touches
all_users AS (
    SELECT block_date, user_address FROM tx_users
    UNION
    SELECT block_date, user_address FROM gd_transfer_users
),

-- Exclude project contracts and known smart contracts
filtered_users AS (
    SELECT a.block_date, a.user_address
    FROM all_users a
    WHERE a.user_address IS NOT NULL
    AND a.user_address NOT IN (SELECT address FROM project_contracts)
    AND a.user_address NOT IN (
        SELECT address FROM celo.creation_traces -- exclude smart contracts
    )
)

-- Season total: cumulative unique users (not sum of daily DAU)
SELECT
    NULL AS block_date,
    COUNT(DISTINCT user_address) AS dau
FROM filtered_users

UNION ALL

SELECT
    block_date,
    COUNT(DISTINCT user_address) AS dau
FROM filtered_users
GROUP BY block_date

ORDER BY block_date DESC NULLS FIRST
