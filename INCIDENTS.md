# Incident Report — Lead Desk

Root-cause write-ups for the six reported problems, in the order they were fixed.
Each entry lists how the problem was found, the real cause, and the fix.
Every fix is covered by a test that fails before the fix and passes after.

---

## 1. Late-night leads are missing from the morning digest

**How found**

Read `server/lib/digest.js` and traced how the report window is built, then
reproduced it with the server clock forced to UTC (`process.env.TZ = 'UTC'`),
which is what AWS Lambda actually runs with. The test
`test/digest.test.js › digest window covers the whole IST day even on a UTC
server` failed immediately: the window started at `2026-12-23T00:00:00.000Z`
instead of `2026-12-22T18:30:00.000Z`.

**Cause**

`digestWindow()` mixed two time zones in one window:

```js
const start = new Date(`${ymd}T00:00:00`);            // no offset → server-local time
const end   = new Date(`${ymd}T23:59:59.999+05:30`);  // explicit IST
```

`end` carried an explicit `+05:30` offset, but `start` did not, so it was
parsed as *server-local* midnight. Production runs on Lambda in UTC (AWS does
not run in IST regardless of region), so the effective window became
05:30–24:00 IST. Every lead submitted between 00:00 and 05:30 IST — exactly
the late-night enquiries — fell outside `created_at >= start` and was silently
dropped from the 9 AM digest.

**Fix**

