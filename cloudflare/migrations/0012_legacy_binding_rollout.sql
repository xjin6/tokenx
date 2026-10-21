-- During rollout the previous Worker can still complete a first-device binding.
-- Capture that binding so its freshly issued session survives the deployment.
INSERT OR IGNORE INTO license_devices(license_id,device_hash,device_key,created_at,last_verified_at)
  SELECT id,device_hash,device_key,COALESCE(first_activated_at,created_at),last_verified_at FROM licenses
  WHERE device_hash IS NOT NULL AND device_key IS NOT NULL;
CREATE TRIGGER licenses_legacy_binding AFTER UPDATE OF device_hash,device_key ON licenses
WHEN NEW.device_hash IS NOT NULL AND NEW.device_key IS NOT NULL BEGIN
  INSERT OR IGNORE INTO license_devices(license_id,device_hash,device_key,created_at,last_verified_at)
    VALUES(NEW.id,NEW.device_hash,NEW.device_key,COALESCE(NEW.first_activated_at,NEW.created_at),NEW.last_verified_at);
END;
