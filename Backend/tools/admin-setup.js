// เครื่องมือช่วยตั้งรหัสผ่านเจ้าหน้าที่ (ใช้ตอนทดสอบ)
//   ดูรายชื่อบัญชี:   node tools/admin-setup.js
//   ตั้งรหัสผ่าน:     node tools/admin-setup.js <staff_account> <รหัสผ่าน>
const bcrypt = require('bcrypt');
const { sql, dbConfig } = require('../config/db');

(async () => {
  const [account, password] = process.argv.slice(2);
  const pool = await sql.connect(dbConfig);

  if (!account) {
    const r = await pool.request().query(
      'SELECT staff_id, RTRIM(staff_account) AS staff_account, staff_name FROM dbo.Staff'
    );
    if (r.recordset.length === 0) {
      console.log('\nยังไม่มีเจ้าหน้าที่ในตาราง Staff');
    } else {
      console.log('\nรายชื่อบัญชีเจ้าหน้าที่:');
      console.table(r.recordset);
      console.log('ตั้งรหัสผ่าน: node tools/admin-setup.js <staff_account> <รหัสผ่าน>');
    }
  } else {
    if (!password) throw new Error('กรุณาระบุรหัสผ่านด้วย เช่น node tools/admin-setup.js admin01 Admin1234');
    const hash = await bcrypt.hash(password, 10);
    const r = await pool.request()
      .input('a', sql.NVarChar(100), account)
      .input('h', sql.NVarChar(255), hash)
      .query('UPDATE dbo.Staff SET staff_password_hash = @h WHERE RTRIM(staff_account) = @a');
    console.log(r.rowsAffected[0]
      ? `\nตั้งรหัสผ่านให้บัญชี "${account}" เรียบร้อย — Login แบบ "เจ้าหน้าที่" ได้เลย`
      : `\nไม่พบบัญชี "${account}" ในตาราง Staff (รัน node tools/admin-setup.js เพื่อดูชื่อบัญชี)`);
  }

  await pool.close();
  process.exit(0);
})().catch((e) => {
  console.error('\nเกิดข้อผิดพลาด:', e.message);
  process.exit(1);
});
