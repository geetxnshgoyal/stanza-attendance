// The database: Postgres at Neon when DATABASE_URL is set, otherwise a Postgres inside this process, for trying out and tests.
import { AsyncLocalStorage } from 'node:async_hooks';

const DAY = 1082; // dates stay text, like 2026-12-30, or they would move with the time zone

export async function openPg(url, folder) {
  const inside = new AsyncLocalStorage(); // the open transaction of this request
  let run, begin, exec, close;
  if (url) {
    const { default: pg } = await import('pg');
    pg.types.setTypeParser(DAY, (v) => v);
    const pool = new pg.Pool({ connectionString: url, max: 5, idleTimeoutMillis: 5000 });
    pool.on('error', (e) => console.error('Database:', e.message));
    run = (c, text, values) => (c ?? pool).query(text, values);
    exec = (text) => pool.query(text);
    begin = async (work) => {
      const c = await pool.connect();
      try { await c.query('BEGIN'); const r = await work(c); await c.query('COMMIT'); return r; } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    };
    close = () => pool.end();
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = await PGlite.create({ dataDir: folder, parsers: { [DAY]: (v) => v } });
    run = (c, text, values) => (c ?? lite).query(text, values);
    exec = (text) => lite.exec(text);
    begin = (work) => lite.transaction(work);
    close = () => lite.close();
  }
  /** sql`SELECT … ${value}`: values never become part of the text. Gives the rows. */
  const sql = async (parts, ...values) => (await run(inside.getStore(), parts.reduce((t, p, i) => `${t}$${i}${p}`), values)).rows;
  const one = async (...a) => (await sql(...a))[0];
  const tx = (work) => (inside.getStore() ? work() : begin((c) => inside.run(c, work)));
  return { sql, one, tx, exec, close };
}
