// ==========================================
// เบาะแส
//   POST  /api/clues               แจ้งเบาะแส (multipart, รูป: clue_image)      (admin ทุกเคส, relative เฉพาะเคสที่ตัวเองแจ้ง)
//   GET   /api/cases/:id/clues     เบาะแสของเคส                                  (admin ทุกเคส, relative เฉพาะเคสที่ตัวเองแจ้ง)
//                                  ญาติจะไม่เห็นชื่อ/เบอร์/ช่องทางติดต่อของผู้แจ้งเบาะแส
//   PATCH /api/clues/:id           ตั้งผลการตรวจสอบ { clue_status }               (admin)
//   GET   /api/clues               เบาะแสล่าสุด 1000 รายการ                       (admin)
//   GET   /api/clues/:id           เบาะแสรายการเดียว                              (admin)
//
// เบาะแสใหม่มีสถานะ "รอตรวจสอบ" แล้วเจ้าหน้าที่เปลี่ยนเป็น "เป็นประโยชน์" หรือ "ข้อมูลเท็จ"
// ทุกครั้งที่แจ้งเบาะแส ระบบเพิ่มรายการใน StatusLog ด้วย เพื่อให้ขึ้นในไทม์ไลน์หน้าเคส
// (บันทึกแค่ว่า "ได้รับเบาะแสใหม่" ไม่ใส่รายละเอียด เพราะญาติผู้แจ้งเคสเห็นไทม์ไลน์ได้)
// ==========================================
const express = require('express');
const { sql, getPool, withTransaction } = require('../config/db');
const { HttpError } = require('../utils/httpError');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { imageUpload } = require('../middleware/upload');
const fileStorage = require('../services/fileStorage');
const { CLUE_STATUSES, CLUE_STATUS_LIST } = require('../services/clueStatus');
const v = require('../utils/validators');
const { assertCaseAccess } = require('../services/caseAccess');

const router = express.Router();

// คอลัมน์ทั้งหมดของตาราง Clue (เจ้าหน้าที่เห็นทั้งหมด)
const CLUE_COLUMNS = `
  clue_id, case_id, people_id, staff_id,
  clue_contact_source, clue_contact_detail, is_anonymous, informant_name, informant_phone,
  clue_date, clue_time, clue_confidence, clue_description, clue_location_detail,
  clue_subdistrict, clue_district, clue_province, clue_zipcode, clue_image_url,
  clue_status, clue_reviewed_by, clue_reviewed_date, clue_created_date
`;

// ข้อมูลที่ญาติไม่ควรเห็น (ระบุตัวผู้แจ้งเบาะแสได้)
const PRIVATE_FIELDS = [
  'people_id', 'staff_id', 'informant_name', 'informant_phone',
  'clue_contact_source', 'clue_contact_detail', 'clue_reviewed_by',
];

function hidePrivate(clue) {
  const copy = { ...clue };
  PRIVATE_FIELDS.forEach((f) => delete copy[f]);
  return copy;
}

// ข้อความ: ตัดช่องว่าง / ว่าง → null / ยาวเกิน → 400
function limited(value, max, label) {
  const s = v.text(value);
  if (s !== null && s.length > max) throw new HttpError(400, `${label} ยาวเกิน ${max} ตัวอักษร`);
  return s;
}

// วันที่ปัจจุบันตามเวลาไทย ในรูป "YYYY-MM-DD" (ใช้กันวันที่พบเห็นเป็นอนาคต)
function todayInBangkok() {
  return new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
}

