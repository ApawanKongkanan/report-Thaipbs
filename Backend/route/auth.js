// ==========================================
// สมัครสมาชิก / เข้าสู่ระบบ
//   POST /api/register   (ญาติผู้แจ้ง: ผูกบัญชีกับข้อมูล People ที่เจ้าหน้าที่บันทึกไว้แล้ว)
//   POST /api/login      (role: admin = เจ้าหน้าที่, relative = ญาติ)
//   GET  /api/me         (ตรวจว่า token ยังใช้ได้)
//   GET  /api/session    (เหมือน /me แต่ตอบรูปแบบ { authenticated, user } ให้หน้าเว็บที่เรียกชื่อนี้)
//   POST /api/logout     (ระบบใช้ token ไม่มีอะไรต้องลบที่เซิร์ฟเวอร์ หน้าเว็บต้องลบ token เอง)
// ==========================================
const express = require('express');
const bcrypt = require('bcrypt');
const rateLimit = require('express-rate-limit');
const { sql, getPool, withTransaction } = require('../config/db');
const { sign } = require('../utils/token');
const { HttpError } = require('../utils/httpError');
const { ROLES, requireAuth } = require('../middleware/auth');
const {
  isPlainObject,
  isTextWithin,
  normalizePhone,
  normalizeDigits,
  isValidThaiId,
} = require('../utils/validators');

const router = express.Router();

const BCRYPT_ROUNDS = 12;

// hash จำลองไว้เทียบเมื่อไม่พบผู้ใช้ ให้เวลาตอบสนองเท่ากัน (ไม่บอกใบ้ว่ามี username นี้หรือไม่)
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing', BCRYPT_ROUNDS);

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { success: false, message: 'ลองเข้าสู่ระบบหลายครั้งเกินไป กรุณารอสักครู่แล้วลองใหม่' },
});

const registerLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { success: false, message: 'ลงทะเบียนหลายครั้งเกินไป กรุณาลองใหม่ภายหลัง' },
});

function isValidUsername(username) {
  return /^(?=.*[a-z])[a-z0-9._]{4,20}$/.test(username);
}

function isValidNewPassword(password) {
  return (
    typeof password === 'string' &&
    password.length >= 8 &&
    password.length <= 64 &&
    Buffer.byteLength(password, 'utf8') <= 72 && // bcrypt ใช้ได้แค่ 72 bytes แรก
    !/\s/.test(password) &&
    /[a-z]/.test(password) &&
    /[A-Z]/.test(password) &&
    /[0-9]/.test(password)
  );
}

// people_identity เก็บเป็นข้อความ เช่น "บัตรประชาชน: 1-2345-67890-12-3"
function extractThaiId(identity) {
  if (typeof identity !== 'string') return '';
  const match = identity.match(/บัตรประชาชน\s*:\s*([0-9\s-]{13,25})/);
  if (!match) return '';
  const id = match[1].replace(/\D/g, '');
  return id.length === 13 ? id : '';
}

// ------------------------------------------
// POST /api/register
// Body: { phone, identity, username, password }
// ------------------------------------------
router.post('/register', registerLimiter, async (req, res) => {
  if (!isPlainObject(req.body)) throw new HttpError(400, 'รูปแบบข้อมูลไม่ถูกต้อง');

  const phone = normalizePhone(req.body.phone);
  const identity = normalizeDigits(req.body.identity);
  const username = typeof req.body.username === 'string' ? req.body.username.trim().toLowerCase() : '';
  const { password } = req.body;

  if (!/^0\d{9}$/.test(phone)) {
    throw new HttpError(400, 'กรุณากรอกเบอร์โทรศัพท์ 10 หลักให้ถูกต้อง');
  }
  if (!isValidThaiId(identity)) {
    throw new HttpError(400, 'กรุณากรอกเลขประจำตัวประชาชน 13 หลักให้ถูกต้อง');
  }
  if (!isValidUsername(username)) {
    throw new HttpError(
      400,
      'ชื่อผู้ใช้ต้องมี 4-20 ตัว ใช้ a-z, 0-9, จุด หรือ underscore และต้องมีตัวอักษรภาษาอังกฤษตัวพิมพ์เล็ก'
    );
  }
  if (!isValidNewPassword(password)) {
    throw new HttpError(
      400,
      'รหัสผ่านต้องมีอย่างน้อย 8 ตัว มีตัวพิมพ์เล็ก ตัวพิมพ์ใหญ่ และตัวเลข โดยห้ามมีช่องว่าง'
    );
  }

  // hash ก่อนเปิด transaction จะได้ไม่ถือ lock ระหว่างคำนวณ (bcrypt ช้าโดยตั้งใจ)
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);

  await withTransaction(async (tx) => {
    const taken = await tx.request()
      .input('account', sql.NVarChar(100), username)
      .query(`
        SELECT TOP (1) people_id
        FROM dbo.People WITH (UPDLOCK, HOLDLOCK)
        WHERE LOWER(people_account) = @account;
      `);
    if (taken.recordset.length > 0) throw new HttpError(409, 'ชื่อผู้ใช้นี้มีอยู่แล้ว');

    // ค้นหาผู้แจ้งด้วยเบอร์โทร (รองรับเบอร์ที่บันทึกแบบมีขีด/ช่องว่าง)
    const people = await tx.request()
      .input('phone', sql.NVarChar(30), phone)
      .query(`
        SELECT people_id, people_identity, people_account, people_password_hash
        FROM dbo.People WITH (UPDLOCK, HOLDLOCK)
        WHERE REPLACE(REPLACE(LTRIM(RTRIM(people_phone)), '-', ''), ' ', '') = @phone;
      `);

    const matches = people.recordset.filter((p) => extractThaiId(p.people_identity) === identity);

    // ต้องเจอคนเดียวเท่านั้น และตอบข้อความกลาง ๆ ไม่บอกว่าข้อมูลส่วนไหนผิด
    if (matches.length !== 1) {
      throw new HttpError(400, 'ไม่สามารถยืนยันข้อมูลได้ กรุณาตรวจสอบข้อมูลหรือติดต่อเจ้าหน้าที่');
    }

    const person = matches[0];
    if (person.people_account !== null || person.people_password_hash !== null) {
      throw new HttpError(409, 'ข้อมูลนี้มีบัญชีอยู่แล้ว กรุณาเข้าสู่ระบบหรือติดต่อเจ้าหน้าที่');
    }

    const updated = await tx.request()
      .input('id', sql.Int, person.people_id)
      .input('account', sql.NVarChar(100), username)
      .input('hash', sql.NVarChar(255), passwordHash)
      .query(`
        UPDATE dbo.People
        SET people_account = @account, people_password_hash = @hash
        WHERE people_id = @id AND people_account IS NULL AND people_password_hash IS NULL;
      `);

    if (updated.rowsAffected[0] !== 1) {
      throw new HttpError(409, 'ไม่สามารถสร้างบัญชีได้ กรุณาลองใหม่หรือติดต่อเจ้าหน้าที่');
    }
  }, sql.ISOLATION_LEVEL.SERIALIZABLE);

  res.status(201).json({ success: true, message: 'ลงทะเบียนสำเร็จ' });
});

