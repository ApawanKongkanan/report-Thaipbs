// ==========================================
// รับไฟล์แนบ (multipart/form-data) เก็บไว้ในหน่วยความจำก่อน แล้ว services/fileStorage.js ค่อยบันทึกลง Backend/uploads
// จำกัดชนิดไฟล์และขนาด ป้องกันการอัปโหลดไฟล์อันตรายหรือไฟล์ใหญ่จนเซิร์ฟเวอร์ล่ม
// ==========================================
const multer = require('multer');
const { HttpError } = require('../utils/httpError');

const MAX_FILE_MB = 10;

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif'];
const DOCUMENT_TYPES = [...IMAGE_TYPES, 'application/pdf'];

function createUpload(allowedTypes) {
  return multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: MAX_FILE_MB * 1024 * 1024, files: 3, fields: 100 },
    fileFilter: (req, file, cb) => {
      if (allowedTypes.includes(file.mimetype)) return cb(null, true);
      return cb(new HttpError(400, `ไฟล์ "${file.fieldname}" ต้องเป็น ${allowedTypes.join(', ')}`));
    },
  });
}

const imageUpload = createUpload(IMAGE_TYPES);
const documentUpload = createUpload(DOCUMENT_TYPES);

module.exports = { imageUpload, documentUpload, MAX_FILE_MB };
