// ============================================================================
// server.js — จุดเริ่มต้นของ Backend (รันด้วย: node server.js)
//   1) โหลดค่าตั้งค่าจาก Backend/.env (PORT, DB_*, AZURE_*, TYPHOON_API_KEY)
//   2) ต่อ API ทั้งหมดไว้ใต้ /api
//   3) เสิร์ฟไฟล์หน้าเว็บจากโฟลเดอร์ Frontend → เปิด http://localhost:PORT ได้เลย
// ============================================================================
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '.env') }); // อ่าน .env ข้างไฟล์นี้เสมอ ไม่ว่าจะรันจากโฟลเดอร์ไหน

const express = require('express');
const cors = require('cors');

const missingRoutes = require('./route/missing.route'); // เคส / OCR / สถานะ / สถิติ / เบาะแส
const authRoutes = require('./route/auth');             // สมัครสมาชิก / เข้าสู่ระบบ

const app = express();

app.use(cors());          // อนุญาตให้หน้าเว็บจากโดเมนอื่นเรียก API ได้
app.use(express.json());  // อ่าน body ที่ส่งมาเป็น JSON (login, register, เปลี่ยนสถานะ)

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
