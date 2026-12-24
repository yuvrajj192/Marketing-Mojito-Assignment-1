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

Give `start` the same explicit IST offset as `end`
(`server/lib/digest.js`), so both ends of the window are anchored to IST
midnight no matter what timezone the process runs in.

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
