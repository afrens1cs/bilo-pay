// Postgres (Supabase) data layer. (Replaced Firestore.)
//
// The backend connects with DATABASE_URL as a privileged role, so RLS does not
// apply here (it only governs the dashboard). Rows come back camelCased
// (business_id -> businessId) so service code keeps its existing field names;
// the helpers below take camelCase objects and write snake_case columns.
//
//   const { query, one, tx, insert, update } = require('../config/db');
//   const inv = await one('select * from invoices where id = $1', [id]);
//   await tx(async (c) => {
//     const inv = await c.one('select * from invoices where id = $1 for update', [id]);
//     await c.update('invoices', { id }, { amountPaid: inv.amountPaid + 100 });
//   });

const { Pool, types } = require('pg');

// numeric -> JS number (money is numeric(14,2): well inside double precision),
// bigint -> number (counters, epoch ms), date -> 'YYYY-MM-DD' string (as stored in Firestore).
types.setTypeParser(types.builtins.NUMERIC, (v) => (v === null ? null : Number(v)));
types.setTypeParser(types.builtins.INT8, (v) => (v === null ? null : Number(v)));
types.setTypeParser(types.builtins.DATE, (v) => v);
types.setTypeParser(1016, (v) => types.arrayParser.create(v, Number).parse()); // bigint[]

if (!process.env.DATABASE_URL) {
  console.error('DATABASE_URL is not set (Supabase Postgres connection string)');
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  max: Number(process.env.DB_POOL_MAX) || 10,
  // A new connection to the Supabase pooler costs seconds on a slow link, so
  // keep idle ones for 5 min (pg's default is 10 s) and keep the TCP link alive.
  idleTimeoutMillis: 5 * 60_000,
  keepAlive: true,
  // Never wait forever for a connection (pg's default is no timeout).
  connectionTimeoutMillis: Number(process.env.DB_CONNECT_TIMEOUT_MS) || 10_000,
  // TLS comes from the URL: hosted Supabase needs `?sslmode=require`.
});
pool.on('error', (e) => console.error(`[DB] Idle client error: ${e.message}`));
// pg-pool takes its error listener off a client while it is checked out, so a
// link dropped mid-checkout (ECONNRESET from the Supabase pooler) would emit an
// unhandled 'error' and kill the process. Give every client a listener for its
// whole life; the in-flight query still rejects, and the retry logic handles it.
pool.on('connect', (client) => {
  client.on('error', (e) => console.error(`[DB] Client connection error: ${e.message}`));
});

// Errors where the connection itself failed, not the SQL.
const CONN_ERROR = /Connection terminated|ECONNRESET|ETIMEDOUT|EPIPE|ECONNREFUSED|timeout exceeded when trying to connect|Client has encountered a connection error/i;
const isConnError = (e) => CONN_ERROR.test(e?.message || '') || CONN_ERROR.test(e?.code || '');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DB_ATTEMPTS = 3;

// Getting a connection is always safe to retry: no SQL has run yet.
async function connectWithRetry() {
  for (let attempt = 1; ; attempt++) {
    try {
      return await pool.connect();
    } catch (e) {
      if (attempt >= DB_ATTEMPTS || !isConnError(e)) throw e;
      console.warn(`[DB] connect failed (${e.message}) — retry ${attempt}/${DB_ATTEMPTS - 1}`);
      await sleep(200 * attempt);
    }
  }
}

// Runs one statement outside a transaction. A statement that dies with its
// connection is re-run only when it is a plain SELECT: a write may already
// have committed before the link dropped.
const poolRunner = {
  async query(text, params) {
    const readOnly = /^\s*select\b/i.test(text);
    for (let attempt = 1; ; attempt++) {
      const client = await connectWithRetry();
      try {
        const r = await client.query(text, params);
        client.release();
        return r;
      } catch (e) {
        const conn = isConnError(e);
        client.release(conn ? e : undefined); // drop a broken connection from the pool
        if (!conn || !readOnly || attempt >= DB_ATTEMPTS) throw e;
        console.warn(`[DB] query lost its connection (${e.message}) — retry ${attempt}/${DB_ATTEMPTS - 1}`);
        await sleep(200 * attempt);
      }
    }
  },
};

// --- case mapping -------------------------------------------------------------
const toCamel = (s) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const toSnake = (s) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const ident = (s) => `"${toSnake(s).replace(/"/g, '""')}"`;

function camelRow(row) {
  if (!row) return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) out[toCamel(k)] = v;
  return out;
}

// Wrap a value bound for a jsonb column when it could be mistaken for a
// Postgres array (e.g. a list of strings): db.json(['a', 'b']).
class Json { constructor(v) { this.v = v; } }
const json = (v) => new Json(v);

