const sql = require("mssql");
const path = require("path");
// โหลด Backend/.env เสมอ ไม่ว่าจะรันคำสั่งจากโฟลเดอร์ไหน
require("dotenv").config({ path: path.join(__dirname, "../.env") }); // ดึงตัวแปรจากไฟล์ .env (ถ้ามี)

// ==========================================
// ☁️ ตัวเลือกที่ 1: ฐานข้อมูล Azure SQL (ระบบคลาวด์)
// ==========================================
const azureConfig = {
  server: "missingperson.database.windows.net", 
  database: "MissingpersonDB",
  user: "thaipbs",
  password: "Strongpassword123", 
  port: 1433,
  options: {
    encrypt: true, // สำคัญ: Azure บังคับให้เป็น true เสมอ
    trustServerCertificate: false, 
    enableArithAbort: true
  },
};

// ==========================================
// 💻 ตัวเลือกที่ 2: ฐานข้อมูล Local SQL (ทดสอบในเครื่องตัวเอง)
// ==========================================
// ค่าใน Backend/.env (DB_SERVER, DB_PORT, DB_USER, DB_PASSWORD, DB_NAME) จะใช้แทนค่าด้านล่างถ้ามี
// เช่น SQL Server ใน Docker ซึ่งบังคับรหัส sa ให้มีตัวพิมพ์ใหญ่/ตัวเลข/สัญลักษณ์
const localConfig = {
  // หากใช้ SQLExpress ให้เปลี่ยนเป็น "localhost\\SQLEXPRESS"
  server: process.env.DB_SERVER || "localhost",
  database: process.env.DB_NAME || "Missingperson",
  // หากใช้ Windows Authentication ให้คอมเมนต์ user/password ทิ้ง แล้วเปิดใช้ integrated security
  user: process.env.DB_USER || "sa", // กรอก Username ของ SQL Server ในเครื่องคุณ
  password: process.env.DB_PASSWORD || "itismystrongpa@@word", // กรอกรหัสผ่านของ SQL Server ในเครื่องคุณ
  port: Number(process.env.DB_PORT) || 1433,
  options: {
    encrypt: false, // รันในเครื่องตัวเองปิด encrypt ได้
    trustServerCertificate: true,
    enableArithAbort: true
  },
};

// ==========================================
// 🌟 จุดสลับการเชื่อมต่อ (Switch Connection) 🌟
// ==========================================
// วิธีใช้: ต้องการใช้ตัวไหน ให้เอาเครื่องหมาย // ข้างหน้าออก แล้วใส่ // ปิดตัวที่ไม่ได้ใช้

// const dbConfig = azureConfig; // <-- เปิดบรรทัดนี้เมื่อต้องการใช้ Azure
const dbConfig = localConfig; // <-- เปิดบรรทัดนี้เมื่อต้องการทดสอบในเครื่อง (ปัจจุบันเลือกตัวนี้อยู่)

module.exports = { sql, dbConfig };