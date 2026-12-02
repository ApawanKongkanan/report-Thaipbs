// ==========================================
// ตรวจ API กับเซิร์ฟเวอร์ที่กำลังรันอยู่จริง (ต่อฐานข้อมูลจริง)
//
// วิธีใช้ (เปิด npm run dev ไว้อีกหน้าต่างก่อน):
//   npm run api-check                                   ตรวจแบบไม่ต้อง login (7 รายการ)
//   npm run api-check -- --user admin01 --password xxx  + ตรวจด้วยบัญชีเจ้าหน้าที่ (อ่านอย่างเดียว)
//   npm run api-check -- --user admin01 --password xxx --write
//                                                       + สร้างเบาะแสทดสอบ 1 รายการ แล้วตั้งเป็น "ข้อมูลเท็จ"
//   เพิ่ม --relative-user somying01 --relative-password yyy  เพื่อตรวจสิทธิ์ของญาติด้วย
//   เพิ่ม --base http://localhost:5050  ถ้าเซิร์ฟเวอร์ไม่ได้อยู่ที่พอร์ตใน .env
//
// ใส่รหัสผ่านผ่านตัวแปรแวดล้อมแทนได้: API_CHECK_PASSWORD, API_CHECK_RELATIVE_PASSWORD
// ผลลัพธ์: ตารางผ่าน/ไม่ผ่าน  และ exit code 1 ถ้ามีรายการไม่ผ่าน
// ==========================================
const path = require('path');

require('dotenv').config({ path: path.join(__dirname, '..', '.env'), quiet: true });

// ---------- อ่าน argument ----------
function arg(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : undefined;
}
const BASE = (arg('base') || `http://localhost:${process.env.PORT || 5000}`).replace(/\/+$/, '');
const API = `${BASE}/api`;
const ADMIN_USER = arg('user') || process.env.API_CHECK_USER;
const ADMIN_PASSWORD = arg('password') || process.env.API_CHECK_PASSWORD;
const REL_USER = arg('relative-user') || process.env.API_CHECK_RELATIVE_USER;
const REL_PASSWORD = arg('relative-password') || process.env.API_CHECK_RELATIVE_PASSWORD;
const WRITE = process.argv.includes('--write');

// ---------- ตัวช่วย ----------
const results = [];

async function call(method, url, { token, json } = {}) {
  const headers = { Accept: 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(json);
  }
  const res = await fetch(url.startsWith('http') ? url : API + url, { method, headers, body });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch (_) { data = text; }
  return { status: res.status, data, contentType: res.headers.get('content-type') || '' };
}

async function check(name, expected, fn) {
  try {
    const { ok, got } = await fn();
    results.push({ name, expected, ok: Boolean(ok), got: got || '' });
  } catch (err) {
    results.push({ name, expected, ok: false, got: `error: ${err.message}` });
  }
}

function skip(name, reason) {
  results.push({ name, expected: '-', ok: null, got: `ข้าม (${reason})` });
}

async function login(username, password, role) {
  const r = await call('POST', '/login', { json: { username, password, role } });
  return r.status === 200 && r.data.token ? r.data.token : null;
}

