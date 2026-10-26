// ============================================================================
// missing.route.js — API เกี่ยวกับเคสคนหาย / ใบแจ้งความ (OCR) / สถานะเคส / เบาะแส
// ทุก route ในไฟล์นี้ถูกต่อหน้าด้วย /api (ดู server.js) เช่น router.get('/cases') = GET /api/cases
//
//   POST  /api/ocr                      อ่านรูปใบแจ้งความด้วย Typhoon OCR
//   POST  /api/cases                    บันทึกเคสใหม่ (ฟอร์ม add-case.html)            [เจ้าหน้าที่]
//   GET   /api/cases                    รายการเคส + ตัวกรอง (?search= &status= &priority= &province=)
//   GET   /api/cases/:id                รายละเอียดเคส + ประวัติสถานะ + ใบแจ้งความ
//   GET   /api/cases/:id/status-logs    ประวัติสถานะของเคส
//   POST  /api/cases/:id/<action>       เปลี่ยนสถานะเคสตามขั้นตอน (start-review, ...)  [เจ้าหน้าที่]
//   GET   /api/stats                    ตัวเลขสรุปสำหรับหน้าแรก
//   POST  /api/clues                    บันทึกเบาะแส (ฟอร์ม add-clue.html)            [ต้องเข้าสู่ระบบ]
//   GET   /api/cases/:id/clues          เบาะแสทั้งหมดของเคส (ข้อมูลผู้แจ้งเห็นเฉพาะเจ้าหน้าที่)
//   PATCH /api/clues/:id                เจ้าหน้าที่ตรวจเบาะแส (เป็นประโยชน์ / ข้อมูลเท็จ) [เจ้าหน้าที่]
//
// [เจ้าหน้าที่] / [ต้องเข้าสู่ระบบ] = ตรวจจาก session ที่ POST /api/login สร้างไว้ (cookie thaipbs.sid)
// ============================================================================
const express = require('express');
const router = express.Router();
const { sql, dbConfig } = require('../config/db');
const multer = require('multer');                          // อ่านข้อมูลแบบ multipart/form-data (ฟอร์มที่มีไฟล์)
const { BlobServiceClient } = require('@azure/storage-blob'); // อัปโหลดรูปขึ้น Azure Blob Storage
const path = require('path');
const sharp = require('sharp');                            // ย่อ/บีบอัดรูปก่อนส่ง OCR
const axios = require('axios');                            // เรียก API ภายนอก (Typhoon OCR)
const FormData = require('form-data');                     // สร้างฟอร์มสำหรับส่งไฟล์ไป Typhoon

// ==========================================
// 1. การอัปโหลดไฟล์
// ==========================================
const MAX_FILE_MB = 10;

// เก็บไฟล์ไว้ในหน่วยความจำ (ไม่เขียนลงดิสก์) แล้วค่อยส่งขึ้น Azure — รับเฉพาะไฟล์รูปภาพ
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_MB * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    if (/^image\//.test(file.mimetype)) return cb(null, true);
    const err = new multer.MulterError('LIMIT_UNEXPECTED_FILE', file.fieldname);
    err.message = 'รองรับเฉพาะไฟล์รูปภาพเท่านั้น';
    return cb(err);
  },
});

// อัปโหลดไฟล์ขึ้น Azure Blob แล้วคืน URL ของรูป (ไม่มีไฟล์ → null)
async function uploadFileToBlob(file) {
  if (!file) return null;

  const connectionString = process.env.AZURE_STORAGE_CONNECTION_STRING;
  const containerName = process.env.AZURE_STORAGE_CONTAINER_NAME;
  if (!connectionString || !containerName) {
    throw new Error('ตัวแปรสำหรับ Azure Storage ไม่ครบถ้วนใน .env');
  }

  const blobServiceClient = BlobServiceClient.fromConnectionString(connectionString);
  const containerClient = blobServiceClient.getContainerClient(containerName);

  // ตั้งชื่อไฟล์จากเวลา + เลขสุ่ม (กันชื่อภาษาไทย/อักขระแปลก) และคงนามสกุลเดิม
  const fileExtension = path.extname(file.originalname) || '.jpg';
  const blobName = `${Date.now()}-${Math.floor(1000 + Math.random() * 9000)}${fileExtension}`;
  const blockBlobClient = containerClient.getBlockBlobClient(blobName);
  await blockBlobClient.uploadData(file.buffer, { blobHTTPHeaders: { blobContentType: file.mimetype } });
  return blockBlobClient.url;
}

// ==========================================
// 2. ค่าคงที่และฟังก์ชันช่วย
// ==========================================

// สถานะเคสทั้งหมด (7 สถานะ)
const CASE_STATUSES = {
  RECEIVED: 'รับแจ้งเหตุ',
  REVIEWING: 'กำลังตรวจสอบข้อมูล',
  SEARCHING: 'กำลังค้นหา - ประกาศโพสต์หา',
  FOUND_SAFE: 'พบเจอ - ปลอดภัย',
  FOUND_DEAD: 'พบเจอ - เสียชีวิต',
  RESUMED: 'กลับมาค้นหาอีกครั้ง',
  CLOSED: 'ปิดเคส',
};
const CLOSED_STATUSES = [CASE_STATUSES.FOUND_SAFE, CASE_STATUSES.FOUND_DEAD, CASE_STATUSES.CLOSED];
const closedIn = () => CLOSED_STATUSES.map((s) => `N'${s}'`).join(', ');

// สถานะของเบาะแส
const CLUE_STATUSES = ['รอตรวจสอบ', 'เป็นประโยชน์', 'ข้อมูลเท็จ'];

// แปลงเวลาเป็น HH:mm:ss สำหรับคอลัมน์ TIME (ไม่มีค่า → 00:00:00)
function normalizeTime(t) {
  const match = String(t || '').match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!match) return '00:00:00';
  return `${match[1].padStart(2, '0')}:${match[2]}:${match[3] || '00'}`;
}

// แปลงค่าเป็น Date หรือ null
function safeDate(d) {
  if (!d || (typeof d === 'string' && d.trim() === '')) return null;
  const date = new Date(d);
  return isNaN(date.getTime()) ? null : date;
}

