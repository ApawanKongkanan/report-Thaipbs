// ==========================================
// เคสคนหาย
//   POST /api/cases                    เพิ่มเคสใหม่                    (admin)
//   GET  /api/cases                    รายการเคส + ค้นหา/กรอง          (admin ทุกเคส / relative เฉพาะเคสที่ตัวเองแจ้ง)
//   GET  /api/cases/:id                รายละเอียดเคส                   (admin ทุกเคส / relative เฉพาะเคสที่ตัวเองแจ้ง)
//   GET  /api/cases/:id/status-logs    ประวัติสถานะ                    (admin ทุกเคส / relative เฉพาะเคสที่ตัวเองแจ้ง)
//   POST /api/cases/:id/<action>       เปลี่ยนสถานะ                     (admin)
//        action = start-review | start-search | found-safe | found-dead | close | resume-search
//        found-safe / found-dead ต้องส่งข้อมูลการพบตัวมาด้วย (found_date, found_province, ...)
//   GET  /api/stats                    ตัวเลขสรุปหน้าแรก               (admin ทั้งระบบ / relative เฉพาะเคสของตัวเอง)
// ==========================================
const express = require('express');
const { sql, getPool, withTransaction } = require('../config/db');
const { HttpError } = require('../utils/httpError');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { documentUpload } = require('../middleware/upload');
const fileStorage = require('../services/fileStorage');
const {
  CASE_STATUSES,
  ACTIVE_STATUSES,
  CLOSED_STATUSES,
  STATUS_ACTIONS,
  bindList,
  changeCaseStatus,
} = require('../services/caseStatus');
const { CLUE_STATUSES } = require('../services/clueStatus');
const v = require('../utils/validators');
const { isRelative, assertCaseAccess } = require('../services/caseAccess');
const found = require('../services/foundLog');

const router = express.Router();

const PRIORITIES = ['ปกติ', 'เร่งด่วน', 'เร่งด่วนมาก'];
// ค่าที่หน้า track ใช้กรอง → ค่าที่เก็บในฐานข้อมูล
const PRIORITY_FILTERS = { high: ['เร่งด่วนมาก', 'high'], medium: ['เร่งด่วน', 'medium'] };

// ------------------------------------------
// ตัวช่วย
// ------------------------------------------

// ตรวจความยาวตามขนาดคอลัมน์ ถ้ายาวเกินให้ตอบ 400 (ไม่ปล่อยให้ SQL Server ตัดข้อมูลหรือ error)
// เบอร์โทรสถานีตำรวจ: รับเฉพาะตัวเลข ขีด และช่องว่าง (ยาวไม่เกิน 50)
// "191" คือเบอร์กลางที่หน้าเว็บใช้แทนเมื่อไม่รู้เบอร์สถานี จึงไม่เก็บ
function stationPhone(value) {
  const phone = typeof value === 'string' ? value.trim() : '';
  if (!phone || phone === '191' || phone.length > 50 || !/^[0-9\- ]+$/.test(phone)) return null;
  return phone;
}

function limited(value, max, label) {
  const s = v.text(value);
  if (s !== null && s.length > max) {
    throw new HttpError(400, `${label} ยาวเกิน ${max} ตัวอักษร`);
  }
  return s;
}

function required(value, max, label) {
  const s = limited(value, max, label);
  if (s === null) throw new HttpError(400, `กรุณากรอก${label}`);
  return s;
}

function checked(value, label) {
  if (value === undefined) throw new HttpError(400, `${label} รูปแบบไม่ถูกต้อง`);
  return value;
}

function parseCaseId(raw) {
  const id = v.positiveInt(raw);
  if (!id) throw new HttpError(400, 'รหัสเคสไม่ถูกต้อง');
  return id;
}

// เลขที่ใบแจ้งความ: ว่างได้ / ถ้ากรอกต้องเป็นรูปแบบตำรวจไทย (ดู v.parsePoliceReportNumber) แล้วเก็บแบบมาตรฐาน
function policeReportNumber(value) {
  const raw = limited(value, 100, 'เลขที่ใบแจ้งความ');
  if (!raw) return raw;
  const parsed = v.parsePoliceReportNumber(raw);
  if (!parsed) {
    throw new HttpError(400, 'เลขที่ใบแจ้งความไม่ถูกต้อง ใช้รูปแบบ "ปจว. ข้อ 12", "คดีอาญาที่ 123/2569" หรือ "ลำดับที่ 5"');
  }
  return parsed.text;
}