Anchor both ends of the window to IST midnight explicitly. The final code
extracts this into `istMidnight()` in `server/lib/digest.js` (the one
`+05:30` helper, reused by fix #2 below) and derives `end` as
`start + 24h − 1ms`, so the two ends can never drift apart again.

**Test** — `test/digest.test.js` (two cases: window boundaries under a UTC
clock, and a 1 AM IST lead appearing in the next morning's digest).

---

## 2. The dashboard's "leads today" resets to 0

**How found**

Read the `/api/stats` route in `server/app.js` and saw the count was kept in a
process-local variable (`let leadsToday = 0`) that only increments on POSTs
handled by *that* process. The test
`test/stats.test.js › stats count survives a second server copy sharing the
same database` reproduces it: submit a lead through one server, ask a second
server over the same database for `/api/stats` — it answers `0`.

**Cause**

The counter lived in memory inside `createApp()`. Production runs several
Lambda copies against one database, and a frozen Lambda instance wakes with
empty memory, so whichever copy answers `/api/stats` had usually never seen
the POSTs and reported 0. The counter also reset on `toDateString()`
(server-local midnight), which is not IST midnight.

**Fix**

Delete the in-memory counter and count from the database instead: a single
`SELECT COUNT(*)` over `leads.created_at` in today's IST window
(`istMidnight(clock())`, exported from `server/lib/digest.js`, which now owns
the one explicit-`+05:30` IST helper reused by the digest too).

**Test** — `test/stats.test.js` (two cases: count survives a second server
copy sharing the database; only today's IST leads are counted).

---

## 3. The leads list is slow (N+1 queries)

**How found**

Read `GET /api/leads` in `server/app.js`: after fetching the page of leads it
looped over every row and ran two more queries per lead. The test
`test/lead-list.test.js › lead list uses a constant number of queries, not
two per lead` spies on `db.prepare` and counts: the old code issued **12
queries for 5 leads** (`1 + 5 × 2`), the fixed code issues 2.

**Cause**

Classic N+1: one `SELECT name FROM users …` (owner) and one
`SELECT COUNT(*) FROM notes …` per lead. Production's round trips take ~10 ms
each, so a 50-lead page did ~100 extra queries ≈ a second of pure waiting per
page load.

**Fix**

Replace the loop with a single query: `LEFT JOIN users` for `owner_name` and
a correlated `COUNT(*)` subquery for `notes_count`
(`server/app.js`). Response shape is unchanged (`owner_name`, `notes_count`).

**Test** — `test/lead-list.test.js` (asserts a constant query count for 5
leads and that `owner_name` / `notes_count` are still populated).

---

## 4. Managers (and lead detail/notes) bypass team scoping

**How found**

Read `server/lib/access.js` and `server/app.js`:

- `leadScope()` returned `{ where: '1 = 1' }` for **both** admin and manager —
  so a manager's lead list was every lead in the company, contradicting the
  comment right above it ("manager - every lead in their team").
- `GET /api/leads/:id` and `POST /api/leads/:id/notes` never called
  `leadScope` at all — any signed-in user (manager *or* member) could open or
  annotate any lead by id, even one invisible in their own list.

`test/access.test.js` reproduces all four ways in (4 tests fail before the
fix; the admin regression test passes both before and after).

**Cause**

Two separate misses: the manager branch of `leadScope` was grouped with
admin, and the detail/notes routes looked leads up by id only, ignoring the
scope that the list route already enforces.

**Fix**

- `server/lib/access.js`: manager now gets `leads.team = ?` with their team.
- `server/app.js`: the detail and notes routes fetch the lead through the
  same `leadScope` (`WHERE id = ? AND ${scope.where}`) and return the usual
  404 when it is out of scope — 404 rather than 403 so the response does not
  leak whether the lead exists in another team.

**Test** — `test/access.test.js` (manager list scoped; manager blocked from
another team's detail and notes; member detail scoped; admin keeps full
access).

---

## 5. Old notes show up empty (note content never backfilled)

**How found**

Read the migration chain. `003_notes_content.sql` adds the `content` column
and then runs:

```sql
UPDATE notes SET content = body WHERE content IS NOT NULL;
```

A column that was just added is NULL for every existing row, so
`WHERE content IS NOT NULL` matched **zero rows** — the backfill was a no-op.
The detail API returns `notes.content AS text`, so every note written before
the migration renders empty. The test
`test/migrations.test.js › migration 004 backfills note content left NULL by
003` rebuilds the exact production state (001–003 applied, an old note with
only `body`) and fails until the backfill actually runs.

**Cause**

The `WHERE` clause was inverted: it should have been `WHERE content IS NULL`.
A second, related gap: `server/seed.js` inserted notes with `body` only, so
freshly seeded databases had the same NULL-content problem (399 of 399 seeded
notes, caught by the second test in the same file).

**Fix**

- Migrations 001–003 are already applied in production and `migrate()`
  records them in `schema_migrations`, so 003 is **not edited**. The
  correction ships as a new `server/migrations/004_backfill_notes_content.sql`
  (`UPDATE notes SET content = body WHERE content IS NULL AND body IS NOT
  NULL`), which runs once on every environment.
- `server/seed.js` now writes `content` alongside `body`.

**Test** — `test/migrations.test.js` (replays 001–003 + an old note, asserts
the real migrations dir applies 004 and backfills the row; seeds a throwaway
database and asserts no note has NULL content).

---

## 6. Double-tapping the form creates two leads and two emails

**How found**

Read `POST /api/leads` in `server/app.js`: it inserted a new row on every
request with no check on `submission_id`, and `web/src/EnquiryForm.jsx` shows
why that matters — the form keeps one `submission_id` for the whole fill and
only rotates it *after* a successful response, so two taps of the button send
the same id twice. The test
`test/dedupe.test.js › double-tap with one submission_id creates a single
lead and one email` posts the same body twice and fails on the unfixed code:
2 leads, 2 thank-you emails.

**Cause**

`submission_id` existed in the schema but was never enforced or checked. The
email was also sent *before* the insert, so there was no point at which the
code could tell a retry from a new enquiry.

**Fix**

- New `server/migrations/005_unique_submission_id.sql`: a **partial** unique
  index on `leads.submission_id` (`WHERE submission_id IS NOT NULL`, so rows
  without an id are untouched). Because past double-taps may already have left
  duplicates in production, the migration clears the *redundant* id on all but
  the first row of each group instead of deleting leads, then builds the index.
- `server/app.js`: insert first with
  `ON CONFLICT (submission_id) WHERE submission_id IS NOT NULL DO NOTHING`.
  If `changes === 0` it is a retry — respond 201 with the existing lead's id
  (the UI shows "Thanks!" on both taps) and **skip the email**; the
  thank-you mail is only sent when a row was actually inserted.

**Test** — `test/dedupe.test.js` (double-tap → 1 lead + 1 email, same id
back; distinct ids → 2 leads; missing `submission_id` → never deduped) and
`test/migrations.test.js › migration 005 applies on a database that already
has double-tap duplicates` (005 builds the index without deleting leads).

---

## Verification

- `npm test` (the README command): **20 tests, 20 pass, 0 fail** — the 16 new
  tests added by these six fixes plus the 4 that already existed.
- Every new test was run against the unfixed code first and failed for the
  reason recorded above (fix #3 was additionally verified by stashing the
  patch: 12 queries for 5 leads before, 2 after).
- Fixes are applied as small, separate commits, one per incident, in the
  order documented here.
