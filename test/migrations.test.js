import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDb, migrate } from '../server/db.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MIGRATIONS = join(ROOT, 'server', 'migrations');

test('migration 004 backfills note content left NULL by 003', () => {
  // Rebuild the production state: migrations 001-003 already applied (003 has
  // the typo), old notes present with body but no content.
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-mig-'));
  for (const file of readdirSync(MIGRATIONS).sort().filter((f) => f.endsWith('.sql')).slice(0, 3)) {
    writeFileSync(join(dir, file), readFileSync(join(MIGRATIONS, file), 'utf8'));
  }

  const db = openDb(':memory:');
  try {
    assert.deepEqual(migrate(db, dir), ['001_init.sql', '002_notes.sql', '003_notes_content.sql']);
    db.prepare("INSERT INTO users (id, name, email, role, team) VALUES (1, 'A', 'a@x.example', 'admin', 'sales')").run();
    db.prepare("INSERT INTO leads (id, name, email, message) VALUES (1, 'L', 'l@x.example', 'hi')").run();
    db
      .prepare("INSERT INTO notes (lead_id, author_id, body, created_at) VALUES (1, 1, 'Called the customer back', ?)")
      .run('2026-01-01T10:00:00.000Z');

    // 003 ran with `WHERE content IS NOT NULL` on a brand-new all-NULL column,
    // so it matched nothing: production notes have NULL content today.
    const before = db.prepare('SELECT content FROM notes WHERE id = 1').get();
    assert.equal(before.content, null);

    // Applying the real migrations dir must run the new backfill (004).
    const applied = migrate(db, MIGRATIONS);
    assert.ok(applied.includes('004_backfill_notes_content.sql'), `applied: ${applied}`);

    const after = db.prepare('SELECT content FROM notes WHERE id = 1').get();
    assert.equal(after.content, 'Called the customer back');
  } finally {
    db.close();
  }
});

test('migration 005 applies on a database that already has double-tap duplicates', () => {
  // Rebuild production before the fix: 001-004 applied, two rows sharing the
  // submission_id a double-tap produced.
  const dir = mkdtempSync(join(tmpdir(), 'lead-desk-mig5-'));
  for (const file of readdirSync(MIGRATIONS).sort().filter((f) => f.endsWith('.sql')).slice(0, 4)) {
    writeFileSync(join(dir, file), readFileSync(join(MIGRATIONS, file), 'utf8'));
  }

  const db = openDb(':memory:');
  try {
    migrate(db, dir);
    db.prepare("INSERT INTO users (id, name, email, role, team) VALUES (1, 'A', 'a@x.example', 'admin', 'sales')").run();
    db.prepare("INSERT INTO leads (name, email, message, submission_id) VALUES ('Ada', 'a@x.example', 'hi', 'sub-9')").run();
    db.prepare("INSERT INTO leads (name, email, message, submission_id) VALUES ('Ada', 'a@x.example', 'hi', 'sub-9')").run();

    assert.deepEqual(migrate(db, MIGRATIONS), ['005_unique_submission_id.sql']);

    // Both leads survive; only the redundant id is cleared, so the unique
    // index exists and future double-taps are rejected.
    const { total, withId } = db
      .prepare("SELECT COUNT(*) AS total, SUM(submission_id IS NOT NULL) AS withId FROM leads WHERE message = 'hi'")
      .get();
    assert.equal(total, 2, 'duplicate leads must not be deleted');
    assert.equal(withId, 1, 'only the first row keeps the submission_id');
    assert.throws(
      () => db.prepare("INSERT INTO leads (name, email, message, submission_id) VALUES ('B', 'b@x.example', 'hi', 'sub-9')").run(),
      /UNIQUE/i,
    );
  } finally {
    db.close();
  }
});

test('seeded notes have content filled in', () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'lead-desk-seed-')), 'seed.db');
  execFileSync(process.execPath, [join(ROOT, 'server', 'seed.js')], {
    env: { ...process.env, DB_PATH: dbPath },
  });

  const db = openDb(dbPath);
  try {
    const { nulls, total } = db
      .prepare('SELECT COUNT(*) AS total, SUM(content IS NULL) AS nulls FROM notes')
      .get();
    assert.ok(total > 0, 'seed should create notes');
    assert.equal(nulls, 0, `${nulls} of ${total} seeded notes have NULL content`);
  } finally {
    db.close();
  }
});
