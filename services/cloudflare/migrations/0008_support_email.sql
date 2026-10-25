-- Notification records commit with customer support changes; no triggers alter
-- the existing mutation CAS results. Sending remains optional and asynchronous.
CREATE TABLE support_email_outbox (
  id TEXT PRIMARY KEY,
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  event TEXT NOT NULL CHECK(event IN ('created','reply','reset','resubmit','withdraw','resolve','reopen')),
  ticket_type TEXT NOT NULL CHECK(ticket_type IN ('question','feedback','reset')),
  customer_note TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL,
  state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sent','needs_review')),
  next_attempt_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  lease_token TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  from_address TEXT,
  first_attempt_at INTEGER,
  uncertain_since INTEGER,
  sent_at INTEGER,
  provider_id TEXT,
  last_error TEXT
);
CREATE INDEX support_email_due ON support_email_outbox(next_attempt_at,id) WHERE state='pending';
CREATE INDEX support_email_uncertain ON support_email_outbox(uncertain_since) WHERE state='pending' AND uncertain_since IS NOT NULL;
CREATE INDEX support_email_sent ON support_email_outbox(sent_at) WHERE state='sent';

-- Reserve attempts atomically across all Worker isolates. These conservative
-- caps include failures and remain below Resend's free 100/day, 3,000/month.
CREATE TABLE support_email_budget (
  id INTEGER PRIMARY KEY CHECK(id=1),
  day_key TEXT NOT NULL,
  day_attempts INTEGER NOT NULL,
  month_key TEXT NOT NULL,
  month_attempts INTEGER NOT NULL
);
INSERT INTO support_email_budget VALUES(1,'',0,'',0);
