// ==========================================
// JSON Web Token (JWT) — "บัตรผ่าน" หลัง login
//
// แนวคิด:
//   1) ผู้ใช้ login สำเร็จ → เซิร์ฟเวอร์ออก token ให้ (sign)
//   2) หน้าเว็บเก็บ token ไว้ แล้วแนบมากับทุก request
//      ใน header:  Authorization: Bearer <token>
//   3) เซิร์ฟเวอร์ตรวจ token ทุกครั้ง (verify) ถ้าถูกต้อง = รู้ว่าเป็นใคร มีสิทธิ์อะไร
//      โดยไม่ต้องถามฐานข้อมูลซ้ำทุกครั้ง
//
// หน้าตาของ token: 3 ส่วนคั่นด้วยจุด
//     xxxxx.yyyyy.zzzzz
//     header.body.signature
//   - header    = บอกว่าใช้วิธีเซ็นแบบไหน (HS256)
//   - body      = ข้อมูลผู้ใช้ เช่น { sub: 1, name: "สมชาย", role: "admin", exp: ... }
//   - signature = ลายเซ็น สร้างจาก header+body+JWT_SECRET
//
// ทำไมปลอมไม่ได้: body อ่านได้ทุกคน (แค่ encode ไม่ได้เข้ารหัส)
//   แต่ถ้าใครแก้ body เช่น เปลี่ยน role เป็น admin → ลายเซ็นจะไม่ตรง
//   เพราะคนนอกไม่รู้ JWT_SECRET จึงสร้างลายเซ็นใหม่ที่ถูกต้องไม่ได้
//   (ดังนั้นห้ามใส่ข้อมูลลับ เช่น รหัสผ่าน ลงใน body)
//
// HS256 = HMAC + SHA-256 (วิธีเซ็นด้วยกุญแจลับตัวเดียว)
// เขียนเองด้วย crypto ที่มากับ Node.js จึงไม่ต้องติดตั้งแพ็กเกจเพิ่ม
// ==========================================
const crypto = require('crypto');            // เครื่องมือเข้ารหัสที่มากับ Node.js
const { env } = require('../config/env');    // ใช้ JWT_SECRET และ JWT_EXPIRES_HOURS

// ------------------------------------------
// แปลงข้อความ → base64url
// base64url = การแปลงข้อมูลเป็นตัวอักษร A-Z a-z 0-9 - _
// เพื่อให้ใส่ใน URL / header ได้โดยไม่มีอักขระพิเศษ (ไม่ใช่การเข้ารหัส ถอดกลับได้)
// ------------------------------------------
function base64url(input) {
  // Buffer = ข้อมูลแบบ byte ของ Node.js
  return Buffer.from(input).toString('base64url');
}

// ------------------------------------------
// สร้างลายเซ็นจากข้อมูล ด้วยกุญแจลับ JWT_SECRET
// ข้อมูลเดียวกัน + กุญแจเดียวกัน → ได้ลายเซ็นเดิมเสมอ
// เปลี่ยนข้อมูลแค่ตัวเดียว → ลายเซ็นเปลี่ยนทั้งหมด
// ------------------------------------------
function hmac(data) {
  return crypto
    .createHmac('sha256', env.JWT_SECRET) // เตรียมเครื่องเซ็นแบบ SHA-256 ด้วยกุญแจลับ
    .update(data)                         // ใส่ข้อมูลที่จะเซ็น
    .digest('base64url');                 // คำนวณลายเซ็น แล้วแปลงเป็น base64url
}

