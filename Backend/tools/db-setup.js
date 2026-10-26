// ============================================================================
// ตั้งค่าฐานข้อมูลสำหรับทดสอบบนเครื่อง (SQL Server ใน Docker)
//
//   node tools/db-setup.js          ตรวจการเชื่อมต่อ → สร้างฐานข้อมูล/ตารางที่ยังไม่มี → ใส่ข้อมูลตัวอย่าง (เฉพาะตอนยังไม่มีเคส)
//   node tools/db-setup.js --check  ตรวจการเชื่อมต่อและโครงสร้างอย่างเดียว ไม่สร้าง/ไม่เพิ่มอะไร
//
// ปลอดภัยกับข้อมูลเดิม: ไม่ลบ ไม่แก้ข้อมูลที่มีอยู่แล้ว สร้างเฉพาะสิ่งที่ยังไม่มี
// (ยกเว้นตาราง Clue ที่คอลัมน์ไม่ครบ จะเพิ่มคอลัมน์ที่ขาดให้ เพื่อให้ API เบาะแสใช้งานได้)
// ใช้ค่าการเชื่อมต่อเดียวกับ Backend (config/db.js + Backend/.env)
// ============================================================================
const bcrypt = require('bcrypt');
const { sql, dbConfig } = require('../config/db');

const CHECK_ONLY = process.argv.includes('--check');
const DB_NAME = dbConfig.database;
const ADMIN = { account: 'admin01', name: 'เจ้าหน้าที่ทดสอบ', password: 'Admin1234' };
const RELATIVE_LOGIN = { account: 'somchai.k', password: 'Relative123' };

const log = (...a) => console.log(...a);
const ok = (msg) => log(`  ✅ ${msg}`);
const warn = (msg) => log(`  ⚠️  ${msg}`);

