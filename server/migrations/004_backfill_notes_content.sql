-- 003_notes_content.sql backfilled with `WHERE content IS NOT NULL`, but the
-- column it had just added is all NULL, so the UPDATE matched no rows and old
-- notes still have NULL content (the API reads `content`, so they render
-- empty). 001-003 are already applied in production, so the correction ships
-- as this new migration instead of an edit to 003.
UPDATE notes SET content = body WHERE content IS NULL AND body IS NOT NULL;