// แปลงค่าเป็นจำนวนเต็มหรือ null
function safeInt(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = parseInt(v, 10);
  return isNaN(n) ? null : n;
}

const digitsOnly = (v) => String(v || '').replace(/\D/g, '');
// เทียบเลขเอกสารโดยไม่สนช่องว่าง/ขีด เช่น "บัตรประชาชน: 1-2232-..." = "บัตรประชาชน:12232..."
const identityKey = (v) => String(v || '').replace(/[\s-]/g, '').toUpperCase();

// ดึงรหัสจาก URL (:id ใน /cases/:id หรือ /clues/:id) — ไม่ใช่ตัวเลขบวกคืน null
function idParam(req) {
  const id = Number(req.params.id);
  return Number.isInteger(id) && id > 0 ? id : null;
}

// ส่ง error กลับเป็น JSON (status ตาม err.status ถ้ามี ไม่งั้น 500)
function sendError(res, err, fallbackMessage) {
  const status = err.status || 500;
  if (status >= 500) console.error(fallbackMessage, err);
  return res.status(status).json({
    success: false,
    message: status >= 500 ? fallbackMessage : err.message,
    ...(status >= 500 ? { error: err.message } : {}),
  });
}

function httpError(status, message) {
  const err = new Error(message);
  err.status = status;
  return err;
}

// ==========================================
// สิทธิ์การใช้งาน — อ่านผู้ใช้จาก session (req.session.user = { user_id, name, role } ตั้งตอน POST /api/login)
// ==========================================
const currentUser = (req) => (req.session && req.session.user) || null;

// ต้องเข้าสู่ระบบ (ญาติหรือเจ้าหน้าที่ก็ได้) → ไม่มี session ตอบ 401
function requireLogin(req, res, next) {
  if (!currentUser(req)) {
    return res.status(401).json({ success: false, message: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' });
  }
  return next();
}

// ต้องเป็น role ที่กำหนด เช่น requireRole('admin') → ไม่มี session 401, role ไม่ตรง 403
function requireRole(role) {
  return (req, res, next) => {
    const user = currentUser(req);
    if (!user) return res.status(401).json({ success: false, message: 'กรุณาเข้าสู่ระบบก่อนใช้งาน' });
    if (user.role !== role) return res.status(403).json({ success: false, message: 'คุณไม่มีสิทธิ์ดำเนินการนี้' });
    return next();
  };
}

// ==========================================
// 3. POST /api/ocr — อ่านใบแจ้งความ (ฟิลด์ไฟล์: police_doc_ocr)
// ==========================================
router.post('/ocr', upload.single('police_doc_ocr'), async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'ไม่พบไฟล์รูปภาพ' });
    }

    // ย่อรูปให้กว้างไม่เกิน 1200px และบีบอัดเป็น JPEG ก่อนส่งให้ AI
    const imageBuffer = await sharp(req.file.buffer)
      .resize({ width: 1200, withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();

    const form = new FormData();
    form.append('file', imageBuffer, { filename: 'upload.jpg' });
    form.append('model', 'typhoon-ocr');
    form.append('task_type', 'default');
    form.append('prompt', `
อ่านเอกสารใบแจ้งความนี้แล้วสกัดข้อมูลออกมาเป็น JSON เท่านั้น โดยมีโครงสร้างดังนี้:
{
    "policereport_number": "เลขที่ใบแจ้งความ",
    "policereport_date": "วันที่",
    "policereport_time": "เวลา",
    "policereport_location": "สน.",
    "policereport_name": "ชื่อตำรวจ",
    "policereport_purpose": "สรุปเนื้อหาวัตถุประสงค์ย่อๆ ว่ามาแจ้งความเรื่องอะไร เช่น ร้องทุกข์กล่าวโทษบุคคล หรือ แจ้งความคนหาย"
}
ห้ามมีข้อความอื่นหรือ Markdown ปะปนมาเด็ดขาด
`);

    const typhoonResponse = await axios.post('https://api.opentyphoon.ai/v1/ocr', form, {
      headers: { ...form.getHeaders(), Authorization: `Bearer ${process.env.TYPHOON_API_KEY}` },
    });
    const rawContent = typhoonResponse.data.results[0].message.choices[0].message.content;
    console.log('👉 ข้อความดิบที่ AI อ่านได้:\n', rawContent);

    let extractedData;
    try {
      // ปกติ AI จะตอบเป็น JSON ตามที่สั่ง
      extractedData = JSON.parse(rawContent.replace(/```json/g, '').replace(/```/g, '').trim());
    } catch (parseError) {
      // สำรอง: AI ตอบเป็นข้อความธรรมดา → ดึงข้อมูลด้วย Regex
      const locationMatch = rawContent.match(/(?:สน\.|ส\.น\.|สภ\.|ส\.ภ\.|สถานีตำรวจนครบาล|สถานีตำรวจภูธร|สถานีตำรวจ)\s*([ก-๙\.]+)/);
      const dateMatch = rawContent.match(/(\d{1,2}\s*(?:ม\.ค\.|ก\.พ\.|มี\.ค\.|เม\.ย\.|พ\.ค\.|มิ\.ย\.|ก\.ค\.|ส\.ค\.|ก\.ย\.|ต\.ค\.|พ\.ย\.|ธ\.ค\.|มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม)\s*\d{2,4})/);
      const timeMatch = rawContent.match(/(\d{1,2}[:\.]\d{2})\s*(?:น\.|น|นาฬิกา)/);
      const numberMatch = rawContent.match(/(?:ปจว\.?ข้อ|ลำดับ(?:ที่)?|เลขที่|เลขรับ).*?(\d+)/s);
      const officerMatch = rawContent.match(/(?:พ\.ต\.อ\.|พ\.ต\.ท\.|พ\.ต\.ต\.|ร\.ต\.อ\.|ร\.ต\.ท\.|ร\.ต\.ต\.|ด\.ต\.|ส\.ต\.อ\.|ส\.ต\.ท\.|ส\.ต\.ต\.)\s*([ก-๙]+\s+[ก-๙]+)/);
      const purposeMatch = rawContent.match(/(?:แจ้งว่า|ร้องทุกข์ว่า|รายละเอียด|บันทึกรับคำร้องทุกข์)\s*(.*)/s);

      extractedData = {
        policereport_number: numberMatch ? numberMatch[1].trim() : '',
        policereport_date: dateMatch ? dateMatch[1].trim() : '',
        policereport_time: timeMatch ? timeMatch[1].replace('.', ':').trim() : '',
        policereport_location: locationMatch ? 'สน./สภ. ' + locationMatch[1].replace('สภ.', '').trim() : '',
        policereport_name: officerMatch ? officerMatch[0].trim() : '',
        policereport_purpose: purposeMatch
          ? purposeMatch[1].replace(/<[^>]*>?/gm, '').replace(/\s+/g, ' ').trim()
          : 'แจ้งความคนหาย/ร้องทุกข์คดี',
      };
    }

    res.json({ success: true, data: extractedData, message: 'อ่านเอกสารสำเร็จ' });
  } catch (err) {
    console.error('OCR Error:', err.message);
    res.status(500).json({ success: false, message: 'เกิดข้อผิดพลาดในการอ่านเอกสาร', details: err.message });
  }
});

