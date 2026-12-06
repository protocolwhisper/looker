-- Filter once, then retain both the counterparty ranking and source evidence.
WITH matching AS (
    SELECT transaction_id, consensus_second, recipient, amount_atomic
    FROM transfers
    WHERE sender = :account AND token = :token
      AND consensus_second >= :start_second AND consensus_second < :end_second
),
transactions AS (
    SELECT recipient, transaction_id, consensus_second,
           SUM(amount_atomic) AS amount_atomic
    FROM matching
    GROUP BY recipient, transaction_id, consensus_second
),
ranked_transactions AS (
    SELECT *,
           ROW_NUMBER() OVER (
               PARTITION BY recipient
               ORDER BY amount_atomic DESC, consensus_second DESC, transaction_id
           ) AS evidence_rank
    FROM transactions
),
recipient_totals AS (
    SELECT recipient, CAST(SUM(amount_atomic) AS TEXT) AS amount_atomic,
           COUNT(*) AS transaction_count,
           MIN(consensus_second) AS first_second,
           MAX(consensus_second) AS last_second
    FROM transactions
    GROUP BY recipient
),
ranked_recipients AS (
    SELECT *,
           ROW_NUMBER() OVER (
               ORDER BY CAST(amount_atomic AS INTEGER) DESC, recipient
           ) AS recipient_rank
    FROM recipient_totals
)
SELECT CAST(COALESCE((SELECT SUM(amount_atomic) FROM matching), 0) AS TEXT) AS total_atomic,
       (SELECT COUNT(*) FROM recipient_totals) AS recipient_count,
       (
           SELECT json_group_array(json(row_json))
           FROM (
               SELECT json_object(
                   'rank', recipient_rank,
                   'recipient', recipient,
                   'amount_atomic', amount_atomic,
                   'transaction_count', transaction_count,
                   'first_second', first_second,
                   'last_second', last_second,
                   'top_transactions', json((
                       SELECT json_group_array(json(evidence))
                       FROM (
                           SELECT json_object(
                               'transaction_id', transaction_id,
                               'consensus_second', consensus_second,
                               'amount_atomic', CAST(amount_atomic AS TEXT)
                           ) AS evidence
                           FROM ranked_transactions
                           WHERE recipient = ranked_recipients.recipient AND evidence_rank <= 3
                           ORDER BY evidence_rank
                       )
                   ))
               ) AS row_json
               FROM ranked_recipients
               WHERE recipient_rank <= 25
               ORDER BY recipient_rank
           )
       ) AS recipients;
