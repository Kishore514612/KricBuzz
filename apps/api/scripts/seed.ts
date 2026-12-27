import 'dotenv/config';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Pool } from 'pg';
import { hash } from 'bcryptjs';
import { config } from 'dotenv';

config({ path: join(__dirname, '..', '..', '..', '.env') });

const teams = [
  {
    id: 't1',
    name: 'Chennai Super Kings',
    players: [
      'Sanju Samson', 'Ayush Mhatre', 'Ruturaj Gaikwad', 'Dewald Brevis',
      'Shivam Dube', 'Kartik Sharma', 'Jamie Overton', 'Anshul Kamboj',
      'Akeal Hosein', 'Noor Ahmad', 'Avesh Khan',
    ],
  },
  {
    id: 't2',
    name: 'Royal Challengers Bengaluru',
    players: [
      'Virat Kohli', 'Phil Salt', 'Devdutt Padikkal', 'Rajat Patidar',
      'Jitesh Sharma', 'Tim David', 'Krunal Pandya', 'Romario Shepherd',
      'Bhuvneshwar Kumar', 'Josh Hazlewood', 'Suyash Sharma',
    ],
  },
];

async function seed(): Promise<void> {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const team of teams) {
      await client.query(
        `INSERT INTO team (id, name) VALUES ($1, $2)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name`,
        [team.id, team.name],
      );
      for (const [index, name] of team.players.entries()) {
        await client.query(
          `INSERT INTO player (id, team_id, name, batting_order)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (id) DO UPDATE
           SET team_id = EXCLUDED.team_id, name = EXCLUDED.name,
               batting_order = EXCLUDED.batting_order`,
          [`${team.id}p${index + 1}`, team.id, name, index + 1],
        );
      }
    }

    const initialState = {
      innings: 1,
      over: 0,
      legalBall: 0,
      overStarted: false,
      battingTeamId: 't1',
      bowlingTeamId: 't2',
      strikerId: 't1p1',
      nonStrikerId: 't1p2',
      bowlerId: 't2p1',
      inningsRuns: 0,
      inningsWickets: 0,
      target: null,
      dismissedIds: [],
      nextBatterOrder: 3,
      overRuns: 0,
    };
    await client.query(
      `INSERT INTO cricket_match
       (id, team1_id, team2_id, status, current_cycle, simulator_state)
       VALUES ('demo', 't1', 't2', 'live', 1, $1::jsonb)
       ON CONFLICT (id) DO NOTHING`,
      [JSON.stringify(initialState)],
    );

    const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.ADMIN_PASSWORD;
    if (email && password) {
      if (password.length < 8) {
        throw new Error('ADMIN_PASSWORD must be at least 8 characters');
      }
      const passwordHash = await hash(password, 12);
      await client.query(
        `INSERT INTO app_user (id, email, name, password_hash, role)
         VALUES ($1, $2, $3, $4, 'admin')
         ON CONFLICT DO NOTHING`,
        [randomUUID(), email, process.env.ADMIN_NAME ?? 'Krikbuzz Admin', passwordHash],
      );
      await client.query(
        `UPDATE app_user SET name = $2, password_hash = $3, role = 'admin'
         WHERE lower(email) = lower($1)`,
        [email, process.env.ADMIN_NAME ?? 'Krikbuzz Admin', passwordHash],
      );
      console.log(`Seeded admin account ${email}`);
    } else {
      console.warn('ADMIN_EMAIL/ADMIN_PASSWORD not set; skipped admin account seed.');
    }
    await client.query('COMMIT');
    console.log('Seeded demo match and 22 players.');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

void seed().catch((error: unknown) => {
  console.error('Database seed failed', error);
  process.exitCode = 1;
});