// ==========================================
// 4. POST /api/cases — บันทึกเคสแจ้งคนหาย (ไฟล์: missing_image, police_document)
//    บันทึก 8 ตารางใน transaction เดียว ถ้าขั้นไหนพลาดจะยกเลิกทั้งหมด
// ==========================================
router.post(
  '/cases',
  requireRole('admin'),
  upload.fields([
    { name: 'missing_image', maxCount: 1 },
    { name: 'police_document', maxCount: 1 },
  ]),
  async (req, res) => {
    let transaction;
    try {
      const body = req.body || {};
      const pool = await sql.connect(dbConfig);
      transaction = new sql.Transaction(pool);
      await transaction.begin();

      // --- 0. กันเคสซ้ำ: ชื่อคนหายเดียวกันที่ยังไม่ปิดเคส (ส่ง force_create=true เพื่อยืนยันสร้างซ้ำ) ---
      const forceCreate = body.force_create === true || body.force_create === 'true';
      if (!forceCreate && body.missing_name && body.missing_name.trim() !== '') {
        const dup = await transaction.request()
          .input('dup_name', sql.NVarChar, body.missing_name)
          .query(`
            SET NOCOUNT ON;
            SELECT TOP 1 c.case_id
            FROM MissingPerson m
            JOIN MissingCase c ON c.missingperson_id = m.missingperson_id
            WHERE m.missingperson_name = @dup_name
              AND c.case_latest_status NOT IN (${closedIn()});
          `);
        if (dup.recordset.length > 0) {
          const existing_case_id = dup.recordset[0].case_id;
          await transaction.rollback();
          return res.status(409).json({
            success: false,
            warning: 'duplicate_open_case',
            message: `พบเคสคนหายที่กำลังดำเนินการอยู่แล้ว (รหัสเคส ${existing_case_id}) หากต้องการบันทึกซ้ำโปรดยืนยันการสร้างเคส`,
            existing_case_id,
          });
        }
      }

      // --- เตรียมข้อมูลจากฟอร์ม ---
      // causes ส่งมาเป็น JSON [{ name, rank }] → "1. ถูกลักพาตัว, 2. พลัดหลงออกจากบ้าน"
      let causes = [];
      try { causes = JSON.parse(body.causes || '[]'); } catch (e) { causes = []; }
      const cleanCausesText = causes.map((c) => `${c.rank}. ${c.name}`).join(', ');

      const missingImageFile = req.files && req.files.missing_image ? req.files.missing_image[0] : null;
      const policeDocFile = req.files && req.files.police_document ? req.files.police_document[0] : null;
      const missingImageUrl = await uploadFileToBlob(missingImageFile);
      const policeDocUrl = await uploadFileToBlob(policeDocFile);

      // เลขบัตรประชาชน 13 หลัก → เก็บรูปแบบเดียวกันเสมอ X-XXXX-XXXXX-XX-X
      const reporterIdType = body.reporter_id_type || 'ไม่ระบุ';
      const reporterIdDigits = digitsOnly(body.reporter_id_number);
      const reporterIdNumber = reporterIdType === 'บัตรประชาชน' && reporterIdDigits.length === 13
        ? reporterIdDigits.replace(/^(\d)(\d{4})(\d{5})(\d{2})(\d)$/, '$1-$2-$3-$4-$5')
        : (body.reporter_id_number || '-');
      const finalReporterIdentity = `${reporterIdType}: ${reporterIdNumber}`;
      const finalMissingIdentity = `${body.missing_id_type || 'ไม่ระบุ'}: ${body.missing_id_number || '-'}`;

      // --- 1. People (ผู้แจ้ง) ---
      // ใช้แถวเดิมถ้าเบอร์โทร + เลขเอกสารตรงกับคนที่เคยแจ้ง (ไม่สร้างคนซ้ำ)
      // ไม่สร้างบัญชี/รหัสผ่านให้ → ญาติตั้งเองที่หน้าสมัครสมาชิก (POST /api/register)
      let samePerson = null;
      const reporterPhone = digitsOnly(body.reporter_phone);
      if (reporterPhone) {
        const existingPeople = await transaction.request()
          .input('phone', sql.NVarChar(30), reporterPhone)
          .query(`
            SET NOCOUNT ON;
            SELECT people_id, people_identity FROM People
            WHERE REPLACE(REPLACE(LTRIM(RTRIM(people_phone)), '-', ''), ' ', '') = @phone;
          `);
        samePerson = existingPeople.recordset.find(
          (p) => identityKey(p.people_identity) === identityKey(finalReporterIdentity)
        );
      }
      let people_id;
      if (samePerson) {
        people_id = samePerson.people_id;
      } else {
        const result = await transaction.request()
          .input('people_title', sql.NVarChar, body.reporter_title || '')
          .input('people_name', sql.NVarChar, body.reporter_name || '')
          .input('people_phone', sql.NVarChar, body.reporter_phone || '')
          .input('people_identity', sql.NVarChar, finalReporterIdentity)
          .query(`
            SET NOCOUNT ON;
            INSERT INTO People (people_title, people_name, people_phone, people_identity, people_account, people_password_hash)
            VALUES (@people_title, @people_name, @people_phone, @people_identity, NULL, NULL);
            SELECT CAST(SCOPE_IDENTITY() AS INT) AS new_id;
          `);
        people_id = result.recordset[0].new_id;
      }

      // --- 2. MissingPerson (คนหาย) ---
      let result = await transaction.request()
        .input('missingperson_title', sql.NVarChar, body.missing_title || '')
        .input('missingperson_name', sql.NVarChar, body.missing_name || '')
        .input('missingperson_identity', sql.NVarChar, finalMissingIdentity)
        .input('missingperson_gender', sql.NVarChar, body.missing_gender || 'ไม่ระบุ')
        .input('missingperson_birthday', sql.Date, safeDate(body.missing_birthdate))
        .input('missingperson_age', sql.Int, safeInt(body.missing_age))
        .input('missingperson_race', sql.NVarChar, body.missing_nationality || 'ไทย')
        .query(`
          SET NOCOUNT ON;
          INSERT INTO MissingPerson (missingperson_title, missingperson_name, missingperson_identity, missingperson_gender, missingperson_birthday, missingperson_age, missingperson_race)
          VALUES (@missingperson_title, @missingperson_name, @missingperson_identity, @missingperson_gender, @missingperson_birthday, @missingperson_age, @missingperson_race);
          SELECT CAST(SCOPE_IDENTITY() AS INT) AS new_id;
        `);
      const missingperson_id = result.recordset[0].new_id;

      // --- 3. PoliceStation (ใช้สถานีเดิมถ้ามีชื่อนี้แล้ว ไม่งั้นสร้างใหม่) ---
      result = await transaction.request()
        .input('policestation_name', sql.NVarChar, body.police_station || 'ไม่ระบุ สน/สภ')
        .input('policestation_province', sql.NVarChar, body.police_province || 'ไม่ระบุ')
        .query(`
          SET NOCOUNT ON;
          DECLARE @actual INT;
          SELECT @actual = policestation_id FROM PoliceStation WHERE policestation_name = @policestation_name;
          IF @actual IS NULL
          BEGIN
            INSERT INTO PoliceStation (policestation_name, policestation_province, policestation_phone)
            VALUES (@policestation_name, @policestation_province, '191');
            SET @actual = CAST(SCOPE_IDENTITY() AS INT);
          END
          SELECT @actual AS final_station_id;
        `);
      const final_police_station_id = result.recordset[0].final_station_id;

      // --- 4. MissingCase (ตัวเคส) ---
      const case_relation = body.reporter_relationship === 'อื่นๆ'
        ? (body.reporter_relationship_other || '')
        : (body.reporter_relationship || '');
      const staff_id = currentUser(req).user_id; // เจ้าหน้าที่ที่ล็อกอินอยู่ (จาก session)

      result = await transaction.request()
        .input('case_priority', sql.NVarChar, body.urgency_level || 'ปกติ')
        .input('case_latest_status', sql.NVarChar, CASE_STATUSES.RECEIVED)
        .input('case_missing_reason', sql.NVarChar, cleanCausesText)
        .input('case_received_date', sql.DateTime, new Date())
        .input('case_notes', sql.NVarChar, body.case_notes || '')
        .input('case_relation_to_missing', sql.NVarChar, case_relation)
        .input('staff_id', sql.Int, staff_id)
        .input('people_id', sql.Int, people_id)
        .input('missingperson_id', sql.Int, missingperson_id)
        .input('police_station_id', sql.Int, final_police_station_id)
        .query(`
          SET NOCOUNT ON;
          INSERT INTO MissingCase (case_priority, case_latest_status, case_missing_reason, case_received_date, case_notes, case_relation_to_missing, staff_id, people_id, missingperson_id, police_station_id)
          VALUES (@case_priority, @case_latest_status, @case_missing_reason, @case_received_date, @case_notes, @case_relation_to_missing, @staff_id, @people_id, @missingperson_id, @police_station_id);
          SELECT CAST(SCOPE_IDENTITY() AS INT) AS new_id;
        `);
      const case_id = result.recordset[0].new_id;

      // --- 5. StatusLog (สถานะแรก "รับแจ้งเหตุ") — log_id นี้ใช้ร่วมกับ 2 ตารางถัดไป ---
      result = await transaction.request()
        .input('case_id', sql.Int, case_id)
        .input('log_case_status', sql.NVarChar, CASE_STATUSES.RECEIVED)
        .input('log_logged_by', sql.NVarChar, body.reporter_name || 'System')
        .input('log_description', sql.NVarChar, 'ผู้แจ้งสร้างเคสคนหายเข้าระบบตรวจสอบผ่านพอร์ทัลหลัก')
        .query(`
          SET NOCOUNT ON;
          INSERT INTO StatusLog (case_id, log_case_status, log_logged_by, log_description)
          VALUES (@case_id, @log_case_status, @log_logged_by, @log_description);
          SELECT CAST(SCOPE_IDENTITY() AS INT) AS new_id;
        `);
      const log_id = result.recordset[0].new_id;

      // --- 6. Last_Seen_Log (วันเวลา/สถานที่พบเห็นล่าสุด) ---
      await transaction.request()
        .input('log_id', sql.Int, log_id)
        .input('last_seen_date', sql.Date, safeDate(body.last_seen_date))
        .input('last_seen_time', sql.VarChar, normalizeTime(body.time_start))
        .input('last_seen_place', sql.NVarChar, body.last_seen_place || '')
        .input('last_seen_subdistrict', sql.NVarChar, body.subdistrict || '')
        .input('last_seen_district', sql.NVarChar, body.district || '')
        .input('last_seen_province', sql.NVarChar, body.province || '')
        .query(`
          INSERT INTO Last_Seen_Log (log_id, Last_Seen_date, Last_Seen_time, Last_Seen_place, Last_Seen_subdistrict, Last_Seen_district, Last_Seen_province)
          VALUES (@log_id, @last_seen_date, @last_seen_time, @last_seen_place, @last_seen_subdistrict, @last_seen_district, @last_seen_province);
        `);

      // --- 7. Missingperson_Character_Log (รูปพรรณ + รูปภาพ) ---
      const pick = (value, other) => (value === 'อื่นๆ' ? (other || '') : (value || 'ไม่ระบุ'));
      await transaction.request()
        .input('log_id', sql.Int, log_id)
        .input('character_image_url', sql.NVarChar(2083), missingImageUrl || '')
        .input('character_skin_color', sql.NVarChar, pick(body.skin_color, body.skin_color_other))
        .input('character_body_shape', sql.NVarChar, pick(body.body_shape, body.body_shape_other))
        .input('character_hair_style', sql.NVarChar, pick(body.hair_style, body.hair_style_other))
        .input('character_hair_color', sql.NVarChar, body.hair_color || 'ไม่ระบุ')
        .input('character_height_cm', sql.Int, safeInt(body.missing_height))
        .query(`
          INSERT INTO Missingperson_Character_Log (log_id, character_image_url, character_skin_color, character_body_shape, character_hair_style, character_hair_color, character_height_cm)
          VALUES (@log_id, @character_image_url, @character_skin_color, @character_body_shape, @character_hair_style, @character_hair_color, @character_height_cm);
        `);

      // --- 8. PoliceReport (ใบแจ้งความ — ค่าจาก OCR ที่ผู้ใช้ตรวจแล้ว) ---
      await transaction.request()
        .input('policereport_number', sql.NVarChar, body.policereport_number || `PR-${Date.now().toString().slice(-6)}`)
        .input('policereport_date', sql.DateTime, safeDate(body.policereport_date) || new Date())
        .input('policereport_time', sql.VarChar, normalizeTime(body.policereport_time))
        .input('policereport_location', sql.NVarChar, body.policereport_location || body.police_station || 'ไม่ระบุ')
        .input('policereport_purpose', sql.NVarChar, body.policereport_purpose || 'แจ้งความคนหาย')
        .input('policereport_document', sql.NVarChar(2083), policeDocUrl || '')
        .input('policereport_name', sql.NVarChar, body.policereport_name || 'ไม่ระบุชื่อ')
        .input('case_id', sql.Int, case_id)
        .input('policestation_id', sql.Int, final_police_station_id)
        .query(`
          INSERT INTO PoliceReport (policereport_number, policereport_date, policereport_time, policereport_location, policereport_purpose, policereport_document, policereport_name, case_id, policestation_id)
          VALUES (@policereport_number, @policereport_date, @policereport_time, @policereport_location, @policereport_purpose, @policereport_document, @policereport_name, @case_id, @policestation_id);
        `);

      await transaction.commit();
      return res.status(200).json({ success: true, message: 'บันทึกข้อมูลสำเร็จ', case_id });
    } catch (err) {
      console.error('POST /cases error:', err);
      if (transaction && transaction._aborted !== true) {
        try { await transaction.rollback(); } catch (rbErr) { /* transaction จบไปแล้ว */ }
      }
      return res.status(500).json({ success: false, message: 'เกิดข้อผิดพลาดในการบันทึกข้อมูล', error: err.message });
    }
  }
);

