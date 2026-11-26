-- Codex was the only service in previous TokenX clients. Preserve that grant.
ALTER TABLE licenses ADD COLUMN service_mask INTEGER NOT NULL DEFAULT 1
  CHECK(typeof(service_mask) = 'integer' AND service_mask BETWEEN 0 AND 3);
ALTER TABLE licenses ADD COLUMN services_version INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(services_version) = 'integer' AND services_version >= 0);
