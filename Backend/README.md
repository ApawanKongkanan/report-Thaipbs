# Backend — ระบบติดตามคนหาย (Phase 2)

Node.js + Express 5 + SQL Server (mssql)

## เริ่มใช้งาน

1. สร้างฐานข้อมูลด้วย `database/create_database.sql` (รันใน SSMS)
2. คัดลอก `.env.example` เป็น `.env` แล้วกรอกค่า (อย่างน้อย `DB_USER`, `DB_PASSWORD`, `JWT_SECRET`)
3. ติดตั้งและสร้างบัญชีเจ้าหน้าที่คนแรก
   ```bash
   npm install
   npm run create-admin -- admin01 "ชื่อ-นามสกุล" "ตำแหน่ง"   # ตำแหน่งไม่ใส่ก็ได้ / รันซ้ำกับ username เดิม = เปลี่ยนรหัสผ่าน
   ```
4. เปิดเซิร์ฟเวอร์ `npm run dev` (หรือ `npm start`) แล้วเข้า http://localhost:5000

ฐานข้อมูลเดิมที่ไม่อยากล้าง: รัน `database/migrate_clue_review.sql` เพื่อเพิ่มคอลัมน์ของตาราง Clue
และ `node scripts/migrate-found-log.js` เพื่อเพิ่มตาราง Found_Log (ข้อมูลการพบตัว) — รันซ้ำได้ ไม่สร้างซ้ำ

## ทดสอบ

```bash
npm test                      # ทดสอบ route ทั้งหมดด้วยฐานข้อมูลจำลอง (ไม่ต้องเปิดเซิร์ฟเวอร์)
npm run api-check -- --user admin01 --password <รหัส> [--write] [--relative-user u --relative-password p]
                              # ตรวจกับเซิร์ฟเวอร์จริงที่เปิดอยู่ (--write จะสร้างเบาะแสทดสอบ 1 รายการ)
```

## โครงสร้าง

```
server.js                 ตั้งค่า Express, CORS, ลงทะเบียน route, เสิร์ฟหน้าเว็บ
config/env.js             อ่าน/ตรวจค่า .env ที่เดียว
config/db.js              Connection pool + withTransaction()
middleware/auth.js        ตรวจ token (requireAuth) และสิทธิ์ (requireRole)
middleware/upload.js      รับไฟล์: จำกัดชนิด/ขนาด
middleware/errorHandler.js จัดการ error ทั้งหมด (ไม่ส่งรายละเอียดภายในให้ผู้ใช้)
route/auth.js             /register /login /me
route/cases.route.js      เคส, เปลี่ยนสถานะ, สถิติ
route/clues.route.js      เบาะแส และการตรวจสอบเบาะแส
route/ocr.route.js        อ่านใบแจ้งความ
services/                 caseStatus (workflow), clueStatus, fileStorage (บันทึกไฟล์ลง uploads/), ocr (Typhoon)
utils/                    token (JWT), validators, HttpError
scripts/create-admin.js   สร้างบัญชีเจ้าหน้าที่
scripts/api-check.js      ตรวจ API กับเซิร์ฟเวอร์จริง
tests/routes.test.js      ชุดทดสอบ route (npm test)
database/create_database.sql
```

## การยืนยันตัวตน

`POST /api/login` คืน `token` (JWT อายุ `JWT_EXPIRES_HOURS` ชั่วโมง)
ทุก API ยกเว้น `/login`, `/register`, `/health` ต้องส่ง header

```
Authorization: Bearer <token>
```

## API (23 เส้น)

| Method | Path | สิทธิ์ | หมายเหตุ |
|---|---|---|---|
| POST | /api/register | สาธารณะ (5 ครั้ง/15 นาที) | `{ phone, identity, username, password }` ผูกบัญชีกับผู้แจ้งที่เจ้าหน้าที่บันทึกไว้ |
| POST | /api/login | สาธารณะ (10 ครั้ง/15 นาที) | `{ username, password, role: admin\|relative }` → `{ token, user }` |
| GET | /api/session | login | `{ authenticated: true, user }` |
| GET | /api/me | login | `{ user }` |
| POST | /api/logout | สาธารณะ | token อยู่ที่หน้าเว็บ หน้าเว็บต้องลบ token เอง |
| GET | /api/health | สาธารณะ | ตรวจการเชื่อมต่อฐานข้อมูล |
| GET | /api/stats | login | `{ total, active, resolved, pending_clues }` (pending = เบาะแสสถานะรอตรวจสอบ) |
| GET | /api/cases | login | `?search=&status=active\|closed\|<สถานะ>&priority=high\|medium&province=` |
| GET | /api/cases/:id | login | `{ case, status_logs, police_reports }` — ญาติที่ไม่ใช่ผู้แจ้งเห็นเลขบัตรแบบปิดบัง |
| GET | /api/cases/:id/status-logs | login | |
| POST | /api/cases | admin | multipart: `missing_image`, `police_document` → 201 / ชื่อซ้ำกับเคสที่ยังเปิด 409 (`force_create=true` เพื่อยืนยัน) |
| POST | /api/cases/:id/{action} | admin | 6 เส้น: `start-review`, `start-search`, `found-safe`, `found-dead`, `close`, `resume-search` — ข้ามขั้นตอบ 409 · `found-*` ต้องส่ง `found_date` (ไม่ก่อนวันที่หาย ไม่เกินวันนี้), `found_province` และส่ง `found_time, found_place, found_subdistrict, found_district, found_condition, found_by` ได้ บันทึกลง Found_Log |
| POST | /api/ocr | admin (10 ครั้ง/นาที) | multipart: `police_doc_ocr` |
| POST | /api/clues | admin, relative | multipart: `clue_image` → 201 `{ clue_id, case_id, clue_status }` |
| GET | /api/cases/:id/clues | login | `{ clues }` — ญาติไม่เห็นชื่อ/เบอร์/ช่องทางของผู้แจ้งเบาะแส |
| PATCH | /api/clues/:id | admin | `{ clue_status: รอตรวจสอบ\|เป็นประโยชน์\|ข้อมูลเท็จ }` |
| GET | /api/clues, /api/clues/:id | admin | `?status=` กรองตามสถานะเบาะแสได้ |

ลำดับสถานะ: รับแจ้งเหตุ → กำลังตรวจสอบข้อมูล → กำลังค้นหา → พบเจอ (ปลอดภัย/เสียชีวิต) → ปิดเคส → กลับมาค้นหาอีกครั้ง → กำลังค้นหา
(บันทึก "พบเจอ" ได้จากทุกสถานะที่ยังติดตามอยู่ เพราะบางเคสพบตัวก่อนเริ่มค้นหา)

รูปแบบ error: `{ "success": false, "message": "..." }` พร้อม status 400 / 401 / 403 / 404 / 409 / 413 / 429 / 500 / 503
