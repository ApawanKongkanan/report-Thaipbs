// ==========================================
// HttpError — Error แบบพิเศษที่ "ตั้งใจ" ส่งกลับไปให้ผู้ใช้เห็น
//
// ใช้ยังไง: ใน route ถ้าเจอปัญหาที่ผู้ใช้ควรรู้ ให้ throw แบบนี้
//     throw new HttpError(404, 'ไม่พบเคสนี้ในระบบ')
// แล้ว middleware/errorHandler.js จะรับไป และตอบกลับเป็น
//     HTTP 404  { "success": false, "message": "ไม่พบเคสนี้ในระบบ" }
//
// ต่างจาก Error ธรรมดาอย่างไร:
//   - Error ธรรมดา (เช่น SQL พัง) → ผู้ใช้เห็นแค่ "เกิดข้อผิดพลาดภายในระบบ" (500)
//     เพราะรายละเอียดภายในอาจเปิดเผยโครงสร้างระบบ
//   - HttpError → ผู้ใช้เห็นข้อความที่เราเขียนเอง พร้อม status code ที่ถูกต้อง
// ==========================================

// class = แม่แบบสำหรับสร้าง object
// extends Error = สืบทอดความสามารถทั้งหมดจาก Error ปกติของ JavaScript
//                 (เช่น มี message, มี stack ไว้ดูว่าพังที่บรรทัดไหน)
class HttpError extends Error {
  // constructor = ฟังก์ชันที่ทำงานตอนสั่ง new HttpError(...)
  //   status  = รหัส HTTP เช่น 400 (ข้อมูลผิด), 401 (ยังไม่ login), 403 (ไม่มีสิทธิ์),
  //             404 (ไม่พบ), 409 (ขัดแย้ง เช่น ข้อมูลซ้ำ), 503 (บริการยังไม่พร้อม)
  //   message = ข้อความภาษาไทยที่จะแสดงให้ผู้ใช้
  //   extra   = (ไม่บังคับ) ข้อมูลเพิ่มเติม เช่น { existing_case_id: 12 }
  constructor(status, message, extra) {
    super(message); // เรียก constructor ของ Error แม่ เพื่อเก็บ message ไว้

    this.name = 'HttpError'; // ชื่อชนิดของ error (เห็นใน log)
    this.status = status;    // เก็บ status code ไว้ให้ errorHandler ใช้
    this.extra = extra || null; // ถ้าไม่ส่ง extra มา ให้เป็น null
                                // (|| คือ "ถ้าค่าซ้ายว่าง ใช้ค่าขวาแทน")
  }
}

// ส่งออก class นี้ให้ไฟล์อื่น require ไปใช้ได้
module.exports = { HttpError };
