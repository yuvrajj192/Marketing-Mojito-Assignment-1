import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';
import { digestWindow } from '../server/lib/digest.js';

// AWS Lambda runs in UTC no matter which region it is in; production never
// runs with an IST server clock. These tests reproduce that environment.
function withServerTz(tz, fn) {
  const previous = process.env.TZ;
  process.env.TZ = tz;
  try {
    return fn();
  } finally {
    process.env.TZ = previous;
  }
}

test('digest window covers the whole IST day even on a UTC server', () => {
  withServerTz('UTC', () => {
    const { ymd, start, end } = digestWindow(new Date('2026-12-24T09:00:00+05:30'));
    assert.equal(ymd, '2026-12-23');
    // 23 Dec 00:00:00 IST == 22 Dec 18:30 UTC
    assert.equal(start.toISOString(), '2026-12-22T18:30:00.000Z');
    // 23 Dec 23:59:59.999 IST == 23 Dec 18:29:59.999 UTC
    assert.equal(end.toISOString(), '2026-12-23T18:29:59.999Z');
  });
});

test('lead submitted after midnight IST shows up in the next morning digest', async () => {
  const previous = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const t = await startTestServer({ clock: () => new Date('2026-12-24T09:00:00+05:30') });
    try {
      // 23 Dec 2026 01:00 IST == 22 Dec 19:30 UTC: a "late at night" enquiry
      t.db
        .prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)')
        .run('Night Owl', 'night@mail.example', 'Sent at 1am', '2026-12-22T19:30:00.000Z');

      const res = await t.request('/api/internal/digest', { method: 'POST' });
      assert.equal(res.status, 200);
      assert.equal(res.body.count, 1);
      assert.equal(res.body.leads[0].name, 'Night Owl');
    } finally {
      await t.close();
    }
  } finally {
    process.env.TZ = previous;
  }
});
