-- Snapshot each submitted message so delayed delivery cannot pick up a later
-- reply. NULL identifies legacy payloads, preserving their retry idempotency.
ALTER TABLE support_email_outbox ADD COLUMN message_content TEXT;
