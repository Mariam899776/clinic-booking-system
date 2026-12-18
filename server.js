'use strict';
const express = require('express');
const { createApp } = require('./src/app');
const { openDb, ready } = require('./src/db');
const { seedIfEmpty } = require('./src/seed');
const { startReminderWorker, reminderSweep } = require('./src/email');

const PORT = process.env.PORT || 3000;

const db = openDb();
const inner = createApp(db);

// The schema is created and the demo clinic filled in once per cold start. Every request
// waits on the same promise, so only the first one after a deployment pays for it.
let initPromise = null;
function init() {
  if (!initPromise) {
    initPromise = (async () => {
      await ready();
      await seedIfEmpty(db);
    })().catch((err) => {
      initPromise = null; // let the next request try again
      throw err;
    });
  }
  return initPromise;
}

const app = express();
app.use((req, res, next) => { init().then(() => next()).catch(next); });
app.use((req, res, next) => { reminderSweep(db); next(); });
app.use(inner);

// On a laptop the app is its own server; on a host that runs functions the same app is
// exported and the host calls it per request.
if (require.main === module) {
  app.listen(PORT, () => console.log(`CliniCare listening on port ${PORT}`));
  // The reminder timer waits for the schema, so a fresh database does not log a missing table.
  init().then(() => startReminderWorker(db)).catch((err) => console.error('[startup]', err.message));
}

module.exports = app;
module.exports.app = app;
module.exports.default = app;
