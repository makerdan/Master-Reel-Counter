-- Preserve every existing value; permit exact fractional per-reel lengths
-- derived from whole-foot entry totals (for example 101 feet / 2 reels).
ALTER TABLE pins ALTER COLUMN footage TYPE double precision USING footage::double precision;
