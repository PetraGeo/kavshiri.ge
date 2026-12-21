// Contact-ID storage.
// With DATABASE_URL set (Neon Postgres on Render) IDs survive restarts and deploys.
// Without it (local development) they live in memory, as before.
const crypto = require('crypto');

const ID_TTL_DAYS = 90; // an ID nobody has used for 90 days is deleted

function randomId() {
  return String(100000 + crypto.randomInt(900000)); // 6 digits
}

function memoryStore() {
  const ids = new Set();
  return {
    kind: 'memory',
    async init() {},
    async has(id) { return ids.has(id); },
    async create() {
      let id;
      do id = randomId(); while (ids.has(id));
      ids.add(id);
      return id;
    },
    async touch() {},
  };
}

function postgresStore(url) {
  const { Pool } = require('pg');
  // Neon has a valid certificate: verify it. sslmode in the URL is dropped so
  // pg doesn't warn about its changing meaning; the ssl option below decides.
  const u = new URL(url);
  u.searchParams.delete('sslmode');
  u.searchParams.delete('channel_binding');
  const pool = new Pool({
    connectionString: u.toString(),
    ssl: { rejectUnauthorized: true },
    max: 5,
    idleTimeoutMillis: 30000,
  });
  pool.on('error', (err) => console.error('Postgres pool error:', err.message));

  async function cleanup() {
    try {
      await pool.query(`DELETE FROM contact_ids WHERE last_used < now() - make_interval(days => $1)`, [ID_TTL_DAYS]);
    } catch (err) {
      console.error('ID cleanup failed:', err.message);
    }
  }

  return {
    kind: 'postgres',
    async init() {
      await pool.query(`
        CREATE TABLE IF NOT EXISTS contact_ids (
          id         text PRIMARY KEY,
          created_at timestamptz NOT NULL DEFAULT now(),
          last_used  timestamptz NOT NULL DEFAULT now()
        )`);
      await cleanup();
      setInterval(cleanup, 6 * 60 * 60 * 1000).unref(); // every 6 hours
    },
    async has(id) {
      const r = await pool.query('SELECT 1 FROM contact_ids WHERE id = $1', [id]);
      return r.rowCount > 0;
    },
    async create() {
      for (let i = 0; i < 20; i++) {
        const r = await pool.query(
          'INSERT INTO contact_ids (id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id',
          [randomId()]
        );
        if (r.rowCount) return r.rows[0].id;
      }
      throw new Error('could not allocate a free ID');
    },
    async touch(id) {
      await pool.query('UPDATE contact_ids SET last_used = now() WHERE id = $1', [id]);
    },
  };
}

module.exports = process.env.DATABASE_URL ? postgresStore(process.env.DATABASE_URL) : memoryStore();
