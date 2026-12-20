'use strict';
// Slot generation and Cairo-time helpers.

function cairoParts(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hour12: false, weekday: 'short'
  });
  const parts = {};
  for (const p of fmt.formatToParts(date)) parts[p.type] = p.value;
  return {
    day: `${parts.year}-${parts.month}-${parts.day}`,
    minutes: (parseInt(parts.hour, 10) % 24) * 60 + parseInt(parts.minute, 10),
    weekday: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday)
  };
}

function addDays(dayStr, n) {
  const d = new Date(dayStr + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function fmtTime(min) {
  const h24 = Math.floor(min / 60), m = min % 60;
  const suffix = h24 < 12 ? 'AM' : 'PM';
  let h = h24 % 12; if (h === 0) h = 12;
  return `${h}:${String(m).padStart(2, '0')} ${suffix}`;
}

function isoTime(min) {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}

// Generate bookable slots for a doctor on a given day.
// rows: schedule rows for that weekday; bookedSet: Set of start_min already taken;
// now: {day, minutes} in Cairo to drop past slots.
function generateSlots(rows, bookedSet, day, now) {
  const slots = [];
  for (const r of rows) {
    const step = r.slot_minutes || 30;
    for (let t = r.start_min; t + step <= r.end_min; t += step) {
      if (bookedSet.has(t)) continue;
      if (day === now.day && t <= now.minutes) continue;
      slots.push({ start_min: t, time: isoTime(t), label: fmtTime(t) });
    }
  }
  slots.sort((a, b) => a.start_min - b.start_min);
  return slots;
}

module.exports = { cairoParts, addDays, fmtTime, isoTime, generateSlots };
