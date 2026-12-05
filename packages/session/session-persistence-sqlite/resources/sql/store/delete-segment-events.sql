-- Removes one Segment's events.
-- Binds: segment_id.
DELETE FROM events WHERE segment_id = ?;
