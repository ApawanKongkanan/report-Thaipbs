// ==========================================
// อ่านใบแจ้งความด้วย Typhoon OCR แล้วแปลงเป็นข้อมูลสำหรับเติมฟอร์ม
// ==========================================
const axios = require('axios');
const FormData = require('form-data');
const sharp = require('sharp');
const { env } = require('../config/env');
const { HttpError } = require('../utils/httpError');
const { parsePoliceReportNumber } = require('../utils/validators');

const TYPHOON_OCR_URL = 'https://api.opentyphoon.ai/v1/ocr';
const TIMEOUT_MS = 60000;

const OCR_PROMPT = `
อ่านเอกสารใบแจ้งความนี้แล้วสกัดข้อมูลออกมาเป็น JSON เท่านั้น โดยมีโครงสร้างดังนี้:
{
    "policereport_number": "เลขที่ใบแจ้งความ/เลขประจำวัน ตามที่เขียนบนเอกสาร เช่น ปจว. ข้อ 12 หรือ คดีอาญาที่ 123/2569 หรือ ลำดับที่ 5",
    "policereport_date": "วันที่",
    "policereport_time": "เวลา",
    "policereport_location": "สน.",
    "policereport_name": "ชื่อตำรวจ",
    "policereport_purpose": "สรุปเนื้อหาวัตถุประสงค์ย่อๆ ว่ามาแจ้งความเรื่องอะไร เช่น ร้องทุกข์กล่าวโทษบุคคล หรือ แจ้งความคนหาย"
}
ห้ามมีข้อความอื่นหรือ Markdown ปะปนมาเด็ดขาด
`;

const FIELDS = [
  'policereport_number',
  'policereport_date',
  'policereport_time',
  'policereport_location',
  'policereport_name',
  'policereport_purpose',
];

