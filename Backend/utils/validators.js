// ==========================================
// ฟังก์ชันตรวจ/แปลงข้อมูลที่รับมาจาก request (ใช้ร่วมกันทุก route)
//
// ทำไมต้องมี: ข้อมูลจากหน้าเว็บ "เชื่อไม่ได้" เสมอ
//   - ผู้ใช้อาจกรอกผิด เช่น เบอร์ 9 หลัก
//   - หรือมีคนยิง request เองโดยไม่ผ่านหน้าเว็บ (ข้ามการตรวจฝั่ง Frontend ได้)
//   Backend จึงต้องตรวจซ้ำทุกครั้งก่อนบันทึกลงฐานข้อมูล
//
// ข้อตกลงของค่าที่ส่งกลับ (ใช้ทั้งไฟล์):
//   null      = ผู้ใช้ไม่ได้กรอก (ช่องว่าง) → ถือว่าไม่มีค่า
//   undefined = ผู้ใช้กรอกมา แต่รูปแบบผิด → route จะตอบ 400
//   ค่าอื่น     = ถูกต้อง ใช้ได้เลย
// ==========================================

// ------------------------------------------
// ตรวจว่าเป็น object ธรรมดา { ... } หรือไม่
// ใช้ตรวจ req.body ก่อนอ่านค่า (กันคนส่ง null, ตัวเลข หรือ array มาแทน)
// ------------------------------------------
function isPlainObject(value) {
  return (
    value !== null &&            // null ใน JavaScript มี typeof เป็น 'object' จึงต้องกันไว้ก่อน
    typeof value === 'object' && // ต้องเป็นชนิด object
    !Array.isArray(value)        // array ก็มี typeof เป็น 'object' จึงต้องกันออกด้วย
  );
}

// ------------------------------------------
// ทำความสะอาดข้อความ
//   "  สมชาย  " → "สมชาย"   (ตัดช่องว่างหัวท้าย)
//   "" หรือ "   " → null     (ถือว่าไม่ได้กรอก)
//   undefined / null → null
//   ตัวเลข 123 → "123"       (แปลงเป็นข้อความ)
// ------------------------------------------
function text(value) {
  if (value === undefined || value === null) return null;
  const s = String(value).trim(); // String() แปลงเป็นข้อความ, trim() ตัดช่องว่างหัวท้าย
  return s === '' ? null : s;     // ตัวดำเนินการ ? : = if/else แบบย่อ
}

// ------------------------------------------
// ตรวจว่าเป็นข้อความที่ไม่ว่าง และยาวไม่เกิน maxLength ตัว
// ใช้ตรวจ username ตอน login
// ------------------------------------------
function isTextWithin(value, maxLength) {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.trim().length <= maxLength
  );
}

// ------------------------------------------
// แปลงเป็นเลข id (จำนวนเต็มบวก) เช่น case_id จาก URL /api/cases/5
//   "5"    → 5
//   "abc"  → null   "-1" → null   "1.5" → null   "" → null
// ------------------------------------------
function positiveInt(value) {
  if (value === undefined || value === null || value === '') return null;
  const n = Number(value); // แปลงข้อความเป็นตัวเลข ("5" → 5, "abc" → NaN)
  // Number.isInteger = เป็นจำนวนเต็มไหม (NaN และทศนิยมจะไม่ผ่าน)
  // 2147483647 = ค่าสูงสุดของคอลัมน์ INT ใน SQL Server
  //   ถ้าเกินแล้วส่งไป SQL จะ error จึงกันไว้ตั้งแต่ตรงนี้
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
}

// ------------------------------------------
// แปลงเป็นจำนวนเต็มแบบ "ไม่บังคับกรอก" พร้อมช่วงที่ยอมรับ
// เช่น อายุ: optionalInt(body.missing_age, { min: 0, max: 130 })
//   ""    → null       (ไม่ได้กรอก ไม่เป็นไร)
//   "25"  → 25
//   "-3"  → undefined  (กรอกมาแต่ผิด → route ตอบ 400)
//
// { min = -Infinity, max = Infinity } = {}
//   = รับ object ที่มี min/max ถ้าไม่ส่งมาใช้ค่าเริ่มต้น (ไม่จำกัด)
// ------------------------------------------
function optionalInt(value, { min = -Infinity, max = Infinity } = {}) {
  if (value === undefined || value === null || String(value).trim() === '') return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) return undefined; // undefined = รูปแบบผิด
  return n;
}