// อ่านข้อมูลจากฟอร์มเพิ่มเคส (multipart/form-data) แล้วตรวจทุกช่อง
function parseCaseForm(body) {
  const reporterPhone = v.normalizePhone(body.reporter_phone || '');
  if (!v.isValidThaiMobile(reporterPhone)) {
    throw new HttpError(400, 'เบอร์โทรศัพท์ผู้แจ้งต้องเป็นเบอร์มือถือ 10 หลัก');
  }

  const urgency = v.text(body.urgency_level) || 'ปกติ';
  if (!PRIORITIES.includes(urgency)) throw new HttpError(400, 'ระดับความเร่งด่วนไม่ถูกต้อง');

  let causes = [];
  if (v.text(body.causes)) {
    try {
      causes = JSON.parse(body.causes);
    } catch (_) {
      throw new HttpError(400, 'ข้อมูลสาเหตุการหายไม่ถูกต้อง');
    }
    if (!Array.isArray(causes)) throw new HttpError(400, 'ข้อมูลสาเหตุการหายไม่ถูกต้อง');
  }
  const causesText = causes
    .filter((c) => c && typeof c === 'object' && v.text(c.name))
    .map((c, i) => `${v.positiveInt(c.rank) || i + 1}. ${v.text(c.name)}`)
    .join(', ');

  const idText = (type, number) => {
    const t = v.text(type);
    const n = v.text(number);
    return t || n ? `${t || 'ไม่ระบุ'}: ${n || '-'}` : null;
  };

  return {
    reporter: {
      title: limited(body.reporter_title, 50, 'คำนำหน้าผู้แจ้ง'),
      name: required(body.reporter_name, 150, 'ชื่อผู้แจ้ง'),
      phone: reporterPhone,
      identity: limited(idText(body.reporter_id_type, body.reporter_id_number), 100, 'เลขเอกสารผู้แจ้ง'),
      relation: limited(v.pickWithOther(body.reporter_relationship, body.reporter_relationship_other), 100, 'ความสัมพันธ์กับผู้สูญหาย'),
    },
    missing: {
      title: limited(body.missing_title, 50, 'คำนำหน้าผู้สูญหาย'),
      name: required(body.missing_name, 150, 'ชื่อผู้สูญหาย'),
      identity: limited(idText(body.missing_id_type, body.missing_id_number), 100, 'เลขเอกสารผู้สูญหาย'),
      gender: limited(body.missing_gender, 50, 'เพศ') || 'ไม่ระบุ',
      birthday: checked(v.optionalDate(body.missing_birthdate), 'วันเกิด'),
      age: checked(v.optionalInt(body.missing_age, { min: 0, max: 130 }), 'อายุ'),
      race: limited(body.missing_nationality, 50, 'สัญชาติ') || 'ไทย',
    },
    character: {
      skinColor: limited(v.pickWithOther(body.skin_color, body.skin_color_other), 100, 'สีผิว'),
      bodyShape: limited(v.pickWithOther(body.body_shape, body.body_shape_other), 100, 'รูปร่าง'),
      hairStyle: limited(v.pickWithOther(body.hair_style, body.hair_style_other), 100, 'ทรงผม'),
      hairColor: limited(body.hair_color, 100, 'สีผม'),
      heightCm: checked(v.optionalInt(body.missing_height, { min: 30, max: 250 }), 'ส่วนสูง'),
    },
    lastSeen: {
      date: checked(v.optionalDate(body.last_seen_date), 'วันที่หาย'),
      time: checked(v.optionalTime(body.time_start), 'เวลาที่หาย'),
      place: limited(body.last_seen_place, 500, 'สถานที่พบเห็นล่าสุด'),
      subdistrict: limited(body.subdistrict, 100, 'ตำบล/แขวง'),
      district: limited(body.district, 100, 'อำเภอ/เขต'),
      province: limited(body.province, 100, 'จังหวัด'),
    },
    station: {
      name: limited(body.police_station, 150, 'สถานีตำรวจ') || 'ไม่ระบุ สน/สภ',
      province: limited(body.police_province, 100, 'จังหวัดของสถานีตำรวจ') || 'ไม่ระบุ',
      // เบอร์สถานีจากรายชื่อสถานีในหน้าเว็บ (ไม่บังคับ) เก็บเฉพาะตัวเลข ขีด และช่องว่าง
      phone: stationPhone(body.police_station_phone),
    },
    report: {
      number: policeReportNumber(body.policereport_number),
      date: checked(v.optionalDate(body.policereport_date), 'วันที่แจ้งความ'),
      time: checked(v.optionalTime(body.policereport_time), 'เวลาแจ้งความ'),
      location: limited(body.policereport_location, 150, 'สถานที่แจ้งความ'),
      purpose: limited(body.policereport_purpose, 4000, 'วัตถุประสงค์การแจ้งความ') || 'แจ้งความคนหาย',
      officer: limited(body.policereport_name, 150, 'ชื่อพนักงานสอบสวน'),
    },
    caseInfo: {
      priority: urgency,
      reason: causesText || null,
      notes: limited(body.case_notes, 4000, 'บันทึกเพิ่มเติม'),
    },
    forceCreate: body.force_create === true || body.force_create === 'true',
  };
}

