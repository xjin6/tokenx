-- Deliver only new administrator messages; old conversations are not backfilled.
CREATE TABLE client_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  ticket_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE(ticket_id,ordinal),
  FOREIGN KEY(ticket_id,ordinal) REFERENCES support_messages(ticket_id,ordinal) ON DELETE CASCADE
);
CREATE INDEX client_message_license ON client_messages(license_id,id DESC);
CREATE TABLE client_message_reads (
  message_id INTEGER NOT NULL REFERENCES client_messages(id) ON DELETE CASCADE,
  license_id TEXT NOT NULL,
  device_hash TEXT NOT NULL,
  read_at INTEGER NOT NULL,
  PRIMARY KEY(message_id,device_hash),
  FOREIGN KEY(license_id,device_hash) REFERENCES license_devices(license_id,device_hash) ON DELETE CASCADE
);
CREATE INDEX client_reads_device ON client_message_reads(license_id,device_hash,message_id);
CREATE TRIGGER support_deliver_admin_message AFTER INSERT ON support_messages
WHEN NEW.sender='admin' AND NEW.body IS NOT NULL BEGIN
  INSERT INTO client_messages(license_id,ticket_id,ordinal,title,body,created_at)
  SELECT license_id,NEW.ticket_id,NEW.ordinal,COALESCE(title,'Customer Support'),NEW.body,NEW.created_at
  FROM support_tickets WHERE id=NEW.ticket_id;
END;
CREATE TABLE client_releases (
  version TEXT PRIMARY KEY,
  major INTEGER NOT NULL,
  minor INTEGER NOT NULL,
  patch INTEGER NOT NULL,
  envelope TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX client_release_latest ON client_releases(major DESC,minor DESC,patch DESC);
