CREATE TABLE provider_challenges (
    id TEXT PRIMARY KEY NOT NULL,
    flow TEXT NOT NULL CHECK (flow IN ('register', 'sign-in')),
    challenge TEXT NOT NULL,
    user_handle TEXT,
    expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX provider_challenges_expiry ON provider_challenges (expires_at);

CREATE TABLE provider_passkeys (
    id TEXT PRIMARY KEY NOT NULL,
    user_handle TEXT NOT NULL UNIQUE,
    public_key TEXT NOT NULL,
    counter INTEGER NOT NULL
) STRICT;

CREATE TABLE provider_sessions (
    token_hash TEXT PRIMARY KEY NOT NULL,
    credential_id TEXT NOT NULL REFERENCES provider_passkeys (id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
) STRICT;

CREATE INDEX provider_sessions_expiry ON provider_sessions (expires_at);
