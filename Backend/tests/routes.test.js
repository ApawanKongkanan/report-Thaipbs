// ==========================================
// ชุดทดสอบ API แบบไม่ต้องมีฐานข้อมูลจริง   (รัน: npm test)
// - เปิดแอป Express ตัวจริง แต่แทนที่ config/db.js ด้วยฐานข้อมูลจำลอง
//   ที่จดคำสั่ง SQL และพารามิเตอร์ไว้ แล้วตอบผลตามที่แต่ละกรณีทดสอบกำหนด
// - ตรวจ: สิทธิ์การเข้าถึง, การตรวจข้อมูล, รูปแบบคำตอบ, การส่งพารามิเตอร์ SQL,
//         ลำดับสถานะ, การปิดบังข้อมูล, การบันทึก/ลบไฟล์อัปโหลด
// - ไม่ได้ตรวจว่าคำสั่ง SQL ทำงานถูกบน SQL Server จริง → ใช้ scripts/api-check.js กับเซิร์ฟเวอร์จริง
// ==========================================
const path = require('path');
const os = require('os');
const fs = require('fs');
const BACKEND = path.join(__dirname, '..');
process.env.DB_USER = 'x';
process.env.DB_PASSWORD = 'x';
process.env.JWT_SECRET = 'test-secret-'.repeat(4);
process.env.PORT = process.env.TEST_PORT || '5099';
process.env.TYPHOON_API_KEY = '';
process.env.NODE_ENV = 'test';
// ไฟล์อัปโหลดระหว่างทดสอบไปไว้ในโฟลเดอร์ชั่วคราว (ไม่แตะ Backend/uploads จริง)
process.env.UPLOAD_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'thaipbs-test-uploads-'));

const sql = require(path.join(BACKEND, 'node_modules/mssql'));
const bcrypt = require(path.join(BACKEND, 'node_modules/bcrypt'));

const log = [];
let handler = () => ({ recordset: [], recordsets: [[]], rowsAffected: [0] });

function makeRequest() {
  const params = {};
  return {
    input(name, type, value) { params[name] = value; return this; },
    async query(q) {
      log.push({ q: q.replace(/\s+/g, ' ').trim(), params: { ...params } });
      const r = handler(q, params);
      return { recordset: r.recordset || [], recordsets: r.recordsets || [r.recordset || []], rowsAffected: r.rowsAffected || [0] };
    },
  };
}
const fakePool = { request: makeRequest };
const fakeTx = { request: makeRequest };

require.cache[path.join(BACKEND, 'config/db.js')] = {
  id: 'db', filename: 'db', loaded: true,
  exports: {
    sql,
    getPool: async () => fakePool,
    closePool: async () => {},
    withTransaction: async (work) => work(fakeTx),
  },
};

const app = require(path.join(BACKEND, 'server.js'));
const { sign } = require(path.join(BACKEND, 'utils/token.js'));
const admin = sign({ sub: 7, name: 'เจ้าหน้าที่ ก', role: 'admin' });
const rel = sign({ sub: 3, name: 'ญาติ ข', role: 'relative' });
const ORIGIN = `http://localhost:${process.env.PORT}`;
const B = `${ORIGIN}/api`;

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('  ok  ', name); }
  else { fail++; console.log('  FAIL', name, extra !== undefined ? JSON.stringify(extra) : ''); }
}
async function call(method, url, { token, json, form } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  let body;
  if (json) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(json); }
  if (form) body = form;
  const res = await fetch(B + url, { method, headers, body });
  let data = null; try { data = await res.json(); } catch (_) {}
  return { status: res.status, data };
}

