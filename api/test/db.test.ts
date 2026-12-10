import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPgliteDb, type Db } from '../src/db/db.js';
import { migrate } from '../src/db/migrations.js';
import { withUser } from '../src/db/user-scope.js';

let db: Db;

beforeAll(async () => {
  db = await createPgliteDb();
  await migrate(db);
});

afterAll(async () => {
  await db.close();
});

async function createUser(email: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO users (email, password_hash) VALUES ($1, 'x') RETURNING id",
    [email],
  );
  return rows[0]!.id;
}

describe('database', () => {
  it('migrations are idempotent', async () => {
    expect(await migrate(db)).toEqual([]);
  });

  it('row-level security hides other users rows even without a WHERE clause', async () => {
    const alice = await createUser('alice@example.com');
    const bob = await createUser('bob@example.com');

    await withUser(db, alice, (q) =>
      q.query('INSERT INTO documents (user_id, name) VALUES ($1, $2)', [alice, 'alice.pdf']),
    );
    await withUser(db, bob, (q) =>
      q.query('INSERT INTO documents (user_id, name) VALUES ($1, $2)', [bob, 'bob.pdf']),
    );

    const seenByAlice = await withUser(db, alice, (q) =>
      q.query<{ name: string }>('SELECT name FROM documents'),
    );
    expect(seenByAlice.rows.map((r) => r.name)).toEqual(['alice.pdf']);

    const seenByBob = await withUser(db, bob, (q) => q.query<{ name: string }>('SELECT name FROM documents'));
    expect(seenByBob.rows.map((r) => r.name)).toEqual(['bob.pdf']);

    // Bob cannot delete or insert rows for Alice.
    const deleted = await withUser(db, bob, (q) => q.query('DELETE FROM documents WHERE name = $1', ['alice.pdf']));
    expect(deleted.rowCount).toBe(0);
    await expect(
      withUser(db, bob, (q) => q.query('INSERT INTO documents (user_id, name) VALUES ($1, $2)', [alice, 'x'])),
    ).rejects.toThrow(/row-level security/);
  });

  it('the restricted role cannot read users or sessions at all', async () => {
    const carol = await createUser('carol@example.com');
    await expect(withUser(db, carol, (q) => q.query('SELECT * FROM users'))).rejects.toThrow(/permission denied/);
    await expect(withUser(db, carol, (q) => q.query('SELECT * FROM sessions'))).rejects.toThrow(/permission denied/);
  });
});