// ------------------------------------------
// POST /api/cases — เพิ่มเคสคนหาย (multipart/form-data)
// ไฟล์: missing_image, police_document
// ------------------------------------------
router.post(
  '/cases',
  requireAuth,
  requireRole(ROLES.ADMIN),
  documentUpload.fields([
    { name: 'missing_image', maxCount: 1 },
    { name: 'police_document', maxCount: 1 },
  ]),
  async (req, res) => {
    const form = parseCaseForm(req.body || {});
    const pool = await getPool();

    // 1) ตรวจเคสซ้ำก่อน (ชื่อเดียวกันที่ยังไม่ปิด) — ยังไม่อัปโหลดไฟล์/ไม่เขียนฐานข้อมูล
    if (!form.forceCreate) {
      const dupReq = pool.request().input('name', sql.NVarChar(255), form.missing.name);
      const closedList = bindList(dupReq, 'closed', CLOSED_STATUSES);
      const dup = await dupReq.query(`
        SELECT TOP (1) c.case_id
        FROM dbo.MissingPerson m
        JOIN dbo.MissingCase c ON c.missingperson_id = m.missingperson_id
        WHERE m.missingperson_name = @name
          AND c.case_latest_status NOT IN (${closedList})
        ORDER BY c.case_id DESC;
      `);
      if (dup.recordset.length > 0) {
        const existingCaseId = dup.recordset[0].case_id;
        throw new HttpError(
          409,
          `พบเคสคนหายที่กำลังดำเนินการอยู่แล้ว (รหัสเคส ${existingCaseId}) หากต้องการบันทึกซ้ำโปรดยืนยันการสร้างเคส`,
          { warning: 'duplicate_open_case', existing_case_id: existingCaseId }
        );
      }
    }

    // 2) บันทึกไฟล์ลง Backend/uploads ก่อนเปิด transaction
    const files = req.files || {};
    const uploaded = [];
    const missingImageUrl = await fileStorage.uploadFile(files.missing_image?.[0], 'missing-person');
    uploaded.push(missingImageUrl);
    const policeDocUrl = await fileStorage.uploadFile(files.police_document?.[0], 'police-report')
      .catch(async (err) => {
        await fileStorage.deleteByUrls(uploaded);
        throw err;
      });
    uploaded.push(policeDocUrl);

    // 3) บันทึกทุกตารางใน transaction เดียว
    let caseId;
    try {
      caseId = await withTransaction(async (tx) => {
        // 3.1 ผู้แจ้ง: ใช้แถวเดิมถ้าเบอร์และเอกสารตรงกัน (คนเดิมแจ้งหลายเคส) ไม่งั้นสร้างใหม่
        //     ไม่ตั้ง account/password ให้ — ญาติต้องสมัครเองผ่าน /api/register
        const existing = await tx.request()
          .input('phone', sql.NVarChar(30), form.reporter.phone)
          .input('identity', sql.NVarChar(255), form.reporter.identity)
          .query(`
            SELECT TOP (1) people_id
            FROM dbo.People WITH (UPDLOCK, HOLDLOCK)
            WHERE REPLACE(REPLACE(LTRIM(RTRIM(people_phone)), '-', ''), ' ', '') = @phone
              AND CAST(people_identity AS NVARCHAR(255)) = @identity
            ORDER BY people_id;
          `);

        let peopleId;
        if (existing.recordset.length > 0) {
          peopleId = existing.recordset[0].people_id;
        } else {
          const people = await tx.request()
            .input('title', sql.NVarChar(50), form.reporter.title)
            .input('name', sql.NVarChar(255), form.reporter.name)
            .input('phone', sql.NVarChar(30), form.reporter.phone)
            .input('identity', sql.NVarChar(255), form.reporter.identity)
            .query(`
              INSERT INTO dbo.People (people_title, people_name, people_phone, people_identity)
              OUTPUT INSERTED.people_id
              VALUES (@title, @name, @phone, @identity);
            `);
          peopleId = people.recordset[0].people_id;
        }

        // 3.2 ผู้สูญหาย
        const missing = await tx.request()
          .input('title', sql.NVarChar(50), form.missing.title)
          .input('name', sql.NVarChar(255), form.missing.name)
          .input('identity', sql.NVarChar(255), form.missing.identity)
          .input('gender', sql.NVarChar(50), form.missing.gender)
          .input('birthday', sql.Date, form.missing.birthday)
          .input('age', sql.Int, form.missing.age)
          .input('race', sql.NVarChar(100), form.missing.race)
          .query(`
            INSERT INTO dbo.MissingPerson (missingperson_title, missingperson_name, missingperson_identity,
              missingperson_gender, missingperson_birthday, missingperson_age, missingperson_race)
            OUTPUT INSERTED.missingperson_id
            VALUES (@title, @name, @identity, @gender, @birthday, @age, @race);
          `);
        const missingPersonId = missing.recordset[0].missingperson_id;

        // 3.3 สถานีตำรวจ: ค้นหาจากชื่อ+จังหวัด ไม่เจอค่อยสร้าง
        const station = await tx.request()
          .input('name', sql.NVarChar(255), form.station.name)
          .input('province', sql.NVarChar(100), form.station.province)
          .input('phone', sql.NVarChar(50), form.station.phone)
          .query(`
            DECLARE @id INT;
            SELECT TOP (1) @id = policestation_id
            FROM dbo.PoliceStation WITH (UPDLOCK, HOLDLOCK)
            WHERE policestation_name = @name AND policestation_province = @province;
            IF @id IS NULL
            BEGIN
              INSERT INTO dbo.PoliceStation (policestation_name, policestation_province, policestation_phone)
              VALUES (@name, @province, @phone);
              SET @id = CAST(SCOPE_IDENTITY() AS INT);
            END
            ELSE IF @phone IS NOT NULL
              -- สถานีที่มีอยู่แล้วแต่ยังไม่มีเบอร์ ให้เติมเบอร์ (ไม่ทับเบอร์เดิม)
              UPDATE dbo.PoliceStation SET policestation_phone = @phone
              WHERE policestation_id = @id AND policestation_phone IS NULL;
            SELECT @id AS policestation_id;
          `);
        const stationId = station.recordset[0].policestation_id;

        // 3.4 เคส (staff_id = เจ้าหน้าที่ที่ login อยู่ ไม่รับจาก body)
        const created = await tx.request()
          .input('priority', sql.NVarChar(50), form.caseInfo.priority)
          .input('status', sql.NVarChar(100), CASE_STATUSES.RECEIVED)
          .input('reason', sql.NVarChar(sql.MAX), form.caseInfo.reason)
          .input('notes', sql.NVarChar(sql.MAX), form.caseInfo.notes)
          .input('relation', sql.NVarChar(100), form.reporter.relation)
          .input('staff_id', sql.Int, req.user.id)
          .input('people_id', sql.Int, peopleId)
          .input('missingperson_id', sql.Int, missingPersonId)
          .input('station_id', sql.Int, stationId)
          .query(`
            INSERT INTO dbo.MissingCase (case_priority, case_latest_status, case_missing_reason, case_received_date,
              case_notes, case_relation_to_missing, staff_id, people_id, missingperson_id, police_station_id)
            OUTPUT INSERTED.case_id
            VALUES (@priority, @status, @reason, GETUTCDATE(),
              @notes, @relation, @staff_id, @people_id, @missingperson_id, @station_id);
          `);
        const newCaseId = created.recordset[0].case_id;

        // 3.5 StatusLog แรก (log_id นี้ใช้ร่วมกับ Last_Seen_Log และ Character_Log)
        const log = await tx.request()
          .input('case_id', sql.Int, newCaseId)
          .input('status', sql.NVarChar(100), CASE_STATUSES.RECEIVED)
          .input('by', sql.NVarChar(255), req.user.name)
          .input('desc', sql.NVarChar(sql.MAX), 'เจ้าหน้าที่บันทึกเคสคนหายเข้าระบบ')
          .query(`
            INSERT INTO dbo.StatusLog (case_id, log_case_status, log_logged_by, log_description, log_logged_date)
            OUTPUT INSERTED.log_id
            VALUES (@case_id, @status, @by, @desc, GETUTCDATE());
          `);
        const logId = log.recordset[0].log_id;

        // 3.6 จุดที่พบเห็นล่าสุด
        await tx.request()
          .input('log_id', sql.Int, logId)
          .input('date', sql.Date, form.lastSeen.date)
          .input('time', sql.VarChar(8), form.lastSeen.time)
          .input('place', sql.NVarChar(255), form.lastSeen.place)
          .input('subdistrict', sql.NVarChar(100), form.lastSeen.subdistrict)
          .input('district', sql.NVarChar(100), form.lastSeen.district)
          .input('province', sql.NVarChar(100), form.lastSeen.province)
          .query(`
            INSERT INTO dbo.Last_Seen_Log (log_id, Last_Seen_date, Last_Seen_time, Last_Seen_place,
              Last_Seen_subdistrict, Last_Seen_district, Last_Seen_province)
            VALUES (@log_id, @date, CAST(@time AS TIME), @place, @subdistrict, @district, @province);
          `);

        // 3.7 ลักษณะรูปพรรณ
        await tx.request()
          .input('log_id', sql.Int, logId)
          .input('image', sql.NVarChar(2083), missingImageUrl)
          .input('skin', sql.NVarChar(50), form.character.skinColor)
          .input('body', sql.NVarChar(100), form.character.bodyShape)
          .input('hair_style', sql.NVarChar(100), form.character.hairStyle)
          .input('hair_color', sql.NVarChar(50), form.character.hairColor)
          .input('height', sql.Int, form.character.heightCm)
          .query(`
            INSERT INTO dbo.Missingperson_Character_Log (log_id, character_image_url, character_skin_color,
              character_body_shape, character_hair_style, character_hair_color, character_height_cm)
            VALUES (@log_id, @image, @skin, @body, @hair_style, @hair_color, @height);
          `);

        // 3.8 ใบแจ้งความ
        await tx.request()
          .input('number', sql.NVarChar(100), form.report.number)
          .input('date', sql.DateTime, form.report.date)
          .input('time', sql.VarChar(8), form.report.time)
          .input('location', sql.NVarChar(255), form.report.location || form.station.name)
          .input('purpose', sql.NVarChar(sql.MAX), form.report.purpose)
          .input('document', sql.NVarChar(2083), policeDocUrl)
          .input('officer', sql.NVarChar(255), form.report.officer)
          .input('case_id', sql.Int, newCaseId)
          .input('station_id', sql.Int, stationId)
          .query(`
            INSERT INTO dbo.PoliceReport (policereport_number, policereport_date, policereport_time,
              policereport_location, policereport_purpose, policereport_document, policereport_name,
              case_id, policestation_id)
            VALUES (@number, @date, CAST(@time AS TIME), @location, @purpose, @document, @officer,
              @case_id, @station_id);
          `);

        return newCaseId;
      });
    } catch (err) {
      // บันทึกไม่สำเร็จ → ลบไฟล์ที่บันทึกไปแล้ว ไม่ให้มีไฟล์ขยะค้างใน uploads
      await fileStorage.deleteByUrls(uploaded);
      throw err;
    }

    res.status(201).json({ success: true, message: 'บันทึกข้อมูลสำเร็จ', case_id: caseId });
  }
);

