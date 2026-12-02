// ==========================================
// สิทธิ์เข้าถึงเคส
// - เจ้าหน้าที่ (admin) เห็นได้ทุกเคส
// - ญาติ (relative) เห็นได้เฉพาะเคสที่ตัวเองเป็นผู้แจ้ง (MissingCase.people_id = id ใน token)
// เคสของคนอื่นตอบ 404 เหมือนเคสที่ไม่มีอยู่จริง เพื่อไม่ให้รู้ว่ามีเคสนั้นในระบบ
// ==========================================
const { HttpError } = require('../utils/httpError');
const { ROLES } = require('../middleware/auth');

function isRelative(user) {
  return Boolean(user) && user.role === ROLES.RELATIVE;
}

// เจ้าของเคส: admin ทุกเคส / relative เฉพาะเคสที่ people_id ตรงกับตัวเอง
function canAccessCase(user, reporterId) {
  if (!user) return false;
  if (user.role === ROLES.ADMIN) return true;
  return isRelative(user) && reporterId !== null && reporterId !== undefined
    && Number(reporterId) === Number(user.id);
}

// caseRow = แถวจาก dbo.MissingCase ที่มีคอลัมน์ people_id (หรือ undefined ถ้าไม่พบ)
function assertCaseAccess(user, caseRow, notFoundMessage = 'ไม่พบเคสนี้') {
  if (!caseRow || !canAccessCase(user, caseRow.people_id)) {
    throw new HttpError(404, notFoundMessage);
  }
}

module.exports = { isRelative, canAccessCase, assertCaseAccess };