// ==========================================
// 5. GET /api/cases — รายการเคส (ใช้ในหน้า ติดตามคนหาย / หน้าแรก / แดชบอร์ด / ค้นหาเคสตอนแจ้งเบาะแส)
//    ?search=  ชื่อ / รหัสเคส / เลขบัตร     ?status=  active | closed | ชื่อสถานะ
//    ?priority= high | medium | ชื่อระดับ  ?province= ชื่อจังหวัดที่หาย
// ==========================================
router.get('/cases', async (req, res) => {
  try {
    const search = String(req.query.search || '').trim();
    const status = String(req.query.status || '').trim();
    const priority = String(req.query.priority || '').trim();
    const province = String(req.query.province || '').trim();

    const pool = await sql.connect(dbConfig);
    const request = pool.request();
    const where = [];

    if (search) {
      request.input('search', sql.NVarChar(255), `%${search}%`);
      where.push(`(m.missingperson_name LIKE @search
                   OR CAST(c.case_id AS NVARCHAR(50)) LIKE @search
                   OR CAST(m.missingperson_identity AS NVARCHAR(MAX)) LIKE @search)`);
    }

    if (status === 'active') {
      where.push(`c.case_latest_status NOT IN (${closedIn()})`);
    } else if (status === 'closed') {
      where.push(`c.case_latest_status IN (${closedIn()})`);
    } else if (status) {
      request.input('status', sql.NVarChar(100), status);
      where.push('c.case_latest_status = @status');
    }

    if (priority === 'high') {
      where.push(`c.case_priority IN (N'เร่งด่วนมาก', N'high')`);
    } else if (priority === 'medium') {
      where.push(`c.case_priority IN (N'เร่งด่วน', N'medium')`);
    } else if (priority) {
      request.input('priority', sql.NVarChar(100), priority);
      where.push('c.case_priority = @priority');
    }

    if (province) {
      request.input('province', sql.NVarChar(100), province);
      where.push('ls.Last_Seen_province = @province');
    }

    const result = await request.query(`
      SET NOCOUNT ON;
      SELECT
        c.case_id, c.case_priority, c.case_latest_status, c.case_missing_reason,
        c.case_received_date, c.case_notes, c.case_relation_to_missing, c.staff_id,
        m.missingperson_title, m.missingperson_name, m.missingperson_gender,
        m.missingperson_birthday, m.missingperson_age, m.missingperson_race,
        ls.Last_Seen_place, ls.Last_Seen_subdistrict, ls.Last_Seen_district,
        ls.Last_Seen_province, ls.Last_Seen_date,
        ch.character_image_url,
        ps.policestation_name
      FROM MissingCase c
      JOIN MissingPerson m ON m.missingperson_id = c.missingperson_id
      -- ข้อมูลพบเห็นล่าสุด / รูปพรรณ อยู่ใน log แรกของเคส
      OUTER APPLY (
        SELECT TOP 1 l.* FROM Last_Seen_Log l
        JOIN StatusLog sl ON sl.log_id = l.log_id
        WHERE sl.case_id = c.case_id ORDER BY l.log_id ASC
      ) ls
      OUTER APPLY (
        SELECT TOP 1 ch.* FROM Missingperson_Character_Log ch
        JOIN StatusLog sl ON sl.log_id = ch.log_id
        WHERE sl.case_id = c.case_id ORDER BY ch.log_id ASC
      ) ch
      LEFT JOIN PoliceStation ps ON ps.policestation_id = c.police_station_id
      ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
      ORDER BY c.case_received_date DESC;
    `);

    res.json(result.recordset);
  } catch (err) {
    sendError(res, err, 'ไม่สามารถดึงรายการเคสได้');
  }
});

