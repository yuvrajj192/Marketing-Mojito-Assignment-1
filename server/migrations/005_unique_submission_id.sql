-- The enquiry form reuses one submission_id per form fill, so a double-tap
-- sends the same id twice. A partial unique index (NULLs exempt, older rows
-- without an id are unaffected) lets the API insert with ON CONFLICT DO
-- NOTHING. Any duplicates a double-tap already created are kept as leads —
-- only the redundant submission_id is cleared so the index can be built.
UPDATE leads
   SET submission_id = NULL
 WHERE submission_id IS NOT NULL
   AND id NOT IN (SELECT MIN(id) FROM leads WHERE submission_id IS NOT NULL GROUP BY submission_id);

CREATE UNIQUE INDEX leads_submission_id_idx ON leads (submission_id) WHERE submission_id IS NOT NULL;