// ------------------------------------------
// POST /api/clues — แจ้งเบาะแส
// ------------------------------------------
router.post(
  '/clues',
  requireAuth,
  requireRole(ROLES.ADMIN, ROLES.RELATIVE),
  imageUpload.single('clue_image'),
  async (req, res) => {
    const body = req.body || {};

    // ---- 1) ตรวจข้อมูล ----
    const caseId = v.positiveInt(body.case_id);
    if (!caseId) throw new HttpError(400, 'รหัสเคสไม่ถูกต้อง');

    const description = limited(body.clue_description, 4000, 'ลักษณะที่พบเห็น');
    if (!description) throw new HttpError(400, 'กรุณาระบุลักษณะที่พบเห็น');

    const clueDateText = v.text(body.clue_date);
    if (!clueDateText) throw new HttpError(400, 'กรุณาระบุวันที่พบเห็น');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(clueDateText) || v.optionalDate(clueDateText) === undefined) {
      throw new HttpError(400, 'วันที่พบเห็นไม่ถูกต้อง');
    }
    // เทียบเป็นข้อความ YYYY-MM-DD ได้เลย เพราะเรียงตามตัวอักษร = เรียงตามวันที่
    if (clueDateText > todayInBangkok()) throw new HttpError(400, 'วันที่พบเห็นต้องไม่เป็นวันในอนาคต');

    const clueTime = v.optionalTime(body.clue_time);
    if (clueTime === undefined) throw new HttpError(400, 'เวลาที่พบเห็นไม่ถูกต้อง');

    const anonymous = body.is_anonymous === true || body.is_anonymous === 'true';

    // ไม่ประสงค์ออกนาม → ไม่บันทึกชื่อ/เบอร์ ถึงหน้าเว็บจะส่งมาก็ตาม
    let informantPhone = null;
    if (!anonymous && v.text(body.informant_phone)) {
      informantPhone = v.normalizePhone(body.informant_phone);
      if (!/^0\d{8,9}$/.test(informantPhone)) throw new HttpError(400, 'เบอร์โทรผู้แจ้งเบาะแสไม่ถูกต้อง');
    }

    const clue = {
      contactSource: limited(body.clue_contact_source, 50, 'ช่องทางที่รับแจ้ง'),
      contactDetail: limited(body.clue_contact_detail, 255, 'รายละเอียดช่องทาง'),
      informantName: anonymous ? null : limited(body.informant_name, 150, 'ชื่อผู้แจ้งเบาะแส'),
      informantPhone,
      confidence: limited(body.clue_confidence, 50, 'ความมั่นใจ'),
      locationDetail: limited(body.clue_location_detail, 500, 'จุดสังเกต'),
      subdistrict: limited(body.subdistrict, 100, 'ตำบล/แขวง'),
      district: limited(body.district, 100, 'อำเภอ/เขต'),
      province: limited(body.province, 100, 'จังหวัด'),
      zipcode: limited(body.zipcode, 10, 'รหัสไปรษณีย์'),
    };

    // ผู้ส่งเบาะแสระบุจาก token เท่านั้น (ไม่รับ people_id จาก body เพราะปลอมได้)
    const peopleId = req.user.role === ROLES.RELATIVE ? req.user.id : null;
    const staffId = req.user.role === ROLES.ADMIN ? req.user.id : null;

    // ---- 2) เคสต้องมีอยู่จริง และญาติแจ้งได้เฉพาะเคสที่ตัวเองแจ้งไว้ (เช็กก่อนบันทึกรูป จะได้ไม่มีรูปขยะ) ----
    const pool = await getPool();
    const exists = await pool.request()
      .input('case_id', sql.Int, caseId)
      .query('SELECT 1 AS ok, people_id FROM dbo.MissingCase WHERE case_id = @case_id;');
    assertCaseAccess(req.user, exists.recordset[0], 'ไม่พบเคสที่ระบุ');

    // ---- 3) บันทึกรูปลง Backend/uploads/clue/ (ไม่มีรูป → null) ----
    const imageUrl = await fileStorage.uploadFile(req.file, 'clue');

    // ---- 4) บันทึก Clue + รายการในไทม์ไลน์ ใน transaction เดียว ----
    const loggedBy = anonymous ? 'ผู้แจ้งไม่ประสงค์ออกนาม' : req.user.name;
    let row;
    try {
      row = await withTransaction(async (tx) => {
        const inserted = await tx.request()
          .input('case_id', sql.Int, caseId)
          .input('people_id', sql.Int, peopleId)
          .input('staff_id', sql.Int, staffId)
          .input('contact_source', sql.NVarChar(50), clue.contactSource)
          .input('contact_detail', sql.NVarChar(255), clue.contactDetail)
          .input('is_anonymous', sql.Bit, anonymous)
          .input('informant_name', sql.NVarChar(255), clue.informantName)
          .input('informant_phone', sql.NVarChar(30), clue.informantPhone)
          .input('clue_date', sql.VarChar(10), clueDateText)
          .input('clue_time', sql.VarChar(8), clueTime)
          .input('confidence', sql.NVarChar(50), clue.confidence)
          .input('description', sql.NVarChar(sql.MAX), description)
          .input('location_detail', sql.NVarChar(500), clue.locationDetail)
          .input('subdistrict', sql.NVarChar(100), clue.subdistrict)
          .input('district', sql.NVarChar(100), clue.district)
          .input('province', sql.NVarChar(100), clue.province)
          .input('zipcode', sql.NVarChar(10), clue.zipcode)
          .input('image_url', sql.NVarChar(2083), imageUrl)
          .input('status', sql.NVarChar(50), CLUE_STATUSES.PENDING)
          .query(`
            INSERT INTO dbo.Clue (
              case_id, people_id, staff_id, clue_contact_source, clue_contact_detail,
              is_anonymous, informant_name, informant_phone, clue_date, clue_time,
              clue_confidence, clue_description, clue_location_detail,
              clue_subdistrict, clue_district, clue_province, clue_zipcode,
              clue_image_url, clue_status, clue_created_date)
            OUTPUT INSERTED.clue_id, INSERTED.case_id, INSERTED.clue_status, INSERTED.clue_created_date
            VALUES (
              @case_id, @people_id, @staff_id, @contact_source, @contact_detail,
              @is_anonymous, @informant_name, @informant_phone, CAST(@clue_date AS DATE), CAST(@clue_time AS TIME(0)),
              @confidence, @description, @location_detail,
              @subdistrict, @district, @province, @zipcode,
              @image_url, @status, GETUTCDATE());
          `);
        const newClue = inserted.recordset[0];

        // สถานะเคสไม่เปลี่ยน → ใช้สถานะปัจจุบันของเคสเป็น log_case_status
        await tx.request()
          .input('case_id', sql.Int, caseId)
          .input('logged_by', sql.NVarChar(255), loggedBy)
          .input('description', sql.NVarChar(sql.MAX),
            `ได้รับเบาะแสใหม่ (รหัสเบาะแส ${newClue.clue_id}) รอเจ้าหน้าที่ตรวจสอบ`)
          .query(`
            INSERT INTO dbo.StatusLog (case_id, log_case_status, log_logged_by, log_description, log_logged_date)
            SELECT case_id, case_latest_status, @logged_by, @description, GETUTCDATE()
            FROM dbo.MissingCase
            WHERE case_id = @case_id;
          `);

        return newClue;
      });
    } catch (err) {
      await fileStorage.deleteByUrls([imageUrl]); // บันทึกไม่สำเร็จ → ลบรูปทิ้ง
      throw err;
    }

    res.status(201).json({
      success: true,
      message: 'บันทึกเบาะแสเรียบร้อยแล้ว',
      clue_id: row.clue_id,
      case_id: row.case_id,
      clue_status: row.clue_status,
      data: row,
    });
  }
);

