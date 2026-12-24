import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer } from './helpers.js';

const form = { name: 'Ada', email: 'ada@mail.example', message: 'Interested', submission_id: 'sub-42' };

function counts(t) {
  return {
    leads: t.db.prepare('SELECT COUNT(*) AS n FROM leads').get().n,
    emails: t.db.prepare("SELECT COUNT(*) AS n FROM outbox WHERE subject = 'Thanks for your enquiry'").get().n,
  };
}

test('double-tap with one submission_id creates a single lead and one email', async () => {
  const t = await startTestServer();
  try {
    const first = await t.request('/api/leads', { method: 'POST', body: form });
    const second = await t.request('/api/leads', { method: 'POST', body: form });

    assert.equal(first.status, 201);
    // The second tap still reports success so the UI stays happy…
    assert.equal(second.status, 201);
    // …but it is the same lead, and no second thank-you email goes out.
    assert.equal(second.body.id, first.body.id);

    const c = counts(t);
    assert.equal(c.leads, 1, `expected 1 lead, got ${c.leads}`);
    assert.equal(c.emails, 1, `expected 1 email, got ${c.emails}`);
  } finally {
    await t.close();
  }
});

test('different submission_ids are still separate leads', async () => {
  const t = await startTestServer();
  try {
    const a = await t.request('/api/leads', { method: 'POST', body: { ...form, submission_id: 'sub-1' } });
    const b = await t.request('/api/leads', { method: 'POST', body: { ...form, submission_id: 'sub-2' } });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);
    assert.notEqual(a.body.id, b.body.id);

    const c = counts(t);
    assert.equal(c.leads, 2);
    assert.equal(c.emails, 2);
  } finally {
    await t.close();
  }
});

test('submissions without a submission_id are never deduped', async () => {
  const t = await startTestServer();
  try {
    const { submission_id: _omitted, ...noId } = form;
    await t.request('/api/leads', { method: 'POST', body: noId });
    await t.request('/api/leads', { method: 'POST', body: noId });

    const c = counts(t);
    assert.equal(c.leads, 2);
    assert.equal(c.emails, 2);
  } finally {
    await t.close();
  }
});
