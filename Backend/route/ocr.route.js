// ==========================================
// POST /api/ocr — อ่านใบแจ้งความจากรูป (ไฟล์: police_doc_ocr)   (admin)
// ตอบกลับ: { success, data: { policereport_number, ..._date, ..._time, ..._location, ..._name, ..._purpose } }
// ==========================================
const express = require('express');
const rateLimit = require('express-rate-limit');
const { HttpError } = require('../utils/httpError');
const { ROLES, requireAuth, requireRole } = require('../middleware/auth');
const { imageUpload } = require('../middleware/upload');
const { readPoliceReport } = require('../services/ocr');

const router = express.Router();

// API ภายนอกคิดเงินตามจำนวนครั้ง จึงจำกัดจำนวนการเรียก
const ocrLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { success: false, message: 'อ่านเอกสารถี่เกินไป กรุณารอสักครู่แล้วลองใหม่' },
});

router.post(
  '/ocr',
  requireAuth,
  requireRole(ROLES.ADMIN),
  ocrLimiter,
  imageUpload.single('police_doc_ocr'),
  async (req, res) => {
    if (!req.file) throw new HttpError(400, 'ไม่พบไฟล์รูปภาพ');
    const data = await readPoliceReport(req.file.buffer);
    res.json({ success: true, message: 'อ่านเอกสารสำเร็จ', data });
  }
);

module.exports = router;
