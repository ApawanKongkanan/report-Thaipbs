// ==========================================
// จุดเริ่มต้นของ Backend
//   npm start     → node server.js
//   npm run dev   → nodemon (รีสตาร์ตเองเมื่อแก้โค้ด)
// ==========================================
const path = require('path');
const express = require('express');
const cors = require('cors');
const { env } = require('./config/env');
const { getPool, closePool } = require('./config/db');
const { notFound, errorHandler } = require('./middleware/errorHandler');
const { UPLOAD_ROOT, PUBLIC_PREFIX } = require('./services/fileStorage');

const authRoutes = require('./route/auth');
const caseRoutes = require('./route/cases.route');
const clueRoutes = require('./route/clues.route');
const ocrRoutes = require('./route/ocr.route');

const app = express();

app.disable('x-powered-by');
if (env.TRUST_PROXY) app.set('trust proxy', env.TRUST_PROXY); // ให้ rate limit เห็น IP จริงหลัง proxy

// ------------------------------------------
// CORS: อนุญาตเฉพาะ origin ที่กำหนดใน .env
// (ถ้าไม่กำหนด อนุญาต VS Code Live Server บน localhost สำหรับช่วงพัฒนา)
// ------------------------------------------
const devOrigins = /^http:\/\/(localhost|127\.0\.0\.1):(5000|5500|5501|5502)$/;
app.use(
  cors({
    origin(origin, cb) {
      if (!origin) return cb(null, true); // เปิดจาก origin เดียวกัน / Postman
      if (env.CORS_ORIGINS.includes(origin)) return cb(null, true);
      if (env.CORS_ORIGINS.length === 0 && !env.isProduction && devOrigins.test(origin)) {
        return cb(null, true);
      }
      return cb(null, false);
    },
    allowedHeaders: ['Content-Type', 'Authorization', 'Accept'],
  })
);

app.use(express.json({ limit: '100kb' }));

// ------------------------------------------
// API
// ------------------------------------------
app.get('/api/health', async (req, res) => {
  try {
    const pool = await getPool();
    await pool.request().query('SELECT 1 AS ok;');
    res.json({ success: true, database: 'ok' });
  } catch (_) {
    res.status(503).json({ success: false, database: 'unavailable' });
  }
});

app.use('/api', authRoutes);
app.use('/api', caseRoutes);
app.use('/api', clueRoutes);
app.use('/api', ocrRoutes);
app.use('/api', notFound); // /api/... ที่ไม่มีอยู่จริง → JSON 404 (ไม่ใช่หน้า HTML)

// ------------------------------------------
// ไฟล์ที่อัปโหลด: http://localhost:5000/uploads/... → Backend/uploads/...
// ------------------------------------------
app.use(PUBLIC_PREFIX, express.static(UPLOAD_ROOT, { index: false, fallthrough: false }));

// ------------------------------------------
// หน้าเว็บ (Frontend)
// ------------------------------------------
const frontendPath = path.join(__dirname, '..', 'Frontend');
app.get('/', (req, res) => res.sendFile(path.join(frontendPath, 'login.html')));
app.get('/home', (req, res) => res.sendFile(path.join(frontendPath, 'Homepage.html')));
app.use(express.static(frontendPath, { index: false }));

app.use(errorHandler);

// ------------------------------------------
// เปิดเซิร์ฟเวอร์ / ปิดอย่างเรียบร้อย
// ------------------------------------------
const server = app.listen(env.PORT, () => {
  console.log(`Server is running on http://localhost:${env.PORT} (${env.NODE_ENV})`);
  getPool()
    .then(() => console.log('Connected to SQL Server:', env.DB_SERVER, '/', env.DB_NAME))
    .catch((err) => console.error('Cannot connect to SQL Server:', err.message));
});

function shutdown(signal) {
  console.log(`${signal} received, shutting down...`);
  server.close(async () => {
    await closePool();
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 10000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

module.exports = app;
