-- WorkBuddy is an explicit grant. Existing codes retain all prior permissions.
ALTER TABLE licenses ADD COLUMN workbuddy_enabled INTEGER NOT NULL DEFAULT 0
  CHECK(typeof(workbuddy_enabled)='integer' AND workbuddy_enabled IN (0,1));
