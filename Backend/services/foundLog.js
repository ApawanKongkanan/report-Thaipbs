// ==========================================
// ข้อมูลการพบตัว (ตาราง Found_Log ผูกกับ StatusLog ของสถานะ "พบเจอ - ปลอดภัย" / "พบเจอ - เสียชีวิต")
// - ตรวจข้อมูลจากฟอร์ม / บันทึกใน transaction เดียวกับการเปลี่ยนสถานะ
// - ฐานข้อมูลที่ยังไม่ได้รัน database/migrate_found_log.sql จะไม่มีตารางนี้
//   → หน้ารายการเคสยังทำงานได้ (ไม่ JOIN) และปุ่ม "พบเจอ" จะแจ้งให้รัน migration
// ==========================================
const { sql } = require('../config/db');
const { HttpError } = require('../utils/httpError');
const v = require('../utils/validators');

// ตัวเลือกบนหน้าเว็บ (กรอก "อื่นๆ" เองได้ ยาวไม่เกิน 100 ตัวอักษร)
const FOUND_CONDITIONS_SAFE = ['ปลอดภัย ไม่บาดเจ็บ', 'บาดเจ็บเล็กน้อย', 'บาดเจ็บ/เจ็บป่วย ส่งโรงพยาบาล', 'ต้องได้รับการดูแลด้านสุขภาพจิต/สมองเสื่อม'];
const FOUND_CONDITION_DEAD = 'เสียชีวิต';
const FOUND_BY = ['ญาติ/ครอบครัว', 'เจ้าหน้าที่ตำรวจ', 'มูลนิธิ/อาสาสมัคร', 'ประชาชนแจ้งเบาะแส', 'โรงพยาบาล/หน่วยงานรัฐ', 'กลับบ้านเอง'];

// คอลัมน์ที่ส่งให้หน้าเว็บ (ใช้ใน SELECT ของรายการ/รายละเอียดเคส)
const FOUND_COLUMNS = [
  'found_date', 'found_time', 'found_place', 'found_subdistrict', 'found_district',
  'found_province', 'found_condition', 'found_by', 'found_detail',
];

// ---- ตรวจว่ามีตาราง Found_Log หรือยัง (จำผลไว้ ถ้ายังไม่มีจะตรวจใหม่ทุก 60 วินาที เผื่อเพิ่งรัน migration) ----
let tableKnown = null;
let checkedAt = 0;
async function hasFoundLogTable(pool) {
  if (tableKnown === true) return true;
  if (tableKnown === false && Date.now() - checkedAt < 60000) return false;
  const r = await pool.request().query("SELECT OBJECT_ID('dbo.Found_Log', 'U') AS id;");
  tableKnown = Boolean(r.recordset[0] && r.recordset[0].id);
  checkedAt = Date.now();
  return tableKnown;
}
function resetFoundLogTableCache() { tableKnown = null; checkedAt = 0; }

// OUTER APPLY สำหรับต่อท้าย FROM dbo.MissingCase c — ใช้ข้อมูลการพบ "ครั้งล่าสุด"
// และแนบเฉพาะเคสที่ยังอยู่ในสถานะพบ/ปิด (เคสที่กลับมาค้นหาอีกครั้งจะไม่ถือว่าพบแล้ว)
function foundApplySql(closedListSql) {
  return `
    OUTER APPLY (
      SELECT TOP (1) f.*
      FROM dbo.Found_Log f
      JOIN dbo.StatusLog sl ON sl.log_id = f.log_id
      WHERE sl.case_id = c.case_id AND c.case_latest_status IN (${closedListSql})
      ORDER BY f.log_id DESC
    ) fd`;
}
const FOUND_SELECT_SQL = FOUND_COLUMNS.map((col) => `fd.${col}`).join(', ');

// ---- ตรวจข้อมูลจากฟอร์ม ----
function limited(value, max, label) {
  const s = v.text(value);
  if (s && s.length > max) throw new HttpError(400, `${label}ยาวเกิน ${max} ตัวอักษร`);
  return s || null;
}

function todayInBangkok() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
}

/**
 * body: { found_date, found_time, found_place, found_subdistrict, found_district, found_province,
 *         found_condition, found_by, found_detail }
 * dead = true → สภาพเมื่อพบเป็น "เสียชีวิต" เสมอ
 * lastSeenDate = 'YYYY-MM-DD' หรือ null (วันที่พบต้องไม่ก่อนวันที่หาย)
 */
