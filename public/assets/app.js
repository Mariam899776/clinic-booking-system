'use strict';
const $ = s => document.querySelector(s);
const state = { doctors: [], doctor: null, availability: null, day: null, slot: null };

// Everything that comes from the database (doctor names, the clinic info, a booking
// made on another phone) is escaped before it goes into the page, so a name that
// contains markup shows up as text instead of becoming part of the page.
const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g,
  (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const WD = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
const STATUS_AR = { confirmed: 'مؤكد', arrived: 'وصل', cancelled: 'ملغي', no_show: 'محضرش' };

async function api(url, opts) {
  const r = await fetch(url, opts ? { method: opts.method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(opts.body || {}) } : undefined);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error || 'حصل خطأ، جرّب تاني');
  return data;
}

function showError(msg) {
  const el = $('#formError');
  el.textContent = msg;
  el.classList.remove('hidden');
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  setTimeout(() => el.classList.add('hidden'), 5000);
}

function gotoStep(n) {
  document.querySelectorAll('.step').forEach(s => {
    const k = +s.dataset.step;
    s.classList.toggle('active', k === n);
    s.classList.toggle('done', k < n);
  });
  for (let i = 1; i <= 4; i++) $('#pane' + i).classList.toggle('hidden', i !== n);
  $('#formError').classList.add('hidden');
}

async function init() {
  const [clinic, docs] = await Promise.all([api('/api/clinic'), api('/api/doctors')]);
  $('#clinicName').textContent = clinic.name;
  document.title = `${clinic.name} — احجز ميعادك أونلاين`;
  if (clinic.about) $('#clinicAbout').textContent = clinic.about;
  $('#clinicMeta').innerHTML = [clinic.address && '📍 ' + esc(clinic.address), clinic.phone && '📞 ' + esc(clinic.phone)].filter(Boolean).join('<br>');
  $('#footerInfo').innerHTML = `${esc(clinic.name)} — ${esc(clinic.address || '')} ${clinic.phone ? '— ' + esc(clinic.phone) : ''}<br>اتعمل بـ CliniCare، نظام حجز مواعيد للعيادات`;

  state.doctors = docs.doctors;
  const grid = $('#doctorsGrid');
  grid.innerHTML = '';
  for (const d of state.doctors) {
    const card = document.createElement('div');
    card.className = 'doctor-card';
    card.innerHTML = `<span class="doctor-spec">${esc(d.specialty)}</span>
      <div class="doctor-name">${esc(d.name)}</div>
      <div class="doctor-bio">${esc(d.bio || '')}</div>
      <div class="doctor-fee">الكشف: ${esc(d.fee)} جنيه</div>
      <button class="btn btn-primary btn-small">احجز معاه</button>`;
    card.querySelector('button').onclick = () => { selectDoctor(d); document.querySelector('#book').scrollIntoView({ behavior: 'smooth' }); };
    grid.appendChild(card);
  }

  const sel = $('#doctorSelect');
  sel.innerHTML = '';
  for (const d of state.doctors) {
    const el = document.createElement('div');
    el.className = 'doctor-option';
    el.innerHTML = `<div class="dn">${esc(d.name)}</div><div class="ds">${esc(d.specialty)} — الكشف ${esc(d.fee)} جنيه</div>`;
    el.onclick = () => selectDoctor(d);
    el.dataset.id = d.id;
    sel.appendChild(el);
  }
}

function selectDoctor(d) {
  state.doctor = d; state.day = null; state.slot = null; state.availability = null;
  document.querySelectorAll('.doctor-option').forEach(el => el.classList.toggle('selected', +el.dataset.id === d.id));
  $('#toStep2').disabled = false;
  $('#toStep3').disabled = true;
  $('#slotsGrid').innerHTML = '<p class="muted">اختار يوم الأول</p>';
  $('#daysRow').innerHTML = '';
}

async function loadAvailability() {
  const data = await api(`/api/doctors/${state.doctor.id}/availability`);
  state.availability = data.days;
  const row = $('#daysRow');
  row.innerHTML = '';
  if (!data.days.length) { row.innerHTML = '<p class="muted">مفيش مواعيد متاحة في الأسبوعين الجايين</p>'; return; }
  for (const d of data.days) {
    const date = new Date(d.day + 'T12:00:00Z');
    const chip = document.createElement('button');
    chip.className = 'day-chip' + (d.slots.length ? '' : ' empty');
    chip.innerHTML = `${WD[date.getUTCDay()]}<small>${d.day}</small>`;
    if (d.slots.length) chip.onclick = () => selectDay(d, chip);
    row.appendChild(chip);
  }
}