// ------------------------------------------
// แปลงวันที่ (ช่อง <input type="date"> ส่งมาเป็น "2026-10-27")
//   "2026-10-27" → Date object
//   ""           → null
//   "abc"        → undefined (ผิด)
// ------------------------------------------
function optionalDate(value) {
  const s = text(value);
  if (s === null) return null;
  const d = new Date(s);
  // ถ้าแปลงไม่ได้ new Date จะได้ "Invalid Date" ซึ่ง getTime() เป็น NaN
  return Number.isNaN(d.getTime()) ? undefined : d;
}

// ------------------------------------------
// แปลงเวลา ให้อยู่ในรูป "HH:mm:ss" ที่คอลัมน์ TIME ของ SQL Server ต้องการ
//   "9:05"     → "09:05:00"
//   "14.30"    → "14:30:00"   (รองรับจุดแบบที่คนไทยชอบเขียน)
//   "25:00"    → undefined    (ชั่วโมงเกิน 23)
//   ""         → null
// ------------------------------------------
function optionalTime(value) {
  const s = text(value);
  if (s === null) return null;

  // Regex อธิบาย:  ^(\d{1,2}):(\d{2})(?::(\d{2}))?$
  //   ^ และ $        = ต้องตรงทั้งข้อความ ไม่มีอะไรเกินหน้า/หลัง
  //   (\d{1,2})      = ชั่วโมง ตัวเลข 1-2 หลัก → เก็บไว้ใน m[1]
  //   :(\d{2})       = โคลอน ตามด้วยนาที 2 หลัก → m[2]
  //   (?::(\d{2}))?  = วินาที (มีหรือไม่มีก็ได้) → m[3]
  const m = s.replace('.', ':').match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m) return undefined; // รูปแบบไม่ตรง

  const h = Number(m[1]);
  const min = Number(m[2]);
  const sec = Number(m[3] || 0); // ไม่มีวินาที → ใช้ 0
  if (h > 23 || min > 59 || sec > 59) return undefined;

  // เติม 0 ข้างหน้าให้ครบ 2 หลัก (9 → "09") แล้วต่อด้วย ":"
  return [h, min, sec].map((x) => String(x).padStart(2, '0')).join(':');
}

// ------------------------------------------
// ทำเบอร์โทรให้เป็นรูปแบบเดียวกัน (ตัวเลขล้วน 10 หลัก)
//   "081-234-5678"    → "0812345678"
//   "+66 81 234 5678" → "0812345678"
// เก็บแบบเดียวกันหมด จะค้นหา/เทียบเบอร์ได้ถูกต้อง
// ------------------------------------------
function normalizePhone(value) {
  if (typeof value !== 'string') return '';
  // \D = อะไรก็ได้ที่ไม่ใช่ตัวเลข, g = แทนที่ทุกตัว → เหลือแต่ตัวเลข
  let phone = value.replace(/\D/g, '');
  // รหัสประเทศไทย 66 + เบอร์ 9 หลัก = 11 หลัก → เปลี่ยน 66 เป็น 0
  if (phone.startsWith('66') && phone.length === 11) phone = `0${phone.slice(2)}`;
  return phone;
}

// ------------------------------------------
// ตรวจเบอร์มือถือไทย: ขึ้นต้นด้วย 06 / 08 / 09 และมี 10 หลัก
//   ^0[689]\d{8}$ = 0, ตามด้วย 6 หรือ 8 หรือ 9, ตามด้วยตัวเลขอีก 8 ตัว
// ------------------------------------------
function isValidThaiMobile(phone) {
  return /^0[689]\d{8}$/.test(phone); // .test() คืนค่า true/false
}

// ------------------------------------------
// เก็บแต่ตัวเลข เช่น เลขบัตร "1-2345-67890-12-3" → "1234567890123"
// ------------------------------------------
function normalizeDigits(value) {
  return typeof value === 'string' ? value.replace(/\D/g, '') : '';
}