// ระบบสำรอง: ถ้า AI ไม่ได้ตอบเป็น JSON ให้ดึงข้อมูลด้วย Regex
function extractWithRegex(rawText) {
  // เลขไทย (๐-๙) → เลขอารบิก เพื่อให้อ่านวันที่/เวลา/เลขที่จากเอกสารที่พิมพ์ด้วยเลขไทยได้
  const raw = String(rawText).replace(/[๐-๙]/g, (d) => String('๐๑๒๓๔๕๖๗๘๙'.indexOf(d)));
  const location = raw.match(/(สน\.|ส\.น\.|สภ\.|ส\.ภ\.|สถานีตำรวจนครบาล|สถานีตำรวจภูธร)\s*([ก-๙]+)/);
  const date = raw.match(/(\d{1,2}\s*(?:ม\.ค\.|ก\.พ\.|มี\.ค\.|เม\.ย\.|พ\.ค\.|มิ\.ย\.|ก\.ค\.|ส\.ค\.|ก\.ย\.|ต\.ค\.|พ\.ย\.|ธ\.ค\.|มกราคม|กุมภาพันธ์|มีนาคม|เมษายน|พฤษภาคม|มิถุนายน|กรกฎาคม|สิงหาคม|กันยายน|ตุลาคม|พฤศจิกายน|ธันวาคม)\s*\d{2,4})/);
  const time = raw.match(/(\d{1,2}[:.]\d{2})\s*(?:น\.|น|นาฬิกา)/);
  const number = raw.match(/(?:คดี(?:อาญา)?\s*(?:ที่)?\s*[\d๐-๙]{1,6}\s*\/\s*[\d๐-๙]{2,4})|(?:ป\.?\s*จ\.?\s*ว\.?\s*(?:ข้อ|ที่)?\s*[\d๐-๙]{1,4})|(?:ลำดับ\s*(?:ที่)?\s*[\d๐-๙]{1,5})/);
  const officer = raw.match(/(?:พ\.ต\.อ\.|พ\.ต\.ท\.|พ\.ต\.ต\.|ร\.ต\.อ\.|ร\.ต\.ท\.|ร\.ต\.ต\.|ด\.ต\.|ส\.ต\.อ\.|ส\.ต\.ท\.|ส\.ต\.ต\.)\s*([ก-๙]+\s+[ก-๙]+)/);
  const purpose = raw.match(/(?:แจ้งว่า|ร้องทุกข์ว่า|รายละเอียด|บันทึกรับคำร้องทุกข์)\s*(.*)/s);

  return {
    policereport_number: number ? number[0].trim() : '',
    policereport_date: date ? date[1].trim() : '',
    policereport_time: time ? time[1].replace('.', ':').trim() : '',
    policereport_location: location
      ? `${/นครบาล|สน|ส\.น/.test(location[1]) ? 'สน.' : 'สภ.'}${location[2].trim()}`
      : '',
    policereport_name: officer ? officer[0].trim() : '',
    policereport_purpose: purpose
      ? purpose[1].split(/\(?\s*ลงชื่อ/)[0].replace(/<[^>]*>?/gm, '').replace(/\s+/g, ' ').trim()
      : 'แจ้งความคนหาย/ร้องทุกข์คดี',
  };
}

// จัดเลขที่ใบแจ้งความให้เป็นรูปแบบมาตรฐาน (อ่านไม่ออก → คงข้อความเดิมไว้ให้เจ้าหน้าที่แก้)
function normalizeNumber(result) {
  const parsed = parsePoliceReportNumber(result.policereport_number || '');
  return parsed ? { ...result, policereport_number: parsed.text } : result;
}

function parseOcrText(raw) {
  return normalizeNumber(parseOcrTextRaw(raw));
}

function parseOcrTextRaw(raw) {
  try {
    const parsed = JSON.parse(raw.replace(/```json/g, '').replace(/```/g, '').trim());
    // เก็บเฉพาะฟิลด์ที่รู้จัก และแปลงเป็นข้อความทั้งหมด
    return Object.fromEntries(
      FIELDS.map((f) => [f, parsed[f] === undefined || parsed[f] === null ? '' : String(parsed[f]).trim()])
    );
  } catch (_) {
    return extractWithRegex(raw);
  }
}

async function readPoliceReport(fileBuffer) {
  if (!env.TYPHOON_API_KEY) {
    throw new HttpError(503, 'ระบบอ่านเอกสารอัตโนมัติยังไม่ได้ตั้งค่า กรุณากรอกข้อมูลเอง');
  }

  let image;
  try {
    image = await sharp(fileBuffer)
      .rotate() // หมุนตามข้อมูล EXIF ของรูปจากมือถือ
      .resize({ width: 1600, withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
  } catch (_) {
    throw new HttpError(400, 'ไม่สามารถอ่านไฟล์รูปภาพได้ กรุณาใช้ไฟล์ JPG หรือ PNG');
  }

  const form = new FormData();
  form.append('file', image, { filename: 'upload.jpg', contentType: 'image/jpeg' });
  form.append('model', 'typhoon-ocr');
  form.append('task_type', 'default');
  form.append('prompt', OCR_PROMPT);

  let response;
  try {
    response = await axios.post(TYPHOON_OCR_URL, form, {
      headers: { ...form.getHeaders(), Authorization: `Bearer ${env.TYPHOON_API_KEY}` },
      timeout: TIMEOUT_MS,
      maxBodyLength: 20 * 1024 * 1024,
    });
  } catch (err) {
    console.error('Typhoon OCR error:', err.response ? err.response.status : err.code, err.message);
    throw new HttpError(502, 'ระบบอ่านเอกสารไม่ตอบสนอง กรุณาลองใหม่หรือกรอกข้อมูลเอง');
  }

  const raw = response.data?.results?.[0]?.message?.choices?.[0]?.message?.content;
  if (typeof raw !== 'string' || raw.trim() === '') {
    throw new HttpError(502, 'อ่านข้อความจากเอกสารไม่ได้ กรุณาลองใช้รูปที่ชัดขึ้น');
  }

  return { ...parseOcrText(raw), policereport_document: '' };
}

module.exports = { readPoliceReport, parseOcrText };