// ------------------------------------------
// sign — สร้าง token ใหม่ (เรียกใช้ใน route/auth.js หลัง login สำเร็จ)
// payload = ข้อมูลที่จะฝังใน token เช่น { sub: 1, name: 'สมชาย ใจดี', role: 'admin' }
//   sub = subject = id ของผู้ใช้ (ชื่อมาตรฐานของ JWT)
// ------------------------------------------
function sign(payload) {
  // เวลาปัจจุบันเป็น "วินาที" นับจาก 1 ม.ค. 1970 (มาตรฐาน JWT ใช้วินาที)
  // Date.now() ให้ค่าเป็นมิลลิวินาที จึงหาร 1000 แล้วปัดเศษทิ้ง
  const now = Math.floor(Date.now() / 1000);

  // ส่วนที่ 1: header
  // JSON.stringify = แปลง object เป็นข้อความ JSON
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));

  // ส่วนที่ 2: body
  //   ...payload = กระจายทุกค่าใน payload มาใส่ (spread operator)
  //   iat = issued at = ออก token เมื่อไร
  //   exp = expires   = หมดอายุเมื่อไร (ตอนนี้ + กี่ชั่วโมง × 3600 วินาที)
  const body = base64url(
    JSON.stringify({ ...payload, iat: now, exp: now + env.JWT_EXPIRES_HOURS * 3600 })
  );

  // ส่วนที่ 3: ลายเซ็นของ "header.body"
  // ประกอบทั้ง 3 ส่วนคั่นด้วยจุด
  return `${header}.${body}.${hmac(`${header}.${body}`)}`;
}

// ------------------------------------------
// verify — ตรวจ token (เรียกใช้ใน middleware/auth.js ทุก request)
// ถูกต้อง → คืนค่า body (payload)    ผิด/หมดอายุ/ปลอม → คืนค่า null
// ------------------------------------------
function verify(token) {
  // ต้องเป็นข้อความเท่านั้น
  if (typeof token !== 'string') return null;

  // แยกเป็น 3 ส่วนด้วยจุด ถ้าไม่ครบ 3 ส่วน = รูปแบบผิด
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  // แยกตัวแปรจาก array (destructuring)
  const [header, body, signature] = parts;

  // คำนวณลายเซ็นใหม่จาก header.body ที่ได้รับมา แล้วเทียบกับลายเซ็นที่แนบมา
  const expected = Buffer.from(hmac(`${header}.${body}`)); // ลายเซ็นที่ "ควรจะเป็น"
  const actual = Buffer.from(signature);                   // ลายเซ็นที่ "ส่งมา"

  // เทียบแบบใช้เวลาคงที่ (timingSafeEqual) แทนการใช้ ===
  // เหตุผล: === จะหยุดเทียบทันทีที่เจอตัวอักษรแรกที่ไม่ตรง
  //   แฮกเกอร์จับเวลาตอบได้ จะเดาลายเซ็นได้ทีละตัว (timing attack)
  //   timingSafeEqual ใช้เวลาเท่ากันเสมอ จึงเดาไม่ได้
  // ต้องเช็กความยาวก่อน เพราะ timingSafeEqual ใช้กับข้อมูลยาวไม่เท่ากันไม่ได้
  if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
    return null; // ลายเซ็นไม่ตรง = token ถูกแก้ไขหรือปลอม
  }

  // try/catch: ถ้าถอดข้อมูลแล้วพัง (เช่น ไม่ใช่ JSON) ให้ไปที่ catch แทนการทำให้เซิร์ฟเวอร์ล่ม
  try {
    // ถอด header จาก base64url → ข้อความ → object
    const head = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'));
    // ยอมรับเฉพาะ HS256 (กันการโจมตีที่เปลี่ยนวิธีเซ็นเป็น "none")
    if (head.alg !== 'HS256') return null;

    // ถอด body
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));

    // ตรวจวันหมดอายุ: exp ต้องเป็นตัวเลข และยังไม่เลยเวลาปัจจุบัน
    if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) {
      return null; // หมดอายุแล้ว → ต้อง login ใหม่
    }

    return payload; // ผ่านทุกด่าน → คืนข้อมูลผู้ใช้
  } catch (_) {
    return null;
  }
}

module.exports = { sign, verify };