function parseFoundForm(body, { dead, lastSeenDate }) {
  const b = body && typeof body === 'object' ? body : {};
  const dateText = v.text(b.found_date);
  if (!dateText) throw new HttpError(400, 'กรุณาระบุวันที่พบตัว');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateText) || v.optionalDate(dateText) === undefined) {
    throw new HttpError(400, 'วันที่พบตัวไม่ถูกต้อง');
  }
  if (dateText > todayInBangkok()) throw new HttpError(400, 'วันที่พบตัวต้องไม่เป็นวันในอนาคต');
  if (lastSeenDate && dateText < lastSeenDate) throw new HttpError(400, 'วันที่พบตัวต้องไม่ก่อนวันที่หาย');

  const time = v.optionalTime(b.found_time);
  if (time === undefined) throw new HttpError(400, 'เวลาที่พบไม่ถูกต้อง');

  const province = limited(b.found_province, 100, 'จังหวัดที่พบ');
  if (!province) throw new HttpError(400, 'กรุณาระบุจังหวัดที่พบตัว');

  const condition = dead ? FOUND_CONDITION_DEAD : (limited(b.found_condition, 100, 'สภาพเมื่อพบ') || FOUND_CONDITIONS_SAFE[0]);
  if (!dead && condition === FOUND_CONDITION_DEAD) {
    throw new HttpError(400, 'ถ้าพบว่าเสียชีวิต กรุณาเลือกสถานะ "พบเจอ - เสียชีวิต"');
  }

  return {
    date: dateText,
    time,
    place: limited(b.found_place, 255, 'สถานที่พบ'),
    subdistrict: limited(b.found_subdistrict, 100, 'ตำบล/แขวงที่พบ'),
    district: limited(b.found_district, 100, 'อำเภอ/เขตที่พบ'),
    province,
    condition,
    foundBy: limited(b.found_by, 100, 'ผู้พบ'),
    detail: limited(b.found_detail, 2000, 'รายละเอียดการพบ'),
  };
}

// ข้อความสรุปสำหรับไทม์ไลน์ (StatusLog.log_description)
function describeFound(found, dead) {
  const [y, m, d] = found.date.split('-').map(Number);
  const months = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  const where = [found.place,
    found.subdistrict && `ต.${found.subdistrict}`,
    found.district && `อ.${found.district}`,
    `จ.${found.province}`].filter(Boolean).join(' ');
  const parts = [
    `${dead ? 'พบตัวแล้ว (เสียชีวิต)' : 'พบตัวแล้ว'} เมื่อ ${d} ${months[m - 1]} ${y + 543}${found.time ? ` เวลา ${found.time.slice(0, 5)} น.` : ''}`,
    `ที่ ${where}`,
    !dead && found.condition ? `สภาพ: ${found.condition}` : '',
    found.foundBy ? `ผู้พบ: ${found.foundBy}` : '',
  ];
  return parts.filter(Boolean).join(' · ');
}

async function insertFoundLog(tx, logId, found) {
  await tx.request()
    .input('log_id', sql.Int, logId)
    .input('found_date', sql.VarChar(10), found.date)
    .input('found_time', sql.VarChar(8), found.time)
    .input('found_place', sql.NVarChar(255), found.place)
    .input('found_subdistrict', sql.NVarChar(100), found.subdistrict)
    .input('found_district', sql.NVarChar(100), found.district)
    .input('found_province', sql.NVarChar(100), found.province)
    .input('found_condition', sql.NVarChar(100), found.condition)
    .input('found_by', sql.NVarChar(100), found.foundBy)
    .input('found_detail', sql.NVarChar(sql.MAX), found.detail)
    .query(`
      INSERT INTO dbo.Found_Log (log_id, found_date, found_time, found_place, found_subdistrict,
        found_district, found_province, found_condition, found_by, found_detail)
      VALUES (@log_id, CAST(@found_date AS DATE), CAST(@found_time AS TIME(0)), @found_place, @found_subdistrict,
        @found_district, @found_province, @found_condition, @found_by, @found_detail);
    `);
}

module.exports = {
  FOUND_CONDITIONS_SAFE,
  FOUND_CONDITION_DEAD,
  FOUND_BY,
  FOUND_COLUMNS,
  FOUND_SELECT_SQL,
  hasFoundLogTable,
  resetFoundLogTableCache,
  foundApplySql,
  parseFoundForm,
  describeFound,
  insertFoundLog,
};
