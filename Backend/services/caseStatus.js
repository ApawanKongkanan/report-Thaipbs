// ==========================================
// สถานะเคสและลำดับการเปลี่ยนสถานะ (Workflow)
// ==========================================
const { sql } = require('../config/db');
const { HttpError } = require('../utils/httpError');

const CASE_STATUSES = Object.freeze({
  RECEIVED: 'รับแจ้งเหตุ',
  REVIEWING: 'กำลังตรวจสอบข้อมูล',
  SEARCHING: 'กำลังค้นหา - ประกาศโพสต์หา',
  FOUND_SAFE: 'พบเจอ - ปลอดภัย',
  FOUND_DEAD: 'พบเจอ - เสียชีวิต',
  RESUMED: 'กลับมาค้นหาอีกครั้ง',
  CLOSED: 'ปิดเคส',
});

const ACTIVE_STATUSES = [
  CASE_STATUSES.RECEIVED,
  CASE_STATUSES.REVIEWING,
  CASE_STATUSES.SEARCHING,
  CASE_STATUSES.RESUMED,
];

const CLOSED_STATUSES = [
  CASE_STATUSES.FOUND_SAFE,
  CASE_STATUSES.FOUND_DEAD,
  CASE_STATUSES.CLOSED,
];

// สถานะปัจจุบัน → สถานะถัดไปที่อนุญาต
const ALLOWED_TRANSITIONS = Object.freeze({
  // บันทึก "พบเจอ" ได้จากทุกสถานะที่ยังติดตามอยู่ (บางเคสพบตัวก่อนเริ่มค้นหา)
  [CASE_STATUSES.RECEIVED]: [CASE_STATUSES.REVIEWING, CASE_STATUSES.FOUND_SAFE, CASE_STATUSES.FOUND_DEAD],
  [CASE_STATUSES.REVIEWING]: [CASE_STATUSES.SEARCHING, CASE_STATUSES.FOUND_SAFE, CASE_STATUSES.FOUND_DEAD],
  [CASE_STATUSES.SEARCHING]: [CASE_STATUSES.FOUND_SAFE, CASE_STATUSES.FOUND_DEAD],
  [CASE_STATUSES.FOUND_SAFE]: [CASE_STATUSES.CLOSED],
  [CASE_STATUSES.FOUND_DEAD]: [CASE_STATUSES.CLOSED],
  [CASE_STATUSES.CLOSED]: [CASE_STATUSES.RESUMED],
  [CASE_STATUSES.RESUMED]: [CASE_STATUSES.SEARCHING, CASE_STATUSES.FOUND_SAFE, CASE_STATUSES.FOUND_DEAD],
});

// ปุ่มในหน้าเว็บ (POST /api/cases/:id/<action>) → สถานะใหม่ + ข้อความเริ่มต้น
const STATUS_ACTIONS = Object.freeze({
  'start-review': {
    status: CASE_STATUSES.REVIEWING,
    description: 'เจ้าหน้าที่เริ่มตรวจสอบข้อมูล',
    message: 'เริ่มตรวจสอบข้อมูลแล้ว',
  },
  'start-search': {
    status: CASE_STATUSES.SEARCHING,
    description: 'เจ้าหน้าที่เริ่มดำเนินการค้นหาและประกาศโพสต์หา',
    message: 'เริ่มค้นหาแล้ว',
  },
  'found-safe': {
    status: CASE_STATUSES.FOUND_SAFE,
    description: 'พบตัวบุคคลแล้วและปลอดภัย',
    message: 'อัปเดตสถานะพบเจอ - ปลอดภัยแล้ว',
    found: true,
  },
  'found-dead': {
    status: CASE_STATUSES.FOUND_DEAD,
    description: 'พบตัวบุคคลแล้วและเสียชีวิต',
    message: 'อัปเดตสถานะพบเจอ - เสียชีวิตแล้ว',
    found: true,
    dead: true,
  },
  close: {
    status: CASE_STATUSES.CLOSED,
    description: 'ปิดเคส',
    message: 'ปิดเคสสำเร็จ',
  },
  'resume-search': {
    status: CASE_STATUSES.RESUMED,
    description: 'เปิดการค้นหาอีกครั้ง',
    message: 'กลับมาค้นหาอีกครั้งแล้ว',
  },
});

/**
 * ใส่ค่าสถานะหลายค่าเป็น parameter แล้วคืนข้อความ "@p0, @p1, ..." สำหรับ IN (...)
 * (ไม่ต่อ string ภาษาไทยลงใน SQL ตรง ๆ เพื่อเลี่ยงปัญหา N'' และ SQL injection)
 */
function bindList(request, prefix, values) {
  return values
    .map((v, i) => {
      request.input(`${prefix}${i}`, sql.NVarChar(100), v);
      return `@${prefix}${i}`;
    })
    .join(', ');
}

/**
 * เปลี่ยนสถานะเคส + บันทึก StatusLog (ต้องเรียกภายใน transaction)
 * ล็อกแถวของเคสไว้ (UPDLOCK) กันเจ้าหน้าที่สองคนกดเปลี่ยนสถานะพร้อมกัน
 */
async function changeCaseStatus(tx, { caseId, newStatus, loggedBy, description }) {
  const current = await tx.request()
    .input('case_id', sql.Int, caseId)
    .query(`
      SELECT case_latest_status
      FROM dbo.MissingCase WITH (UPDLOCK, ROWLOCK)
      WHERE case_id = @case_id;
    `);

  if (current.recordset.length === 0) {
    throw new HttpError(404, 'ไม่พบเคสที่ต้องการเปลี่ยนสถานะ');
  }

  const currentStatus = current.recordset[0].case_latest_status;

  if (currentStatus === newStatus) {
    throw new HttpError(409, `เคสนี้มีสถานะเป็น "${newStatus}" อยู่แล้ว`);
  }

  const allowed = ALLOWED_TRANSITIONS[currentStatus] || [];
  if (!allowed.includes(newStatus)) {
    throw new HttpError(409, `ไม่สามารถเปลี่ยนสถานะจาก "${currentStatus}" เป็น "${newStatus}"`, {
      current_status: currentStatus,
      allowed_next_statuses: allowed,
    });
  }

  await tx.request()
    .input('case_id', sql.Int, caseId)
    .input('new_status', sql.NVarChar(100), newStatus)
    .query('UPDATE dbo.MissingCase SET case_latest_status = @new_status WHERE case_id = @case_id;');

  const log = await tx.request()
    .input('case_id', sql.Int, caseId)
    .input('status', sql.NVarChar(100), newStatus)
    .input('logged_by', sql.NVarChar(255), loggedBy)
    .input('description', sql.NVarChar(sql.MAX), description)
    .query(`
      INSERT INTO dbo.StatusLog (case_id, log_case_status, log_logged_by, log_description, log_logged_date)
      OUTPUT INSERTED.log_id
      VALUES (@case_id, @status, @logged_by, @description, GETUTCDATE());
    `);

  return {
    previous_status: currentStatus,
    current_status: newStatus,
    log_id: log.recordset[0].log_id,
  };
}

module.exports = {
  CASE_STATUSES,
  ACTIVE_STATUSES,
  CLOSED_STATUSES,
  ALLOWED_TRANSITIONS,
  STATUS_ACTIONS,
  bindList,
  changeCaseStatus,
};