// ------------------------------------------
// GET /api/cases/:id/clues — เบาะแสของเคส
// ตอบกลับ: { success, case_id, total, clues: [...] }
// ------------------------------------------
router.get('/cases/:id/clues', requireAuth, async (req, res) => {
  const caseId = v.positiveInt(req.params.id);
  if (!caseId) throw new HttpError(400, 'รหัสเคสไม่ถูกต้อง');

  const pool = await getPool();
  const result = await pool.request()
    .input('case_id', sql.Int, caseId)
    .query(`
      SELECT 1 AS ok, people_id FROM dbo.MissingCase WHERE case_id = @case_id;

      SELECT ${CLUE_COLUMNS}
      FROM dbo.Clue
      WHERE case_id = @case_id
      ORDER BY clue_created_date DESC, clue_id DESC;
    `);

  const [caseRows, clueRows] = result.recordsets;
  assertCaseAccess(req.user, caseRows[0], 'ไม่พบเคสนี้');

  const clues = req.user.role === ROLES.ADMIN ? clueRows : clueRows.map(hidePrivate);
  res.json({ success: true, case_id: caseId, total: clues.length, clues });
});

// ------------------------------------------
// PATCH /api/clues/:id — ตั้งผลการตรวจสอบเบาะแส
// Body: { clue_status: "รอตรวจสอบ" | "เป็นประโยชน์" | "ข้อมูลเท็จ" }
// ------------------------------------------
router.patch('/clues/:id', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const clueId = v.positiveInt(req.params.id);
  if (!clueId) throw new HttpError(400, 'รหัสเบาะแสไม่ถูกต้อง');

  const status = v.text(req.body && req.body.clue_status);
  if (!CLUE_STATUS_LIST.includes(status)) {
    throw new HttpError(400, `สถานะเบาะแสต้องเป็น ${CLUE_STATUS_LIST.join(', ')}`, {
      allowed_statuses: CLUE_STATUS_LIST,
    });
  }

  // กลับเป็น "รอตรวจสอบ" = ยังไม่มีใครตรวจ → ล้างชื่อและเวลาผู้ตรวจ
  const isPending = status === CLUE_STATUSES.PENDING;

  const pool = await getPool();
  const result = await pool.request()
    .input('clue_id', sql.Int, clueId)
    .input('status', sql.NVarChar(50), status)
    .input('reviewed_by', sql.NVarChar(255), isPending ? null : req.user.name)
    .query(`
      UPDATE dbo.Clue
      SET clue_status = @status,
          clue_reviewed_by = @reviewed_by,
          clue_reviewed_date = CASE WHEN @reviewed_by IS NULL THEN NULL ELSE GETUTCDATE() END
      OUTPUT INSERTED.clue_id, INSERTED.case_id, INSERTED.clue_status,
             INSERTED.clue_reviewed_by, INSERTED.clue_reviewed_date
      WHERE clue_id = @clue_id;
    `);

  if (result.recordset.length === 0) throw new HttpError(404, 'ไม่พบข้อมูลเบาะแส');

  const row = result.recordset[0];
  res.json({
    success: true,
    message: `อัปเดตเบาะแสเป็น "${row.clue_status}" แล้ว`,
    clue_id: row.clue_id,
    clue_status: row.clue_status,
    data: row,
  });
});

