'use strict';
const $ = s => document.querySelector(s);
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const STATUS_EN = { confirmed: 'Confirmed', arrived: 'Arrived', cancelled: 'Cancelled', no_show: 'No-show' };

async function api(url, opts) {
  const r = await fetch(url, opts ? { method: opts.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body || {}) } : undefined);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'Something went wrong');
  return data;
}
function toast(msg) {
  const t = document.createElement('div');
  t.className = 'toast'; t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2500);
}
function esc(s) {
  const d = document.createElement('div');
  d.textContent = s == null ? '' : String(s);
  // textContent covers & < >; the quotes matter because the same helper fills
  // data- attributes, where an unescaped quote would end the attribute early.
  return d.innerHTML.replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function minsToTime(v) { return `${String(Math.floor(v / 60)).padStart(2, '0')}:${String(v % 60).padStart(2, '0')}`; }
function timeToMins(v) { const [h, m] = v.split(':').map(Number); return h * 60 + m; }

$('#loginBtn').onclick = async () => {
  try {
    const r = await api('/api/admin/login', { body: { password: $('#adminPass').value, setup_token: ($('#setupToken') || {}).value || '' } });
    $('#loginCard').classList.add('hidden');
    $('#adminLayout').classList.remove('hidden');
    if (r.firstRun) toast('Admin password set — keep it safe');
    loadAll();
  } catch (e) {
    const el = $('#loginError'); el.textContent = e.message; el.classList.remove('hidden');
    // A fresh deployment needs its setup token with the first password.
    if (String(e.message).includes('ADMIN_SETUP_TOKEN')) $('#setupToken').classList.remove('hidden');
  }
};
$('#adminPass').addEventListener('keydown', e => { if (e.key === 'Enter') $('#loginBtn').click(); });

$('#logoutLink').onclick = async e => {
  e.preventDefault();
  await api('/api/admin/logout', { body: {} }).catch(() => {});
  location.reload();
};

document.querySelectorAll('.admin-side button').forEach(btn => {
  btn.onclick = () => {
    document.querySelectorAll('.admin-side button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    document.querySelectorAll('.admin-view').forEach(v => v.classList.add('hidden'));
    $('#view-' + btn.dataset.view).classList.remove('hidden');
  };
});

function bookingsTable(rows, withActions) {
  if (!rows.length) return '<p class="muted">No bookings</p>';
  let html = `<table class="data"><thead><tr>
    <th>Ref</th><th>Patient</th><th>Mobile</th><th>Doctor</th><th>Day</th><th>Time</th><th>Status</th><th>Booked at</th>${withActions ? '<th>Change status</th>' : ''}
  </tr></thead><tbody>`;
  for (const b of rows) {
    html += `<tr>
      <td dir="ltr">${esc(b.ref)}</td><td>${esc(b.patient_name)}</td><td dir="ltr">${esc(b.patient_phone)}</td>
      <td>${esc(b.doctor_name)}</td><td>${esc(b.day)}</td><td>${esc(b.time)}</td>
      <td><span class="status-pill status-${b.status}">${STATUS_EN[b.status] || b.status}</span></td>
      <td>${(b.created_at || '').slice(0, 16).replace('T', ' ')}</td>`;
    if (withActions) {
      html += '<td>';
      for (const s of ['confirmed', 'arrived', 'cancelled', 'no_show']) {
        if (s !== b.status) html += `<button class="btn btn-ghost btn-small" data-id="${b.id}" data-status="${s}">${STATUS_EN[s]}</button> `;
      }
      html += '</td>';
    }
    html += '</tr>';
  }
  return html + '</tbody></table>';
}

async function loadDashboard() {
  const s = await api('/api/admin/summary');
  $('#stToday').textContent = s.today;
  $('#stUpcoming').textContent = s.upcoming;
  $('#stTotal').textContent = s.total;
  $('#stDoctors').textContent = s.doctors;
  const r = await api('/api/admin/bookings?day=' + s.todayDay);
  $('#todayTable').innerHTML = bookingsTable(r.bookings, true);
  bindStatusButtons($('#todayTable'));
}

async function loadBookings() {
  const day = $('#fDay').value, status = $('#fStatus').value;
  const q = new URLSearchParams();
  if (day) q.set('day', day);
  if (status) q.set('status', status);
  const r = await api('/api/admin/bookings?' + q.toString());
  $('#bookingsTable').innerHTML = bookingsTable(r.bookings, true);
  bindStatusButtons($('#bookingsTable'));
}
function bindStatusButtons(root) {
  root.querySelectorAll('button[data-status]').forEach(btn => {
    btn.onclick = async () => {
      try {
        await api(`/api/admin/bookings/${btn.dataset.id}/status`, { body: { status: btn.dataset.status } });
        toast('Saved');
        loadBookings(); loadDashboard();
      } catch (e) { toast(e.message); }
    };
  });
}
$('#applyFilters').onclick = loadBookings;
$('#clearFilters').onclick = () => { $('#fDay').value = ''; $('#fStatus').value = ''; loadBookings(); };

async function loadDoctorsAdmin() {
  const r = await api('/api/admin/doctors');
  let html = '';
  for (const d of r.doctors) {
    const scheds = r.schedules.filter(s => s.doctor_id === d.id)
      .map(s => `<span class="tag">${WD[s.weekday]} ${minsToTime(s.start_min)}–${minsToTime(s.end_min)} (${s.slot_minutes} min) <a href="#" data-sched-del="${s.id}">✕</a></span>`).join(' ');
    const offs = r.time_off.filter(o => o.doctor_id === d.id)
      .map(o => `<span class="tag">Day off ${o.day} <a href="#" data-off-del="${o.id}">✕</a></span>`).join(' ');
    html += `<div style="border:1px solid var(--line);border-radius:10px;padding:14px;margin-bottom:12px">
      <strong>${esc(d.name)}</strong> — ${esc(d.specialty)} — fee ${d.fee} EGP
      ${d.active ? '' : '<span class="tag">Paused</span>'}
      <button class="btn btn-ghost btn-small" data-toggle-doc="${d.id}" data-active="${d.active}" data-name="${esc(d.name)}" data-spec="${esc(d.specialty)}" data-bio="${esc(d.bio)}" data-fee="${d.fee}">${d.active ? 'Pause' : 'Activate'}</button>
      <div style="margin-top:8px">${scheds || '<span class="muted">No hours set</span>'}</div>
      ${offs ? `<div style="margin-top:6px">${offs}</div>` : ''}
    </div>`;
  }
  $('#doctorsAdmin').innerHTML = html || '<p class="muted">No doctors</p>';
  for (const sel of ['#sDoctor', '#oDoctor']) {
    $(sel).innerHTML = r.doctors.map(d => `<option value="${d.id}">${esc(d.name)}</option>`).join('');
  }
  document.querySelectorAll('[data-sched-del]').forEach(a => a.onclick = async e => {
    e.preventDefault();
    await api(`/api/admin/schedules/${a.dataset.schedDel}/delete`, { body: {} });
    toast('Deleted'); loadDoctorsAdmin();
  });
  document.querySelectorAll('[data-off-del]').forEach(a => a.onclick = async e => {
    e.preventDefault();
    await api(`/api/admin/timeoff/${a.dataset.offDel}/delete`, { body: {} });
    toast('Deleted'); loadDoctorsAdmin();
  });
  document.querySelectorAll('[data-toggle-doc]').forEach(btn => btn.onclick = async () => {
    await api(`/api/admin/doctors/${btn.dataset.toggleDoc}`, { body: {
      name: btn.dataset.name, specialty: btn.dataset.spec, bio: btn.dataset.bio,
      fee: +btn.dataset.fee, active: btn.dataset.active === '1' ? 0 : 1 } });
    toast('Saved'); loadDoctorsAdmin();
  });
}

$('#addDoctor').onclick = async () => {
  try {
    await api('/api/admin/doctors', { body: { name: $('#dName').value, specialty: $('#dSpec').value, bio: $('#dBio').value, fee: +$('#dFee').value || 0 } });
    toast('Added'); $('#dName').value = $('#dSpec').value = $('#dBio').value = $('#dFee').value = '';
    loadDoctorsAdmin(); loadDashboard();
  } catch (e) { toast(e.message); }
};
$('#addSched').onclick = async () => {
  try {
    if (!$('#sStart').value || !$('#sEnd').value) throw new Error('Pick a time');
    await api('/api/admin/schedules', { body: { doctor_id: +$('#sDoctor').value, weekday: +$('#sWeekday').value, start_min: timeToMins($('#sStart').value), end_min: timeToMins($('#sEnd').value), slot_minutes: +$('#sSlot').value || 30 } });
    toast('Added'); loadDoctorsAdmin();
  } catch (e) { toast(e.message); }
};
$('#addOff').onclick = async () => {
  try {
    if (!$('#oDay').value) throw new Error('Pick a day');
    await api('/api/admin/timeoff', { body: { doctor_id: +$('#oDoctor').value, day: $('#oDay').value } });
    toast('Added'); loadDoctorsAdmin();
  } catch (e) { toast(e.message); }
};

async function loadSettings() {
  const s = await api('/api/admin/settings');
  $('#cName').value = s.clinic_name; $('#cPhone').value = s.clinic_phone;
  $('#cAddress').value = s.clinic_address; $('#cAbout').value = s.clinic_about;
}
$('#saveSettings').onclick = async () => {
  try {
    await api('/api/admin/settings', { body: { clinic_name: $('#cName').value, clinic_phone: $('#cPhone').value, clinic_address: $('#cAddress').value, clinic_about: $('#cAbout').value } });
    toast('Saved');
  } catch (e) { toast(e.message); }
};
$('#changePass').onclick = async () => {
  try {
    await api('/api/admin/password', { body: { password: $('#newPass').value } });
    $('#newPass').value = '';
    toast('Password changed');
  } catch (e) { toast(e.message); }
};

function loadAll() {
  loadDashboard().catch(e => toast(e.message));
  loadBookings().catch(e => toast(e.message));
  loadDoctorsAdmin().catch(e => toast(e.message));
  loadSettings().catch(e => toast(e.message));
}

// Already logged in?
api('/api/admin/summary').then(() => {
  $('#loginCard').classList.add('hidden');
  $('#adminLayout').classList.remove('hidden');
  loadAll();
}).catch(() => {});
