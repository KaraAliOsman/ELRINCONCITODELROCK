-- The public catalogue is kept ready-made in a handful of rows, so a visit
-- reads those rows instead of scanning every product (D1 Free: 5M rows/day).
-- Safe to run twice: worker/catalogue.ts runs this file itself if the tables are
-- missing (a migration cannot be applied while the daily quota is used up).
CREATE TABLE IF NOT EXISTS catalogue_state (
 id INTEGER PRIMARY KEY CHECK(id=1),
 version INTEGER NOT NULL DEFAULT 1,
 built_version INTEGER NOT NULL DEFAULT 0,
 built_at INTEGER NOT NULL DEFAULT 0
);
INSERT OR IGNORE INTO catalogue_state(id) VALUES(1);
CREATE TABLE IF NOT EXISTS catalogue_chunks (part INTEGER PRIMARY KEY, data TEXT NOT NULL);
-- Any change to a product marks the ready-made copy as out of date.
CREATE TRIGGER IF NOT EXISTS catalogue_product_insert AFTER INSERT ON products BEGIN
 UPDATE catalogue_state SET version=version+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS catalogue_product_update AFTER UPDATE ON products BEGIN
 UPDATE catalogue_state SET version=version+1 WHERE id=1;
END;
CREATE TRIGGER IF NOT EXISTS catalogue_product_delete AFTER DELETE ON products BEGIN
 UPDATE catalogue_state SET version=version+1 WHERE id=1;
END;