// ------------------------------------------
// GET /api/cases?search=&status=&priority=&province=
// status: active | closed | <ชื่อสถานะ>   priority: high | medium | <ค่าในฐานข้อมูล>
// ------------------------------------------
router.get('/cases', requireAuth, async (req, res) => {
  const search = limited(req.query.search, 100, 'คำค้นหา');
  const status = limited(req.query.status, 100, 'สถานะ');
  const priority = limited(req.query.priority, 50, 'ความเร่งด่วน');
  const province = limited(req.query.province, 100, 'จังหวัด');

  const pool = await getPool();
  const request = pool.request();
  const where = [];

  // ญาติเห็นเฉพาะเคสที่ตัวเองแจ้ง
  if (isRelative(req.user)) {
    request.input('people_id', sql.Int, req.user.id);
    where.push('c.people_id = @people_id');
  }

  if (search) {
    request.input('search', sql.NVarChar(255), `%${search}%`);
    request.input('search_id', sql.Int, v.positiveInt(search.replace(/^#/, '')));
    const conditions = ['m.missingperson_name LIKE @search', 'c.case_id = @search_id'];
    // ค้นหาด้วยเลขบัตรได้เฉพาะเจ้าหน้าที่ (ข้อมูลส่วนบุคคล)
    if (req.user.role === ROLES.ADMIN) {
      conditions.push('CAST(m.missingperson_identity AS NVARCHAR(255)) LIKE @search');
    }
    where.push(`(${conditions.join(' OR ')})`);
  }

  if (status === 'active') {
    where.push(`c.case_latest_status IN (${bindList(request, 'st', ACTIVE_STATUSES)})`);
  } else if (status === 'closed') {
    where.push(`c.case_latest_status IN (${bindList(request, 'st', CLOSED_STATUSES)})`);
  } else if (status) {
    request.input('status', sql.NVarChar(100), status);
    where.push('c.case_latest_status = @status');
  }

  if (priority) {
    const values = PRIORITY_FILTERS[priority] || [priority];
    where.push(`c.case_priority IN (${bindList(request, 'pr', values)})`);
  }

  if (province) {
    request.input('province', sql.NVarChar(100), province);
    where.push('ls.Last_Seen_province = @province');
  }

  // ข้อมูลการพบตัวล่าสุด (เฉพาะเคสที่พบ/ปิดแล้ว) — ฐานข้อมูลที่ยังไม่ได้รัน migration จะข้ามส่วนนี้
  const withFound = await found.hasFoundLogTable(pool);
  const foundSelect = withFound ? `,\n      ${found.FOUND_SELECT_SQL}` : '';
  const foundApply = withFound ? found.foundApplySql(bindList(request, 'fc', CLOSED_STATUSES)) : '';

  const result = await request.query(`
    SELECT
      c.case_id, c.case_priority, c.case_latest_status, c.case_missing_reason,
      c.case_received_date, c.case_notes, c.case_relation_to_missing, c.staff_id,
      m.missingperson_title, m.missingperson_name, m.missingperson_gender,
      m.missingperson_birthday, m.missingperson_age, m.missingperson_race,
      ls.Last_Seen_place, ls.Last_Seen_subdistrict, ls.Last_Seen_district,
      ls.Last_Seen_province, ls.Last_Seen_date,
      ch.character_image_url,
      ps.policestation_name${foundSelect}
    FROM dbo.MissingCase c
    JOIN dbo.MissingPerson m ON m.missingperson_id = c.missingperson_id
    OUTER APPLY (
      SELECT TOP (1) l.*
      FROM dbo.Last_Seen_Log l
      JOIN dbo.StatusLog sl ON sl.log_id = l.log_id
      WHERE sl.case_id = c.case_id
      ORDER BY l.log_id
    ) ls
    OUTER APPLY (
      SELECT TOP (1) x.character_image_url
      FROM dbo.Missingperson_Character_Log x
      JOIN dbo.StatusLog sl ON sl.log_id = x.log_id
      WHERE sl.case_id = c.case_id
      ORDER BY x.log_id
    ) ch${foundApply}
    LEFT JOIN dbo.PoliceStation ps ON ps.policestation_id = c.police_station_id
    ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
    ORDER BY c.case_received_date DESC, c.case_id DESC;
  `);

  // หน้าเว็บเดิมรับเป็น array ตรง ๆ จึงคงรูปแบบไว้
  res.json(result.recordset);
});

// ------------------------------------------
// GET /api/cases/:id → { success, case, status_logs, police_reports }
// ------------------------------------------
router.get('/cases/:id', requireAuth, async (req, res) => {
  const caseId = parseCaseId(req.params.id);
  const pool = await getPool();
  const detailRequest = pool.request().input('case_id', sql.Int, caseId);
  const withFound = await found.hasFoundLogTable(pool);
  const foundSelect = withFound ? `,\n        ${found.FOUND_SELECT_SQL}` : '';
  const foundApply = withFound ? found.foundApplySql(bindList(detailRequest, 'fc', CLOSED_STATUSES)) : '';

  const caseResult = await detailRequest
    .query(`
      SELECT
        c.case_id, c.case_priority, c.case_latest_status, c.case_missing_reason,
        c.case_received_date, c.case_notes, c.case_relation_to_missing, c.staff_id, c.people_id,
        m.missingperson_id, m.missingperson_title, m.missingperson_name, m.missingperson_gender,
        m.missingperson_birthday, m.missingperson_age, m.missingperson_race, m.missingperson_identity,
        ls.Last_Seen_place, ls.Last_Seen_subdistrict, ls.Last_Seen_district,
        ls.Last_Seen_province, ls.Last_Seen_date, ls.Last_Seen_time,
        ch.character_image_url, ch.character_skin_color, ch.character_body_shape,
        ch.character_hair_style, ch.character_hair_color, ch.character_height_cm,
        ps.policestation_name, ps.policestation_province, ps.policestation_phone,
        -- ผู้แจ้ง (เฉพาะหน้ารายละเอียด ไม่ส่งในรายการเคส) — ไม่ส่งชื่อบัญชีและรหัสผ่าน
        p.people_title AS reporter_title, p.people_name AS reporter_name,
        p.people_phone AS reporter_phone, p.people_identity AS reporter_identity,
        CAST(CASE WHEN p.people_account IS NULL THEN 0 ELSE 1 END AS BIT) AS reporter_registered${foundSelect}
      FROM dbo.MissingCase c
      JOIN dbo.MissingPerson m ON m.missingperson_id = c.missingperson_id
      OUTER APPLY (
        SELECT TOP (1) l.*
        FROM dbo.Last_Seen_Log l
        JOIN dbo.StatusLog sl ON sl.log_id = l.log_id
        WHERE sl.case_id = c.case_id
        ORDER BY l.log_id
      ) ls
      OUTER APPLY (
        SELECT TOP (1) x.*
        FROM dbo.Missingperson_Character_Log x
        JOIN dbo.StatusLog sl ON sl.log_id = x.log_id
        WHERE sl.case_id = c.case_id
        ORDER BY x.log_id
      ) ch${foundApply}
      LEFT JOIN dbo.PoliceStation ps ON ps.policestation_id = c.police_station_id
      LEFT JOIN dbo.People p ON p.people_id = c.people_id
      WHERE c.case_id = @case_id;
    `);

  if (caseResult.recordset.length === 0) throw new HttpError(404, 'ไม่พบเคสนี้ในระบบ');
  // ญาติเปิดได้เฉพาะเคสที่ตัวเองแจ้ง (เคสของคนอื่นตอบ 404 เหมือนไม่มีเคสนี้)
  assertCaseAccess(req.user, caseResult.recordset[0], 'ไม่พบเคสนี้ในระบบ');

  const [logs, reports] = await Promise.all([
    pool.request()
      .input('case_id', sql.Int, caseId)
      .query(`
        SELECT log_id, case_id, log_case_status, log_logged_by, log_description, log_logged_date
        FROM dbo.StatusLog
        WHERE case_id = @case_id
        ORDER BY log_id;
      `),
    pool.request()
      .input('case_id', sql.Int, caseId)
      .query(`
        SELECT policereport_id, policereport_number, policereport_date, policereport_time,
               policereport_location, policereport_purpose, policereport_document, policereport_name
        FROM dbo.PoliceReport
        WHERE case_id = @case_id
        ORDER BY policereport_id;
      `),
  ]);

  // ถึงตรงนี้ผู้ขอเป็นเจ้าหน้าที่ หรือญาติที่เป็นผู้แจ้งเคสนี้เอง → เห็นข้อมูลเต็ม (ไม่ส่ง people_id ออกไป)
  const caseData = { ...caseResult.recordset[0] };
  delete caseData.people_id;

  res.json({
    success: true,
    case: caseData,
    status_logs: logs.recordset,
    police_reports: reports.recordset,
  });
});

// ------------------------------------------
// GET /api/cases/:id/status-logs
// ------------------------------------------
router.get('/cases/:id/status-logs', requireAuth, async (req, res) => {
  const caseId = parseCaseId(req.params.id);
  const pool = await getPool();

  const result = await pool.request()
    .input('case_id', sql.Int, caseId)
    .query(`
      SELECT case_latest_status, people_id FROM dbo.MissingCase WHERE case_id = @case_id;

      SELECT log_id, case_id, log_case_status, log_logged_by, log_description, log_logged_date
      FROM dbo.StatusLog
      WHERE case_id = @case_id
      ORDER BY log_logged_date, log_id;
    `);

  const [caseRows, logRows] = result.recordsets;
  assertCaseAccess(req.user, caseRows[0], 'ไม่พบเคสนี้');

  res.json({
    success: true,
    case_id: caseId,
    current_status: caseRows[0].case_latest_status,
    total: logRows.length,
    status_logs: logRows,
  });
});

// ------------------------------------------
// POST /api/cases/:id/<action> — เปลี่ยนสถานะ
// Body (ไม่บังคับ): { description }
// ผู้บันทึก (log_logged_by) ใช้ชื่อจาก token ไม่รับจาก body
// ------------------------------------------
router.post('/cases/:id/:action', requireAuth, requireRole(ROLES.ADMIN), async (req, res) => {
  const action = STATUS_ACTIONS[req.params.action];
  if (!action) throw new HttpError(404, `ไม่รู้จักคำสั่ง "${req.params.action}"`);

  const caseId = parseCaseId(req.params.id);
  const note = limited(req.body && req.body.description, 2000, 'รายละเอียด');

  // พบเจอ: ต้องมีข้อมูลการพบตัว (วันที่ จังหวัด ฯลฯ) บันทึกลง Found_Log ใน transaction เดียวกัน
  let foundForm = null;
  if (action.found) {
    const pool = await getPool();
    if (!(await found.hasFoundLogTable(pool))) {
      throw new HttpError(503, 'ฐานข้อมูลยังไม่มีตาราง Found_Log กรุณารัน: cd Backend && node scripts/migrate-found-log.js');
    }
    const ls = await pool.request()
      .input('case_id', sql.Int, caseId)
      .query(`
        SELECT TOP (1) CONVERT(VARCHAR(10), l.Last_Seen_date, 23) AS last_seen_date
        FROM dbo.Last_Seen_Log l
        JOIN dbo.StatusLog sl ON sl.log_id = l.log_id
        WHERE sl.case_id = @case_id
        ORDER BY l.log_id;
      `);
    const lastSeenDate = ls.recordset[0] ? ls.recordset[0].last_seen_date : null;
    foundForm = found.parseFoundForm(req.body, { dead: Boolean(action.dead), lastSeenDate });
  }

  const description = foundForm
    ? [found.describeFound(foundForm, Boolean(action.dead)), note].filter(Boolean).join('\n')
    : note || action.description;

  const result = await withTransaction(async (tx) => {
    const changed = await changeCaseStatus(tx, {
      caseId,
      newStatus: action.status,
      loggedBy: req.user.name,
      description,
    });
    if (foundForm) await found.insertFoundLog(tx, changed.log_id, foundForm);
    return changed;
  });

  res.json({ success: true, message: action.message, case_id: caseId, ...result });
});

// ------------------------------------------
// GET /api/stats → { total, active, resolved, pending_clues, active_pending_clues, active_cases_with_pending_clues }
// pending_clues                   = เบาะแสสถานะ "รอตรวจสอบ" ทั้งหมด
// active_pending_clues            = เบาะแส "รอตรวจสอบ" ของเคสที่ยังติดตามค้นหาอยู่ (เป็นส่วนหนึ่งของ active)
// active_cases_with_pending_clues = จำนวนเคสที่ยังติดตามค้นหา และมีเบาะแสรอตรวจสอบอย่างน้อย 1 รายการ
// ญาติ: นับเฉพาะเคสที่ตัวเองแจ้ง
// ------------------------------------------
router.get('/stats', requireAuth, async (req, res) => {
  const pool = await getPool();
  const request = pool.request();
  const active = bindList(request, 'a', ACTIVE_STATUSES);
  const closed = bindList(request, 'c', CLOSED_STATUSES);
  request.input('pending_clue', sql.NVarChar(50), CLUE_STATUSES.PENDING);

  let scope = '1 = 1';
  if (isRelative(req.user)) {
    request.input('people_id', sql.Int, req.user.id);
    scope = 'mc.people_id = @people_id';
  }

  const result = await request.query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.MissingCase mc WHERE ${scope}) AS total,
      (SELECT COUNT(*) FROM dbo.MissingCase mc WHERE ${scope} AND mc.case_latest_status IN (${active})) AS active,
      (SELECT COUNT(*) FROM dbo.MissingCase mc WHERE ${scope} AND mc.case_latest_status IN (${closed})) AS resolved,
      (SELECT COUNT(*) FROM dbo.Clue cl JOIN dbo.MissingCase mc ON mc.case_id = cl.case_id
        WHERE ${scope} AND cl.clue_status = @pending_clue) AS pending_clues,
      (SELECT COUNT(*) FROM dbo.Clue cl JOIN dbo.MissingCase mc ON mc.case_id = cl.case_id
        WHERE ${scope} AND cl.clue_status = @pending_clue AND mc.case_latest_status IN (${active})) AS active_pending_clues,
      (SELECT COUNT(DISTINCT cl.case_id) FROM dbo.Clue cl JOIN dbo.MissingCase mc ON mc.case_id = cl.case_id
        WHERE ${scope} AND cl.clue_status = @pending_clue AND mc.case_latest_status IN (${active})) AS active_cases_with_pending_clues;
  `);

  const row = result.recordset[0];
  res.json({
    total: row.total,
    active: row.active,
    resolved: row.resolved,
    pending_clues: row.pending_clues,
    active_pending_clues: row.active_pending_clues,
    active_cases_with_pending_clues: row.active_cases_with_pending_clues,
  });
});

module.exports = router;
