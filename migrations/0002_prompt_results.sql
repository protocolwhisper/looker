ALTER TABLE custom_prompts
ADD COLUMN result TEXT CHECK (result IN ('transfer-summary', 'no-match'));