// Objects and arrays of objects are sent as JSON; arrays of scalars as
// Postgres arrays (use json() to force JSON).
function param(v) {
  if (v === undefined) return null;
  if (v instanceof Json) return v.v == null ? null : JSON.stringify(v.v);
  if (v && typeof v === 'object' && !(v instanceof Date) && !Buffer.isBuffer(v) && !Array.isArray(v)) return JSON.stringify(v);
  if (Array.isArray(v) && v.some((x) => x && typeof x === 'object')) return JSON.stringify(v);
  return v;
}

// Special value: set a column to now() server-side (FieldValue.serverTimestamp()).
const NOW = Symbol('now');

function setClause(fields, startAt) {
  const cols = [];
  const vals = [];
  for (const [k, v] of Object.entries(fields)) {
    if (v === undefined) continue;
    if (v === NOW) { cols.push(`${ident(k)} = now()`); continue; }
    vals.push(param(v));
    cols.push(`${ident(k)} = $${startAt + vals.length}`);
  }
  return { sql: cols.join(', '), vals };
}

function whereClause(where, startAt) {
  const parts = [];
  const vals = [];
  for (const [k, v] of Object.entries(where)) {
    if (v === null) { parts.push(`${ident(k)} is null`); continue; }
    vals.push(v);
    parts.push(`${ident(k)} = $${startAt + vals.length}`);
  }
  if (!parts.length) throw new Error('db: refusing to run without a WHERE clause');
  return { sql: parts.join(' and '), vals };
}

// --- query helpers, bound to a pool or a transaction client -------------------
function helpers(runner) {
  const query = async (text, params = []) => {
    const r = await runner.query(text, params);
    return r.rows.map(camelRow);
  };
  const one = async (text, params) => (await query(text, params))[0] || null;

  // insert('invoices', {...}, { onConflict: 'do nothing' | 'id' (upsert on id) })
  async function insert(table, fields, { onConflict = null, returning = '*' } = {}) {
    const keys = Object.keys(fields).filter((k) => fields[k] !== undefined);
    const vals = [];
    const exprs = keys.map((k) => {
      if (fields[k] === NOW) return 'now()';
      vals.push(param(fields[k]));
      return `$${vals.length}`;
    });
    let sql = `insert into ${table} (${keys.map(ident).join(', ')}) values (${exprs.join(', ')})`;
    if (onConflict === 'do nothing') sql += ' on conflict do nothing';
    else if (onConflict) {
      const target = [].concat(onConflict);
      const upd = keys.filter((k) => !target.includes(k));
      sql += ` on conflict (${target.map(ident).join(', ')}) do ${upd.length
        ? `update set ${upd.map((k) => `${ident(k)} = excluded.${ident(k)}`).join(', ')}`
        : 'nothing'}`;
    }
    if (returning) sql += ` returning ${returning}`;
    return one(sql, vals);
  }

  // update('invoices', { id }, { status: 'paid', paidAt: NOW }) -> updated row or null
  async function update(table, where, fields, { returning = '*' } = {}) {
    const s = setClause(fields, 0);
    if (!s.sql) return null;
    const w = whereClause(where, s.vals.length);
    return one(`update ${table} set ${s.sql} where ${w.sql}${returning ? ` returning ${returning}` : ''}`, [...s.vals, ...w.vals]);
  }

  async function remove(table, where) {
    const w = whereClause(where, 0);
    const r = await runner.query(`delete from ${table} where ${w.sql}`, w.vals);
    return r.rowCount;
  }

  return { query, one, insert, update, remove };
}

const base = helpers(poolRunner);

// Runs fn in a transaction. Retries on serialization failures / deadlocks
// (the Firestore runTransaction equivalent). Use SELECT ... FOR UPDATE to lock
// rows you read and then write.
async function tx(fn, { retries = 3, isolation = 'read committed' } = {}) {
  for (let attempt = 1; ; attempt++) {
    const client = await connectWithRetry();
    let broken = false;
    try {
      await client.query(`begin isolation level ${isolation}`);
      const result = await fn({ ...helpers(client), client });
      await client.query('commit');
      return result;
    } catch (e) {
      broken = isConnError(e);
      if (!broken) await client.query('rollback').catch(() => {});
      if (attempt < retries && ['40001', '40P01'].includes(e.code)) continue;
      throw e;
    } finally {
      client.release(broken ? true : undefined);
    }
  }
}

module.exports = { pool, ...base, tx, NOW, json, camelRow, toSnake, toCamel, isConnError };
