-- Preserve existing license identities, sessions, first bindings and counters.
ALTER TABLE licenses ADD COLUMN device_limit INTEGER NOT NULL DEFAULT 1 CHECK(device_limit>=1);
ALTER TABLE licenses ADD COLUMN sort_position INTEGER;
UPDATE licenses SET sort_position=(SELECT position FROM
  (SELECT id,ROW_NUMBER() OVER (ORDER BY created_at DESC,id ASC) AS position FROM licenses) ranked WHERE ranked.id=licenses.id);
CREATE TABLE license_devices (
  license_id TEXT NOT NULL REFERENCES licenses(id) ON DELETE CASCADE,
  device_hash TEXT NOT NULL,
  device_key TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_verified_at INTEGER,
  last_challenge_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(license_id,device_hash)
);
INSERT INTO license_devices(license_id,device_hash,device_key,created_at,last_verified_at)
  SELECT id,device_hash,device_key,COALESCE(first_activated_at,created_at),last_verified_at FROM licenses
  WHERE device_hash IS NOT NULL AND device_key IS NOT NULL;
ALTER TABLE license_daily_runs ADD COLUMN device_hash TEXT;
UPDATE license_daily_runs SET device_hash=(SELECT device_hash FROM licenses WHERE id=license_id);
CREATE TABLE admin_order_state(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL DEFAULT 0);
INSERT INTO admin_order_state VALUES(1,0);
CREATE TRIGGER license_custom_order AFTER INSERT ON licenses BEGIN
  UPDATE licenses SET sort_position=COALESCE((SELECT MIN(sort_position) FROM licenses WHERE id!=NEW.id),1)-1 WHERE id=NEW.id;
  UPDATE admin_order_state SET revision=revision+1 WHERE id=1;
END;
CREATE TRIGGER license_order_deleted AFTER DELETE ON licenses BEGIN
  UPDATE admin_order_state SET revision=revision+1 WHERE id=1;
END;