// ------------------------------------------
// POST /api/login
// Body: { username, password, role }
// ตอบกลับ: { success, token, user: { user_id, name, role } }
// ------------------------------------------
router.post('/login', loginLimiter, async (req, res) => {
  if (!isPlainObject(req.body)) throw new HttpError(400, 'รูปแบบข้อมูลไม่ถูกต้อง');

  const { username, password, role } = req.body;

  if (!isTextWithin(username, 100)) throw new HttpError(400, 'กรุณากรอกชื่อผู้ใช้งาน');
  if (typeof password !== 'string' || password.length === 0 || Buffer.byteLength(password, 'utf8') > 72) {
    throw new HttpError(400, 'กรุณากรอกรหัสผ่านให้ถูกต้อง');
  }
  if (role !== ROLES.ADMIN && role !== ROLES.RELATIVE) {
    throw new HttpError(400, 'ประเภทผู้ใช้ไม่ถูกต้อง');
  }

  const pool = await getPool();
  const request = pool.request().input('user', sql.NVarChar(100), username.trim().toLowerCase());

  const result = role === ROLES.ADMIN
    ? await request.query(`
        SELECT TOP (2) staff_id AS id, staff_name AS name, staff_password_hash AS hash
        FROM dbo.Staff
        WHERE LOWER(RTRIM(staff_account)) = @user;
      `)
    : await request.query(`
        SELECT TOP (2) people_id AS id, people_name AS name, people_password_hash AS hash
        FROM dbo.People
        WHERE LOWER(people_account) = @user;
      `);

  const user = result.recordset.length === 1 ? result.recordset[0] : null;
  const hash = user && typeof user.hash === 'string' && /^\$2[aby]\$\d{2}\$/.test(user.hash)
    ? user.hash
    : DUMMY_HASH;

  const ok = await bcrypt.compare(password, hash);
  if (!user || hash === DUMMY_HASH || !ok) {
    throw new HttpError(401, 'ชื่อผู้ใช้งานหรือรหัสผ่านไม่ถูกต้อง');
  }

  const token = sign({ sub: user.id, name: user.name, role });

  res.json({
    success: true,
    message: 'เข้าสู่ระบบสำเร็จ',
    token,
    user: { user_id: user.id, name: user.name, role },
  });
});

// ------------------------------------------
// GET /api/me — ข้อมูลผู้ใช้จาก token
// ------------------------------------------
router.get('/me', requireAuth, (req, res) => {
  res.json({ success: true, user: { user_id: req.user.id, name: req.user.name, role: req.user.role } });
});

// ------------------------------------------
// GET /api/session — ตรวจว่ายังเข้าสู่ระบบอยู่ไหม (ไม่มี/หมดอายุ → 401)
// ------------------------------------------
router.get('/session', requireAuth, (req, res) => {
  res.json({
    success: true,
    authenticated: true,
    user: { user_id: req.user.id, name: req.user.name, role: req.user.role },
  });
});

// ------------------------------------------
// POST /api/logout — token เก็บที่หน้าเว็บ ไม่ได้เก็บที่เซิร์ฟเวอร์
// การออกจากระบบจึงทำโดยหน้าเว็บลบ token ทิ้ง (App.logout ใน common.js)
// ------------------------------------------
router.post('/logout', (req, res) => {
  res.json({ success: true, message: 'ออกจากระบบแล้ว' });
});

module.exports = router;