// ==========================================
// 6. GET /api/cases/:id — รายละเอียดเคส (หน้า case-detail.html)
//    ตอบ { success, case, status_logs, police_reports }
// ==========================================
router.get('/cases/:id', async (req, res) => {
  try {
    const caseId = idParam(req);
    if (!caseId) throw httpError(400, 'รหัสเคสไม่ถูกต้อง');

    const pool = await sql.connect(dbConfig);
    const caseResult = await pool.request()
      .input('case_id', sql.Int, caseId)
      .query(`
        SET NOCOUNT ON;
        SELECT
          c.case_id, c.case_priority, c.case_latest_status, c.case_missing_reason,
          c.case_received_date, c.case_notes, c.case_relation_to_missing, c.staff_id,
          m.missingperson_title, m.missingperson_name, m.missingperson_gender,
          m.missingperson_birthday, m.missingperson_age, m.missingperson_race, m.missingperson_identity,
          ls.Last_Seen_place, ls.Last_Seen_subdistrict, ls.Last_Seen_district,
          ls.Last_Seen_province, ls.Last_Seen_date, ls.Last_Seen_time,
          ch.character_image_url, ch.character_skin_color, ch.character_body_shape,
          ch.character_hair_style, ch.character_hair_color, ch.character_height_cm,
          ps.policestation_name, ps.policestation_province, ps.policestation_phone
        FROM MissingCase c
        JOIN MissingPerson m ON m.missingperson_id = c.missingperson_id
        OUTER APPLY (
          SELECT TOP 1 l.* FROM Last_Seen_Log l
          JOIN StatusLog sl ON sl.log_id = l.log_id
          WHERE sl.case_id = c.case_id ORDER BY l.log_id ASC
        ) ls
        OUTER APPLY (
          SELECT TOP 1 ch.* FROM Missingperson_Character_Log ch
          JOIN StatusLog sl ON sl.log_id = ch.log_id
          WHERE sl.case_id = c.case_id ORDER BY ch.log_id ASC
        ) ch
        LEFT JOIN PoliceStation ps ON ps.policestation_id = c.police_station_id
        WHERE c.case_id = @case_id;
      `);
    if (caseResult.recordset.length === 0) throw httpError(404, 'ไม่พบเคสนี้ในระบบ');

    // ประวัติการเปลี่ยนสถานะ (เก่า → ใหม่)
    const logs = await pool.request()
      .input('case_id', sql.Int, caseId)
      .query(`
        SET NOCOUNT ON;
        SELECT log_id, case_id, log_case_status, log_logged_by, log_description, log_logged_date
        FROM StatusLog WHERE case_id = @case_id ORDER BY log_id ASC;
      `);

    // ใบแจ้งความทั้งหมดของเคส
    const reports = await pool.request()
      .input('case_id', sql.Int, caseId)
      .query(`
        SET NOCOUNT ON;
        SELECT policereport_id, policereport_number, policereport_date, policereport_time,
               policereport_location, policereport_purpose, policereport_document, policereport_name
        FROM PoliceReport WHERE case_id = @case_id ORDER BY policereport_id ASC;
      `);

    res.json({
      success: true,
      case: caseResult.recordset[0],
      status_logs: logs.recordset,
      police_reports: reports.recordset,
    });
  } catch (err) {
    sendError(res, err, 'ไม่สามารถดึงรายละเอียดเคสได้');
  }
});

