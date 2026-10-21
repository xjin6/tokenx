-- Support is independent of model activation, device binding, and usage leases.
CREATE TABLE support_sessions (
  id TEXT PRIMARY KEY,
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  code_ciphertext TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE INDEX support_sessions_expiry ON support_sessions(expires_at);
CREATE INDEX support_sessions_license ON support_sessions(license_id,created_at);
CREATE TRIGGER support_revoke_replaced AFTER UPDATE OF status ON licenses
WHEN NEW.status='replaced' BEGIN
  DELETE FROM support_sessions WHERE license_id=NEW.id;
END;

CREATE TABLE support_tickets (
  id TEXT PRIMARY KEY,
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK(type IN ('question','feedback','reset')),
  title TEXT,
  status TEXT NOT NULL DEFAULT 'waiting_support' CHECK(status IN ('waiting_support','waiting_customer','resolved')),
  decision_state TEXT CHECK(decision_state IN ('pending','scheduled','applied','declined','withdrawn','superseded')),
  current_reset_minute INTEGER,
  requested_reset_minute INTEGER,
  effective_at INTEGER,
  superseded_by TEXT,
  version INTEGER NOT NULL DEFAULT 1,
  operation_id TEXT NOT NULL,
  message_count INTEGER NOT NULL DEFAULT 0 CHECK(message_count>=0 AND message_count<=500),
  customer_read INTEGER NOT NULL DEFAULT 0,
  admin_read INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK((type='reset' AND decision_state IS NOT NULL AND requested_reset_minute BETWEEN 0 AND 1439)
    OR (type!='reset' AND decision_state IS NULL))
);
CREATE INDEX support_customer_tickets ON support_tickets(license_id,updated_at DESC,id);
CREATE INDEX support_inbox ON support_tickets(updated_at DESC,id);
CREATE UNIQUE INDEX support_one_active_reset ON support_tickets(license_id)
  WHERE type='reset' AND decision_state IN ('pending','scheduled');
CREATE TABLE support_messages (
  ticket_id TEXT NOT NULL REFERENCES support_tickets(id) ON DELETE CASCADE,
  ordinal INTEGER NOT NULL,
  sender TEXT NOT NULL CHECK(sender IN ('customer','admin','system')),
  body TEXT,
  event_key TEXT,
  event_values TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY(ticket_id,ordinal)
);
CREATE TABLE support_rate_limits (
  key TEXT PRIMARY KEY,
  started_at INTEGER NOT NULL,
  count INTEGER NOT NULL
);
CREATE INDEX support_rate_expiry ON support_rate_limits(started_at);
