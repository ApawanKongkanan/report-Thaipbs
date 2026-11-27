// ==========================================
// สร้างบัญชีเจ้าหน้าที่ (Staff) หรือเปลี่ยนรหัสผ่านบัญชีที่มีอยู่แล้ว
// (ไม่มีหน้าสมัครสำหรับเจ้าหน้าที่ จึงจัดการผ่านสคริปต์นี้)
//
//   npm run create-admin -- <username> "<ชื่อ-นามสกุล>" ["<ตำแหน่ง>"]
//   ตัวอย่าง: npm run create-admin -- admin01 "สมชาย ใจดี" "เจ้าหน้าที่ศูนย์คนหาย"
//   ถ้า username มีอยู่แล้ว จะเปลี่ยนรหัสผ่าน (และชื่อ/ตำแหน่ง ถ้าใส่มา) แทนการสร้างใหม่
//
// รหัสผ่านจะถูกถาม (ไม่พิมพ์ลงใน command line เพื่อไม่ให้ค้างใน history)
// ==========================================
const readline = require('readline');
const bcrypt = require('bcrypt');
const { sql, getPool, closePool } = require('../config/db');

function ask(question, hidden) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    rl._writeToOutput = (s) => {
      if (s.includes(question)) rl.output.write(s);
    };
  }
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      if (hidden) process.stdout.write('\n');
      resolve(answer);
    });
  });
}

async function main() {
  const [username, name, position] = process.argv.slice(2);
  if (!username) {
    console.log('วิธีใช้: npm run create-admin -- <username> "<ชื่อ-นามสกุล>" ["<ตำแหน่ง>"]');
    process.exit(1);
  }
  if (!/^[a-z0-9._]{4,30}$/i.test(username)) {
    console.error('username ใช้ได้เฉพาะ a-z, 0-9, จุด, underscore ยาว 4-30 ตัว');
    process.exit(1);
  }

  const password = await ask('รหัสผ่าน (อย่างน้อย 10 ตัว): ', true);
  const confirm = await ask('ยืนยันรหัสผ่าน: ', true);
  if (password.length < 10 || Buffer.byteLength(password, 'utf8') > 72) {
    console.error('รหัสผ่านต้องยาว 10-72 ตัวอักษร');
    process.exit(1);
  }
  if (password !== confirm) {
    console.error('รหัสผ่านทั้งสองช่องไม่ตรงกัน');
    process.exit(1);
  }

  if (position && position.length > 100) {
    console.error('ตำแหน่งยาวเกิน 100 ตัวอักษร');
    process.exit(1);
  }

  const hash = await bcrypt.hash(password, 12);
  const pool = await getPool();

  const exists = await pool.request()
    .input('account', sql.NVarChar(100), username.toLowerCase())
    .query('SELECT staff_id FROM dbo.Staff WHERE LOWER(RTRIM(staff_account)) = @account;');

  // มีบัญชีอยู่แล้ว → เปลี่ยนรหัสผ่าน (และชื่อ ถ้าใส่มา)
  if (exists.recordset.length > 0) {
    const staffId = exists.recordset[0].staff_id;
    await pool.request()
      .input('id', sql.Int, staffId)
      .input('hash', sql.NVarChar(255), hash)
      .input('name', sql.NVarChar(150), name || null)
      .input('position', sql.NVarChar(100), position || null)
      .query(`
        UPDATE dbo.Staff
        SET staff_password_hash = @hash,
            staff_name = COALESCE(@name, staff_name),
            staff_position = COALESCE(@position, staff_position)
        WHERE staff_id = @id;
      `);
    console.log(`เปลี่ยนรหัสผ่านของ "${username}" สำเร็จ (staff_id = ${staffId})`);
    return;
  }

  if (!name) {
    console.error('สร้างบัญชีใหม่ต้องใส่ชื่อ-นามสกุลด้วย');
    process.exitCode = 1;
    return;
  }
  if (name.length > 150) {
    console.error('ชื่อยาวเกิน 150 ตัวอักษร');
    process.exitCode = 1;
    return;
  }

  const result = await pool.request()
    .input('name', sql.NVarChar(150), name)
    .input('account', sql.NVarChar(100), username.toLowerCase())
    .input('hash', sql.NVarChar(255), hash)
    .input('position', sql.NVarChar(100), position || null)
    .query(`
      INSERT INTO dbo.Staff (staff_name, staff_account, staff_password_hash, staff_position)
      OUTPUT INSERTED.staff_id
      VALUES (@name, @account, @hash, @position);
    `);

  console.log(`สร้างบัญชีเจ้าหน้าที่สำเร็จ (staff_id = ${result.recordset[0].staff_id})`);
}

main()
  .catch((err) => {
    console.error('ทำรายการไม่สำเร็จ:', err.message);
    process.exitCode = 1;
  })
  .finally(closePool);
