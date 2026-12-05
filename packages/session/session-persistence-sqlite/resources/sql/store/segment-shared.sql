-- Reports whether any Session other than the named one still reaches a Segment.
-- Binds: owner session_id, member segment_id, member segment_id.
SELECT 1 FROM sessions n JOIN segment_paths p ON p.segment_id = n.head_segment_id
WHERE n.session_id != ? AND p.member_id = ? LIMIT 1;