function explain(err) {
  const m = String((err && err.message) || err);
  if (/ECONNREFUSED|ESOCKET|ETIMEOUT|Failed to connect|getaddrinfo/i.test(m)) {
    return `ต่อ SQL Server ที่ ${dbConfig.server}:${dbConfig.port} ไม่ได้\n` +
      '     → container ยังไม่เปิด หรือยังเปิดไม่เสร็จ ตรวจด้วยคำสั่ง: docker ps\n' +
      '     → ถ้าไม่เห็น thaipbs-sql ให้รัน: docker start thaipbs-sql แล้วรอ ~30 วินาที';
  }
  if (/Login failed/i.test(m)) {
    return `ล็อกอิน SQL Server ด้วยผู้ใช้ "${dbConfig.user}" ไม่ผ่าน\n` +
      '     → รหัสใน Backend/.env (DB_PASSWORD) ต้องตรงกับ MSSQL_SA_PASSWORD ที่ใช้ตอนสร้าง container';
  }
  if (/Cannot open database/i.test(m)) {
    return `ยังไม่มีฐานข้อมูล ${DB_NAME} → รัน node tools/db-setup.js (ไม่ต้องใส่ --check) เพื่อสร้าง`;
  }
  return m;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// SQL Server ใน Docker ใช้เวลาเปิดเครื่องสักพัก → ลองต่อซ้ำได้สูงสุด ~60 วินาที
async function connectWithRetry(config, label) {
  const tries = 12;
  for (let i = 1; i <= tries; i++) {
    try {
      return await new sql.ConnectionPool(config).connect();
    } catch (err) {
      const retryable = /ECONNREFUSED|ESOCKET|ETIMEOUT|Failed to connect/i.test(err.message);
      if (!retryable || i === tries) throw err;
      log(`  … รอ SQL Server พร้อม (${label}) ครั้งที่ ${i}/${tries - 1}`);
      await sleep(5000);
    }
  }
  return null;
}

// --------------------------------------------------------------------------
// โครงสร้างตาราง (ตามคอลัมน์ที่ Backend/route/*.js ใช้งานจริง)
// --------------------------------------------------------------------------
const TABLES = [
  ['People', `
    CREATE TABLE dbo.People (
      people_id            INT IDENTITY(1,1) PRIMARY KEY,
      people_title         NVARCHAR(50)  NULL,
      people_name          NVARCHAR(150) NULL,
      people_phone         NVARCHAR(30)  NULL,
      people_identity      NVARCHAR(100) NULL,
      people_account       NVARCHAR(100) NULL,
      people_password_hash NVARCHAR(255) NULL
    )`],
  ['Staff', `
    CREATE TABLE dbo.Staff (
      staff_id            INT IDENTITY(1,1) PRIMARY KEY,
      staff_account       NVARCHAR(100) NOT NULL,
      staff_name          NVARCHAR(150) NULL,
      staff_password_hash NVARCHAR(255) NULL
    )`],
  ['PoliceStation', `
    CREATE TABLE dbo.PoliceStation (
      policestation_id       INT IDENTITY(1,1) PRIMARY KEY,
      policestation_name     NVARCHAR(150) NOT NULL,
      policestation_province NVARCHAR(100) NULL,
      policestation_phone    NVARCHAR(30)  NULL
    )`],
  ['MissingPerson', `
    CREATE TABLE dbo.MissingPerson (
      missingperson_id       INT IDENTITY(1,1) PRIMARY KEY,
      missingperson_title    NVARCHAR(50)  NULL,
      missingperson_name     NVARCHAR(150) NULL,
      missingperson_identity NVARCHAR(100) NULL,
      missingperson_gender   NVARCHAR(50)  NULL,
      missingperson_birthday DATE          NULL,
      missingperson_age      INT           NULL,
      missingperson_race     NVARCHAR(50)  NULL
    )`],
  ['MissingCase', `
    CREATE TABLE dbo.MissingCase (
      case_id                  INT IDENTITY(1,1) PRIMARY KEY,
      case_priority            NVARCHAR(50)  NULL,
      case_latest_status       NVARCHAR(100) NULL,
      case_missing_reason      NVARCHAR(MAX) NULL,
      case_received_date       DATETIME      NULL DEFAULT GETDATE(),
      case_notes               NVARCHAR(MAX) NULL,
      case_relation_to_missing NVARCHAR(100) NULL,
      staff_id                 INT NULL REFERENCES dbo.Staff(staff_id),
      people_id                INT NULL REFERENCES dbo.People(people_id),
      missingperson_id         INT NOT NULL REFERENCES dbo.MissingPerson(missingperson_id),
      police_station_id        INT NULL REFERENCES dbo.PoliceStation(policestation_id)
    )`],
  ['StatusLog', `
    CREATE TABLE dbo.StatusLog (
      log_id          INT IDENTITY(1,1) PRIMARY KEY,
      case_id         INT NOT NULL REFERENCES dbo.MissingCase(case_id),
      log_case_status NVARCHAR(100) NULL,
      log_logged_by   NVARCHAR(150) NULL,
      log_description NVARCHAR(MAX) NULL,
      log_logged_date DATETIME NOT NULL DEFAULT GETDATE()
    )`],
  ['Last_Seen_Log', `
    CREATE TABLE dbo.Last_Seen_Log (
      log_id                INT NOT NULL PRIMARY KEY REFERENCES dbo.StatusLog(log_id),
      Last_Seen_date        DATE          NULL,
      Last_Seen_time        TIME(0)       NULL,
      Last_Seen_place       NVARCHAR(500) NULL,
      Last_Seen_subdistrict NVARCHAR(100) NULL,
      Last_Seen_district    NVARCHAR(100) NULL,
      Last_Seen_province    NVARCHAR(100) NULL
    )`],
  ['Missingperson_Character_Log', `
    CREATE TABLE dbo.Missingperson_Character_Log (
      log_id               INT NOT NULL PRIMARY KEY REFERENCES dbo.StatusLog(log_id),
      character_image_url  NVARCHAR(2083) NULL,
      character_skin_color NVARCHAR(100)  NULL,
      character_body_shape NVARCHAR(100)  NULL,
      character_hair_style NVARCHAR(100)  NULL,
      character_hair_color NVARCHAR(100)  NULL,
      character_height_cm  INT            NULL
    )`],
  ['PoliceReport', `
    CREATE TABLE dbo.PoliceReport (
      policereport_id       INT IDENTITY(1,1) PRIMARY KEY,
      policereport_number   NVARCHAR(100)  NULL,
      policereport_date     DATETIME       NULL,
      policereport_time     TIME(0)        NULL,
      policereport_location NVARCHAR(150)  NULL,
      policereport_purpose  NVARCHAR(MAX)  NULL,
      policereport_document NVARCHAR(2083) NULL,
      policereport_name     NVARCHAR(150)  NULL,
      case_id               INT NOT NULL REFERENCES dbo.MissingCase(case_id),
      policestation_id      INT NULL REFERENCES dbo.PoliceStation(policestation_id)
    )`],
  // ตอนนี้ Backend ใช้แค่ COUNT(*) ใน /api/stats — คอลัมน์ที่เหลือเป็นร่างให้ตรงกับฟอร์มแจ้งเบาะแส
  ['Clue', `
    CREATE TABLE dbo.Clue (
      clue_id              INT IDENTITY(1,1) PRIMARY KEY,
      case_id              INT NOT NULL REFERENCES dbo.MissingCase(case_id),
      clue_contact_source  NVARCHAR(50)   NULL,
      clue_contact_detail  NVARCHAR(255)  NULL,
      is_anonymous         BIT            NOT NULL DEFAULT 0,
      informant_name       NVARCHAR(150)  NULL,
      informant_phone      NVARCHAR(30)   NULL,
      clue_date            DATE           NULL,
      clue_time            TIME(0)        NULL,
      clue_confidence      NVARCHAR(50)   NULL,
      clue_description     NVARCHAR(MAX)  NULL,
      clue_location_detail NVARCHAR(500)  NULL,
      clue_subdistrict     NVARCHAR(100)  NULL,
      clue_district        NVARCHAR(100)  NULL,
      clue_province        NVARCHAR(100)  NULL,
      clue_image_url       NVARCHAR(2083) NULL,
      clue_status          NVARCHAR(50)   NOT NULL DEFAULT N'รอตรวจสอบ',
      people_id            INT NULL,
      staff_id             INT NULL,
      clue_created_date    DATETIME NOT NULL DEFAULT GETDATE()
    )`],
];

// คอลัมน์ที่ Backend อ้างถึง (ใช้ตรวจตารางที่มีอยู่แล้วว่าขาดอะไรไหม)
const REQUIRED_COLUMNS = {
  People: ['people_id', 'people_title', 'people_name', 'people_phone', 'people_identity', 'people_account', 'people_password_hash'],
  Staff: ['staff_id', 'staff_account', 'staff_name', 'staff_password_hash'],
  PoliceStation: ['policestation_id', 'policestation_name', 'policestation_province', 'policestation_phone'],
  MissingPerson: ['missingperson_id', 'missingperson_title', 'missingperson_name', 'missingperson_identity', 'missingperson_gender', 'missingperson_birthday', 'missingperson_age', 'missingperson_race'],
  MissingCase: ['case_id', 'case_priority', 'case_latest_status', 'case_missing_reason', 'case_received_date', 'case_notes', 'case_relation_to_missing', 'staff_id', 'people_id', 'missingperson_id', 'police_station_id'],
  StatusLog: ['log_id', 'case_id', 'log_case_status', 'log_logged_by', 'log_description', 'log_logged_date'],
  Last_Seen_Log: ['log_id', 'Last_Seen_date', 'Last_Seen_time', 'Last_Seen_place', 'Last_Seen_subdistrict', 'Last_Seen_district', 'Last_Seen_province'],
  Missingperson_Character_Log: ['log_id', 'character_image_url', 'character_skin_color', 'character_body_shape', 'character_hair_style', 'character_hair_color', 'character_height_cm'],
  PoliceReport: ['policereport_id', 'policereport_number', 'policereport_date', 'policereport_time', 'policereport_location', 'policereport_purpose', 'policereport_document', 'policereport_name', 'case_id', 'policestation_id'],
  Clue: ['clue_id', 'case_id', 'clue_contact_source', 'clue_contact_detail', 'is_anonymous', 'informant_name', 'informant_phone', 'clue_date', 'clue_time', 'clue_confidence', 'clue_description', 'clue_location_detail', 'clue_subdistrict', 'clue_district', 'clue_province', 'clue_image_url', 'clue_status', 'people_id', 'staff_id', 'clue_created_date'],
};

// ตาราง Clue เป็นของใหม่ (API เบาะแส) — ถ้ามีตารางเดิมที่คอลัมน์ไม่ครบ สคริปต์จะเพิ่มคอลัมน์ให้ (ไม่แตะข้อมูลเดิม)
const CLUE_ADD_COLUMNS = {
  clue_contact_source: 'NVARCHAR(50) NULL',
  clue_contact_detail: 'NVARCHAR(255) NULL',
  is_anonymous: 'BIT NOT NULL DEFAULT 0',
  informant_name: 'NVARCHAR(150) NULL',
  informant_phone: 'NVARCHAR(30) NULL',
  clue_date: 'DATE NULL',
  clue_time: 'TIME(0) NULL',
  clue_confidence: 'NVARCHAR(50) NULL',
  clue_description: 'NVARCHAR(MAX) NULL',
  clue_location_detail: 'NVARCHAR(500) NULL',
  clue_subdistrict: 'NVARCHAR(100) NULL',
  clue_district: 'NVARCHAR(100) NULL',
  clue_province: 'NVARCHAR(100) NULL',
  clue_image_url: 'NVARCHAR(2083) NULL',
  clue_status: "NVARCHAR(50) NOT NULL DEFAULT N'รอตรวจสอบ'",
  people_id: 'INT NULL',
  staff_id: 'INT NULL',
  clue_created_date: 'DATETIME NOT NULL DEFAULT GETDATE()',
};

// --------------------------------------------------------------------------
// ข้อมูลตัวอย่าง
// --------------------------------------------------------------------------
const SAMPLE_STATIONS = [
  { policestation_name: 'สน.ลาดพร้าว', policestation_province: 'กรุงเทพมหานคร', policestation_phone: '02-513-0111' },
  { policestation_name: 'สภ.เมืองเชียงใหม่', policestation_province: 'เชียงใหม่', policestation_phone: '053-270-222' },
  { policestation_name: 'สภ.เมืองพัทยา', policestation_province: 'ชลบุรี', policestation_phone: '038-428-223' },
];

const SAMPLE_CASES = [
  {
    person: { missingperson_title: 'ด.ช.', missingperson_name: 'ภูมิ ใจกล้า', missingperson_identity: 'บัตรประชาชน: 1-1037-00012-34-5', missingperson_gender: 'ชาย', missingperson_birthday: '2014-03-12', missingperson_age: 12, missingperson_race: 'ไทย' },
    caseRow: { case_priority: 'เร่งด่วนมาก', case_missing_reason: '1. พลัดหลงออกจากบ้าน, 2. ปัญหาการใช้สื่อโซเชียล', case_received_date: '2026-10-01T09:30:00', case_relation_to_missing: 'บิดา/มารดา', case_notes: 'ช่องทางรับแจ้ง: Facebook\nสวมเสื้อนักเรียนสีขาว กางเกงสีกรมท่า' },
    reporter: 0, station: 0,
    statuses: ['รับแจ้งเหตุ', 'กำลังตรวจสอบข้อมูล', 'กำลังค้นหา - ประกาศโพสต์หา'],
    lastSeen: { Last_Seen_date: '2026-09-30', Last_Seen_time: '17:40:00', Last_Seen_place: 'หน้าตลาดบางกะปิ', Last_Seen_subdistrict: 'คลองจั่น', Last_Seen_district: 'บางกะปิ', Last_Seen_province: 'กรุงเทพมหานคร' },
    character: { character_skin_color: 'ผิวสองสี', character_body_shape: 'ผอม', character_hair_style: 'ผมสั้น', character_hair_color: 'ดำ', character_height_cm: 145 },
    clues: [
      { clue_contact_source: 'โทรศัพท์', clue_contact_detail: '', is_anonymous: false, informant_name: 'วิภา พบเห็น', informant_phone: '086-111-2222', clue_date: '2026-10-02', clue_time: '08:20:00', clue_confidence: 'ค่อนข้างแน่ใจ', clue_description: 'เห็นเด็กชายใส่ชุดนักเรียนยืนรอรถเมล์คนเดียว ท่าทางสับสน', clue_location_detail: 'ป้ายรถเมล์หน้าเดอะมอลล์บางกะปิ', clue_subdistrict: 'คลองจั่น', clue_district: 'บางกะปิ', clue_province: 'กรุงเทพมหานคร', clue_status: 'รอตรวจสอบ' },
      { clue_contact_source: 'Facebook', clue_contact_detail: 'facebook.com/example', is_anonymous: true, informant_name: '', informant_phone: '', clue_date: '2026-10-03', clue_time: null, clue_confidence: 'ไม่แน่ใจ', clue_description: 'คล้ายเห็นเด็กลักษณะนี้ในร้านเกมแถวลาดพร้าว', clue_location_detail: 'ร้านเกมซอยลาดพร้าว 101', clue_subdistrict: 'คลองจั่น', clue_district: 'บางกะปิ', clue_province: 'กรุงเทพมหานคร', clue_status: 'เป็นประโยชน์' },
    ],
    report: { policereport_number: 'ปจว. ข้อ 15/2569', policereport_date: '2026-10-01T00:00:00', policereport_time: '08:15:00', policereport_location: 'สน.ลาดพร้าว', policereport_purpose: 'แจ้งความคนหาย บุตรชายออกจากบ้านแล้วไม่กลับ', policereport_name: 'ร.ต.อ. สมชาย ตำรวจดี' },
  },
  {
    person: { missingperson_title: 'นาง', missingperson_name: 'บุญมา ศรีสุข', missingperson_identity: 'บัตรประชาชน: 3-5001-00456-78-9', missingperson_gender: 'หญิง', missingperson_birthday: null, missingperson_age: 76, missingperson_race: 'ไทย' },
    caseRow: { case_priority: 'เร่งด่วน', case_missing_reason: '1. มีอาการทางสมอง/ป่วย', case_received_date: '2026-10-10T14:00:00', case_relation_to_missing: 'บุตร/ธิดา', case_notes: 'มีอาการหลงลืม' },
    reporter: 1, station: 1,
    statuses: ['รับแจ้งเหตุ'],
    lastSeen: { Last_Seen_date: '2026-10-09', Last_Seen_time: '07:00:00', Last_Seen_place: 'ตลาดวโรรส', Last_Seen_subdistrict: 'ศรีภูมิ', Last_Seen_district: 'เมืองเชียงใหม่', Last_Seen_province: 'เชียงใหม่' },
    character: { character_skin_color: 'ผิวขาวเหลือง', character_body_shape: 'สมส่วน', character_hair_style: 'ผมสั้น', character_hair_color: 'หงอก/ขาว', character_height_cm: 152 },
    report: { policereport_number: 'ปจว. ข้อ 3/2569', policereport_date: '2026-10-10T00:00:00', policereport_time: '13:30:00', policereport_location: 'สภ.เมืองเชียงใหม่', policereport_purpose: 'แจ้งความคนหาย มารดามีอาการหลงลืม', policereport_name: 'ด.ต. วิชัย ใจดี' },
  },
  {
    person: { missingperson_title: 'นาย', missingperson_name: 'ธนา มั่นคง', missingperson_identity: 'บัตรประชาชน: 1-2099-00321-45-6', missingperson_gender: 'ชาย', missingperson_birthday: '1992-05-20', missingperson_age: 34, missingperson_race: 'ไทย' },
    caseRow: { case_priority: 'เร่งด่วน', case_missing_reason: '1. การล่อลวงทางเพศ/แรงงาน', case_received_date: '2026-08-15T10:00:00', case_relation_to_missing: 'สามี/ภรรยา', case_notes: '' },
    reporter: 0, station: 2,
    statuses: ['รับแจ้งเหตุ', 'กำลังตรวจสอบข้อมูล', 'กำลังค้นหา - ประกาศโพสต์หา', 'พบเจอ - ปลอดภัย'],
    lastSeen: { Last_Seen_date: '2026-08-13', Last_Seen_time: '21:00:00', Last_Seen_place: 'ย่านพัทยาใต้', Last_Seen_subdistrict: 'หนองปรือ', Last_Seen_district: 'บางละมุง', Last_Seen_province: 'ชลบุรี' },
    character: { character_skin_color: 'ผิวคล้ำ', character_body_shape: 'สมส่วน', character_hair_style: 'ผมสั้น', character_hair_color: 'ดำ', character_height_cm: 175 },
    report: { policereport_number: 'ปจว. ข้อ 41/2569', policereport_date: '2026-08-15T00:00:00', policereport_time: '09:00:00', policereport_location: 'สภ.เมืองพัทยา', policereport_purpose: 'แจ้งความคนหาย สามีถูกชักชวนไปทำงาน', policereport_name: 'ร.ต.ท. ประวิทย์ มีสุข' },
  },
  {
    person: { missingperson_title: 'นางสาว', missingperson_name: 'ขวัญใจ รุ่งเรือง', missingperson_identity: 'ไม่มีบัตร/อื่นๆ: -', missingperson_gender: 'LGBTQ+', missingperson_birthday: null, missingperson_age: 22, missingperson_race: 'ไทย' },
    caseRow: { case_priority: 'เร่งด่วนมาก', case_missing_reason: '1. ปัญหาการใช้สื่อโซเชียล, 2. ถูกลักพาตัว', case_received_date: '2025-12-20T16:00:00', case_relation_to_missing: 'เพื่อน', case_notes: 'เพศโดยกำเนิด: ชาย / เพศสภาพปัจจุบัน: หญิง' },
    reporter: 1, station: 2,
    statuses: ['รับแจ้งเหตุ', 'กำลังตรวจสอบข้อมูล', 'กำลังค้นหา - ประกาศโพสต์หา', 'พบเจอ - ปลอดภัย', 'ปิดเคส', 'กลับมาค้นหาอีกครั้ง'],
    lastSeen: { Last_Seen_date: '2025-12-19', Last_Seen_time: '23:30:00', Last_Seen_place: 'หน้าร้านสะดวกซื้อ', Last_Seen_subdistrict: 'หนองปรือ', Last_Seen_district: 'บางละมุง', Last_Seen_province: 'ชลบุรี' },
    character: { character_skin_color: 'ผิวขาว', character_body_shape: 'ผอม', character_hair_style: 'ผมยาว', character_hair_color: 'น้ำตาล', character_height_cm: 168 },
    report: { policereport_number: 'ปจว. ข้อ 77/2568', policereport_date: '2025-12-20T00:00:00', policereport_time: '15:00:00', policereport_location: 'สภ.เมืองพัทยา', policereport_purpose: 'แจ้งความคนหาย ขาดการติดต่อหลังนัดพบบุคคลที่รู้จักผ่านออนไลน์', policereport_name: 'ร.ต.อ. หญิง กมลา ใจซื่อ' },
  },
];

// INSERT แบบมีพารามิเตอร์ แล้วคืนค่า id ที่สร้าง
async function insert(tx, table, row, idColumn) {
  const req = new sql.Request(tx);
  const cols = Object.keys(row);
  cols.forEach((c, i) => req.input(`p${i}`, row[c] === undefined ? null : row[c]));
  const output = idColumn ? `OUTPUT INSERTED.${idColumn} AS id` : '';
  const result = await req.query(
    `INSERT INTO dbo.${table} (${cols.join(', ')}) ${output} VALUES (${cols.map((_, i) => `@p${i}`).join(', ')})`
  );
  return idColumn ? result.recordset[0].id : null;
}

async function scalar(pool, query, inputs) {
  const req = pool.request();
  Object.entries(inputs || {}).forEach(([k, v]) => req.input(k, v));
  const r = await req.query(query);
  const row = r.recordset[0] || {};
  return row[Object.keys(row)[0]];
}

async function seedSampleData(pool) {
  const tx = new sql.Transaction(pool);
  await tx.begin();
  const txPool = { request: () => new sql.Request(tx) }; // ให้ scalar() ใช้คำสั่งภายใน transaction
  try {
    let stationIds = [];
    const stationCount = await scalar(txPool, 'SELECT COUNT(*) AS n FROM dbo.PoliceStation');
    if (stationCount === 0) {
      for (const st of SAMPLE_STATIONS) stationIds.push(await insert(tx, 'PoliceStation', st, 'policestation_id'));
    } else {
      const r = await new sql.Request(tx).query('SELECT TOP (3) policestation_id AS id FROM dbo.PoliceStation ORDER BY policestation_id');
      stationIds = r.recordset.map((x) => x.id);
      while (stationIds.length < 3) stationIds.push(stationIds[0]);
    }

    // ญาติ 2 คน: คนแรกยังไม่มีบัญชี (ใช้ทดสอบหน้าสมัครสมาชิก) คนที่สองมีบัญชีแล้ว (ทดสอบ login)
    const reporterIds = [
      await insert(tx, 'People', {
        people_title: 'นาง', people_name: 'สมศรี ใจดี', people_phone: '081-234-5678',
        people_identity: 'บัตรประชาชน: 1-2232-33332-32-3', people_account: null, people_password_hash: null,
      }, 'people_id'),
      await insert(tx, 'People', {
        people_title: 'นาย', people_name: 'สมชาย คงมั่น', people_phone: '089-999-8888',
        people_identity: 'บัตรประชาชน: 3-1001-00011-22-5', people_account: RELATIVE_LOGIN.account,
        people_password_hash: await bcrypt.hash(RELATIVE_LOGIN.password, 10),
      }, 'people_id'),
    ];

    const staffId = await scalar(txPool,
      'SELECT TOP (1) staff_id AS id FROM dbo.Staff WHERE RTRIM(staff_account) = @a', { a: ADMIN.account });

    for (const c of SAMPLE_CASES) {
      const missingpersonId = await insert(tx, 'MissingPerson', c.person, 'missingperson_id');
      const received = new Date(c.caseRow.case_received_date);
      const caseId = await insert(tx, 'MissingCase', {
        ...c.caseRow,
        case_received_date: received,
        case_latest_status: c.statuses[c.statuses.length - 1],
        staff_id: staffId || null,
        people_id: reporterIds[c.reporter],
        missingperson_id: missingpersonId,
        police_station_id: stationIds[c.station],
      }, 'case_id');

      let firstLogId = null;
      for (let i = 0; i < c.statuses.length; i++) {
        const logId = await insert(tx, 'StatusLog', {
          case_id: caseId,
          log_case_status: c.statuses[i],
          log_logged_by: i === 0 ? 'System' : ADMIN.name,
          log_description: i === 0 ? 'ผู้แจ้งสร้างเคสคนหายเข้าระบบตรวจสอบผ่านพอร์ทัลหลัก' : `อัปเดตสถานะเป็น "${c.statuses[i]}" (ข้อมูลตัวอย่าง)`,
          log_logged_date: new Date(received.getTime() + i * 24 * 60 * 60 * 1000),
        }, 'log_id');
        if (i === 0) firstLogId = logId;
      }
      await insert(tx, 'Last_Seen_Log', { log_id: firstLogId, ...c.lastSeen });
      await insert(tx, 'Missingperson_Character_Log', { log_id: firstLogId, character_image_url: '', ...c.character });
      await insert(tx, 'PoliceReport', {
        ...c.report,
        policereport_date: new Date(c.report.policereport_date),
        policereport_document: '',
        case_id: caseId,
        policestation_id: stationIds[c.station],
      });
      for (const clue of c.clues || []) {
        await insert(tx, 'Clue', { case_id: caseId, clue_image_url: '', ...clue, clue_date: new Date(clue.clue_date) });
      }
    }
    await tx.commit();
    ok(`ใส่ข้อมูลตัวอย่างแล้ว: ${SAMPLE_CASES.length} เคส, ญาติ 2 คน, สถานีตำรวจ ${SAMPLE_STATIONS.length} แห่ง, เบาะแส ${SAMPLE_CASES.reduce((n, c) => n + (c.clues || []).length, 0)} รายการ`);
  } catch (err) {
    try { await tx.rollback(); } catch (_) { /* ignore */ }
    throw err;
  }
}

async function main() {
  log(`\n🔌 ตรวจการเชื่อมต่อ SQL Server ที่ ${dbConfig.server}:${dbConfig.port} (ผู้ใช้ ${dbConfig.user})`);
  if (!/^[A-Za-z0-9_]+$/.test(DB_NAME)) throw new Error(`ชื่อฐานข้อมูลไม่ถูกต้อง: ${DB_NAME}`);

  // 1) เชื่อม master → ตรวจ/สร้างฐานข้อมูล
  const master = await connectWithRetry({ ...dbConfig, database: 'master' }, 'master');
  const version = await scalar(master, 'SELECT CAST(SERVERPROPERTY(\'ProductVersion\') AS NVARCHAR(50)) AS v');
  ok(`เชื่อมต่อ SQL Server ได้ (เวอร์ชัน ${version})`);

  const exists = await scalar(master, 'SELECT CASE WHEN DB_ID(@n) IS NULL THEN 0 ELSE 1 END AS e', { n: DB_NAME });
  if (!exists) {
    if (CHECK_ONLY) {
      warn(`ยังไม่มีฐานข้อมูล ${DB_NAME} → รัน node tools/db-setup.js เพื่อสร้าง`);
      await master.close();
      return;
    }
    // Thai_CI_AS: เรียง/เปรียบเทียบข้อความภาษาไทยได้ถูกต้อง
    await master.request().batch(`CREATE DATABASE [${DB_NAME}] COLLATE Thai_CI_AS`);
    ok(`สร้างฐานข้อมูล ${DB_NAME} (collation Thai_CI_AS)`);
  } else {
    ok(`มีฐานข้อมูล ${DB_NAME} อยู่แล้ว`);
  }
  await master.close();

  // 2) เชื่อมฐานข้อมูลจริง → ตรวจ/สร้างตาราง
  const pool = await connectWithRetry(dbConfig, DB_NAME);
  log(`\n📋 ตรวจตาราง`);
  let created = 0;
  for (const [name, ddl] of TABLES) {
    const has = await scalar(pool, 'SELECT CASE WHEN OBJECT_ID(@t, \'U\') IS NULL THEN 0 ELSE 1 END AS e', { t: `dbo.${name}` });
    if (has) {
      const cols = await pool.request().input('t', name)
        .query('SELECT COLUMN_NAME AS c FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = \'dbo\' AND TABLE_NAME = @t');
      const have = new Set(cols.recordset.map((r) => r.c.toLowerCase()));
      const missing = (REQUIRED_COLUMNS[name] || []).filter((c) => !have.has(c.toLowerCase()));
      if (missing.length && name === 'Clue' && !CHECK_ONLY && missing.every((c) => CLUE_ADD_COLUMNS[c])) {
        for (const col of missing) await pool.request().batch(`ALTER TABLE dbo.Clue ADD ${col} ${CLUE_ADD_COLUMNS[col]}`);
        ok(`${name} (เพิ่มคอลัมน์ ${missing.join(', ')})`);
      } else if (missing.length) {
        warn(`${name}: มีตารางแล้วแต่ขาดคอลัมน์ ${missing.join(', ')}${name === 'Clue' ? ' → รันโดยไม่ใส่ --check เพื่อเพิ่มให้' : ' (สคริปต์นี้ไม่แก้ตารางเดิม)'}`);
      } else {
        ok(`${name}`);
      }
    } else if (CHECK_ONLY) {
      warn(`${name}: ยังไม่มีตาราง`);
    } else {
      await pool.request().batch(ddl);
      created++;
      ok(`${name} (สร้างใหม่)`);
    }
  }
  if (CHECK_ONLY) {
    await pool.close();
    log('\nตรวจเสร็จ (โหมด --check ไม่ได้สร้างหรือเพิ่มข้อมูล)\n');
    return;
  }

  // 3) บัญชีเจ้าหน้าที่สำหรับทดสอบ
  log(`\n👤 บัญชีทดสอบ`);
  const staffExists = await scalar(pool, 'SELECT COUNT(*) AS n FROM dbo.Staff WHERE RTRIM(staff_account) = @a', { a: ADMIN.account });
  if (!staffExists) {
    await pool.request()
      .input('a', sql.NVarChar(100), ADMIN.account)
      .input('n', sql.NVarChar(150), ADMIN.name)
      .input('h', sql.NVarChar(255), await bcrypt.hash(ADMIN.password, 10))
      .query('INSERT INTO dbo.Staff (staff_account, staff_name, staff_password_hash) VALUES (@a, @n, @h)');
    ok(`สร้างเจ้าหน้าที่ ${ADMIN.account} / ${ADMIN.password}`);
  } else {
    ok(`มีเจ้าหน้าที่ ${ADMIN.account} อยู่แล้ว (ไม่ได้เปลี่ยนรหัส — ตั้งใหม่ได้ด้วย node tools/admin-setup.js ${ADMIN.account} ${ADMIN.password})`);
  }

  // 4) ข้อมูลตัวอย่าง — เฉพาะตอนยังไม่มีเคสเลย
  const caseCount = await scalar(pool, 'SELECT COUNT(*) AS n FROM dbo.MissingCase');
  if (caseCount === 0) {
    await seedSampleData(pool);
  } else {
    ok(`มีเคสอยู่แล้ว ${caseCount} เคส (ไม่ได้เพิ่มข้อมูลตัวอย่าง)`);
  }

  const counts = await pool.request().query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.MissingCase) AS cases,
      (SELECT COUNT(*) FROM dbo.People) AS people,
      (SELECT COUNT(*) FROM dbo.Staff) AS staff,
      (SELECT COUNT(*) FROM dbo.Clue) AS clues`);
  const c = counts.recordset[0];
  await pool.close();

  if (created) log(`\n(สร้างตารางใหม่ ${created} ตาราง)`);
  log(`\n🎉 พร้อมใช้งาน — เคส ${c.cases} | ญาติ/ผู้แจ้ง ${c.people} | เจ้าหน้าที่ ${c.staff} | เบาะแส ${c.clues}`);
  log(`\nขั้นต่อไป: node server.js แล้วเปิด http://localhost:${process.env.PORT || 5000}`);
  log(`  • เจ้าหน้าที่: ${ADMIN.account} / ${ADMIN.password}`);
  log(`  • ญาติ (มีบัญชีแล้ว): ${RELATIVE_LOGIN.account} / ${RELATIVE_LOGIN.password}`);
  log('  • ทดสอบสมัครสมาชิกญาติ: เบอร์ 081-234-5678 + เลขบัตร 1-2232-33332-32-3 (ตั้งชื่อผู้ใช้/รหัสผ่านเอง)\n');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(`\n❌ ${explain(err)}\n`);
    process.exit(1);
  });