// ==========================================
// 7. GET /api/cases/:id/status-logs — ประวัติสถานะของเคส
// ==========================================
router.get('/cases/:id/status-logs', async (req, res) => {
  try {
    const caseId = idParam(req);
    if (!caseId) throw httpError(400, 'case_id ไม่ถูกต้อง');

    const pool = await sql.connect(dbConfig);
    const caseResult = await pool.request()
      .input('case_id', sql.Int, caseId)
      .query('SELECT case_id, case_latest_status FROM MissingCase WHERE case_id = @case_id');
    if (caseResult.recordset.length === 0) throw httpError(404, 'ไม่พบเคสนี้');

    const result = await pool.request()
      .input('case_id', sql.Int, caseId)
      .query(`
        SELECT log_id, case_id, log_case_status, log_logged_by, log_description, log_logged_date
        FROM StatusLog WHERE case_id = @case_id ORDER BY log_logged_date ASC, log_id ASC
      `);

    res.json({
      success: true,
      case_id: caseId,
      current_status: caseResult.recordset[0].case_latest_status,
      total: result.recordset.length,
      status_logs: result.recordset,
    });
  } catch (err) {
    sendError(res, err, 'ไม่สามารถดึงประวัติสถานะได้');
  }
});

// ==========================================
// 8. เปลี่ยนสถานะเคสตามขั้นตอน — POST /api/cases/:id/<action>
//    Body (JSON): { logged_by, description }
// ==========================================

// สถานะไหนไปต่อสถานะไหนได้บ้าง
const ALLOWED_TRANSITIONS = {
  [CASE_STATUSES.RECEIVED]: [CASE_STATUSES.REVIEWING],
  [CASE_STATUSES.REVIEWING]: [CASE_STATUSES.SEARCHING],
  [CASE_STATUSES.SEARCHING]: [CASE_STATUSES.FOUND_SAFE, CASE_STATUSES.FOUND_DEAD],
  [CASE_STATUSES.FOUND_SAFE]: [CASE_STATUSES.CLOSED],
  [CASE_STATUSES.FOUND_DEAD]: [CASE_STATUSES.CLOSED],
  [CASE_STATUSES.CLOSED]: [CASE_STATUSES.RESUMED],
  [CASE_STATUSES.RESUMED]: [CASE_STATUSES.SEARCHING],
};

