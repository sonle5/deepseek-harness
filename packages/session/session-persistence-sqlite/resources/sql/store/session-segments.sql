-- Lists every Segment one Session's history holds, itself included.
-- Binds: session_id.
SELECT p.member_id FROM sessions n JOIN segment_paths p ON p.segment_id = n.head_segment_id WHERE n.session_id = ?;
