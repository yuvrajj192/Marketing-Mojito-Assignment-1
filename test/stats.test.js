import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

test('stats count survives a second server copy sharing the same database', async () => {
  const t = await startTestServer();
  try {
    const created = await t.request('/api/leads', {
      method: 'POST',
      body: { name: 'Ada', email: 'ada@mail.example', message: 'Interested' },
    });
    assert.equal(created.status, 201);

    // Production has several Lambda copies (and frozen instances that come
    // back with empty memory) behind one database. The copy that answers
    // /api/stats did not see the POST, so an in-memory counter reads 0.
    const otherCopy = await startTestServer({ db: t.db });
    try {
      const stats = await otherCopy.request('/api/stats');
      assert.equal(stats.body.leadsToday, 1);
    } finally {
      await otherCopy.close();
    }
  } finally {
    await t.close();
  }
});

test('stats count reflects the current IST day, not server-local midnight', async () => {
  const t = await startTestServer();
  try {
    // A lead from yesterday must not count towards today's total.
    t.db
      .prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)')
      .run('Old', 'old@mail.example', 'Yesterday', '2020-01-01T10:00:00.000Z');
    t.db
      .prepare('INSERT INTO leads (name, email, message, created_at) VALUES (?, ?, ?, ?)')
      .run('New', 'new@mail.example', 'Today', new Date().toISOString());

    const stats = await t.request('/api/stats');
    assert.equal(stats.body.leadsToday, 1);
  } finally {
    await t.close();
  }
});
