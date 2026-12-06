-- Retires one Segment's cold archive locator.
-- Binds: segment_id.
DELETE FROM cold_segments WHERE segment_id = ?;
