// ==========================================
// โหลดและตรวจสอบค่าจาก .env ที่เดียว
// ไฟล์อื่นให้ require('./config/env') แทนการอ่าน process.env ตรง ๆ
// ==========================================
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

function str(name, fallback) {
  const v = process.env[name];
  return v === undefined || v === '' ? fallback : v;
}

function bool(name, fallback) {
  const v = str(name, undefined);
  if (v === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase());
}

function int(name, fallback) {
  const n = parseInt(str(name, ''), 10);
  return Number.isNaN(n) ? fallback : n;
}

const isProduction = str('NODE_ENV', 'development') === 'production';

const env = {
  NODE_ENV: str('NODE_ENV', 'development'),
  isProduction,
  PORT: int('PORT', 5000),

  // ฐานข้อมูล
  DB_SERVER: str('DB_SERVER', 'localhost'),
  DB_NAME: str('DB_NAME', 'Missingperson'),
  DB_USER: str('DB_USER', undefined),
  DB_PASSWORD: str('DB_PASSWORD', undefined),
  DB_PORT: int('DB_PORT', 1433),
  DB_ENCRYPT: bool('DB_ENCRYPT', false),
  DB_TRUST_SERVER_CERT: bool('DB_TRUST_SERVER_CERT', true),

  // การยืนยันตัวตน (JWT)
  JWT_SECRET: str('JWT_SECRET', str('SESSION_SECRET', undefined)),
  JWT_EXPIRES_HOURS: int('JWT_EXPIRES_HOURS', 8),

  // CORS: ระบุ origin ที่อนุญาต คั่นด้วย , (เว้นว่าง = อนุญาตเฉพาะ localhost สำหรับพัฒนา)
  CORS_ORIGINS: str('CORS_ORIGINS', '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  // อยู่หลัง reverse proxy ให้ตั้งเป็น 1
  TRUST_PROXY: int('TRUST_PROXY', 0),

  // Typhoon OCR
  TYPHOON_API_KEY: str('TYPHOON_API_KEY', undefined),

  // โฟลเดอร์เก็บไฟล์อัปโหลด (เว้นว่าง = Backend/uploads)
  UPLOAD_DIR: str('UPLOAD_DIR', undefined),
};

// ค่าที่ขาดไม่ได้ — ถ้าไม่มีให้หยุดตั้งแต่เปิดเซิร์ฟเวอร์ ดีกว่าไปพังตอนใช้งานจริง
const missing = ['DB_USER', 'DB_PASSWORD', 'JWT_SECRET'].filter((k) => !env[k]);
if (missing.length > 0) {
  throw new Error(
    `ไม่พบค่าที่จำเป็นใน .env: ${missing.join(', ')} (ดูตัวอย่างใน .env.example)`
  );
}
if (env.JWT_SECRET.length < 32) {
  throw new Error('JWT_SECRET ต้องยาวอย่างน้อย 32 ตัวอักษร');
}

module.exports = { env };
