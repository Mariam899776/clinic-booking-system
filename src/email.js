'use strict';
// Appointment reminders by email.
// Works only when SMTP env vars are set (GMAIL_USER / GMAIL_APP_PASSWORD / NOTIFY_FROM).
// Without them the worker runs in "log only" mode, which keeps the demo free.

let transporter = null;
function getTransporter() {
  if (transporter) return transporter;
  const user = process.env.GMAIL_USER;
  const pass = process.env.GMAIL_APP_PASSWORD;
  if (!user || !pass) return null;
  const nodemailer = require('nodemailer');
  transporter = nodemailer.createTransport({
    service: 'gmail', auth: { user, pass }
  });
  return transporter;
}

function sendReminder(booking, doctorName, clinicName) {
  const t = getTransporter();
  const subject = `Reminder: your appointment at ${clinicName}`;
  const text = [
    `Hello ${booking.patient_name},`,
    ``,
    `This is a reminder of your appointment today at ${booking.time_label} with ${doctorName} at ${clinicName}.`,
    `Booking number: ${booking.ref}`,
    ``,
    `If you need to cancel or change the time, call the clinic or use the booking number on the "Track your booking" page.`
  ].join('\n');
  if (!t || !booking.patient_email) {
    console.log(`[reminder] (log only) to=${booking.patient_email || 'no-email'} ref=${booking.ref}`);
    return Promise.resolve({ sent: false });
  }
  return t.sendMail({
    from: process.env.NOTIFY_FROM || process.env.GMAIL_USER,
    to: booking.patient_email, subject, text
  }).then(() => ({ sent: true }));
}

function toLocal(d) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(d);
  const g = k => p.find(x => x.type === k).value;
  return `${g('year')}-${g('month')}-${g('day')}T${g('hour') === '24' ? '00' : g('hour')}:${g('minute')}`;
}

// Every few minutes: find confirmed bookings happening in the next 24 hours
// that have not been reminded yet, and send/mark them.
async function tick(db) {
  try {
    const { fmtTime } = require('./slots');
    const now = new Date();
    const horizon = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const rows = await db.prepare(`
      SELECT b.*, d.name AS doctor_name FROM bookings b
      JOIN doctors d ON d.id = b.doctor_id
      WHERE b.status = 'confirmed' AND b.reminded_at IS NULL
        AND (b.day || 'T' || lpad((b.start_min / 60)::int::text, 2, '0') || ':' || lpad((b.start_min % 60)::text, 2, '0'))
            BETWEEN ? AND ?`).all(toLocal(now), toLocal(horizon));
    const clinic = (await require('./db').getSetting(db, 'clinic_name')) || 'the clinic';
    for (const b of rows) {
      b.time_label = fmtTime(b.start_min);
      try {
        await sendReminder(b, b.doctor_name, clinic);
        await db.prepare('UPDATE bookings SET reminded_at = ? WHERE id = ?').run(new Date().toISOString(), b.id);
      } catch (e) {
        console.error('[reminder] failed', e.message);
      }
    }
  } catch (e) { console.error('[reminder] tick error', e.message); }
}

// On a laptop this runs on a timer. On a host that only runs the app when a request comes
// in, there is no timer to keep, so the same work is done at most once every ten minutes by
// whichever request happens to arrive first.
let lastRun = 0;
function reminderSweep(db, minGapMs = 10 * 60 * 1000) {
  const now = Date.now();
  if (now - lastRun < minGapMs) return;
  lastRun = now;
  tick(db).catch(() => {});
}

function startReminderWorker(db) {
  tick(db);
  return setInterval(() => tick(db), 5 * 60 * 1000);
}

module.exports = { sendReminder, startReminderWorker, reminderSweep, tick };
