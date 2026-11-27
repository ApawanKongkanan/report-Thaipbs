// ==========================================
// บันทึก / ลบไฟล์ที่อัปโหลด ลงโฟลเดอร์ Backend/uploads ในเครื่อง
//
//   Backend/uploads/clue/<uuid>.jpg            ← รูปเบาะแส
//   Backend/uploads/missing-person/<uuid>.jpg  ← รูปคนหาย
//   Backend/uploads/police-report/<uuid>.pdf   ← ไฟล์ใบแจ้งความ
//
// ในฐานข้อมูลเก็บเป็นที่อยู่แบบ "/uploads/clue/<uuid>.jpg"
// หน้าเว็บเปิดดูได้ที่ http://localhost:5000/uploads/clue/<uuid>.jpg
// (server.js เปิดให้เข้าถึงโฟลเดอร์นี้ด้วย express.static)
// ==========================================
const fs = require('fs/promises');   // ใช้อ่าน/เขียน/ลบไฟล์ (แบบ async)
const path = require('path');        // ใช้ต่อชื่อโฟลเดอร์ให้ถูกทั้ง Windows และ Mac
const crypto = require('crypto');    // ใช้สุ่มชื่อไฟล์ (UUID)

// โฟลเดอร์หลักที่เก็บไฟล์: Backend/uploads
// __dirname = Backend/services → ถอยขึ้นไป 1 ชั้น → Backend → เข้า uploads
// (ตั้ง UPLOAD_DIR ใน .env เพื่อเปลี่ยนที่เก็บได้ เช่น ตอนรันชุดทดสอบ)
const { env } = require('../config/env');
const UPLOAD_ROOT = env.UPLOAD_DIR ? path.resolve(env.UPLOAD_DIR) : path.join(__dirname, '..', 'uploads');

// URL ที่หน้าเว็บใช้เปิดไฟล์ (ต้องตรงกับที่ตั้งไว้ใน server.js)
const PUBLIC_PREFIX = '/uploads';

// ชนิดไฟล์ → นามสกุล (ตั้งนามสกุลจากชนิดไฟล์จริง ไม่เชื่อชื่อไฟล์ที่ผู้ใช้ส่งมา)
const EXTENSIONS = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/heic': '.heic',
  'image/heif': '.heif',
  'application/pdf': '.pdf',
};

/**
 * บันทึกไฟล์จาก multer ลงโฟลเดอร์ uploads แล้วคืนที่อยู่สำหรับเก็บลงฐานข้อมูล
 *   file   = req.file (ได้จาก middleware/upload.js มี file.buffer = เนื้อไฟล์)
 *   folder = ชื่อโฟลเดอร์ย่อย เช่น 'clue'
 * คืนค่า: "/uploads/clue/xxxx.jpg"  หรือ null ถ้าไม่มีไฟล์
 */
async function uploadFile(file, folder) {
  if (!file) return null; // ผู้ใช้ไม่ได้แนบไฟล์ → ไม่ต้องทำอะไร

  // ตั้งชื่อไฟล์ใหม่เป็น UUID (รหัสสุ่ม เช่น 7f3a9c2e-...)
  //   - กันชื่อซ้ำ
  //   - กันชื่อภาษาไทย / อักขระพิเศษ / ชื่อที่จงใจพาไปโฟลเดอร์อื่น เช่น ../../server.js
  //   - เดา URL ของไฟล์คนอื่นไม่ได้
  const fileName = `${crypto.randomUUID()}${EXTENSIONS[file.mimetype] || ''}`;

  const dir = path.join(UPLOAD_ROOT, folder);
  await fs.mkdir(dir, { recursive: true });              // สร้างโฟลเดอร์ถ้ายังไม่มี
  await fs.writeFile(path.join(dir, fileName), file.buffer); // เขียนไฟล์ลงดิสก์

  // ใช้ / เสมอใน URL (ไม่ใช่ \ แบบ Windows)
  return `${PUBLIC_PREFIX}/${folder}/${fileName}`;
}

/**
 * ลบไฟล์ที่บันทึกไปแล้ว (ใช้ตอนบันทึกฐานข้อมูลไม่สำเร็จ จะได้ไม่มีไฟล์ขยะค้าง)
 *   urls = ['/uploads/clue/xxxx.jpg', null, ...]
 * ลบไม่ได้ก็แค่เตือนใน log ไม่ทำให้ request พัง
 */
async function deleteByUrls(urls) {
  await Promise.all(
    urls
      .filter(Boolean) // ข้ามค่า null (กรณีไม่ได้แนบไฟล์)
      .map(async (url) => {
        try {
          // แปลง "/uploads/clue/x.jpg" → "<Backend>/uploads/clue/x.jpg"
          const relative = url.replace(new RegExp(`^${PUBLIC_PREFIX}/`), '');
          const fullPath = path.resolve(UPLOAD_ROOT, relative);

          // กันการลบไฟล์นอกโฟลเดอร์ uploads (เช่น url ที่มี ../)
          if (!fullPath.startsWith(UPLOAD_ROOT + path.sep)) return;

          await fs.unlink(fullPath); // ลบไฟล์
        } catch (err) {
          if (err.code !== 'ENOENT') { // ENOENT = ไม่มีไฟล์อยู่แล้ว ถือว่าโอเค
            console.warn('ลบไฟล์ไม่สำเร็จ:', url, err.message);
          }
        }
      })
  );
}

module.exports = { uploadFile, deleteByUrls, UPLOAD_ROOT, PUBLIC_PREFIX };
