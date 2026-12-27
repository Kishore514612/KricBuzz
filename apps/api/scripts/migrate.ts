import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { config } from 'dotenv';
import { Client } from 'pg';

config({ path: join(__dirname, '..', '..', '..', '.env') });

async function migrate(): Promise<void> {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migration (
         id text PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    const migrations = [
      { id: '001_initial', file: '001_initial.sql' },
      { id: '002_push_subscriptions', file: '002_push_subscriptions.sql' },
    ];
    for (const migration of migrations) {
      const applied = await client.query(
        'SELECT 1 FROM schema_migration WHERE id = $1',
        [migration.id],
      );
      if (applied.rowCount) continue;

      await client.query('BEGIN');
      try {
        const sql = await readFile(
          join(__dirname, '..', 'migrations', migration.file),
          'utf8',
        );
        await client.query(sql);
        await client.query(
          'INSERT INTO schema_migration (id) VALUES ($1)',
          [migration.id],
        );
        await client.query('COMMIT');
        console.log(`Applied migration ${migration.file}`);
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } catch (error) {
    throw error;
  } finally {
    await client.end();
  }
}

void migrate().catch((error: unknown) => {
  console.error('Database migration failed', error);
  process.exitCode = 1;
});
