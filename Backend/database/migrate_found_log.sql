-- ==========================================
-- เพิ่มตาราง Found_Log (ข้อมูลการพบตัว: วันที่ สถานที่ สภาพ ผู้พบ) ในฐานข้อมูลที่มีอยู่แล้ว
-- ใช้เมื่อ "ไม่อยากล้างข้อมูล" (ถ้าล้างได้ ให้รัน create_database.sql ใหม่แทน)
-- รันซ้ำได้ ไม่สร้างซ้ำ
-- ไม่มีคำสั่ง USE: เลือกฐานข้อมูลที่ใช้อยู่ก่อนรัน (เช่น Missingperson_v2)
--   หรือรันด้วย:  cd Backend && node scripts/migrate-found-log.js
-- ==========================================
IF OBJECT_ID('dbo.Found_Log', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Found_Log (                                -- ข้อมูลการพบตัว (ผูกกับ StatusLog ของสถานะ "พบเจอ - ...")
    log_id INT PRIMARY KEY,
    found_date DATE NOT NULL,                           -- วันที่พบตัว
    found_time TIME(0),                                 -- เวลาที่พบ
    found_place NVARCHAR(255),                          -- สถานที่ / จุดสังเกต
    found_subdistrict NVARCHAR(100),                    -- ตำบล/แขวง
    found_district NVARCHAR(100),                       -- อำเภอ/เขต
    found_province NVARCHAR(100) NOT NULL,              -- จังหวัด
    found_condition NVARCHAR(100),                      -- สภาพเมื่อพบ เช่น ปลอดภัย / บาดเจ็บ / เสียชีวิต
    found_by NVARCHAR(100),                             -- ผู้พบ เช่น ญาติ / ตำรวจ / มูลนิธิ / ประชาชน / กลับมาเอง
    found_detail NVARCHAR(MAX),                         -- รายละเอียดเพิ่มเติม / ส่งตัวให้ใคร / สาเหตุการเสียชีวิต
    CONSTRAINT FK_Found_StatusLog FOREIGN KEY (log_id) REFERENCES dbo.StatusLog(log_id)
);
END;
GO

IF OBJECT_ID('dbo.Found_Log', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Found_Province' AND object_id = OBJECT_ID('dbo.Found_Log'))
    CREATE INDEX IX_Found_Province ON dbo.Found_Log(found_province);
GO