// ------------------------------------------
// เลขบัตรประชาชน: ตัวเลข 13 หลักพอดี
// (ตรวจแค่รูปแบบ ไม่ได้ตรวจหลักสุดท้าย (check digit) เพื่อให้ตรงกับหน้าเว็บ
//  และให้ใช้เลขสมมติตอนทดสอบได้)
// ------------------------------------------
function isValidThaiId(id) {
  return /^\d{13}$/.test(id);
}

// ------------------------------------------
// ช่อง select ที่มีตัวเลือก "อื่นๆ" แล้วให้กรอกเอง
// เช่น ความสัมพันธ์: เลือก "อื่นๆ" + กรอก "เพื่อนบ้าน" → ได้ "เพื่อนบ้าน"
//                  เลือก "บิดา"                  → ได้ "บิดา"
// ------------------------------------------
function pickWithOther(value, otherValue) {
  const v = text(value);
  if (v === 'อื่นๆ') return text(otherValue);
  return v;
}

// ------------------------------------------
// เลขที่ใบแจ้งความ / เลขประจำวัน — รูปแบบที่ใช้บนเอกสารตำรวจไทย 3 แบบ
//   ปจว. ข้อ 12            = รายงานประจำวันรับแจ้งเหตุ (ปจว.) ข้อที่ 12 ของวันนั้น (นับใหม่ทุกวัน)
//   คดีอาญาที่ 123/2569     = เลขคดีอาญา / ปี พ.ศ. ที่รับคดี
//   ลำดับที่ 5              = ลำดับในสมุดรับแจ้ง
// รับข้อความที่เขียนต่างกันได้ ("ปจว.ข้อ ๑๒", "คดีที่ 123/69", "123/2569", "12") แล้วจัดเป็นรูปแบบมาตรฐาน
// อ่านไม่ออก → null
// ------------------------------------------
const THAI_DIGITS = '๐๑๒๓๔๕๖๗๘๙';
function parsePoliceReportNumber(value) {
  if (typeof value !== 'string') return null;
  const s = value.replace(/[๐-๙]/g, (d) => String(THAI_DIGITS.indexOf(d))).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const currentBE = new Date().getFullYear() + 543;
  const toYear = (y) => {
    let n = Number(y);
    if (n < 100) n += 2500;           // 69 → 2569
    else if (n < 2400) n += 543;      // ค.ศ. → พ.ศ.
    return n >= 2500 && n <= currentBE ? n : null;
  };
  let m = s.match(/^(?:คดี(?:อาญา)?\s*(?:ที่)?\s*)?(\d{1,6})\s*\/\s*(\d{2,4})$/) || s.match(/คดี(?:อาญา)?\s*(?:ที่)?\s*(\d{1,6})\s*\/\s*(\d{2,4})/);
  if (m) {
    const year = toYear(m[2]);
    const no = Number(m[1]);
    return year && no > 0 ? { type: 'case', no, year, text: `คดีอาญาที่ ${no}/${year}` } : null;
  }
  m = s.match(/ลำดับ\s*(?:ที่)?\s*(\d{1,5})/);
  if (m && Number(m[1]) > 0) return { type: 'order', no: Number(m[1]), text: `ลำดับที่ ${Number(m[1])}` };
  m = s.match(/(?:ป\.?\s*จ\.?\s*ว\.?\s*(?:ข้อ|ที่)?|ข้อ)\s*(\d{1,4})/) || s.match(/^(\d{1,4})$/);
  if (m && Number(m[1]) > 0) return { type: 'pjw', no: Number(m[1]), text: `ปจว. ข้อ ${Number(m[1])}` };
  return null;
}

// ส่งออกทุกฟังก์ชัน ไฟล์อื่นเรียกใช้แบบ
//   const v = require('../utils/validators');
//   v.normalizePhone(...)
module.exports = {
  isPlainObject,
  text,
  isTextWithin,
  positiveInt,
  optionalInt,
  optionalDate,
  optionalTime,
  normalizePhone,
  isValidThaiMobile,
  normalizeDigits,
  isValidThaiId,
  pickWithOther,
  parsePoliceReportNumber,
};
