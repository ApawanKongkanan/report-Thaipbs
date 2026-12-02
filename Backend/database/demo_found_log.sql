-- ==========================================
-- ข้อมูลการพบตัวของเคสตัวอย่าง #8–#12 (บันทึกสถานะ "พบเจอ" ไว้ก่อนมีตาราง Found_Log; #11, #12 ปิดเคสแล้ว)
-- ผูกกับ StatusLog แถว "พบเจอ" เดิมของแต่ละเคส และเขียนตามรายละเอียดในไทม์ไลน์
-- วัน/เวลาเป็นเวลาไทย (StatusLog เก็บ UTC: +7 ชม.)
-- รันซ้ำได้ ไม่เพิ่มซ้ำ — ต้องรัน migrate_found_log.sql ก่อน
-- ไม่มีคำสั่ง USE: เลือกฐานข้อมูลที่ใช้อยู่ก่อนรัน (เช่น Missingperson_v2)
-- ==========================================
INSERT INTO dbo.Found_Log (log_id, found_date, found_time, found_place, found_subdistrict,
    found_district, found_province, found_condition, found_by, found_detail)
SELECT v.log_id, v.found_date, v.found_time, v.found_place, v.found_subdistrict,
    v.found_district, v.found_province, v.found_condition, v.found_by, v.found_detail
FROM (VALUES
    (31, CAST('2026-11-08' AS DATE), CAST('01:30' AS TIME(0)), N'ร้านเกมออนไลน์ ซอยแจ้งวัฒนะ 14', NULL,
        N'ปากเกร็ด', N'นนทบุรี', N'ปลอดภัย ไม่บาดเจ็บ', N'ประชาชนแจ้งเบาะแส',
        N'ตามเบาะแส (รหัสเบาะแส 6) ผู้ปกครองรับตัวกลับบ้านแล้ว'),
    (34, CAST('2026-11-02' AS DATE), CAST('16:00' AS TIME(0)), N'บ้านเพื่อน', NULL,
        N'ถลาง', N'ภูเก็ต', N'ปลอดภัย ไม่บาดเจ็บ', N'ญาติ/ครอบครัว',
        N'เจ้าหน้าที่ประสานไกล่เกลี่ยกับครอบครัวแล้ว'),
    (37, CAST('2025-10-15' AS DATE), CAST('11:00' AS TIME(0)), N'ริมคลองอู่ตะเภา', NULL,
        N'หาดใหญ่', N'สงขลา', N'เสียชีวิต', N'เจ้าหน้าที่ตำรวจ',
        N'แพทย์ชันสูตรแล้วไม่พบร่องรอยถูกทำร้าย ญาติยืนยันตัวตนแล้ว'),
    (40, CAST('2025-09-25' AS DATE), CAST('14:00' AS TIME(0)), N'วัดในจังหวัดนครปฐม (พักอาศัยอยู่ที่วัด)', NULL,
        NULL, N'นครปฐม', N'ปลอดภัย ไม่บาดเจ็บ', N'ญาติ/ครอบครัว',
        N'สามีรับตัวกลับบ้านแล้ว'),
    (44, CAST('2024-08-19' AS DATE), CAST('13:00' AS TIME(0)), N'หุบเขาห่างจากเส้นทางเดินป่าดอยสุเทพ-ปุย ประมาณ 2 กิโลเมตร', N'สุเทพ',
        N'เมืองเชียงใหม่', N'เชียงใหม่', N'เสียชีวิต', N'มูลนิธิ/อาสาสมัคร',
        N'หน่วยกู้ภัยพบร่าง ส่งชันสูตรและส่งมอบให้ญาติแล้ว')
) AS v (log_id, found_date, found_time, found_place, found_subdistrict,
        found_district, found_province, found_condition, found_by, found_detail)
JOIN dbo.StatusLog s ON s.log_id = v.log_id AND s.log_case_status LIKE N'พบเจอ%'
WHERE NOT EXISTS (SELECT 1 FROM dbo.Found_Log f WHERE f.log_id = v.log_id);
GO
