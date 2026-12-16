// Who is calling, and whether they may create the first admin password.
//
// A request from this machine may do it with no setup at all, so a fresh clone works out of
// the box. A request from anywhere else needs the deployment's ADMIN_SETUP_TOKEN.
'use strict';
const crypto = require('crypto');

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

function isLoopback(ip) {
  return LOOPBACK.has(String(ip || ''));
}

function firstAdminAllowed(ip, expected, given) {
  if (isLoopback(ip)) return true;
  const e = String(expected || '');
  const g = String(given || '').trim();
  return e.length > 0 && e.length === g.length && crypto.timingSafeEqual(Buffer.from(e), Buffer.from(g));
}

module.exports = { isLoopback, firstAdminAllowed };
