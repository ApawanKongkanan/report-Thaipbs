// ============================================================================
// ตรวจว่า Backend + ฐานข้อมูล + API ที่หน้าเว็บใช้ ทำงานครบทุกตัว
//
//   1) เปิดเซิร์ฟเวอร์ก่อน:  node server.js
//   2) เปิด Terminal อีกหน้าต่าง แล้วรัน (ในโฟลเดอร์ Backend):
//        node tools/api-check.js           ตรวจแบบอ่านอย่างเดียว ไม่เพิ่ม/แก้ข้อมูล
//        node tools/api-check.js --write   ตรวจการเข้าสู่ระบบ + บันทึกเบาะแสด้วย (ล็อกอินเป็น admin01 / Admin1234,
//                                          สร้างเบาะแสทดสอบ 1 รายการ แล้วตั้งเป็น "ข้อมูลเท็จ" ทันที
//                                          จึงไม่ไปนับเป็นเบาะแสรอตรวจสอบ)
//        ใช้บัญชีเจ้าหน้าที่อื่น: --admin <ชื่อผู้ใช้>:<รหัสผ่าน>
//
// ใช้พอร์ตจาก Backend/.env (PORT) — ระบุเองได้: node tools/api-check.js --base http://localhost:5050
// ============================================================================
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env'), quiet: true });

const args = process.argv.slice(2);
const WRITE = args.includes('--write');
const adminArg = args.indexOf('--admin');
const [ADMIN_USER, ADMIN_PASS] = (adminArg >= 0 ? args[adminArg + 1] : 'admin01:Admin1234').split(':');
let cookie = ''; // cookie session หลังล็อกอิน (thaipbs.sid)
const baseArg = args.indexOf('--base');
const BASE = (baseArg >= 0 ? args[baseArg + 1] : `http://localhost:${process.env.PORT || 5000}`).replace(/\/+$/, '');

let passed = 0;
let failed = 0;
const pass = (msg) => { passed++; console.log(`  ✅ ${msg}`); };
const fail = (msg, detail) => { failed++; console.log(`  ❌ ${msg}${detail ? `\n     → ${detail}` : ''}`); };

async function call(method, url, { json, form } = {}) {
  const init = { method, headers: { Accept: 'application/json', ...(cookie ? { Cookie: cookie } : {}) } };
  if (json) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(json); }
  if (form) { init.body = new FormData(); Object.entries(form).forEach(([k, v]) => init.body.append(k, String(v))); }
  const res = await fetch(BASE + url, init);
  const setCookie = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).find((c) => c.startsWith('thaipbs.sid='));
  if (setCookie) cookie = setCookie.split(';')[0];
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) { /* ไม่ใช่ JSON */ }
  return { status: res.status, data, text };
}

const why = (r) => (r.data && (r.data.error || r.data.message)) || `HTTP ${r.status}`;

