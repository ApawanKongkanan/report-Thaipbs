// ==========================================
// การเชื่อมต่อฐานข้อมูล SQL Server
// - ค่าทั้งหมดอ่านจาก .env (ห้ามเขียนรหัสผ่านลงในโค้ด)
// - ใช้ Connection Pool เดียวทั้งแอป (สร้างครั้งแรกที่เรียก getPool แล้วใช้ซ้ำ)
//
// ไฟล์นี้มี 3 ฟังก์ชันให้ไฟล์อื่นใช้:
//   getPool()          → ขอการเชื่อมต่อฐานข้อมูล ไว้ส่งคำสั่ง SQL
//   closePool()        → ปิดการเชื่อมต่อ (ตอนกด Ctrl+C ปิดเซิร์ฟเวอร์)
//   withTransaction()  → รันคำสั่ง SQL หลายคำสั่งแบบ "สำเร็จทั้งหมด หรือไม่บันทึกเลย"
// ==========================================

// mssql = แพ็กเกจสำหรับคุยกับ SQL Server จาก Node.js
// ตั้งชื่อตัวแปรว่า sql ใช้ทั้งเชื่อมต่อ และบอกชนิดข้อมูล เช่น sql.Int, sql.NVarChar
const sql = require('mssql');

// ค่าตั้งค่าจากไฟล์ .env (ผ่าน config/env.js ซึ่งแปลงชนิดข้อมูลไว้ให้แล้ว)
// './env' = ไฟล์ env.js ที่อยู่ในโฟลเดอร์เดียวกัน (config)
const { env } = require('./env');

// ------------------------------------------
// ข้อมูลสำหรับเชื่อมต่อ (เหมือนที่กรอกตอน Connect ใน SSMS)
// ------------------------------------------
const dbConfig = {
  server: env.DB_SERVER,       // ชื่อเครื่องที่มี SQL Server เช่น localhost
  database: env.DB_NAME,       // ชื่อฐานข้อมูล เช่น Missingperson
  user: env.DB_USER,           // ชื่อผู้ใช้ SQL Server เช่น sa
  password: env.DB_PASSWORD,   // รหัสผ่าน (อยู่ใน .env เท่านั้น ไม่เขียนในโค้ด)
  port: env.DB_PORT,           // พอร์ต ค่ามาตรฐานของ SQL Server คือ 1433

  options: {
    // SQL Server ในเครื่อง: encrypt=false, trustServerCertificate=true
    encrypt: env.DB_ENCRYPT,                        // เข้ารหัสข้อมูลระหว่างทางไหม (ในเครื่องไม่จำเป็น)
    trustServerCertificate: env.DB_TRUST_SERVER_CERT, // ยอมรับใบรับรองของ SQL Server ในเครื่องที่ไม่ได้ซื้อมา
    enableArithAbort: true,                         // ค่าที่ SQL Server แนะนำ (ถ้าคำนวณผิด เช่นหารศูนย์ ให้หยุดคำสั่ง)

    // อ่าน DATETIME เป็นเวลา UTC → SQL ต้องบันทึกด้วย GETUTCDATE() ไม่ใช่ GETDATE()
    // (ถ้าบันทึกเป็นเวลาไทยแต่อ่านเป็น UTC เวลาจะเกินไป 7 ชั่วโมง = บั๊กที่เคยเจอ)
    useUTC: true,
  },

  // Connection Pool = "กลุ่มสายเชื่อมต่อ" ที่เปิดค้างไว้ใช้ซ้ำ
  // เหมือนมีโทรศัพท์หลายเครื่องต่อสายรอไว้ ไม่ต้องกดเบอร์ใหม่ทุกครั้งที่มีงาน (เร็วกว่ามาก)
  pool: {
    max: 10,                    // เปิดพร้อมกันได้สูงสุด 10 สาย (รับงานพร้อมกันได้ 10 งาน)
    min: 0,                     // ตอนว่างไม่ต้องเปิดค้างไว้เลยก็ได้
    idleTimeoutMillis: 30000,   // สายไหนว่างเกิน 30 วินาที ให้ปิด (30000 มิลลิวินาที)
  },
};

// ตัวแปรเก็บ pool ที่สร้างแล้ว (เริ่มต้นยังไม่มี = null)
// let = ตัวแปรที่เปลี่ยนค่าได้ภายหลัง (ต่างจาก const ที่เปลี่ยนไม่ได้)
let poolPromise = null;

