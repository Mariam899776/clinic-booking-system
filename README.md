# CliniCare — appointment booking system for clinics

Full-stack appointment booking system for small clinics, built for the Egyptian market:
English interface, Egyptian phone validation, and a booking flow that takes under a minute.
Patients can still type their name and notes in Arabic, and the clinic's own records keep them as typed.

A patient picks a doctor, sees only the slots that are actually free, books, and gets a
reference number. The clinic manages everything from an admin dashboard: bookings and their
statuses, doctors, working hours, days off, and clinic info.

**Live:** https://clinic-booking-system-ruddy.vercel.app

## Features

**Patient side**
- Browse doctors by specialty with bios and consultation fees
- Live availability: slots are generated from each doctor's weekly schedule, minus booked
  slots, days off, and past times (Africa/Cairo timezone)
- Book in 4 steps, instant confirmation with a `CLN-XXXXXX` reference
- Look up a booking with ref + phone, and cancel it — the slot frees up immediately
- Optional email field: the patient gets an automatic reminder before the appointment
- Fully responsive, works on any phone

**Admin side** (`/admin.html`)
- The first visit sets the admin password, and on a fresh deployment that first password is
  only accepted together with the `ADMIN_SETUP_TOKEN` environment variable, unless the request
  comes from the machine itself (a clone run locally), so the first visitor from the internet
  cannot claim the dashboard (PBKDF-style scrypt hash; the password is never stored
  in plain text). Later logins only ask for the password.
- Dashboard: today's bookings, upcoming, totals
- All bookings with day/status filters; move a booking through its lifecycle:
  confirmed → arrived / no-show / cancelled
- Manage doctors (add, edit, temporarily disable), weekly schedules (day, from–to, visit
  length), and one-off days off
- Edit clinic name, phone, address, and the public about text
- Change the admin password

**Engineering**
- Double-booking is impossible by construction: a partial unique index on
  `(doctor_id, day, start_min)` over non-cancelled bookings, plus an availability
  re-check inside the request — tested with a race test
- Per-IP rate limiting on booking and login endpoints
- Security headers: CSP (no inline scripts/styles), X-Frame-Options, nosniff
- httpOnly, SameSite=Strict admin session cookies
- Input validation on every endpoint; clear English error messages
- Reminder worker: every 5 minutes finds confirmed bookings in the next 24 hours and emails
  a reminder (Gmail SMTP via env vars; without them it runs in log-only mode, so the demo
  costs nothing)
- gzip compression, long-lived caching for static assets, sessions stored in the database

## Tech stack

| Layer | Choice |
|---|---|
| Backend | Node.js 20+, Express 4 |
| Database | Postgres (Neon, free tier), with a unique index that makes double booking impossible |
| Frontend | Vanilla HTML/CSS/JS, left-to-right, no framework |
| Email | Nodemailer (optional, env-configured) |
| Tests | node:test + fetch against a live server, 12 tests |

## Data model

```
doctors    (id, name, specialty, bio, fee, active)
schedules  (id, doctor_id → doctors, weekday 0-6, start_min, end_min, slot_minutes)
time_off   (id, doctor_id → doctors, day)
bookings   (id, ref UNIQUE, doctor_id → doctors, day, start_min,
            patient_name, patient_phone, patient_email, notes,
            status ∈ confirmed|arrived|cancelled|no_show, reminded_at, created_at)
  UNIQUE INDEX (doctor_id, day, start_min) WHERE status != 'cancelled'
settings   (key, value)          -- clinic info, admin password hash
admin_sessions (token, created_at, expires_at)
```

## API

Public:
- `GET  /api/clinic` — clinic info
- `GET  /api/doctors` — active doctors
- `GET  /api/doctors/:id/availability` — next bookable days with free slots
- `POST /api/bookings` — create a booking (`201` + ref, `409` if the slot is gone)
- `POST /api/bookings/lookup` — find a booking by ref + phone
- `POST /api/bookings/:ref/cancel` — cancel by ref + phone

Admin (cookie session):
- `POST /api/admin/login` — first call sets the password (needs `setup_token` matching `ADMIN_SETUP_TOKEN`), later calls just log in
- `GET  /api/admin/summary` · `GET /api/admin/bookings?day=&status=`
- `POST /api/admin/bookings/:id/status`
- `GET|POST /api/admin/doctors` · `POST /api/admin/doctors/:id`
- `POST /api/admin/schedules` · `POST /api/admin/schedules/:id/delete`
- `POST /api/admin/timeoff` · `POST /api/admin/timeoff/:id/delete`
- `GET|POST /api/admin/settings` · `POST /api/admin/password`

## Run locally

```bash
npm install
npm start          # http://localhost:3000 — admin at /admin.html
npm test           # slots, booking race, auth, admin CRUD, rate limit (needs TEST_DATABASE_URL)
```

Environment variables:
- `DATABASE_URL` — Postgres connection string (required)
- `PORT` (default 3000)
- `ADMIN_SETUP_TOKEN` — needed once on a deployment, to create the first admin password
- `GMAIL_USER`, `GMAIL_APP_PASSWORD`, `NOTIFY_FROM` — enable real email reminders

## Deployment

Deployed on Vercel against a free Neon Postgres database. `npm start` runs the server locally
with `DATABASE_URL` set, and the deployment runs the same Express app as a function. The
schema and the demo clinic are created on the first request, so a fresh database needs no
manual setup.

## Design decisions worth talking about

- **Minutes-from-midnight** for slots (`start_min`) keeps comparisons and the unique index
  trivial, and sidesteps timezone bugs; Cairo local time is resolved with `Intl` only at
  the edges.
- **Availability is recomputed, never stored** — there is no "slots table" to drift out of
  sync with bookings.
- **The unique partial index is the safety net**, the in-request availability check is the
  UX; even if two requests race past the check, the database rejects the second insert.
- **First-run password** pattern means no default credentials exist anywhere, and the first password needs the deployment's `ADMIN_SETUP_TOKEN`.

## Screenshots

| Home | Mobile | Admin login |
|---|---|---|
| ![home](screenshots/home.png) | ![mobile](screenshots/mobile.png) | ![admin](screenshots/admin-login.png) |

## Roadmap

- WhatsApp reminders via the WhatsApp Business API
- Patient accounts with booking history
- Per-doctor analytics (busiest days, no-show rate)
- Multi-clinic tenancy

## Tests

```bash
npm test
```

The suite covers booking, the slot rules, double booking and the admin routes.

## How this was built

I chose the idea, wrote the requirements and decided what shipped.
An AI assistant wrote a large part of the code with me, including most of the first drafts.
I reviewed every file, ran the app and the tests, and fixed what broke.
When something did not match what I wanted, I changed it or had it redone.
The limits above are things I ran into while testing, not guesses.
