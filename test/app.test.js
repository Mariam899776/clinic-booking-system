'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { openDb, ready } = require('../src/db');
const { createApp } = require('../src/app');
const { seedIfEmpty } = require('../src/seed');
const { cairoParts, addDays } = require('../src/slots');

let server, base, db, cookie;

process.env.ADMIN_SETUP_TOKEN = 'test-setup-token';

if (!process.env.TEST_DATABASE_URL) {
  console.log('Skipping: set TEST_DATABASE_URL to a throwaway Postgres database to run these tests.');
  process.exit(0);
}
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;

before(async () => {
  db = openDb();
  await db.exec('DROP TABLE IF EXISTS admin_sessions, settings, bookings, time_off, schedules, doctors CASCADE');
  await ready();
  await seedIfEmpty(db);
  const app = createApp(db);
  await new Promise(resolve => { server = app.listen(0, resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => { server.close(); await db.pool.end(); });

async function api(path, opts) {
  const headers = { 'Content-Type': 'application/json' };
  if (cookie) headers.Cookie = cookie;
  const r = await fetch(base + path, {
    method: opts ? (opts.method || 'POST') : 'GET',
    headers, body: opts && opts.body ? JSON.stringify(opts.body) : undefined
  });
  return { status: r.status, data: await r.json().catch(() => ({})), headers: r.headers };
}

async function firstFreeSlot() {
  const docs = (await api('/api/doctors')).data.doctors;
  const doc = docs[0];
  const avail = (await api(`/api/doctors/${doc.id}/availability`)).data;
  const day = avail.days.find(d => d.slots.length);
  return { doc, day: day.day, slot: day.slots[0] };
}

test('clinic info is served', async () => {
  const r = await api('/api/clinic');
  assert.equal(r.status, 200);
  assert.ok(r.data.name.length > 0);
});

test('doctors list is seeded and active only', async () => {
  const r = await api('/api/doctors');
  assert.equal(r.status, 200);
  assert.ok(r.data.doctors.length >= 4);
  assert.ok(r.data.doctors.every(d => d.name && d.specialty && d.fee > 0));
});

test('availability returns days with slots in the future', async () => {
  const { doc, day, slot } = await firstFreeSlot();
  assert.ok(day >= cairoParts().day);
  assert.ok(slot.start_min >= 0 && slot.start_min < 1440);
  assert.ok(/^[0-2][0-9]:[0-5][0-9]$/.test(slot.time));
});

test('booking succeeds and returns a ref', async () => {
  const { doc, day, slot } = await firstFreeSlot();
  const r = await api('/api/bookings', { body: {
    doctor_id: doc.id, day, start_min: slot.start_min,
    patient_name: 'Mariam Test', patient_phone: '01012345678' } });
  assert.equal(r.status, 201);
  assert.match(r.data.ref, /^CLN-[0-9]{6}$/);
});

test('double booking the same slot is rejected with 409', async () => {
  const { doc, day, slot } = await firstFreeSlot();
  const body = { doctor_id: doc.id, day, start_min: slot.start_min,
    patient_name: 'First Patient', patient_phone: '01011111111' };
  const r1 = await api('/api/bookings', { body });
  assert.equal(r1.status, 201);
  const r2 = await api('/api/bookings', { body: { ...body, patient_name: 'Second Patient', patient_phone: '01022222222' } });
  assert.equal(r2.status, 409);
});

test('validation: bad phone and short name rejected', async () => {
  const { doc, day, slot } = await firstFreeSlot();
  let r = await api('/api/bookings', { body: { doctor_id: doc.id, day, start_min: slot.start_min, patient_name: 'Mariam Test', patient_phone: '123' } });
  assert.equal(r.status, 400);
  r = await api('/api/bookings', { body: { doctor_id: doc.id, day, start_min: slot.start_min, patient_name: 'M', patient_phone: '01012345678' } });
  assert.equal(r.status, 400);
});

test('booking outside the two-week window is rejected', async () => {
  const docs = (await api('/api/doctors')).data.doctors;
  const far = addDays(cairoParts().day, 30);
  const r = await api('/api/bookings', { body: { doctor_id: docs[0].id, day: far, start_min: 720, patient_name: 'Mariam Test', patient_phone: '01012345678' } });
  assert.equal(r.status, 400);
});

test('lookup needs matching ref and phone, cancel frees the slot', async () => {
  const { doc, day, slot } = await firstFreeSlot();
  const r = await api('/api/bookings', { body: { doctor_id: doc.id, day, start_min: slot.start_min, patient_name: 'Book Then Cancel', patient_phone: '01033333333' } });
  assert.equal(r.status, 201);
  const ref = r.data.ref;

  let bad = await api('/api/bookings/lookup', { body: { ref, phone: '01099999999' } });
  assert.equal(bad.status, 404);
  const ok = await api('/api/bookings/lookup', { body: { ref, phone: '01033333333' } });
  assert.equal(ok.status, 200);
  assert.equal(ok.data.booking.status, 'confirmed');

  const cancel = await api(`/api/bookings/${ref}/cancel`, { body: { phone: '01033333333' } });
  assert.equal(cancel.status, 200);

  // Slot is free again for someone else.
  const again = await api('/api/bookings', { body: { doctor_id: doc.id, day, start_min: slot.start_min, patient_name: 'Second Booking After Cancel', patient_phone: '01044444444' } });
  assert.equal(again.status, 201);
});

test('admin: first login sets password, wrong password rejected, session works', async () => {
  let r = await api('/api/admin/summary');
  assert.equal(r.status, 401);

  // This test talks to the server from the machine itself, so the first password needs no
  // token. A caller from anywhere else does; that rule is tested on its own below.
  r = await api('/api/admin/login', { body: { password: 'secret1' } });
  assert.equal(r.status, 200);
  assert.equal(r.data.firstRun, true);
  cookie = r.headers.get('set-cookie').split(';')[0];

  r = await api('/api/admin/summary');
  assert.equal(r.status, 200);

  const wrong = await fetch(base + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'wrong-password' }) });
  assert.equal(wrong.status, 401);

  // Once a password exists, the setup token is never needed again.
  const again = await fetch(base + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'secret1' }) });
  assert.equal(again.status, 200);
});