// ------------------------------------------
// GET /api/clues — เบาะแสล่าสุด (เจ้าหน้าที่)   ?status=รอตรวจสอบ กรองตามสถานะได้
// ------------------------------------------
router.get('/clues', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const status = v.text(req.query.status);
  if (status && !CLUE_STATUS_LIST.includes(status)) throw new HttpError(400, 'สถานะเบาะแสไม่ถูกต้อง');

  const pool = await getPool();
  const request = pool.request();
  if (status) request.input('status', sql.NVarChar(50), status);

  const result = await request.query(`
    SELECT TOP (1000) ${CLUE_COLUMNS}
    FROM dbo.Clue
    ${status ? 'WHERE clue_status = @status' : ''}
    ORDER BY clue_created_date DESC, clue_id DESC;
  `);
  res.json({ success: true, total: result.recordset.length, data: result.recordset });
});

// ------------------------------------------
// GET /api/clues/:id — เบาะแสรายการเดียว (เจ้าหน้าที่)
// ------------------------------------------
router.get('/clues/:id', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const clueId = v.positiveInt(req.params.id);
  if (!clueId) throw new HttpError(400, 'รหัสเบาะแสไม่ถูกต้อง');

  const pool = await getPool();
  const result = await pool.request()
    .input('clue_id', sql.Int, clueId)
    .query(`SELECT ${CLUE_COLUMNS} FROM dbo.Clue WHERE clue_id = @clue_id;`);

  if (result.recordset.length === 0) throw new HttpError(404, 'ไม่พบข้อมูลเบาะแส');
  res.json({ success: true, data: result.recordset[0] });
});

module.exports = router;
