import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

test('lead list uses a constant number of queries, not two per lead', async () => {
  const t = await startTestServer();
  try {
    addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
    addUser(t.db, { id: 2, role: 'member', team: 'sales' });

    for (let i = 0; i < 5; i += 1) {
      const lead = t.db
        .prepare('INSERT INTO leads (name, email, message, owner_id) VALUES (?, ?, ?, ?)')
        .run(`Lead ${i}`, `lead${i}@mail.example`, 'Hello', 2);
      t.db
        .prepare('INSERT INTO notes (lead_id, author_id, body, content) VALUES (?, ?, ?, ?)')
        .run(Number(lead.lastInsertRowid), 1, 'note', 'note');
    }

    // Count queries issued while listing leads. The old code ran one owner
    // lookup plus one notes-count lookup per lead (12 queries for 5 leads).
    const originalPrepare = t.db.prepare.bind(t.db);
    let queries = 0;
    t.db.prepare = (sql) => {
      queries += 1;
      return originalPrepare(sql);
    };
    try {
      const res = await t.request('/api/leads', { userId: 1 });
      assert.equal(res.status, 200);
      assert.equal(res.body.length, 5);
      assert.ok(
        queries <= 2,
        `expected a constant query count for the list, got ${queries} queries for 5 leads`,
      );
      // The joined data must still be there.
      for (const lead of res.body) {
        assert.equal(lead.owner_name, 'User 2');
        assert.equal(lead.notes_count, 1);
      }
    } finally {
      t.db.prepare = originalPrepare;
    }
  } finally {
    await t.close();
  }
});
