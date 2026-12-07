-- New service grants are explicit. Existing codes retain their three original
-- grants, binding identity, quotas and recorded usage; Antigravity starts off.
ALTER TABLE licenses ADD COLUMN antigravity_enabled INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(antigravity_enabled)='integer' AND antigravity_enabled IN (0,1));
