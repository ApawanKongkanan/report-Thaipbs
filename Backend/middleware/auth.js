// ==========================================
// ตรวจสิทธิ์การเข้าถึง API
// - requireAuth:            ต้องส่ง header  Authorization: Bearer <token>
// - requireRole('admin'):   ต้องเป็น role ที่กำหนด
// หลังผ่าน middleware แล้ว ข้อมูลผู้ใช้จะอยู่ที่ req.user = { id, name, role }
// ==========================================
const { verify } = require('../utils/token');
const { HttpError } = require('../utils/httpError');

const ROLES = Object.freeze({ ADMIN: 'admin', RELATIVE: 'relative' });

function requireAuth(req, res, next) {
  const header = req.get('authorization') || '';
  const match = header.match(/^Bearer\s+(.+)$/i);
  const payload = match ? verify(match[1]) : null;

  if (!payload || !Object.values(ROLES).includes(payload.role)) {
    return next(new HttpError(401, 'กรุณาเข้าสู่ระบบก่อนใช้งาน'));
  }

  req.user = { id: payload.sub, name: payload.name, role: payload.role };
  return next();
}

function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) return next(new HttpError(401, 'กรุณาเข้าสู่ระบบก่อนใช้งาน'));
    if (!roles.includes(req.user.role)) {
      return next(new HttpError(403, 'ไม่มีสิทธิ์ใช้งานส่วนนี้'));
    }
    return next();
  };
}

module.exports = { ROLES, requireAuth, requireRole };
