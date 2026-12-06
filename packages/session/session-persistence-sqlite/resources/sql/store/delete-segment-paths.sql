-- Removes every path row naming one Segment, as member or ancestor.
-- Binds: segment_id, segment_id.
DELETE FROM segment_paths WHERE segment_id = ? OR member_id = ?;