// ------------------------------------------
// getPool — ขอการเชื่อมต่อฐานข้อมูล
// ครั้งแรก: สร้าง pool ใหม่แล้วเชื่อมต่อ
// ครั้งต่อไป: คืน pool เดิม (ไม่สร้างซ้ำ ทั้งแอปใช้ pool เดียว)
//
// วิธีใช้ในไฟล์อื่น:
//   const pool = await getPool();
//   const result = await pool.request().query('SELECT ...');
// ------------------------------------------
function getPool() {
  if (!poolPromise) {                          // ถ้ายังไม่เคยสร้าง
    poolPromise = new sql.ConnectionPool(dbConfig) // สร้าง pool ตามค่าใน dbConfig
      .connect()                               // เริ่มเชื่อมต่อ (ได้ Promise = "สัญญาว่าจะเสร็จ")
      .catch((err) => {                        // ถ้าเชื่อมต่อไม่สำเร็จ เช่น รหัสผิด / SQL Server ปิดอยู่
        poolPromise = null; // ให้ลองเชื่อมต่อใหม่ได้ใน request ถัดไป (ไม่จำ pool ที่พังไว้)
        throw err;          // ส่ง error ต่อให้คนที่เรียก getPool รู้ว่าเชื่อมต่อไม่ได้
      });
  }
  return poolPromise;       // คืน pool (คนเรียกต้อง await เพื่อรอให้เชื่อมต่อเสร็จ)
}

// ------------------------------------------
// closePool — ปิดการเชื่อมต่อทั้งหมด
// server.js เรียกตอนกด Ctrl+C เพื่อปิดเซิร์ฟเวอร์อย่างเรียบร้อย
// async = ฟังก์ชันที่มีงานต้องรอ (ใช้ await ข้างในได้)
// ------------------------------------------
async function closePool() {
  if (!poolPromise) return;          // ยังไม่เคยเชื่อมต่อ → ไม่มีอะไรต้องปิด
  try {
    const pool = await poolPromise;  // รอให้ได้ pool ตัวจริง
    await pool.close();              // ปิดทุกสายเชื่อมต่อ
  } catch (_) {
    // ไม่ต้องทำอะไร ปิดแอปอยู่แล้ว
    // (_ = ชื่อตัวแปรที่บอกว่าไม่ได้ใช้ค่า error นี้)
  } finally {
    // finally = ทำเสมอ ไม่ว่าจะสำเร็จหรือ error
    poolPromise = null;              // ล้างค่า ถือว่าไม่มี pool แล้ว
  }
}

/**
 * ------------------------------------------
 * withTransaction — รันคำสั่ง SQL หลายคำสั่งเป็น "ชุดเดียว"
 * ------------------------------------------
 * Transaction = กฎ "ทั้งหมด หรือ ไม่มีเลย"
 *   ตัวอย่าง: เพิ่มเคสต้องบันทึก 8 ตาราง ถ้าตารางที่ 5 พัง
 *   → ต้องยกเลิก 4 ตารางแรกด้วย ไม่งั้นจะมีข้อมูลครึ่ง ๆ กลาง ๆ ค้างในฐานข้อมูล
 *
 * - สำเร็จทุกคำสั่ง → commit   (ยืนยันบันทึกจริง)
 * - มีคำสั่งไหน error → rollback (ย้อนกลับทั้งหมด เหมือนไม่เคยทำ) แล้วโยน Error ต่อ
 *
 * วิธีใช้:
 *   await withTransaction(async (tx) => {
 *     await tx.request().query('INSERT ...');   // ใช้ tx แทน pool
 *     await tx.request().query('INSERT ...');
 *   });
 *
 * work           = ฟังก์ชันที่มีคำสั่ง SQL ทั้งหมด (ได้รับ tx เป็นพารามิเตอร์)
 * isolationLevel = (ไม่บังคับ) ระดับการกันคนอื่นแทรกระหว่างทำงาน
 *                  เช่น route/auth.js ใช้ SERIALIZABLE ตอนสมัครสมาชิก กันสมัคร username ซ้ำพร้อมกัน
 */
async function withTransaction(work, isolationLevel) {
  const pool = await getPool();            // ขอการเชื่อมต่อ
  const tx = new sql.Transaction(pool);    // สร้าง transaction บน pool นี้
  await tx.begin(isolationLevel);          // เริ่ม transaction (ตั้งแต่นี้ทุกคำสั่งยังไม่บันทึกจริง)
  try {
    const result = await work(tx);         // รันคำสั่ง SQL ทั้งหมดที่ส่งมา
    await tx.commit();                     // ทุกอย่างผ่าน → ยืนยันบันทึกจริง
    return result;                         // คืนค่าที่ work ส่งกลับ เช่น case_id ใหม่
  } catch (err) {                          // มีคำสั่งไหนพัง หรือ throw HttpError ออกมา
    try {
      await tx.rollback();                 // ย้อนกลับทุกอย่างที่ทำไปในชุดนี้
    } catch (_) {
      // transaction อาจถูก SQL Server ยกเลิกไปแล้ว (rollback ซ้ำจะ error ไม่ต้องสนใจ)
    }
    throw err;                             // ส่ง error ต่อให้ route → errorHandler ตอบหน้าเว็บ
  }
}

// ส่งออกให้ไฟล์อื่นใช้
//   sql             → ใช้บอกชนิดข้อมูล เช่น .input('case_id', sql.Int, 5)
//   getPool         → ใช้ใน route ทุกไฟล์
//   closePool       → ใช้ใน server.js ตอนปิด
//   withTransaction → ใช้ตอนเพิ่มเคส / สมัครสมาชิก / เปลี่ยนสถานะ / แจ้งเบาะแส
module.exports = { sql, getPool, closePool, withTransaction };
