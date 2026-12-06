-- Removes one Segment row once nothing reaches it.
-- Binds: segment_id.
DELETE FROM segments WHERE segment_id = ?;
