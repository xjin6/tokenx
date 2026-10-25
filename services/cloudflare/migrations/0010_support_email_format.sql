-- Keep existing queued payloads stable across idempotent retries.
ALTER TABLE support_email_outbox ADD COLUMN template_version INTEGER NOT NULL DEFAULT 1;
