'use strict';
// Demo data: one clinic, four doctors, realistic weekly schedules.
async function seedIfEmpty(db) {
  const count = (await db.prepare('SELECT COUNT(*) AS c FROM doctors').get()).c;
  if (count > 0) return false;

  const { setSetting } = require('./db');

  await setSetting(db, 'clinic_name', 'Nour Clinic');
  await setSetting(db, 'clinic_phone', '0100 123 4567');
  await setSetting(db, 'clinic_address', '15 El Gomhoria St, Zagazig, Sharqia');
  await setSetting(db, 'clinic_about', 'A clinic offering internal medicine, pediatrics, dentistry and dermatology consultations. Book online in under a minute, with no phone call.');

  const insertDoctor = db.prepare('INSERT INTO doctors (name, specialty, bio, fee) VALUES (?, ?, ?, ?) RETURNING id');
  const insertSched = db.prepare('INSERT INTO schedules (doctor_id, weekday, start_min, end_min, slot_minutes) VALUES (?, ?, ?, ?, ?)');

  const d1 = (await insertDoctor.run('Dr. Ahmed Sami', 'Internal medicine', 'Consultant in internal medicine, 15 years of experience in digestive, diabetes and blood pressure care.', 250)).lastInsertRowid;
  const d2 = (await insertDoctor.run('Dr. Mona El Kholy', 'Pediatrics', 'Pediatrician and neonatologist, growth follow-up and vaccinations.', 200)).lastInsertRowid;
  const d3 = (await insertDoctor.run('Dr. Karim Fouad', 'Dentistry', 'Dentist: root canal treatment, orthodontics, cleaning and whitening.', 300)).lastInsertRowid;
  const d4 = (await insertDoctor.run('Dr. Heba Radwan', 'Dermatology', 'Dermatology, cosmetic care and laser treatment.', 280)).lastInsertRowid;

  // Sat(6)..Thu(4) evening shifts, Friday off — typical Egyptian clinic week.
  for (const wd of [6, 0, 1, 2, 3, 4]) {
    await insertSched.run(d1, wd, 12 * 60, 16 * 60, 30);
    await insertSched.run(d2, wd, 17 * 60, 21 * 60, 20);
  }
  for (const wd of [6, 1, 3]) await insertSched.run(d3, wd, 13 * 60, 19 * 60, 30);
  for (const wd of [0, 2, 4]) await insertSched.run(d4, wd, 14 * 60, 20 * 60, 30);

  console.log('Seeded demo clinic data.');
  return true;
}
module.exports = { seedIfEmpty };
