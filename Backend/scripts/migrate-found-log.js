// ==========================================
// เพิ่มตาราง Found_Log ในฐานข้อมูลที่ตั้งไว้ใน .env (รันซ้ำได้ ไม่สร้างซ้ำ)
//   cd Backend && node scripts/migrate-found-log.js
// ==========================================
const fs = require('fs');
const path = require('path');
const { getPool, closePool } = require('../config/db');

(async () => {
  const sqlText = fs.readFileSync(path.join(__dirname, '..', 'database', 'migrate_found_log.sql'), 'utf8');
  const batches = sqlText.split(/^\s*GO\s*$/m).map((b) => b.trim()).filter((b) => b && !/^(--[^\n]*\n?)+$/.test(b));
  const pool = await getPool();
  for (const batch of batches) await pool.request().batch(batch);
  const check = await pool.request().query(`
    SELECT DB_NAME() AS db, OBJECT_ID('dbo.Found_Log', 'U') AS table_id,
      (SELECT COUNT(*) FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Found_Log')) AS columns;`);
  const { db, table_id: tableId, columns } = check.recordset[0];
  console.log(tableId ? `Found_Log พร้อมใช้งานในฐานข้อมูล ${db} (${columns} คอลัมน์)` : `สร้าง Found_Log ใน ${db} ไม่สำเร็จ`);
  await closePool();
  process.exit(tableId ? 0 : 1);
})().catch(async (err) => {
  console.error('migrate-found-log ล้มเหลว:', err.message);
  try { await closePool(); } catch (_) { /* ignore */ }
  process.exit(1);
});