async function main() {
  console.log(`\n🔎 ตรวจ API ที่ ${BASE}${WRITE ? '  (โหมด --write)' : ''}\n`);

  // 0) เซิร์ฟเวอร์เปิดอยู่ไหม + เสิร์ฟหน้าเว็บได้ไหม
  try {
    const home = await fetch(`${BASE}/`);
    const html = await home.text();
    if (home.ok && /<html/i.test(html)) pass('เปิดหน้าเว็บได้ (GET / → login.html)');
    else fail('เปิดหน้าเว็บไม่ได้', `HTTP ${home.status}`);
  } catch (err) {
    fail(`ต่อเซิร์ฟเวอร์ ${BASE} ไม่ได้`, 'ยังไม่ได้รัน node server.js หรือพอร์ตไม่ตรงกับ PORT ใน .env');
    return;
  }

  // 1) สถิติหน้าแรก
  const stats = await call('GET', '/api/stats');
  if (stats.status === 200 && Number.isInteger(stats.data.total)) {
    pass(`GET /api/stats → เคสทั้งหมด ${stats.data.total} | กำลังดำเนินการ ${stats.data.active} | ปิดแล้ว ${stats.data.resolved} | เบาะแสรอตรวจสอบ ${stats.data.pending_clues}`);
  } else {
    fail('GET /api/stats', why(stats));
  }

  // 2) รายการเคส + ตัวกรอง
  const all = await call('GET', '/api/cases');
  const cases = Array.isArray(all.data) ? all.data : [];
  if (all.status === 200 && Array.isArray(all.data)) pass(`GET /api/cases → ${cases.length} เคส`);
  else fail('GET /api/cases', why(all));

  const active = await call('GET', '/api/cases?status=active');
  const closed = await call('GET', '/api/cases?status=closed');
  if (Array.isArray(active.data) && Array.isArray(closed.data) && active.data.length + closed.data.length === cases.length) {
    pass(`ตัวกรองสถานะ → กำลังดำเนินการ ${active.data.length} + ปิดแล้ว ${closed.data.length} = ${cases.length}`);
  } else {
    fail('ตัวกรองสถานะ (?status=active / closed) นับไม่ครบ', `active=${active.data && active.data.length} closed=${closed.data && closed.data.length} ทั้งหมด=${cases.length}`);
  }

  if (cases.length) {
    const keyword = String(cases[0].missingperson_name || '').split(' ')[0];
    const search = await call('GET', `/api/cases?search=${encodeURIComponent(keyword)}`);
    if (Array.isArray(search.data) && search.data.some((c) => c.case_id === cases[0].case_id)) pass(`ค้นหาด้วยชื่อ "${keyword}" เจอเคส`);
    else fail(`ค้นหาด้วยชื่อ "${keyword}" ไม่เจอเคส`, why(search));
  }

  // 3) รายละเอียดเคส / ประวัติสถานะ / เบาะแส
  let caseId = null;
  if (cases.length) {
    caseId = cases[0].case_id;
    const detail = await call('GET', `/api/cases/${caseId}`);
    if (detail.status === 200 && detail.data.case && Array.isArray(detail.data.status_logs) && Array.isArray(detail.data.police_reports)) {
      pass(`GET /api/cases/${caseId} → ${detail.data.case.missingperson_name} (ประวัติสถานะ ${detail.data.status_logs.length}, ใบแจ้งความ ${detail.data.police_reports.length})`);
    } else {
      fail(`GET /api/cases/${caseId}`, why(detail));
    }
    const logs = await call('GET', `/api/cases/${caseId}/status-logs`);
    if (logs.status === 200 && Array.isArray(logs.data.status_logs)) pass(`GET /api/cases/${caseId}/status-logs → ${logs.data.total} รายการ`);
    else fail(`GET /api/cases/${caseId}/status-logs`, why(logs));
    const clues = await call('GET', `/api/cases/${caseId}/clues`);
    if (clues.status === 200 && Array.isArray(clues.data.clues)) pass(`GET /api/cases/${caseId}/clues → ${clues.data.clues.length} เบาะแส`);
    else fail(`GET /api/cases/${caseId}/clues`, `${why(clues)} (ถ้าบอกว่าไม่มีคอลัมน์ ให้รัน node tools/db-setup.js)`);
  } else {
    fail('ยังไม่มีเคสในฐานข้อมูล จึงตรวจหน้ารายละเอียดไม่ได้', 'รัน node tools/db-setup.js เพื่อใส่ข้อมูลตัวอย่าง หรือเพิ่มเคสจากหน้าเว็บ');
  }

  const notFound = await call('GET', '/api/cases/999999999');
  if (notFound.status === 404) pass('เคสที่ไม่มีอยู่ → 404 พร้อมข้อความ');
  else fail('เคสที่ไม่มีอยู่ควรได้ 404', why(notFound));

  // 4) login: ส่งรหัสผิด ต้องได้ 401 (แปลว่าอ่านตาราง Staff ได้) — นับรวมใน rate limit 1 ครั้ง
  const login = await call('POST', '/api/login', { json: { username: 'admin01', password: 'wrong-password-check', role: 'admin' } });
  if (login.status === 401) pass('POST /api/login รหัสผิด → 401 (ระบบเข้าสู่ระบบอ่านฐานข้อมูลได้)');
  else if (login.status === 429) pass('POST /api/login → 429 ลองเข้าสู่ระบบถี่เกินไป (ระบบกันเดารหัสทำงาน) รอ 15 นาทีแล้วตรวจใหม่ได้');
  else fail('POST /api/login ควรตอบ 401 เมื่อรหัสผิด', why(login));

  const noSession = await call('GET', '/api/session');
  if (noSession.status === 401) pass('GET /api/session ยังไม่ล็อกอิน → 401 (ระบบ session ทำงาน)');
  else fail('GET /api/session ยังไม่ล็อกอินควรได้ 401', `HTTP ${noSession.status} — ตรวจว่าใส่ SESSION_SECRET ใน .env และรัน npm install แล้ว`);
  const guarded = await call('POST', '/api/cases', { form: { missing_name: 'api-check' } });
  if (guarded.status === 401) pass('POST /api/cases ยังไม่ล็อกอิน → 401 (กันคนนอกบันทึกเคส)');
  else fail('POST /api/cases ยังไม่ล็อกอินควรได้ 401', why(guarded));

  const unknown = await call('GET', '/api/this-api-does-not-exist');
  if (unknown.status === 404 && unknown.data && unknown.data.success === false) pass('API ที่ไม่มีอยู่ → 404 แบบ JSON');
  else fail('API ที่ไม่มีอยู่ควรตอบ 404 แบบ JSON', `HTTP ${unknown.status}`);

  // 5) (--write) บันทึกเบาะแส → ตรวจ → ตั้งเป็นข้อมูลเท็จ
  if (WRITE && caseId) {
    const adminLogin = await call('POST', '/api/login', { json: { username: ADMIN_USER, password: ADMIN_PASS, role: 'admin' } });
    if (adminLogin.status === 200 && cookie) pass(`POST /api/login เป็น ${ADMIN_USER} → ได้ session cookie`);
    else fail(`ล็อกอินเป็น ${ADMIN_USER} ไม่สำเร็จ`, `${why(adminLogin)} (ระบุบัญชีด้วย --admin <ชื่อผู้ใช้>:<รหัสผ่าน>)`);
    const me = await call('GET', '/api/session');
    if (me.status === 200 && me.data.user && me.data.user.role === 'admin') pass(`GET /api/session → ${me.data.user.name} (admin)`);
    else fail('GET /api/session หลังล็อกอิน', why(me));

    const today = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' });
    const created = await call('POST', '/api/clues', {
      form: { case_id: caseId, clue_date: today, clue_description: '[ทดสอบระบบ api-check] ลบหรือไม่ต้องสนใจรายการนี้', clue_contact_source: 'อื่นๆ', is_anonymous: 'true' },
    });
    if (created.status === 201 && created.data.clue_id) {
      pass(`POST /api/clues → บันทึกเบาะแส #${created.data.clue_id} ในเคส ${caseId}`);
      const patched = await call('PATCH', `/api/clues/${created.data.clue_id}`, { json: { clue_status: 'ข้อมูลเท็จ' } });
      if (patched.status === 200) pass(`PATCH /api/clues/${created.data.clue_id} → ตั้งเป็น "ข้อมูลเท็จ" แล้ว`);
      else fail(`PATCH /api/clues/${created.data.clue_id}`, why(patched));
    } else {
      fail('POST /api/clues', `${why(created)} (ถ้าบอกว่าไม่มีคอลัมน์ ให้รัน node tools/db-setup.js)`);
    }
    const out = await call('POST', '/api/logout');
    const after = await call('GET', '/api/session');
    if (out.status === 200 && after.status === 401) pass('POST /api/logout → session ถูกลบแล้ว');
    else fail('POST /api/logout', why(out));
  }

  console.log(`\n${failed === 0 ? '🎉' : '⚠️ '} ผ่าน ${passed} / ${passed + failed} ข้อ${failed ? ' — ดูข้อที่มี ❌ ด้านบน' : ''}\n`);
}

main()
  .catch((err) => { fail('เกิดข้อผิดพลาดระหว่างตรวจ', err.message); })
  .finally(() => process.exit(failed ? 1 : 0));