test('admin: change booking status through the lifecycle', async () => {
  const { doc, day, slot } = await firstFreeSlot();
  const r = await api('/api/bookings', { body: { doctor_id: doc.id, day, start_min: slot.start_min, patient_name: 'Status Test', patient_phone: '01055555555' } });
  assert.equal(r.status, 201);
  const list = await api('/api/admin/bookings?day=' + day);
  const b = list.data.bookings.find(x => x.ref === r.data.ref);
  assert.ok(b);

  for (const s of ['arrived', 'no_show', 'confirmed']) {
    const upd = await api(`/api/admin/bookings/${b.id}/status`, { body: { status: s } });
    assert.equal(upd.status, 200);
  }
  const bad = await api(`/api/admin/bookings/${b.id}/status`, { body: { status: 'hacked' } });
  assert.equal(bad.status, 400);
});

test('admin: add doctor, schedule, time off, and settings', async () => {
  let r = await api('/api/admin/doctors', { body: { name: 'Dr. New Test', specialty: 'Orthopedics', bio: 'bio', fee: 350 } });
  assert.equal(r.status, 201);
  const docId = r.data.id;

  r = await api('/api/admin/schedules', { body: { doctor_id: docId, weekday: 6, start_min: 600, end_min: 720, slot_minutes: 30 } });
  assert.equal(r.status, 201);

  r = await api('/api/admin/timeoff', { body: { doctor_id: docId, day: addDays(cairoParts().day, 7) } });
  assert.equal(r.status, 201);

  r = await api('/api/admin/settings', { body: { clinic_phone: '01000000000' } });
  assert.equal(r.status, 200);
  const s = await api('/api/admin/settings');
  assert.equal(s.data.clinic_phone, '01000000000');

  const del = await api('/api/admin/schedules/99999/delete', { body: {} });
  assert.equal(del.status, 200);
});

test('rate limiter kicks in on booking endpoint', async () => {
  const { doc, day } = await firstFreeSlot();
  let last = 0;
  for (let i = 0; i < 25; i++) {
    const r = await api('/api/bookings', { body: { doctor_id: doc.id, day, start_min: -1, patient_name: 'x', patient_phone: 'x' } });
    last = r.status;
    if (last === 429) break;
  }
  assert.equal(last, 429);
});

test('only this machine may create the first admin without the token', () => {
  const { firstAdminAllowed, isLoopback } = require('../src/net');
  assert.equal(isLoopback('127.0.0.1'), true);
  assert.equal(isLoopback('::1'), true);
  assert.equal(isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(isLoopback('203.0.113.9'), false);

  // From the machine itself: no token needed, which is what keeps a local demo working.
  assert.equal(firstAdminAllowed('127.0.0.1', '', ''), true);
  // From anywhere else: only the deployment's token opens the first run.
  assert.equal(firstAdminAllowed('203.0.113.9', '', ''), false);
  assert.equal(firstAdminAllowed('203.0.113.9', 'deploy-token', 'wrong'), false);
  assert.equal(firstAdminAllowed('203.0.113.9', 'deploy-token', 'deploy-token'), true);
});