// action ใน URL → สถานะใหม่ + ข้อความตอบกลับ + คำอธิบายเริ่มต้นใน StatusLog
const STATUS_ACTIONS = {
  'start-review': { status: CASE_STATUSES.REVIEWING, message: 'เริ่มตรวจสอบข้อมูลแล้ว', description: 'เจ้าหน้าที่เริ่มตรวจสอบข้อมูล' },
  'start-search': { status: CASE_STATUSES.SEARCHING, message: 'เริ่มค้นหาแล้ว', description: 'เจ้าหน้าที่เริ่มดำเนินการค้นหาและประกาศโพสต์หา' },
  'found-safe': { status: CASE_STATUSES.FOUND_SAFE, message: 'อัปเดตสถานะพบเจอ - ปลอดภัยแล้ว', description: 'พบตัวบุคคลแล้วและปลอดภัย' },
  'found-dead': { status: CASE_STATUSES.FOUND_DEAD, message: 'อัปเดตสถานะพบเจอ - เสียชีวิตแล้ว', description: 'พบตัวบุคคลแล้วและเสียชีวิต' },
  'close': { status: CASE_STATUSES.CLOSED, message: 'ปิดเคสสำเร็จ', description: 'ปิดเคส' },
  'resume-search': { status: CASE_STATUSES.RESUMED, message: 'กลับมาค้นหาอีกครั้งแล้ว', description: 'เปิดการค้นหาอีกครั้ง' },
};

// เปลี่ยนสถานะ 1 ครั้ง = อัปเดต MissingCase + เพิ่มแถว StatusLog (ใน transaction เดียวกัน)
async function changeCaseStatus({ caseId, newStatus, loggedBy, description, transaction }) {
  const current = await transaction.request()
    .input('case_id', sql.Int, caseId)
    .query('SELECT case_id, case_latest_status FROM MissingCase WHERE case_id = @case_id');
  if (current.recordset.length === 0) throw httpError(404, 'ไม่พบเคสที่ต้องการเปลี่ยนสถานะ');

  const currentStatus = current.recordset[0].case_latest_status;
  if (currentStatus === newStatus) throw httpError(400, `เคสนี้มีสถานะเป็น "${newStatus}" อยู่แล้ว`);
  if (!(ALLOWED_TRANSITIONS[currentStatus] || []).includes(newStatus)) {
    throw httpError(400, `ไม่สามารถเปลี่ยนสถานะจาก "${currentStatus}" เป็น "${newStatus}"`);
  }

  await transaction.request()
    .input('case_id', sql.Int, caseId)
    .input('new_status', sql.NVarChar, newStatus)
    .query('UPDATE MissingCase SET case_latest_status = @new_status WHERE case_id = @case_id');

  const logResult = await transaction.request()
    .input('case_id', sql.Int, caseId)
    .input('status', sql.NVarChar, newStatus)
    .input('logged_by', sql.NVarChar, loggedBy)
    .input('description', sql.NVarChar, description)
    .query(`
      INSERT INTO StatusLog (case_id, log_case_status, log_logged_by, log_description)
      OUTPUT INSERTED.log_id
      VALUES (@case_id, @status, @logged_by, @description)
    `);

  return { previous_status: currentStatus, current_status: newStatus, log_id: logResult.recordset[0].log_id };
}

Object.entries(STATUS_ACTIONS).forEach(([action, cfg]) => {
  router.post(`/cases/:id/${action}`, requireRole('admin'), async (req, res) => {
    let transaction;
    try {
      const caseId = idParam(req);
      if (!caseId) throw httpError(400, 'case_id ไม่ถูกต้อง');
      const body = req.body || {};

      const pool = await sql.connect(dbConfig);
      transaction = new sql.Transaction(pool);
      await transaction.begin();
      const result = await changeCaseStatus({
        caseId,
        newStatus: cfg.status,
        loggedBy: currentUser(req).name || 'เจ้าหน้าที่',
        description: body.description || cfg.description,
        transaction,
      });
      await transaction.commit();

      res.json({ success: true, message: cfg.message, case_id: caseId, ...result });
    } catch (err) {
      if (transaction) { try { await transaction.rollback(); } catch (_) { /* ยังไม่เริ่ม/จบไปแล้ว */ } }
      sendError(res, err, 'ไม่สามารถเปลี่ยนสถานะเคสได้');
    }
  });
});

// ==========================================
// 9. GET /api/stats — ตัวเลขสรุปหน้าแรก
// ==========================================
router.get('/stats', async (req, res) => {
  try {
    const pool = await sql.connect(dbConfig);
    const result = await pool.request().query(`
      SET NOCOUNT ON;
      SELECT
        (SELECT COUNT(*) FROM MissingCase) AS total,
        (SELECT COUNT(*) FROM MissingCase WHERE case_latest_status NOT IN (${closedIn()})) AS active,
        (SELECT COUNT(*) FROM MissingCase WHERE case_latest_status IN (${closedIn()})) AS resolved,
        (SELECT COUNT(*) FROM Clue WHERE clue_status = N'${CLUE_STATUSES[0]}') AS pending_clues;
    `);
    const row = result.recordset[0];
    res.json({ total: row.total, active: row.active, resolved: row.resolved, pending_clues: row.pending_clues });
  } catch (err) {
    sendError(res, err, 'ไม่สามารถดึงสถิติได้');
  }
});

// ==========================================
// 10. เบาะแส (Clue)
// ==========================================