function selectDay(d, chip) {
  state.day = d.day; state.slot = null;
  document.querySelectorAll('.day-chip').forEach(c => c.classList.remove('selected'));
  chip.classList.add('selected');
  const grid = $('#slotsGrid');
  grid.innerHTML = '';
  for (const s of d.slots) {
    const el = document.createElement('button');
    el.className = 'slot-chip';
    el.textContent = s.label;
    el.onclick = () => {
      state.slot = s;
      document.querySelectorAll('.slot-chip').forEach(c => c.classList.remove('selected'));
      el.classList.add('selected');
      $('#toStep3').disabled = false;
    };
    grid.appendChild(el);
  }
}

$('#toStep2').onclick = async () => { try { await loadAvailability(); gotoStep(2); } catch (e) { showError(e.message); } };
$('#backTo1').onclick = () => gotoStep(1);
$('#toStep3').onclick = () => {
  $('#bookingSummary').textContent = `${state.doctor.name} (${state.doctor.specialty}) — يوم ${state.day} الساعة ${state.slot.label} — الكشف ${state.doctor.fee} جنيه`;
  gotoStep(3);
};
$('#backTo2').onclick = () => gotoStep(2);

$('#confirmBtn').onclick = async () => {
  const body = {
    doctor_id: state.doctor.id, day: state.day, start_min: state.slot.start_min,
    patient_name: $('#pName').value, patient_phone: $('#pPhone').value,
    patient_email: $('#pEmail').value, notes: $('#pNotes').value
  };
  try {
    const r = await api('/api/bookings', { body });
    $('#successBox').innerHTML = `<div class="check">✅</div>
      <h3>حجزك اتأكد</h3>
      <p>مع ${esc(r.doctor)} يوم ${esc(r.day)} الساعة ${esc(r.time)} — الكشف ${esc(r.fee)} جنيه</p>
      <div class="ref">${esc(r.ref)}</div>
      <p>خد سكرينشوت أو سجّل رقم الحجز — هتحتاجه لو حبيت تتابع أو تلغي الحجز.<br>ولو كتبت إيميلك هيوصلك تذكير قبل المعاد.</p>`;
    gotoStep(4);
  } catch (e) { showError(e.message); }
};

$('#newBookingBtn').onclick = () => location.reload();

$('#trackBtn').onclick = async () => {
  const out = $('#trackResult');
  out.innerHTML = '';
  try {
    const r = await api('/api/bookings/lookup', { body: { ref: $('#tRef').value, phone: $('#tPhone').value } });
    const b = r.booking;
    const div = document.createElement('div');
    div.className = 'track-result';
    div.innerHTML = `<strong>${esc(b.patient_name)}</strong> — ${esc(b.doctor)} (${esc(b.specialty)})<br>
      يوم ${esc(b.day)} الساعة ${esc(b.time)}<br>
      الحالة: <span class="status-pill status-${esc(b.status)}">${esc(STATUS_AR[b.status] || b.status)}</span>
      <div style="margin-top:12px"></div>`;
    if (b.status === 'confirmed') {
      const btn = document.createElement('button');
      btn.className = 'btn btn-danger btn-small';
      btn.textContent = 'إلغاء الحجز';
      btn.onclick = async () => {
        if (!confirm('متأكد إنك عايز تلغي الحجز؟')) return;
        try {
          await api(`/api/bookings/${b.ref}/cancel`, { body: { phone: $('#tPhone').value } });
          div.querySelector('.status-pill').className = 'status-pill status-cancelled';
          div.querySelector('.status-pill').textContent = 'ملغي';
          btn.remove();
        } catch (e) { alert(e.message); }
      };
      div.appendChild(btn);
    }
    out.appendChild(div);
  } catch (e) { out.innerHTML = `<div class="form-error">${esc(e.message)}</div>`; }
};

init().catch(e => showError(e.message));
