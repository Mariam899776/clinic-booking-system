'use strict';
// Database layer: Postgres. The deployed app uses a free Neon database; any Postgres works
// locally. DATABASE_URL is the only thing that changes between the two.
const { Pool, types } = require('pg');

// COUNT(*) and SUM() arrive as strings from node-postgres; this app counts with them.
types.setTypeParser(20, (v) => Number(v));
types.setTypeParser(1700, (v) => Number(v));

const SCHEMA = `
CREATE TABLE IF NOT EXISTS doctors (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL,
  specialty TEXT NOT NULL,
  bio TEXT DEFAULT '',
  fee INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE IF NOT EXISTS schedules (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  weekday INTEGER NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL,
  slot_minutes INTEGER NOT NULL DEFAULT 30
);
CREATE TABLE IF NOT EXISTS time_off (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  doctor_id INTEGER NOT NULL REFERENCES doctors(id) ON DELETE CASCADE,
  day TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS bookings (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ref TEXT UNIQUE NOT NULL,
  doctor_id INTEGER NOT NULL REFERENCES doctors(id),
  day TEXT NOT NULL,
  start_min INTEGER NOT NULL,
  patient_name TEXT NOT NULL,
  patient_phone TEXT NOT NULL,
  patient_email TEXT DEFAULT '',
  notes TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'confirmed',
  reminded_at TEXT,
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_booking_slot
  ON bookings (doctor_id, day, start_min) WHERE status != 'cancelled';
CREATE INDEX IF NOT EXISTS idx_bookings_day ON bookings (day);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS admin_sessions (
  token TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);
`;

// The queries in this app were written with ? placeholders. Postgres wants $1, $2, ..., so
// they are numbered here in one place. Question marks inside quoted SQL text are left alone.
function toPg(sql) {
  let out = '';
  let n = 0;
  let inString = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") { inString = !inString; out += ch; continue; }
    if (ch === '?' && !inString) { n += 1; out += '$' + n; continue; }
    out += ch;
  }
  return out;
}

function makeDb(pool) {
  return {
    pool,
    prepare(sql) {
      const text = toPg(sql);
      return {
        async get(...args) {
          const r = await pool.query(text, args);
          return r.rows[0];
        },
        async all(...args) {
          const r = await pool.query(text, args);
          return r.rows;
        },
        async run(...args) {
          const r = await pool.query(text, args);
          return { changes: r.rowCount, lastInsertRowid: r.rows[0] ? r.rows[0].id : undefined };
        },
      };
    },
    async exec(sql) {
      await pool.query(sql);
    },
  };
}

let shared = null;
let readyPromise = null;

// One pool per process, and the schema is created once per cold start. Every request waits
// on the same promise, so only the first one after a deploy pays for it.
function openDb() {
  if (!shared) {
    const connectionString = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
    if (!connectionString) {
      throw new Error('DATABASE_URL is not set. Point it at a Postgres database, for example the one Neon gives you.');
    }
    const needsSsl = /neon\.tech|sslmode=require|supabase|render\.com/.test(connectionString);
    const pool = new Pool({
      connectionString,
      max: Number(process.env.PGPOOL_MAX || 5),
      idleTimeoutMillis: 10_000,
      ssl: needsSsl ? { rejectUnauthorized: false } : undefined,
    });
    shared = makeDb(pool);
  }
  return shared;
}

function ready() {
  if (!readyPromise) {
    readyPromise = (async () => {
      const db = openDb();
      await db.exec(SCHEMA);
      return db;
    })().catch((err) => {
      readyPromise = null; // let the next request try again
      throw err;
    });
  }
  return readyPromise;
}

async function getSetting(db, key) {
  const row = await db.prepare('SELECT value FROM settings WHERE key = ?').get(key);
  return row ? row.value : null;
}

async function setSetting(db, key, value) {
  await db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}

module.exports = { openDb, ready, getSetting, setSetting, SCHEMA };