// POST /api/clues — บันทึกเบาะแสใหม่ (ฟอร์ม add-clue.html, ไฟล์รูป: clue_image)
router.post('/clues', requireLogin, upload.single('clue_image'), async (req, res) => {
  try {
    const body = req.body || {};
    const caseId = safeInt(body.case_id);
    if (!caseId) throw httpError(400, 'กรุณาเลือกเคสที่ต้องการแจ้งเบาะแส');
    const clueDate = safeDate(body.clue_date);
    if (!clueDate) throw httpError(400, 'กรุณาระบุวันที่พบเห็น');
    const todayInThailand = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }); // "YYYY-MM-DD"
    if (String(body.clue_date).slice(0, 10) > todayInThailand) throw httpError(400, 'วันที่พบเห็นต้องไม่เป็นวันในอนาคต');
    if (!String(body.clue_description || '').trim()) throw httpError(400, 'กรุณาเล่าลักษณะที่พบเห็น');

    const pool = await sql.connect(dbConfig);
    const exists = await pool.request()
      .input('case_id', sql.Int, caseId)
      .query('SELECT case_id FROM MissingCase WHERE case_id = @case_id');
    if (exists.recordset.length === 0) throw httpError(404, 'ไม่พบเคสที่อ้างอิง');

    const user = currentUser(req); // ผู้แจ้ง = คนที่ล็อกอินอยู่ (ญาติ → people_id, เจ้าหน้าที่ → staff_id)
    const isAnonymous = body.is_anonymous === true || body.is_anonymous === 'true';
    const imageUrl = await uploadFileToBlob(req.file);

    const result = await pool.request()
      .input('case_id', sql.Int, caseId)
      .input('clue_contact_source', sql.NVarChar(50), body.clue_contact_source || '')
      .input('clue_contact_detail', sql.NVarChar(255), body.clue_contact_detail || '')
      .input('is_anonymous', sql.Bit, isAnonymous)
      .input('informant_name', sql.NVarChar(150), isAnonymous ? '' : (body.informant_name || ''))
      .input('informant_phone', sql.NVarChar(30), isAnonymous ? '' : (body.informant_phone || ''))
      .input('clue_date', sql.Date, clueDate)
      .input('clue_time', sql.VarChar, body.clue_time ? normalizeTime(body.clue_time) : null)
      .input('clue_confidence', sql.NVarChar(50), body.clue_confidence || '')
      .input('clue_description', sql.NVarChar(sql.MAX), body.clue_description)
      .input('clue_location_detail', sql.NVarChar(500), body.clue_location_detail || '')
      .input('clue_subdistrict', sql.NVarChar(100), body.subdistrict || '')
      .input('clue_district', sql.NVarChar(100), body.district || '')
      .input('clue_province', sql.NVarChar(100), body.province || '')
      .input('clue_image_url', sql.NVarChar(2083), imageUrl || '')
      .input('clue_status', sql.NVarChar(50), CLUE_STATUSES[0])
      .input('people_id', sql.Int, user.role === 'relative' ? user.user_id : null)
      .input('staff_id', sql.Int, user.role === 'admin' ? user.user_id : null)
      .query(`
        INSERT INTO Clue (case_id, clue_contact_source, clue_contact_detail, is_anonymous, informant_name, informant_phone,
                          clue_date, clue_time, clue_confidence, clue_description, clue_location_detail,
                          clue_subdistrict, clue_district, clue_province, clue_image_url, clue_status, people_id, staff_id)
        OUTPUT INSERTED.clue_id
        VALUES (@case_id, @clue_contact_source, @clue_contact_detail, @is_anonymous, @informant_name, @informant_phone,
                @clue_date, @clue_time, @clue_confidence, @clue_description, @clue_location_detail,
                @clue_subdistrict, @clue_district, @clue_province, @clue_image_url, @clue_status, @people_id, @staff_id)
      `);

    res.status(201).json({ success: true, message: 'บันทึกเบาะแสเรียบร้อยแล้ว', clue_id: result.recordset[0].clue_id, case_id: caseId });
  } catch (err) {
    sendError(res, err, 'ไม่สามารถบันทึกเบาะแสได้');
  }
});

// GET /api/cases/:id/clues — เบาะแสทั้งหมดของเคส (ใหม่ → เก่า)
router.get('/cases/:id/clues', async (req, res) => {
  try {
    const caseId = idParam(req);
    if (!caseId) throw httpError(400, 'รหัสเคสไม่ถูกต้อง');

    const pool = await sql.connect(dbConfig);
    const result = await pool.request()
      .input('case_id', sql.Int, caseId)
      .query(`
        SELECT clue_id, case_id, clue_contact_source, clue_contact_detail, is_anonymous, informant_name, informant_phone,
               clue_date, clue_time, clue_confidence, clue_description, clue_location_detail,
               clue_subdistrict, clue_district, clue_province, clue_image_url, clue_status, clue_created_date
        FROM Clue WHERE case_id = @case_id
        ORDER BY clue_created_date DESC, clue_id DESC
      `);
    // ชื่อ / เบอร์ / ช่องทางติดต่อของผู้แจ้งเบาะแส ส่งให้เฉพาะเจ้าหน้าที่
    const isAdmin = (currentUser(req) || {}).role === 'admin';
    const clues = result.recordset.map((c) => (isAdmin ? c : {
      ...c, informant_name: '', informant_phone: '', clue_contact_detail: '',
    }));
    res.json({ success: true, case_id: caseId, clues });
  } catch (err) {
    sendError(res, err, 'ไม่สามารถดึงเบาะแสได้');
  }
});

// PATCH /api/clues/:id — เปลี่ยนสถานะเบาะแส  Body: { clue_status: "เป็นประโยชน์" | "ข้อมูลเท็จ" | "รอตรวจสอบ" }
router.patch('/clues/:id', requireRole('admin'), async (req, res) => {
  try {
    const clueId = idParam(req);
    if (!clueId) throw httpError(400, 'รหัสเบาะแสไม่ถูกต้อง');
    const status = (req.body || {}).clue_status;
    if (!CLUE_STATUSES.includes(status)) throw httpError(400, 'สถานะเบาะแสไม่ถูกต้อง');

    const pool = await sql.connect(dbConfig);
    const result = await pool.request()
      .input('clue_id', sql.Int, clueId)
      .input('clue_status', sql.NVarChar(50), status)
      .query('UPDATE Clue SET clue_status = @clue_status WHERE clue_id = @clue_id');
    if (result.rowsAffected[0] === 0) throw httpError(404, 'ไม่พบเบาะแสนี้');

    res.json({ success: true, message: `อัปเดตเบาะแสเป็น "${status}" แล้ว`, clue_id: clueId, clue_status: status });
  } catch (err) {
    sendError(res, err, 'ไม่สามารถอัปเดตเบาะแสได้');
  }
});

// ==========================================
// 11. แปลง error จากการอัปโหลดไฟล์ (ไฟล์ใหญ่เกิน / ไม่ใช่รูป / ชื่อฟิลด์ผิด) เป็น JSON
// ==========================================
router.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    const message = err.code === 'LIMIT_FILE_SIZE'
      ? `ไฟล์มีขนาดเกิน ${MAX_FILE_MB} MB`
      : (err.message === 'Unexpected field' ? `ชื่อฟิลด์ไฟล์ไม่ถูกต้อง (${err.field})` : err.message);
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ success: false, message });
  }
  return next(err);
});

module.exports = router;
