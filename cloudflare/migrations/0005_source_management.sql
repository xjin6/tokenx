-- Metadata only: retain all current license and source bindings.
ALTER TABLE sources ADD COLUMN display_name TEXT NOT NULL DEFAULT '';
ALTER TABLE sources ADD COLUMN source_number INTEGER;
ALTER TABLE sources ADD COLUMN usage_json TEXT;
ALTER TABLE sources ADD COLUMN usage_checked_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sources ADD COLUMN usage_error TEXT;
UPDATE sources SET source_number=1 WHERE id='default';
CREATE UNIQUE INDEX sources_number ON sources(source_number);
