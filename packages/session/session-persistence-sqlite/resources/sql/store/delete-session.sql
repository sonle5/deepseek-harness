-- Removes one Session's row. Segments are removed separately, once nothing reaches them.
-- Binds: session_id.
DELETE FROM sessions WHERE session_id = ?;
