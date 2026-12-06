CREATE TABLE IF NOT EXISTS transfers (
    transaction_id TEXT NOT NULL,
    transfer_index INTEGER NOT NULL,
    consensus_second INTEGER NOT NULL,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    token TEXT NOT NULL,
    amount_atomic INTEGER NOT NULL CHECK (amount_atomic > 0),
    PRIMARY KEY (transaction_id, transfer_index)
) STRICT;

CREATE INDEX IF NOT EXISTS transfers_sender_token_time
ON transfers (sender, token, consensus_second);
