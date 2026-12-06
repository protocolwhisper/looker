CREATE TABLE custom_prompts (
    prompt TEXT NOT NULL CHECK (length(prompt) BETWEEN 1 AND 400),
    created_at INTEGER NOT NULL DEFAULT (unixepoch())
) STRICT;

CREATE INDEX custom_prompts_created_at ON custom_prompts (created_at);
