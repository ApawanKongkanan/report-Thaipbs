// ==========================================
// จัดการ Error ทั้งหมดที่เดียว
// Express 5 ส่ง Error จาก async handler มาที่นี่ให้อัตโนมัติ ไม่ต้อง try/catch ทุก route
// - HttpError → ส่ง status/ข้อความตามที่กำหนด
// - Error อื่น  → log ไว้ฝั่งเซิร์ฟเวอร์ และตอบ 500 โดยไม่เปิดเผยรายละเอียดภายใน
// ==========================================
const multer = require('multer');
const { HttpError } = require('../utils/httpError');
const { MAX_FILE_MB } = require('./upload');

function notFound(req, res, next) {
  next(new HttpError(404, `ไม่พบ API: ${req.method} ${req.originalUrl}`));
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err);

  if (err instanceof HttpError) {
    return res.status(err.status).json({ success: false, message: err.message, ...(err.extra || {}) });
  }

  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? `ไฟล์มีขนาดเกิน ${MAX_FILE_MB} MB`
        : err.code === 'LIMIT_UNEXPECTED_FILE'
          ? `ไม่รองรับไฟล์ในช่อง "${err.field}"`
          : 'ไม่สามารถรับไฟล์แนบได้';
    return res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ success: false, message });
  }

  // JSON ที่ส่งมาผิดรูปแบบ (express.json)
  if (err.type === 'entity.parse.failed') {
    return res.status(400).json({ success: false, message: 'รูปแบบข้อมูล JSON ไม่ถูกต้อง' });
  }
  if (err.type === 'entity.too.large') {
    return res.status(413).json({ success: false, message: 'ข้อมูลมีขนาดใหญ่เกินไป' });
  }

  // Error 4xx จาก Express เอง เช่น เปิดไฟล์ใน /uploads ที่ไม่มีอยู่ (404) หรือ path ผิด (403)
  const status = err.status || err.statusCode;
  if (status >= 400 && status < 500) {
    return res.status(status).json({
      success: false,
      message: status === 404 ? 'ไม่พบไฟล์' : 'ไม่สามารถเข้าถึงไฟล์นี้ได้',
    });
  }

  console.error(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl}`, err);
  return res.status(500).json({ success: false, message: 'เกิดข้อผิดพลาดภายในระบบ กรุณาลองใหม่ภายหลัง' });
}

module.exports = { notFound, errorHandler };