(async () => {
  await new Promise((r) => setTimeout(r, 300));

  console.log('auth guards');
  check('no token → 401', (await call('GET', '/cases')).status === 401);
  check('bad token → 401', (await call('GET', '/cases', { token: admin + 'x' })).status === 401);
  check('relative cannot create case → 403', (await call('POST', '/cases', { token: rel, form: new FormData() })).status === 403);
  check('relative cannot change status → 403', (await call('POST', '/cases/1/close', { token: rel, json: {} })).status === 403);
  check('relative cannot list clues → 403', (await call('GET', '/clues', { token: rel })).status === 403);
  check('unknown api → JSON 404', (await call('GET', '/nope')).status === 404);
  check('/me works', (await call('GET', '/me', { token: rel })).data.user.role === 'relative');

  console.log('login');
  const hash = await bcrypt.hash('Passw0rd!', 4);
  handler = (q, p) => (/FROM dbo.Staff/.test(q) && p.user === 'admin01' ? { recordset: [{ id: 7, name: 'A', hash }] } : { recordset: [] });
  let r = await call('POST', '/login', { json: { username: 'Admin01', password: 'Passw0rd!', role: 'admin' } });
  check('admin login ok + token', r.status === 200 && typeof r.data.token === 'string' && r.data.user.user_id === 7, r);
  r = await call('POST', '/login', { json: { username: 'admin01', password: 'wrong', role: 'admin' } });
  check('wrong password → 401', r.status === 401);
  r = await call('POST', '/login', { json: { username: 'ghost', password: 'x', role: 'relative' } });
  check('unknown user → 401', r.status === 401);
  r = await call('POST', '/login', { json: { username: 'a', password: 'x', role: 'root' } });
  check('bad role → 400', r.status === 400);
  const tokenWorks = await call('GET', '/me', { token: (await call('POST', '/login', { json: { username: 'admin01', password: 'Passw0rd!', role: 'admin' } })).data.token });
  check('issued token accepted', tokenWorks.status === 200);

  console.log('register');
  handler = (q, p) => {
    if (/LOWER\(people_account\) = @account/.test(q)) return { recordset: [] };
    if (/people_phone/.test(q)) return { recordset: [{ people_id: 9, people_identity: 'บัตรประชาชน: 1-1111-11111-11-1', people_account: null, people_password_hash: null }] };
    if (/UPDATE dbo.People/.test(q)) return { rowsAffected: [1] };
    return { recordset: [] };
  };
  r = await call('POST', '/register', { json: { phone: '081-234-5678', identity: '1111111111111', username: 'somchai', password: 'Abcdefg1' } });
  check('register ok → 201', r.status === 201, r);
  r = await call('POST', '/register', { json: { phone: '081-234-5678', identity: '2222222222222', username: 'somchai', password: 'Abcdefg1' } });
  check('register wrong id → 400', r.status === 400, r);
  r = await call('POST', '/register', { json: { phone: '081', identity: '1', username: 's', password: 'a' } });
  check('register invalid input → 400', r.status === 400);

  console.log('cases list / detail');
  log.length = 0;
  handler = () => ({ recordset: [{ case_id: 1 }] });
  r = await call('GET', '/cases', { token: rel, query: '' });
  check('list returns array', Array.isArray(r.data));
  log.length = 0;
  await call('GET', '/cases?status=active&priority=high&search=สมชาย', { token: rel });
  const q = log[0];
  check('status filter uses parameters (no Thai literals)', !/รับแจ้งเหตุ/.test(q.q) && q.params.st0 === 'รับแจ้งเหตุ', q);
  check('relative search excludes identity', !/missingperson_identity AS NVARCHAR\(255\)\) LIKE/.test(q.q));
  check('relative list scoped to own cases', /c\.people_id = @people_id/.test(q.q) && q.params.people_id === 3, q);
  log.length = 0;
  await call('GET', '/cases?search=1234', { token: admin });
  check('admin search includes identity', /missingperson_identity AS NVARCHAR\(255\)\) LIKE/.test(log[0].q));
  check('admin list not scoped', !/c\.people_id = @people_id/.test(log[0].q));

  handler = (q) => {
    if (/WHERE c.case_id = @case_id/.test(q)) return { recordset: [{ case_id: 5, people_id: 99, missingperson_identity: 'บัตรประชาชน: 1-2345-67890-12-3' }] };
    if (/FROM dbo.PoliceReport/.test(q)) return { recordset: [{ policereport_id: 1, policereport_document: 'https://x/doc.jpg' }] };
    return { recordset: [{ log_id: 1 }] };
  };
  const owner = sign({ sub: 99, name: 'x', role: 'relative' });
  r = await call('GET', '/cases/5', { token: rel });
  check('other relative cannot open case → 404', r.status === 404, r.data);
  r = await call('GET', '/cases/5', { token: owner });
  check('detail shape', r.data.success && r.data.case && Array.isArray(r.data.status_logs) && Array.isArray(r.data.police_reports), r.data);
  check('people_id not leaked', !('people_id' in r.data.case));
  check('reporter relative sees full identity', r.data.case.missingperson_identity === 'บัตรประชาชน: 1-2345-67890-12-3');
  check('reporter relative sees police doc', r.data.police_reports[0].policereport_document === 'https://x/doc.jpg');
  r = await call('GET', '/cases/5', { token: admin });
  check('admin sees full identity', r.data.case.missingperson_identity === 'บัตรประชาชน: 1-2345-67890-12-3');
  handler = () => ({ recordsets: [[{ case_latest_status: 'รับแจ้งเหตุ', people_id: 99 }], [{ log_id: 1 }]] });
  check('other relative cannot read status-logs → 404', (await call('GET', '/cases/5/status-logs', { token: rel })).status === 404);
  r = await call('GET', '/cases/5/status-logs', { token: owner });
  check('owner reads status-logs', r.status === 200 && r.data.total === 1, r.data);
  check('admin reads status-logs', (await call('GET', '/cases/5/status-logs', { token: admin })).status === 200);
  check('bad id → 400', (await call('GET', '/cases/abc', { token: admin })).status === 400);
  handler = () => ({ recordset: [] });
  check('missing case → 404', (await call('GET', '/cases/77', { token: admin })).status === 404);

  console.log('status workflow');
  let current = 'รับแจ้งเหตุ';
  handler = (q, p) => {
    if (/UPDLOCK/.test(q)) return { recordset: [{ case_latest_status: current }] };
    if (/UPDATE dbo.MissingCase/.test(q)) { current = p.new_status; return { rowsAffected: [1] }; }
    if (/INSERT INTO dbo.StatusLog/.test(q)) return { recordset: [{ log_id: 42 }] };
    return { recordset: [] };
  };
  log.length = 0;
  r = await call('POST', '/cases/1/start-review', { token: admin, json: { logged_by: 'ปลอม' } });
  check('start-review ok', r.status === 200 && r.data.current_status === 'กำลังตรวจสอบข้อมูล', r.data);
  const logIns = log.find((x) => /INSERT INTO dbo.StatusLog/.test(x.q));
  check('logged_by from token not body', logIns.params.logged_by === 'เจ้าหน้าที่ ก');
  r = await call('POST', '/cases/1/close', { token: admin, json: {} });
  check('invalid transition → 409 with allowed list', r.status === 409 && Array.isArray(r.data.allowed_next_statuses), r.data);
  check('unknown action → 404', (await call('POST', '/cases/1/explode', { token: admin, json: {} })).status === 404);

  console.log('found outcome (Found_Log)');
  const foundLog = require(path.join(BACKEND, 'services/foundLog.js'));
  let hasTable = false;
  current = 'กำลังตรวจสอบข้อมูล';
  handler = (q, p) => {
    if (/OBJECT_ID\('dbo.Found_Log'/.test(q)) return { recordset: [{ id: hasTable ? 99 : null }] };
    if (/last_seen_date/.test(q)) return { recordset: [{ last_seen_date: '2026-11-01' }] };
    if (/UPDLOCK/.test(q)) return { recordset: [{ case_latest_status: current }] };
    if (/UPDATE dbo.MissingCase/.test(q)) { current = p.new_status; return { rowsAffected: [1] }; }
    if (/INSERT INTO dbo.StatusLog/.test(q)) return { recordset: [{ log_id: 51 }] };
    return { recordset: [] };
  };
  const foundBody = { found_date: '2026-11-20', found_time: '14:30', found_place: 'ตลาดนัด', found_district: 'เมืองเชียงใหม่', found_province: 'เชียงใหม่', found_condition: 'บาดเจ็บเล็กน้อย', found_by: 'เจ้าหน้าที่ตำรวจ' };
  foundLog.resetFoundLogTableCache();
  r = await call('POST', '/cases/1/found-safe', { token: admin, json: foundBody });
  check('found without Found_Log table → 503 with migration hint', r.status === 503 && /migrate-found-log/.test(r.data.message), r.data);
  hasTable = true; foundLog.resetFoundLogTableCache();
  r = await call('POST', '/cases/1/found-safe', { token: admin, json: { ...foundBody, found_province: '' } });
  check('found without province → 400', r.status === 400 && /จังหวัด/.test(r.data.message), r.data);
  r = await call('POST', '/cases/1/found-safe', { token: admin, json: { ...foundBody, found_date: '2026-10-01' } });
  check('found before last-seen date → 400', r.status === 400 && /ก่อนวันที่หาย/.test(r.data.message), r.data);
  r = await call('POST', '/cases/1/found-safe', { token: admin, json: { ...foundBody, found_date: '2999-01-01' } });
  check('found in the future → 400', r.status === 400, r.data);
  r = await call('POST', '/cases/1/found-safe', { token: admin, json: { ...foundBody, found_condition: 'เสียชีวิต' } });
  check('found-safe with dead condition → 400', r.status === 400, r.data);
  check('rejected found leaves status unchanged', current === 'กำลังตรวจสอบข้อมูล', current);
  log.length = 0;
  r = await call('POST', '/cases/1/found-safe', { token: admin, json: { ...foundBody, description: 'ส่งตัวให้ครอบครัวแล้ว' } });
  check('found-safe from reviewing → 200', r.status === 200 && r.data.current_status === 'พบเจอ - ปลอดภัย', r.data);
  const fIns = log.find((x) => /INSERT INTO dbo.Found_Log/.test(x.q));
  check('Found_Log row uses the new StatusLog id', fIns && fIns.params.log_id === 51 && fIns.params.found_province === 'เชียงใหม่' && fIns.params.found_time === '14:30:00', fIns && fIns.params);
  const sIns = log.find((x) => /INSERT INTO dbo.StatusLog/.test(x.q));
  check('timeline text has BE date, place and note', /20 พ.ย. 2569/.test(sIns.params.description) && /จ.เชียงใหม่/.test(sIns.params.description) && /ส่งตัวให้ครอบครัว/.test(sIns.params.description), sIns.params.description);
  current = 'รับแจ้งเหตุ'; log.length = 0;
  r = await call('POST', '/cases/1/found-dead', { token: admin, json: { ...foundBody, found_condition: 'ปลอดภัย ไม่บาดเจ็บ' } });
  const dIns = log.find((x) => /INSERT INTO dbo.Found_Log/.test(x.q));
  check('found-dead from received → 200, condition forced to เสียชีวิต', r.status === 200 && dIns && dIns.params.found_condition === 'เสียชีวิต', dIns && dIns.params);
  log.length = 0;
  handler = (q) => /OBJECT_ID/.test(q) ? { recordset: [{ id: 99 }] } : { recordset: [] };
  await call('GET', '/cases', { token: admin });
  const listQ = log.find((x) => /FROM dbo.MissingCase c/.test(x.q));
  check('case list joins latest Found_Log only for closed statuses', /Found_Log/.test(listQ.q) && /fd.found_province/.test(listQ.q) && listQ.params.fc0 === 'พบเจอ - ปลอดภัย', listQ.q.slice(0, 80));
  check('case list never selects reporter personal data', !/people_phone|people_identity|people_account/.test(listQ.q));
  handler = (q) => {
    if (/OBJECT_ID/.test(q)) return { recordset: [{ id: 99 }] };
    if (/WHERE c.case_id = @case_id/.test(q)) return { recordset: [{ case_id: 5, people_id: 3, reporter_name: 'สมหญิง', reporter_phone: '0812345678', reporter_registered: true }] };
    return { recordset: [] };
  };
  log.length = 0;
  r = await call('GET', '/cases/5', { token: admin });
  const detQ = log.find((x) => /WHERE c.case_id = @case_id/.test(x.q));
  check('detail returns reporter fields', r.status === 200 && r.data.case.reporter_name === 'สมหญิง' && r.data.case.reporter_registered === true, r.data);
  check('detail never selects account name or password hash', !/people_account AS|people_password_hash/.test(detQ.q) && !('people_id' in r.data.case));

  console.log('create case');
  const fd = () => {
    const f = new FormData();
    f.set('reporter_name', 'สมหญิง'); f.set('reporter_phone', '081-234-5678');
    f.set('reporter_id_type', 'บัตรประชาชน'); f.set('reporter_id_number', '1-1111-11111-11-1');
    f.set('missing_name', 'สมชาย ใจดี'); f.set('urgency_level', 'เร่งด่วน');
    f.set('causes', JSON.stringify([{ rank: 1, name: 'หลงทาง' }]));
    f.set('time_start', '14:30'); f.set('last_seen_date', '2026-10-01'); f.set('policereport_date', '2026-10-02');
    return f;
  };
  handler = (q) => (/SELECT TOP \(1\) c.case_id/.test(q) ? { recordset: [{ case_id: 12 }] } : { recordset: [] });
  r = await call('POST', '/cases', { token: admin, form: fd() });
  check('duplicate → 409 with existing_case_id', r.status === 409 && r.data.existing_case_id === 12 && r.data.warning === 'duplicate_open_case', r.data);

  log.length = 0;
  let ids = 100;
  handler = (q) => {
    if (/SELECT TOP \(1\) c.case_id/.test(q)) return { recordset: [] };
    if (/FROM dbo.People WITH/.test(q)) return { recordset: [] };
    if (/OUTPUT INSERTED\.(\w+)/.test(q)) { const col = q.match(/OUTPUT INSERTED\.(\w+)/)[1]; return { recordset: [{ [col]: ++ids }] }; }
    if (/policestation_id;/.test(q)) return { recordset: [{ policestation_id: 4 }] };
    return { rowsAffected: [1] };
  };
  r = await call('POST', '/cases', { token: admin, form: fd() });
  check('create → 201 with case_id', r.status === 201 && Number.isInteger(r.data.case_id), r.data);
  log.length = 0;
  const fdNum = fd(); fdNum.set('policereport_number', 'ปจว.ข้อ ๑๒');
  r = await call('POST', '/cases', { token: admin, form: fdNum });
  const prIns = log.find((x) => /INSERT INTO dbo.PoliceReport/.test(x.q));
  check('report number normalized to "ปจว. ข้อ 12"', r.status === 201 && prIns && Object.values(prIns.params).includes('ปจว. ข้อ 12'), prIns && prIns.params);
  const fdBad = fd(); fdBad.set('policereport_number', 'abc-xyz');
  r = await call('POST', '/cases', { token: admin, form: fdBad });
  check('invalid report number → 400', r.status === 400 && /เลขที่ใบแจ้งความ/.test(r.data.message), r.data);
  log.length = 0;
  r = await call('POST', '/cases', { token: admin, form: fd() });
  const pIns = log.find((x) => /INSERT INTO dbo.People/.test(x.q));
  check('new reporter has no account/password', pIns && !/people_account|people_password_hash/.test(pIns.q));
  check('phone stored as digits', pIns.params.phone === '0812345678');
  const cIns = log.find((x) => /INSERT INTO dbo.MissingCase/.test(x.q));
  check('staff_id from token', cIns.params.staff_id === 7);
  check('reason text from causes', cIns.params.reason === '1. หลงทาง', cIns.params);
  const lsIns = log.find((x) => /Last_Seen_Log/.test(x.q));
  check('time normalized', lsIns.params.time === '14:30:00');

  const bad = fd(); bad.set('reporter_phone', '12345');
  check('bad phone → 400', (await call('POST', '/cases', { token: admin, form: bad })).status === 400);
  const bad2 = fd(); bad2.set('urgency_level', 'ด่วนสุดๆ');
  check('bad urgency → 400', (await call('POST', '/cases', { token: admin, form: bad2 })).status === 400);
  const bad3 = fd(); bad3.set('missing_age', '-3');
  check('bad age → 400', (await call('POST', '/cases', { token: admin, form: bad3 })).status === 400);
  const withImg = fd(); withImg.set('missing_image', new Blob(['x'], { type: 'image/png' }), 'a.png');
  log.length = 0;
  r = await call('POST', '/cases', { token: admin, form: withImg });
  check('case with image → 201', r.status === 201, r.data);
  const chIns = log.find((x) => /Missingperson_Character_Log/.test(x.q));
  check('image stored as /uploads/missing-person/<uuid>.png', /^\/uploads\/missing-person\/[0-9a-f-]{36}\.png$/.test(chIns.params.image), chIns.params.image);
  const served = await fetch(ORIGIN + chIns.params.image);
  check('uploaded image is served', served.status === 200 && (await served.text()) === 'x');
  check('missing upload → 404', (await fetch(`${ORIGIN}/uploads/nope.png`)).status === 404);
  check('path traversal blocked', (await fetch(`${ORIGIN}/uploads/..%2Fserver.js`)).status !== 200);
  const exe = fd(); exe.set('missing_image', new Blob(['x'], { type: 'application/x-msdownload' }), 'a.exe');
  check('non-image upload → 400', (await call('POST', '/cases', { token: admin, form: exe })).status === 400);

  console.log('clues');
  const clueForm = (extra = {}) => {
    const f = new FormData();
    const base = { case_id: '5', people_id: '999', clue_description: 'เห็นที่ตลาด ใส่เสื้อสีแดง', clue_date: '2026-01-02',
      clue_time: '9:30', is_anonymous: 'false', informant_name: 'สมศรี', informant_phone: '081-111-2222',
      clue_contact_source: 'LINE', clue_contact_detail: '@somsri', province: 'ชลบุรี', zipcode: '20000' };
    Object.entries({ ...base, ...extra }).forEach(([k, val]) => { if (val !== undefined) f.set(k, val); });
    return f;
  };
  const clueHandler = (q) => {
    if (/SELECT 1 AS ok/.test(q)) return { recordset: [{ ok: 1, people_id: 3 }] };
    if (/INSERT INTO dbo.Clue/.test(q)) return { recordset: [{ clue_id: 1, case_id: 5, clue_status: 'รอตรวจสอบ' }] };
    return { recordset: [] };
  };
  handler = clueHandler;
  log.length = 0;
  r = await call('POST', '/clues', { token: rel, form: clueForm() });
  let clIns = log.find((x) => /INSERT INTO dbo.Clue/.test(x.q));
  check('clue 201 with clue_id/case_id/status', r.status === 201 && r.data.clue_id === 1 && r.data.case_id === 5 && r.data.clue_status === 'รอตรวจสอบ', r.data);
  check('clue people_id from token (not body)', clIns.params.people_id === 3 && clIns.params.staff_id === null);
  check('clue saved in separate columns', clIns.params.province === 'ชลบุรี' && clIns.params.clue_date === '2026-01-02' && clIns.params.clue_time === '09:30:00');
  check('informant phone normalized', clIns.params.informant_phone === '0811112222');
  check('new clue status = รอตรวจสอบ', clIns.params.status === 'รอตรวจสอบ');
  let tl = log.find((x) => /INSERT INTO dbo.StatusLog/.test(x.q) && /FROM dbo.MissingCase/.test(x.q));
  check('clue adds timeline entry', tl && /ได้รับเบาะแสใหม่ \(รหัสเบาะแส 1\)/.test(tl.params.description), tl);
  check('timeline has no clue details', !/ตลาด/.test(tl.params.description));
  log.length = 0;
  r = await call('POST', '/clues', { token: rel, form: clueForm({ is_anonymous: 'true' }) });
  clIns = log.find((x) => /INSERT INTO dbo.Clue/.test(x.q));
  tl = log.find((x) => /INSERT INTO dbo.StatusLog/.test(x.q));
  check('anonymous → no name/phone saved', clIns.params.informant_name === null && clIns.params.informant_phone === null && clIns.params.is_anonymous === true);
  check('anonymous timeline hides name', tl.params.logged_by === 'ผู้แจ้งไม่ประสงค์ออกนาม');
  log.length = 0;
  r = await call('POST', '/clues', { token: admin, form: clueForm() });
  clIns = log.find((x) => /INSERT INTO dbo.Clue/.test(x.q));
  check('admin clue → staff_id from token, people_id NULL', clIns.params.people_id === null && clIns.params.staff_id === 7);
  check('clue without description → 400', (await call('POST', '/clues', { token: rel, form: clueForm({ clue_description: '' }) })).status === 400);
  check('clue without date → 400', (await call('POST', '/clues', { token: rel, form: clueForm({ clue_date: '' }) })).status === 400);
  check('clue future date → 400', (await call('POST', '/clues', { token: rel, form: clueForm({ clue_date: '2999-01-01' }) })).status === 400);
  check('clue bad phone → 400', (await call('POST', '/clues', { token: rel, form: clueForm({ informant_phone: '12' }) })).status === 400);
  check('clue without login → 401', (await call('POST', '/clues', { form: clueForm() })).status === 401);
  handler = () => ({ recordset: [] });
  check('clue for missing case → 404', (await call('POST', '/clues', { token: rel, form: clueForm() })).status === 404);
  log.length = 0;
  handler = (q) => (/SELECT 1 AS ok/.test(q) ? { recordset: [{ ok: 1, people_id: 99 }] } : { recordset: [] });
  r = await call('POST', '/clues', { token: rel, form: clueForm() });
  check('relative cannot add clue to another case → 404, nothing inserted', r.status === 404 && !log.some((x) => /INSERT INTO dbo.Clue/.test(x.q)), r.status);
  handler = (q) => (/SELECT 1 AS ok/.test(q) ? { recordset: [{ ok: 1, people_id: 99 }] }
    : /INSERT INTO dbo.Clue/.test(q) ? { recordset: [{ clue_id: 2, case_id: 5, clue_status: 'รอตรวจสอบ' }] } : { recordset: [] });
  check('admin can add clue to any case', (await call('POST', '/clues', { token: admin, form: clueForm() })).status === 201);

  handler = clueHandler;
  log.length = 0;
  const clueWithImg = clueForm(); clueWithImg.set('clue_image', new Blob(['img'], { type: 'image/jpeg' }), 'c.jpg');
  r = await call('POST', '/clues', { token: rel, form: clueWithImg });
  const url3 = log.find((x) => /INSERT INTO dbo.Clue/.test(x.q)).params.image_url;
  check('clue image saved as /uploads/clue/<uuid>.jpg', r.status === 201 && /^\/uploads\/clue\/[0-9a-f-]{36}\.jpg$/.test(url3), url3);
  const UP = require(path.join(BACKEND, 'services/fileStorage.js')).UPLOAD_ROOT;
  check('clue file exists on disk', fs.existsSync(path.join(UP, 'clue', path.basename(url3))));
  handler = (q) => { if (/SELECT 1 AS ok/.test(q)) return { recordset: [{ ok: 1, people_id: 3 }] }; if (/INSERT INTO dbo.Clue/.test(q)) throw new Error('db down'); return { recordset: [] }; };
  const before = fs.readdirSync(path.join(UP, 'clue')).length;
  r = await call('POST', '/clues', { token: rel, form: clueWithImg });
  check('db failure → 500 and file cleaned up', r.status === 500 && fs.readdirSync(path.join(UP, 'clue')).length === before, r.status);

  console.log('clue list / review');
  const sampleClue = { clue_id: 1, case_id: 5, people_id: 3, staff_id: null, informant_name: 'สมศรี', informant_phone: '0811112222',
    clue_contact_source: 'LINE', clue_contact_detail: '@somsri', clue_reviewed_by: 'เจ้าหน้าที่ ก', clue_description: 'เห็นที่ตลาด', clue_status: 'รอตรวจสอบ' };
  handler = (q) => (/SELECT 1 AS ok, people_id FROM dbo.MissingCase/.test(q) ? { recordsets: [[{ ok: 1, people_id: 3 }], [sampleClue]] } : { recordset: [] });
  r = await call('GET', '/cases/5/clues', { token: admin });
  check('admin sees clue list with informant', r.status === 200 && r.data.clues.length === 1 && r.data.clues[0].informant_phone === '0811112222', r.data);
  r = await call('GET', '/cases/5/clues', { token: rel });
  const rc = r.data.clues[0];
  check('relative sees clues without informant/contact', r.status === 200 && !('informant_name' in rc) && !('informant_phone' in rc) && !('clue_contact_detail' in rc) && rc.clue_description === 'เห็นที่ตลาด', rc);
  check('other relative cannot read clues → 404', (await call('GET', '/cases/5/clues', { token: sign({ sub: 4, name: 'y', role: 'relative' }) })).status === 404);
  check('clue list without login → 401', (await call('GET', '/cases/5/clues')).status === 401);
  handler = () => ({ recordsets: [[], []] });
  check('clue list of missing case → 404', (await call('GET', '/cases/77/clues', { token: admin })).status === 404);

  log.length = 0;
  handler = (q) => (/UPDATE dbo.Clue/.test(q) ? { recordset: [{ clue_id: 1, case_id: 5, clue_status: 'เป็นประโยชน์', clue_reviewed_by: 'เจ้าหน้าที่ ก' }] } : { recordset: [] });
  r = await call('PATCH', '/clues/1', { token: admin, json: { clue_status: 'เป็นประโยชน์' } });
  const up = log.find((x) => /UPDATE dbo.Clue/.test(x.q));
  check('PATCH clue → 200 with clue_status', r.status === 200 && r.data.clue_status === 'เป็นประโยชน์' && r.data.clue_id === 1, r.data);
  check('reviewer taken from token', up.params.reviewed_by === 'เจ้าหน้าที่ ก');
  log.length = 0;
  await call('PATCH', '/clues/1', { token: admin, json: { clue_status: 'รอตรวจสอบ' } });
  check('back to รอตรวจสอบ clears reviewer', log.find((x) => /UPDATE dbo.Clue/.test(x.q)).params.reviewed_by === null);
  check('PATCH bad status → 400', (await call('PATCH', '/clues/1', { token: admin, json: { clue_status: 'ไม่รู้' } })).status === 400);
  check('PATCH by relative → 403', (await call('PATCH', '/clues/1', { token: rel, json: { clue_status: 'ข้อมูลเท็จ' } })).status === 403);
  handler = () => ({ recordset: [] });
  check('PATCH missing clue → 404', (await call('PATCH', '/clues/99', { token: admin, json: { clue_status: 'ข้อมูลเท็จ' } })).status === 404);

  console.log('session / logout');
  r = await call('GET', '/session', { token: rel });
  check('GET /session with token → authenticated', r.status === 200 && r.data.authenticated === true && r.data.user.role === 'relative');
  check('GET /session without token → 401', (await call('GET', '/session')).status === 401);
  check('POST /logout → 200', (await call('POST', '/logout')).status === 200);

  console.log('stats / ocr');
  log.length = 0;
  handler = () => ({ recordset: [{ total: 3, active: 2, resolved: 1, pending_clues: 4, active_pending_clues: 3, active_cases_with_pending_clues: 2 }] });
  r = await call('GET', '/stats', { token: rel });
  check('stats shape', r.data.total === 3 && r.data.pending_clues === 4 && r.data.active_pending_clues === 3 && r.data.active_cases_with_pending_clues === 2, r.data);
  check('pending_clues counts clue_status = รอตรวจสอบ', log[0].params.pending_clue === 'รอตรวจสอบ');
  check('relative stats scoped to own cases', /mc\.people_id = @people_id/.test(log[0].q) && log[0].params.people_id === 3, log[0]);
  check('active pending clues joined to active statuses', /AS active_pending_clues/.test(log[0].q));
  log.length = 0;
  await call('GET', '/stats', { token: admin });
  check('admin stats not scoped', !/@people_id/.test(log[0].q));
  const of = new FormData(); of.set('police_doc_ocr', new Blob(['x'], { type: 'image/jpeg' }), 'a.jpg');
  r = await call('POST', '/ocr', { token: admin, form: of });
  check('ocr without key → 503', r.status === 503, r.data);

  console.log('frontend static');
  const home = await fetch(`${ORIGIN}/`);
  check('login page served', home.status === 200 && /<html/i.test(await home.text()));

  fs.rmSync(process.env.UPLOAD_DIR, { recursive: true, force: true });
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
