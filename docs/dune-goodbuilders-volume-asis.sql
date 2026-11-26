-- GoodBuilders S4: Daily Transaction Metrics
-- Matches pipeline metric: transactions_table.csv
--
-- Columns: direct_tx_count, gd_token_transfers, gd_volume, gd_net_flow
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

-- Direct transactions (any type)
daily_txs AS (
    SELECT
        block_date,
        COUNT(*) AS direct_tx_count
    FROM celo.transactions
    WHERE (
        "to" IN (SELECT address FROM project_contracts)
        OR "from" IN (SELECT address FROM project_contracts)
    )
    AND block_date >= DATE '2026-06-30' -- S4 season start
    GROUP BY block_date
),

-- G$ transfers involving project contracts
gd_transfers AS (
    SELECT
        DATE(evt_block_time) AS block_date,
        CAST(value AS DOUBLE) / 1e18 AS gd_amount,
        CASE
            WHEN "to" IN (SELECT address FROM project_contracts)
                AND "from" NOT IN (SELECT address FROM project_contracts)
            THEN CAST(value AS DOUBLE) / 1e18
            ELSE 0
        END AS inflow,
        CASE
            WHEN "from" IN (SELECT address FROM project_contracts)
                AND "to" NOT IN (SELECT address FROM project_contracts)
            THEN CAST(value AS DOUBLE) / 1e18
            ELSE 0
        END AS outflow
    FROM erc20_celo.evt_Transfer
    WHERE contract_address = 0x62b8b11039fcfe5ab0c56e502b1c372a3d2a9c7a -- G$ token on Celo
    AND (
        "to" IN (SELECT address FROM project_contracts)
        OR "from" IN (SELECT address FROM project_contracts)
    )
    AND evt_block_time >= TIMESTAMP '2026-06-30' -- S4 season start
),

daily_gd AS (
    SELECT
        block_date,
        COUNT(*) AS gd_token_transfers,
        SUM(gd_amount) AS gd_volume,
        SUM(inflow) - SUM(outflow) AS gd_net_flow
    FROM gd_transfers
    GROUP BY block_date
)

-- Season totals
SELECT
    NULL AS block_date,
    SUM(COALESCE(t.direct_tx_count, 0)) AS direct_tx_count,
    SUM(COALESCE(g.gd_token_transfers, 0)) AS gd_token_transfers,
    SUM(COALESCE(g.gd_volume, 0)) AS gd_volume,
    SUM(COALESCE(g.gd_net_flow, 0)) AS gd_net_flow
FROM daily_txs t
FULL OUTER JOIN daily_gd g ON t.block_date = g.block_date

UNION ALL

SELECT
    COALESCE(t.block_date, g.block_date) AS block_date,
    COALESCE(t.direct_tx_count, 0) AS direct_tx_count,
    COALESCE(g.gd_token_transfers, 0) AS gd_token_transfers,
    COALESCE(g.gd_volume, 0) AS gd_volume,
    COALESCE(g.gd_net_flow, 0) AS gd_net_flow
FROM daily_txs t
FULL OUTER JOIN daily_gd g ON t.block_date = g.block_date

ORDER BY 1 DESC NULLS FIRST
