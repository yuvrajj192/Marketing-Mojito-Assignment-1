import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, addUser } from './helpers.js';

// Seeds two teams with one lead each and returns the ids.
function seed(t) {
  addUser(t.db, { id: 1, role: 'admin', team: 'sales' });
  addUser(t.db, { id: 2, role: 'manager', team: 'sales' });
  addUser(t.db, { id: 3, role: 'manager', team: 'accounts' });
  addUser(t.db, { id: 4, role: 'member', team: 'sales' });

  const sales = t.db
    .prepare("INSERT INTO leads (name, email, message, team) VALUES ('Sales lead', 's@mail.example', 'hi', 'sales')")
    .run();
  const accounts = t.db
    .prepare("INSERT INTO leads (name, email, message, team) VALUES ('Accounts lead', 'a@mail.example', 'hi', 'accounts')")
    .run();
  return { sales: Number(sales.lastInsertRowid), accounts: Number(accounts.lastInsertRowid) };
}

test('manager only sees leads of their own team in the list', async () => {
  const t = await startTestServer();
  try {
    const ids = seed(t);
    const res = await t.request('/api/leads', { userId: 2 }); // manager, sales
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.body.map((l) => l.id),
      [ids.sales],
    );
  } finally {
    await t.close();
  }
});

test('manager cannot open a lead from another team', async () => {
  const t = await startTestServer();
  try {
    const ids = seed(t);
    // Their own team's lead opens fine…
    const own = await t.request(`/api/leads/${ids.sales}`, { userId: 2 });
    assert.equal(own.status, 200);
    // …another team's lead must not be readable (404, existence not leaked).
    const other = await t.request(`/api/leads/${ids.accounts}`, { userId: 2 });
    assert.equal(other.status, 404);
  } finally {
    await t.close();
  }
});

test('manager cannot add a note to a lead from another team', async () => {
  const t = await startTestServer();
  try {
    const ids = seed(t);
    const res = await t.request(`/api/leads/${ids.accounts}/notes`, {
      method: 'POST',
      userId: 2,
      body: { text: 'snooping' },
    });
    assert.equal(res.status, 404);
    const notes = t.db.prepare('SELECT COUNT(*) AS c FROM notes').get();
    assert.equal(notes.c, 0);
  } finally {
    await t.close();
  }
});

test('member can open their own team lead but not another team', async () => {
  const t = await startTestServer();
  try {
    const ids = seed(t);
    const own = await t.request(`/api/leads/${ids.sales}`, { userId: 4 });
    assert.equal(own.status, 200);
    const other = await t.request(`/api/leads/${ids.accounts}`, { userId: 4 });
    assert.equal(other.status, 404);
  } finally {
    await t.close();
  }
});

test('admin keeps full access', async () => {
  const t = await startTestServer();
  try {
    const ids = seed(t);
    const list = await t.request('/api/leads', { userId: 1 });
    assert.equal(list.body.length, 2);
    const detail = await t.request(`/api/leads/${ids.accounts}`, { userId: 1 });
    assert.equal(detail.status, 200);
  } finally {
    await t.close();
  }
});
