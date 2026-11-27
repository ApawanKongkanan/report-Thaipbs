// ==========================================
// สถานะการตรวจสอบเบาะแส (ต้องตรงกับ CHECK constraint ใน database/create_database.sql)
// ==========================================
const CLUE_STATUSES = Object.freeze({
  PENDING: 'รอตรวจสอบ',     // เบาะแสใหม่ทุกรายการ
  USEFUL: 'เป็นประโยชน์',   // เจ้าหน้าที่ตรวจแล้วว่าใช้ได้
  FALSE: 'ข้อมูลเท็จ',       // เจ้าหน้าที่ตรวจแล้วว่าไม่จริง
});

const CLUE_STATUS_LIST = Object.values(CLUE_STATUSES);

module.exports = { CLUE_STATUSES, CLUE_STATUS_LIST };
