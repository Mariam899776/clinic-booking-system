'use strict';
// Demo data: one clinic, four doctors, realistic weekly schedules.
async function seedIfEmpty(db) {
  const count = (await db.prepare('SELECT COUNT(*) AS c FROM doctors').get()).c;
  if (count > 0) return false;

  const { setSetting } = require('./db');

  await setSetting(db, 'clinic_name', 'عيادة النور');
  await setSetting(db, 'clinic_phone', '0100 123 4567');
  await setSetting(db, 'clinic_address', '١٥ شارع الجمهورية، الزقازيق، الشرقية');
  await setSetting(db, 'clinic_about', 'عيادة متخصصة بتقدم كشف في الباطنة والأطفال والأسنان والجلدية. احجز ميعادك أونلاين في أقل من دقيقة من غير ما تحتاج تتصل.');

  const insertDoctor = db.prepare('INSERT INTO doctors (name, specialty, bio, fee) VALUES (?, ?, ?, ?) RETURNING id');
  const insertSched = db.prepare('INSERT INTO schedules (doctor_id, weekday, start_min, end_min, slot_minutes) VALUES (?, ?, ?, ?, ?)');

  const d1 = (await insertDoctor.run('د. أحمد سامي', 'باطنة', 'استشاري باطنة، خبرة ١٥ سنة في أمراض الجهاز الهضمي والسكر والضغط.', 250)).lastInsertRowid;
  const d2 = (await insertDoctor.run('د. منى الخولي', 'أطفال', 'أخصائية طب الأطفال وحديثي الولادة، متابعة النمو والتطعيمات.', 200)).lastInsertRowid;
  const d3 = (await insertDoctor.run('د. كريم فؤاد', 'أسنان', 'طبيب أسنان، حشو عصب وتقويم وتنظيف وتبييض.', 300)).lastInsertRowid;
  const d4 = (await insertDoctor.run('د. هبة رضوان', 'جلدية', 'أخصائية الأمراض الجلدية والتجميل والليزر.', 280)).lastInsertRowid;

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
