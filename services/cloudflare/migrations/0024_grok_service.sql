-- The existing two-service mask and its constraints remain readable by v1.
ALTER TABLE licenses ADD COLUMN grok_enabled INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(grok_enabled)='integer' AND grok_enabled IN (0,1));