// ---------- ชุดตรวจ ----------
async function main() {
  console.log(`ตรวจ API ที่ ${BASE}${WRITE ? '  (โหมด --write)' : ''}\n`);

  // ===== ส่วนที่ 1: ไม่ต้อง login =====
  await check('GET / เปิดหน้าเว็บ', '200 + HTML', async () => {
    const r = await call('GET', `${BASE}/`);
    return { ok: r.status === 200 && r.contentType.includes('html'), got: `${r.status} ${r.contentType}` };
  });
  await check('GET /api/health', '200 database ok', async () => {
    const r = await call('GET', '/health');
    return { ok: r.status === 200 && r.data.database === 'ok', got: `${r.status} ${JSON.stringify(r.data)}` };
  });
  await check('GET /api/stats ไม่มี token', '401', async () => {
    const r = await call('GET', '/stats');
    return { ok: r.status === 401, got: r.status };
  });
  await check('POST /api/cases ไม่มี token', '401', async () => {
    const r = await call('POST', '/cases', { json: {} });
    return { ok: r.status === 401, got: r.status };
  });
  await check('GET /api/session ไม่มี token', '401', async () => {
    const r = await call('GET', '/session');
    return { ok: r.status === 401, got: r.status };
  });
  await check('POST /api/login รหัสผ่านผิด', '401 (หรือ 429)', async () => {
    const r = await call('POST', '/login', { json: { username: 'no_such_user_x', password: 'Wrong1234', role: 'admin' } });
    return { ok: r.status === 401 || r.status === 429, got: r.status };
  });
  await check('API ที่ไม่มีอยู่', '404 JSON', async () => {
    const r = await call('GET', '/this-route-does-not-exist');
    return { ok: r.status === 404 && r.data && r.data.success === false, got: r.status };
  });

  // ===== ส่วนที่ 2: บัญชีเจ้าหน้าที่ =====
  if (!ADMIN_USER || !ADMIN_PASSWORD) {
    skip('ส่วนเจ้าหน้าที่', 'ไม่ได้ใส่ --user / --password');
    return;
  }

  let adminToken = null;
  await check('POST /api/login เจ้าหน้าที่', '200 + token', async () => {
    adminToken = await login(ADMIN_USER, ADMIN_PASSWORD, 'admin');
    return { ok: Boolean(adminToken), got: adminToken ? 'ได้ token' : 'ไม่ได้ token' };
  });
  if (!adminToken) return;

  await check('GET /api/session หลัง login', '200 role=admin', async () => {
    const r = await call('GET', '/session', { token: adminToken });
    return { ok: r.status === 200 && r.data.user && r.data.user.role === 'admin', got: r.status };
  });

  let stats = null;
  await check('GET /api/stats', '200 ตัวเลขครบ 4 ค่า', async () => {
    const r = await call('GET', '/stats', { token: adminToken });
    stats = r.data;
    const ok = r.status === 200 && ['total', 'active', 'resolved', 'pending_clues'].every((k) => Number.isInteger(r.data[k]));
    return { ok, got: JSON.stringify(r.data) };
  });

  let cases = [];
  await check('GET /api/cases', '200 + array', async () => {
    const r = await call('GET', '/cases', { token: adminToken });
    cases = Array.isArray(r.data) ? r.data : [];
    return { ok: r.status === 200 && Array.isArray(r.data), got: `${r.status} (${cases.length} เคส)` };
  });

  await check('?status=active + ?status=closed', 'รวมกัน = เคสทั้งหมด', async () => {
    const [a, c] = await Promise.all([
      call('GET', '/cases?status=active', { token: adminToken }),
      call('GET', '/cases?status=closed', { token: adminToken }),
    ]);
    const sum = a.data.length + c.data.length;
    return { ok: sum === cases.length && (!stats || sum === stats.total), got: `${a.data.length} + ${c.data.length} = ${sum}` };
  });

  const first = cases[0];
  if (!first) {
    skip('ตรวจรายละเอียดเคส', 'ยังไม่มีเคสในฐานข้อมูล');
  } else {
    await check('ค้นหาด้วยชื่อ (?search=)', 'พบเคสที่ค้นหา', async () => {
      const r = await call('GET', `/cases?search=${encodeURIComponent(first.missingperson_name)}`, { token: adminToken });
      return { ok: r.status === 200 && r.data.some((x) => x.case_id === first.case_id), got: `${r.data.length} รายการ` };
    });
    await check(`GET /api/cases/${first.case_id}`, 'case + status_logs + police_reports', async () => {
      const r = await call('GET', `/cases/${first.case_id}`, { token: adminToken });
      const ok = r.status === 200 && r.data.case && Array.isArray(r.data.status_logs) && Array.isArray(r.data.police_reports);
      return { ok, got: r.status };
    });
    await check(`GET /api/cases/${first.case_id}/status-logs`, '200 + status_logs', async () => {
      const r = await call('GET', `/cases/${first.case_id}/status-logs`, { token: adminToken });
      return { ok: r.status === 200 && Array.isArray(r.data.status_logs), got: `${r.status} (${r.data.total} รายการ)` };
    });
    await check(`GET /api/cases/${first.case_id}/clues`, '200 + clues', async () => {
      const r = await call('GET', `/cases/${first.case_id}/clues`, { token: adminToken });
      return { ok: r.status === 200 && Array.isArray(r.data.clues), got: `${r.status} (${r.data.total} รายการ)` };
    });
    await check('คำสั่งเปลี่ยนสถานะที่ไม่มีอยู่', '404', async () => {
      const r = await call('POST', `/cases/${first.case_id}/not-an-action`, { token: adminToken, json: {} });
      return { ok: r.status === 404, got: r.status };
    });
  }

  await check('GET /api/cases/999999999', '404', async () => {
    const r = await call('GET', '/cases/999999999', { token: adminToken });
    return { ok: r.status === 404, got: r.status };
  });
  await check('PATCH /api/clues/1 สถานะผิด', '400', async () => {
    const r = await call('PATCH', '/clues/1', { token: adminToken, json: { clue_status: 'ไม่มีสถานะนี้' } });
    return { ok: r.status === 400, got: r.status };
  });

  // ===== ส่วนที่ 3: บัญชีญาติ (ถ้าใส่มา) =====
  if (REL_USER && REL_PASSWORD) {
    let relToken = null;
    await check('POST /api/login ญาติ', '200 + token', async () => {
      relToken = await login(REL_USER, REL_PASSWORD, 'relative');
      return { ok: Boolean(relToken), got: relToken ? 'ได้ token' : 'ไม่ได้ token' };
    });
    if (relToken) {
      await check('ญาติเรียก POST /api/cases', '403', async () => {
        const r = await call('POST', '/cases', { token: relToken, json: {} });
        return { ok: r.status === 403, got: r.status };
      });
      await check('ญาติเรียก GET /api/clues', '403', async () => {
        const r = await call('GET', '/clues', { token: relToken });
        return { ok: r.status === 403, got: r.status };
      });
      // ญาติเห็นเฉพาะเคสที่ตัวเองแจ้ง
      let ownCases = [];
      await check('ญาติเรียก GET /api/cases', 'เฉพาะเคสของตัวเอง', async () => {
        const r = await call('GET', '/cases', { token: relToken });
        ownCases = Array.isArray(r.data) ? r.data : [];
        return { ok: r.status === 200, got: `${ownCases.length} เคส` };
      });
      const ownIds = new Set(ownCases.map((c) => c.case_id));
      const own = ownCases[0];
      if (own) {
        await check('ญาติดูเบาะแสของเคสตัวเอง', 'ไม่มีชื่อ/เบอร์ผู้แจ้ง', async () => {
          const r = await call('GET', `/cases/${own.case_id}/clues`, { token: relToken });
          const leaked = r.status === 200 && r.data.clues.some((c) => 'informant_name' in c || 'informant_phone' in c);
          return { ok: r.status === 200 && !leaked, got: leaked ? 'เห็นข้อมูลผู้แจ้ง' : r.status };
        });
      }
      const other = Array.isArray(cases) ? cases.find((c) => !ownIds.has(c.case_id)) : null;
      if (other) {
        for (const path of [`/cases/${other.case_id}`, `/cases/${other.case_id}/status-logs`, `/cases/${other.case_id}/clues`]) {
          await check(`ญาติเปิด ${path} ของคนอื่น`, '404', async () => {
            const r = await call('GET', path, { token: relToken });
            return { ok: r.status === 404, got: r.status };
          });
        }
      }
    }
  } else {
    skip('ส่วนญาติ', 'ไม่ได้ใส่ --relative-user / --relative-password');
  }

  // ===== ส่วนที่ 4: เขียนข้อมูลจริง (--write) =====
  if (!WRITE) {
    skip('ส่วนบันทึกข้อมูล', 'ไม่ได้ใส่ --write');
    return;
  }
  if (!first) {
    skip('ส่วนบันทึกข้อมูล', 'ยังไม่มีเคสในฐานข้อมูล');
    return;
  }

  const pendingBefore = stats ? stats.pending_clues : null;
  let clueId = null;
  await check('POST /api/clues (เบาะแสทดสอบ)', '201 + clue_id', async () => {
    const form = new FormData();
    form.set('case_id', String(first.case_id));
    form.set('clue_description', '[api-check] เบาะแสทดสอบอัตโนมัติ');
    form.set('clue_date', new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Bangkok' }));
    form.set('is_anonymous', 'true');
    const res = await fetch(`${API}/clues`, { method: 'POST', headers: { Authorization: `Bearer ${adminToken}` }, body: form });
    const data = await res.json();
    clueId = data.clue_id;
    return { ok: res.status === 201 && Number.isInteger(clueId), got: `${res.status} clue_id=${clueId}` };
  });
  if (!clueId) return;

  await check('เบาะแสใหม่มีสถานะรอตรวจสอบ', 'clue_status = รอตรวจสอบ', async () => {
    const r = await call('GET', `/clues/${clueId}`, { token: adminToken });
    return { ok: r.status === 200 && r.data.data.clue_status === 'รอตรวจสอบ', got: r.data.data && r.data.data.clue_status };
  });
  await check('ไทม์ไลน์มีรายการ "ได้รับเบาะแสใหม่"', 'มีใน status_logs', async () => {
    const r = await call('GET', `/cases/${first.case_id}/status-logs`, { token: adminToken });
    const found = r.data.status_logs.some((l) => (l.log_description || '').includes(`รหัสเบาะแส ${clueId}`));
    return { ok: found, got: found ? 'พบ' : 'ไม่พบ' };
  });
  await check(`PATCH /api/clues/${clueId} → ข้อมูลเท็จ`, '200', async () => {
    const r = await call('PATCH', `/clues/${clueId}`, { token: adminToken, json: { clue_status: 'ข้อมูลเท็จ' } });
    return { ok: r.status === 200 && r.data.clue_status === 'ข้อมูลเท็จ', got: r.status };
  });
  await check('จำนวนเบาะแสรอตรวจสอบกลับเท่าเดิม', `pending_clues = ${pendingBefore}`, async () => {
    const r = await call('GET', '/stats', { token: adminToken });
    return { ok: r.data.pending_clues === pendingBefore, got: r.data.pending_clues };
  });
}

main()
  .catch((err) => {
    results.push({ name: 'เชื่อมต่อเซิร์ฟเวอร์', expected: '-', ok: false, got: err.message });
  })
  .finally(() => {
    let pass = 0;
    let fail = 0;
    results.forEach((r, i) => {
      const mark = r.ok === null ? 'SKIP' : r.ok ? 'ผ่าน' : 'ไม่ผ่าน';
      if (r.ok === true) pass += 1;
      if (r.ok === false) fail += 1;
      console.log(`${String(i + 1).padStart(2)}. [${mark}] ${r.name}  (คาดหวัง: ${r.expected})  ได้: ${r.got}`);
    });
    console.log(`\nผ่าน ${pass}  ไม่ผ่าน ${fail}`);
    process.exitCode = fail > 0 ? 1 : 0;
  });
