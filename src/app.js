'use strict';
const crypto = require('crypto');
const { firstAdminAllowed } = require('./net');
const path = require('path');
const express = require('express');
const compression = require('compression');
const { getSetting, setSetting } = require('./db');
const { cairoParts, addDays, fmtTime, generateSlots } = require('./slots');

const BOOKING_STATUSES = ['confirmed', 'arrived', 'cancelled', 'no_show'];

function hashPassword(password, salt) {
  salt = salt || crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${hash}`;
}
function verifyPassword(password, stored) {
  const [salt, hash] = stored.split(':');
  const candidate = crypto.scryptSync(password, salt, 64);
  const expected = Buffer.from(hash, 'hex');
  return candidate.length === expected.length && crypto.timingSafeEqual(candidate, expected);
}

// Tiny fixed-window per-IP rate limiter.
function rateLimit(max, windowMs) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    const key = req.ip || 'unknown';
    let rec = hits.get(key);
    if (!rec || now > rec.reset) { rec = { count: 0, reset: now + windowMs }; hits.set(key, rec); }
    if (++rec.count > max) return res.status(429).json({ error: 'Too many attempts, try again in a while' });
    next();
  };
}

// Route handlers talk to Postgres, so they are async. Express does not catch a rejected
// promise by itself, so every handler goes through this wrapper instead.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function createApp(db) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', true);
  app.use(compression());
  app.use(express.json({ limit: '100kb' }));
  app.use((req, res, next) => {
    res.set({
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'DENY',
      'Referrer-Policy': 'same-origin',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; font-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'"
    });
    next();
  });

  const bookLimiter = rateLimit(20, 5 * 60 * 1000);
  const loginLimiter = rateLimit(10, 5 * 60 * 1000);

  const clean = (s, max = 300) => String(s || '').trim().slice(0, max);
  const validPhone = p => /^01[0-9]{9}$/.test(p);
  const validDay = d => /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(d) && !Number.isNaN(new Date(d + 'T00:00:00Z').getTime());

  // ---------- public API ----------
  app.get('/api/clinic', wrap(async (req, res) => {
    res.json({
      name: (await getSetting(db, 'clinic_name')) || 'the clinic',
      phone: (await getSetting(db, 'clinic_phone')) || '',
      address: (await getSetting(db, 'clinic_address')) || '',
      about: (await getSetting(db, 'clinic_about')) || ''
    });
  }));

  app.get('/api/doctors', wrap(async (req, res) => {
    const rows = await db.prepare('SELECT id, name, specialty, bio, fee FROM doctors WHERE active = 1 ORDER BY id').all();
    res.json({ doctors: rows });
  }));

  app.get('/api/doctors/:id/availability', wrap(async (req, res) => {
    const doctorId = parseInt(req.params.id, 10);
    const doctor = await db.prepare('SELECT id, name, specialty, fee FROM doctors WHERE id = ? AND active = 1').get(doctorId);
    if (!doctor) return res.status(404).json({ error: 'That doctor was not found' });
    const now = cairoParts();
    const days = [];
    for (let i = 0; i < 14 && days.length < 7; i++) {
      const day = addDays(now.day, i);
      const weekday = new Date(day + 'T12:00:00Z').getUTCDay();
      const rows = await db.prepare('SELECT * FROM schedules WHERE doctor_id = ? AND weekday = ?').all(doctorId, weekday);
      if (rows.length === 0) continue;
      if (await db.prepare('SELECT 1 FROM time_off WHERE doctor_id = ? AND day = ?').get(doctorId, day)) continue;
      const booked = new Set((await db.prepare("SELECT start_min FROM bookings WHERE doctor_id = ? AND day = ? AND status != 'cancelled'").all(doctorId, day)).map(r => r.start_min));
      const slots = generateSlots(rows, booked, day, now);
      days.push({ day, slots });
    }
    res.json({ doctor, days });
  }));

  app.post('/api/bookings', bookLimiter, wrap(async (req, res) => {
    const b = req.body || {};
    const doctorId = parseInt(b.doctor_id, 10);
    const day = clean(b.day, 10);
    const startMin = parseInt(b.start_min, 10);
    const name = clean(b.patient_name, 100);
    const phone = clean(b.patient_phone, 20);
    const email = clean(b.patient_email, 120);
    const notes = clean(b.notes, 500);

    if (!name || name.length < 3) return res.status(400).json({ error: 'Please type the full name' });
    if (!validPhone(phone)) return res.status(400).json({ error: 'The mobile number must be 11 digits and start with 01' });
    if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'That email address is not valid' });
    if (!validDay(day) || !Number.isInteger(startMin) || startMin < 0 || startMin >= 1440) {
      return res.status(400).json({ error: 'The chosen time is not valid' });
    }
    const doctor = await db.prepare('SELECT * FROM doctors WHERE id = ? AND active = 1').get(doctorId);
    if (!doctor) return res.status(404).json({ error: 'That doctor was not found' });

    // The slot must really be free: regenerate availability and check membership.
    const now = cairoParts();
    if (day < now.day || day > addDays(now.day, 13)) return res.status(400).json({ error: 'Bookings are open for the next two weeks only' });
    if (await db.prepare('SELECT 1 FROM time_off WHERE doctor_id = ? AND day = ?').get(doctorId, day)) {
      return res.status(409).json({ error: 'The doctor does not work on that day' });
    }
    const weekday = new Date(day + 'T12:00:00Z').getUTCDay();
    const rows = await db.prepare('SELECT * FROM schedules WHERE doctor_id = ? AND weekday = ?').all(doctorId, weekday);
    const booked = new Set((await db.prepare("SELECT start_min FROM bookings WHERE doctor_id = ? AND day = ? AND status != 'cancelled'").all(doctorId, day)).map(r => r.start_min));
    const free = generateSlots(rows, booked, day, now).map(s => s.start_min);
    if (!free.includes(startMin)) return res.status(409).json({ error: 'That time is already booked or not available, please pick another' });

    const ref = 'CLN-' + String(crypto.randomInt(100000, 999999));
    try {
      await db.prepare(`INSERT INTO bookings (ref, doctor_id, day, start_min, patient_name, patient_phone, patient_email, notes, status, created_at)
                  VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?)`)
        .run(ref, doctorId, day, startMin, name, phone, email, notes, new Date().toISOString());
    } catch (e) {
      // 23505 is Postgres telling us the slot index rejected a second booking for the same time.
      if (e.code === '23505' || String(e.message).includes('duplicate key')) {
        return res.status(409).json({ error: 'That time was just booked, please pick another' });
      }
      throw e;
    }
    res.status(201).json({ ref, doctor: doctor.name, day, time: fmtTime(startMin), fee: doctor.fee });
  }));

  app.post('/api/bookings/lookup', bookLimiter, wrap(async (req, res) => {
    const ref = clean((req.body || {}).ref, 20).toUpperCase();
    const phone = clean((req.body || {}).phone, 20);
    const row = await db.prepare(`SELECT b.ref, b.day, b.start_min, b.status, b.patient_name, d.name AS doctor_name, d.specialty
                            FROM bookings b JOIN doctors d ON d.id = b.doctor_id
                            WHERE b.ref = ? AND b.patient_phone = ?`).get(ref, phone);
    if (!row) return res.status(404).json({ error: 'No booking matches those details' });
    res.json({ booking: { ref: row.ref, day: row.day, time: fmtTime(row.start_min), status: row.status, patient_name: row.patient_name, doctor: row.doctor_name, specialty: row.specialty } });
  }));

  app.post('/api/bookings/:ref/cancel', bookLimiter, wrap(async (req, res) => {
    const ref = clean(req.params.ref, 20).toUpperCase();
    const phone = clean((req.body || {}).phone, 20);
    const row = await db.prepare('SELECT * FROM bookings WHERE ref = ? AND patient_phone = ?').get(ref, phone);
    if (!row) return res.status(404).json({ error: 'No booking matches those details' });
    if (row.status === 'cancelled') return res.json({ ok: true });
    await db.prepare("UPDATE bookings SET status = 'cancelled' WHERE id = ?").run(row.id);
    res.json({ ok: true });
  }));

  // ---------- admin API ----------
  async function adminFromReq(req) {
    const token = (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('clinic_admin='));
    if (!token) return null;
    const value = token.split('=')[1];
    const row = await db.prepare('SELECT * FROM admin_sessions WHERE token = ?').get(value);
    if (!row || row.expires_at < new Date().toISOString()) return null;
    return row;
  }
  // Every admin route goes through this. The session is looked up in the database, so a
  // stolen cookie stops working as soon as the session row is gone or expires.
  const requireAdmin = wrap(async (req, res, next) => {
    if (!(await adminFromReq(req))) return res.status(401).json({ error: 'Please sign in first' });
    next();
  });

  app.post('/api/admin/login', loginLimiter, wrap(async (req, res) => {
    // The first password typed on a fresh database becomes the admin password, and it is
    // stored as a scrypt hash. After that the stored hash decides.
    const password = String((req.body || {}).password || '');
    if (!password || password.length < 6) return res.status(400).json({ error: 'The password must be at least 6 characters' });
    const stored = await getSetting(db, 'admin_password_hash');
    if (!stored) {
      // Nobody becomes the admin just by being the first visitor: the deployment's
      // ADMIN_SETUP_TOKEN has to come with the first password. Once a password is stored
      // this is never asked for again.
      // A clone run on the machine itself may create the first password with no setup.
      const ip = req.ip || (req.socket && req.socket.remoteAddress);
      if (!firstAdminAllowed(ip, process.env.ADMIN_SETUP_TOKEN, (req.body || {}).setup_token)) {
        return res.status(403).json({ error: 'There is no admin password yet. Set ADMIN_SETUP_TOKEN in the server settings and type it here to create the first password.' });
      }
      await setSetting(db, 'admin_password_hash', hashPassword(password));
    } else if (!verifyPassword(password, stored)) {
      return res.status(401).json({ error: 'Wrong password' });
    }
    const token = crypto.randomBytes(24).toString('hex');
    const now = new Date();
    await db.prepare('INSERT INTO admin_sessions (token, created_at, expires_at) VALUES (?, ?, ?)')
      .run(token, now.toISOString(), new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString());
    res.set('Set-Cookie', `clinic_admin=${token}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${7 * 24 * 3600}`);
    res.json({ ok: true, firstRun: !stored });
  }));

  app.post('/api/admin/logout', wrap(async (req, res) => {
    const sess = await adminFromReq(req);
    if (sess) await db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(sess.token);
    res.set('Set-Cookie', 'clinic_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
    res.json({ ok: true });
  }));

  app.get('/api/admin/summary', requireAdmin, wrap(async (req, res) => {
    const now = cairoParts();
    const today = (await db.prepare("SELECT COUNT(*) AS c FROM bookings WHERE day = ? AND status != 'cancelled'").get(now.day)).c;
    const upcoming = (await db.prepare("SELECT COUNT(*) AS c FROM bookings WHERE day > ? AND status = 'confirmed'").get(now.day)).c;
    const total = (await db.prepare('SELECT COUNT(*) AS c FROM bookings').get()).c;
    const doctors = (await db.prepare('SELECT COUNT(*) AS c FROM doctors WHERE active = 1').get()).c;
    res.json({ today, upcoming, total, doctors, todayDay: now.day });
  }));

  app.get('/api/admin/bookings', requireAdmin, wrap(async (req, res) => {
    const day = clean(req.query.day, 10);
    const status = clean(req.query.status, 20);
    let sql = `SELECT b.*, d.name AS doctor_name, d.specialty FROM bookings b JOIN doctors d ON d.id = b.doctor_id`;
    const where = [], args = [];
    if (validDay(day)) { where.push('b.day = ?'); args.push(day); }
    if (BOOKING_STATUSES.includes(status)) { where.push('b.status = ?'); args.push(status); }
    if (where.length) sql += ' WHERE ' + where.join(' AND ');
    sql += ' ORDER BY b.day DESC, b.start_min ASC LIMIT 500';
    const rows = (await db.prepare(sql).all(...args)).map(b => ({ ...b, time: fmtTime(b.start_min) }));
    res.json({ bookings: rows, statuses: BOOKING_STATUSES });
  }));

  app.post('/api/admin/bookings/:id/status', requireAdmin, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const status = clean((req.body || {}).status, 20);
    if (!BOOKING_STATUSES.includes(status)) return res.status(400).json({ error: 'Unknown status' });
    const r = await db.prepare('UPDATE bookings SET status = ? WHERE id = ?').run(status, id);
    if (!r.changes) return res.status(404).json({ error: 'That booking was not found' });
    res.json({ ok: true });
  }));

  app.get('/api/admin/doctors', requireAdmin, wrap(async (req, res) => {
    const doctors = await db.prepare('SELECT * FROM doctors ORDER BY id').all();
    const schedules = await db.prepare('SELECT * FROM schedules ORDER BY doctor_id, weekday, start_min').all();
    const offs = await db.prepare('SELECT * FROM time_off ORDER BY day').all();
    res.json({ doctors, schedules, time_off: offs });
  }));

  app.post('/api/admin/doctors', requireAdmin, wrap(async (req, res) => {
    const b = req.body || {};
    const name = clean(b.name, 100), specialty = clean(b.specialty, 100), bio = clean(b.bio, 500);
    const fee = parseInt(b.fee, 10) || 0;
    if (!name || !specialty) return res.status(400).json({ error: 'Name and specialty are required' });
    const r = await db.prepare('INSERT INTO doctors (name, specialty, bio, fee) VALUES (?, ?, ?, ?) RETURNING id').run(name, specialty, bio, fee);
    res.status(201).json({ id: r.lastInsertRowid });
  }));

  app.post('/api/admin/doctors/:id', requireAdmin, wrap(async (req, res) => {
    const id = parseInt(req.params.id, 10);
    const b = req.body || {};
    const doctor = await db.prepare('SELECT * FROM doctors WHERE id = ?').get(id);
    if (!doctor) return res.status(404).json({ error: 'That doctor was not found' });
    await db.prepare('UPDATE doctors SET name = ?, specialty = ?, bio = ?, fee = ?, active = ? WHERE id = ?')
      .run(clean(b.name, 100) || doctor.name, clean(b.specialty, 100) || doctor.specialty,
        clean(b.bio, 500), parseInt(b.fee, 10) || 0, b.active ? 1 : 0, id);
    res.json({ ok: true });
  }));

  app.post('/api/admin/schedules', requireAdmin, wrap(async (req, res) => {
    const b = req.body || {};
    const doctorId = parseInt(b.doctor_id, 10);
    const weekday = parseInt(b.weekday, 10);
    const start = parseInt(b.start_min, 10), end = parseInt(b.end_min, 10), slot = parseInt(b.slot_minutes, 10) || 30;
    if (!(await db.prepare('SELECT 1 FROM doctors WHERE id = ?').get(doctorId))) return res.status(404).json({ error: 'That doctor was not found' });
    if (!(weekday >= 0 && weekday <= 6) || !(start < end) || slot < 5 || slot > 120) return res.status(400).json({ error: 'Those working hours are not valid' });
    const r = await db.prepare('INSERT INTO schedules (doctor_id, weekday, start_min, end_min, slot_minutes) VALUES (?, ?, ?, ?, ?) RETURNING id').run(doctorId, weekday, start, end, slot);
    res.status(201).json({ id: r.lastInsertRowid });
  }));

  app.post('/api/admin/schedules/:id/delete', requireAdmin, wrap(async (req, res) => {
    await db.prepare('DELETE FROM schedules WHERE id = ?').run(parseInt(req.params.id, 10));
    res.json({ ok: true });
  }));

  app.post('/api/admin/timeoff', requireAdmin, wrap(async (req, res) => {
    const b = req.body || {};
    const doctorId = parseInt(b.doctor_id, 10);
    const day = clean(b.day, 10);
    if (!(await db.prepare('SELECT 1 FROM doctors WHERE id = ?').get(doctorId))) return res.status(404).json({ error: 'That doctor was not found' });
    if (!validDay(day)) return res.status(400).json({ error: 'That day is not valid' });
    await db.prepare('INSERT INTO time_off (doctor_id, day) VALUES (?, ?)').run(doctorId, day);
    res.status(201).json({ ok: true });
  }));

  app.post('/api/admin/timeoff/:id/delete', requireAdmin, wrap(async (req, res) => {
    await db.prepare('DELETE FROM time_off WHERE id = ?').run(parseInt(req.params.id, 10));
    res.json({ ok: true });
  }));

  app.get('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
    res.json({
      clinic_name: (await getSetting(db, 'clinic_name')) || '',
      clinic_phone: (await getSetting(db, 'clinic_phone')) || '',
      clinic_address: (await getSetting(db, 'clinic_address')) || '',
      clinic_about: (await getSetting(db, 'clinic_about')) || ''
    });
  }));

  app.post('/api/admin/settings', requireAdmin, wrap(async (req, res) => {
    const b = req.body || {};
    for (const k of ['clinic_name', 'clinic_phone', 'clinic_address', 'clinic_about']) {
      if (k in b) await setSetting(db, k, clean(b[k], 500));
    }
    res.json({ ok: true });
  }));

  app.post('/api/admin/password', requireAdmin, wrap(async (req, res) => {
    const password = String((req.body || {}).password || '');
    if (password.length < 6) return res.status(400).json({ error: 'The password must be at least 6 characters' });
    await setSetting(db, 'admin_password_hash', hashPassword(password));
    res.json({ ok: true });
  }));

  app.get('/api/health', (req, res) => res.json({ ok: true }));

  app.use(express.static(process.env.PUBLIC_DIR || path.join(__dirname, '..', 'public'), { maxAge: '1h', index: 'index.html' }));
  app.use((req, res) => res.status(404).json({ error: 'not found' }));
  // Anything a handler throws ends up here, so a database hiccup answers JSON, not HTML.
  app.use((err, req, res, next) => {
    console.error('[app]', err.message);
    if (res.headersSent) return next(err);
    res.status(500).json({ error: 'Something went wrong, please try again' });
  });
  return app;
}

module.exports = { createApp };
