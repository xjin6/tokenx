-- Only a complete, validated GitHub Copilot rate snapshot replaces this row.
-- Empty means the Worker uses its bundled last-known official rates.
CREATE TABLE credit_rate_catalog (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  version TEXT NOT NULL,
  models_json TEXT NOT NULL CHECK (json_valid(models_json)),
  checked_at INTEGER NOT NULL CHECK (checked_at > 0)
);
