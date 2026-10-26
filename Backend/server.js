// ============================================================================
// server.js — จุดเริ่มต้นของ Backend (รันด้วย: node server.js)
//   1) โหลดค่าตั้งค่าจาก Backend/.env (PORT, SESSION_SECRET, DB_*, AZURE_*, TYPHOON_API_KEY)
//   2) เปิดระบบ session (จำผู้ใช้ที่เข้าสู่ระบบด้วย cookie)
//   3) ต่อ API ทั้งหมดไว้ใต้ /api
//   4) เสิร์ฟไฟล์หน้าเว็บจากโฟลเดอร์ Frontend → เปิด http://localhost:PORT ได้เลย
// ============================================================================
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') }); // อ่าน .env ข้างไฟล์นี้เสมอ ไม่ว่าจะรันจากโฟลเดอร์ไหน

const express = require('express');
const cors = require('cors');
const session = require('express-session');

const missingRoutes = require('./route/missing.route'); // เคส / OCR / สถานะ / สถิติ / เบาะแส
const authRoutes = require('./route/auth');             // สมัครสมาชิก / เข้าสู่ระบบ

if (!process.env.SESSION_SECRET) {
  throw new Error('SESSION_SECRET is missing in .env');
}

const app = express();

app.use(cors());          // อนุญาตให้หน้าเว็บจากโดเมนอื่นเรียก API ได้
app.use(express.json());  // อ่าน body ที่ส่งมาเป็น JSON (login, register, เปลี่ยนสถานะ)

// Session: หลัง POST /api/login สำเร็จ เบราว์เซอร์จะได้ cookie "thaipbs.sid" แล้วส่งกลับมาทุกคำขอเอง
// Backend อ่านผู้ใช้จาก req.session.user เพื่อตรวจสิทธิ์ (requireRole ใน missing.route.js)
// หมายเหตุ: เก็บ session ไว้ในหน่วยความจำ → ปิด/เปิด server ใหม่ทุกคนต้องเข้าสู่ระบบใหม่
app.use(session({
  name: 'thaipbs.sid',
  secret: process.env.SESSION_SECRET,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,                                 // JavaScript ในหน้าเว็บอ่าน cookie นี้ไม่ได้
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',  // production (https) เท่านั้นที่บังคับ secure
    maxAge: 8 * 60 * 60 * 1000,                     // 8 ชั่วโมง เท่ากับ session ฝั่งหน้าเว็บ
  },
}));

// รูปเก่าที่เคยบันทึกไว้ในเครื่อง (Backend/uploads) ก่อนย้ายไปเก็บบน Azure — รูปใหม่ทั้งหมดอยู่บน Azure
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// API ทั้งหมดขึ้นต้นด้วย /api เช่น POST /api/login, GET /api/cases
app.use('/api', missingRoutes);
app.use('/api', authRoutes);

// API ที่ไม่มีอยู่จริง → ตอบ JSON 404 (ไม่ส่งหน้า HTML กลับไป)
app.use('/api', (req, res) => {
  res.status(404).json({ success: false, message: `ไม่พบ API ${req.method} ${req.originalUrl}` });
});

// เสิร์ฟหน้าเว็บ (Frontend อยู่ข้างโฟลเดอร์ Backend)
const frontendPath = path.join(__dirname, '../Frontend');
app.use(express.static(frontendPath));

// เปิดเว็บครั้งแรกให้เจอหน้าเข้าสู่ระบบ
app.get('/', (req, res) => {
  res.sendFile(path.join(frontendPath, 'login.html'));
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server is running on port ${PORT}`);
});
