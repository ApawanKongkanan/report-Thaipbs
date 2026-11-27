-- ==========================================
-- อัปเดตตาราง Clue ในฐานข้อมูลที่มีอยู่แล้ว ให้รองรับการตรวจสอบเบาะแส
-- ใช้เมื่อ "ไม่อยากล้างข้อมูล" (ถ้าล้างได้ ให้รัน create_database.sql ใหม่แทน)
-- รันซ้ำได้ ไม่เพิ่มคอลัมน์ซ้ำ
-- ==========================================
USE Missingperson;
GO

-- 1) เปลี่ยนชื่อ clue_logged_date → clue_created_date
IF COL_LENGTH('dbo.Clue', 'clue_logged_date') IS NOT NULL
   AND COL_LENGTH('dbo.Clue', 'clue_created_date') IS NULL
    EXEC sp_rename 'dbo.Clue.clue_logged_date', 'clue_created_date', 'COLUMN';
GO

-- 2) เพิ่มคอลัมน์ใหม่ (ถ้ายังไม่มี)
IF COL_LENGTH('dbo.Clue', 'staff_id') IS NULL             ALTER TABLE dbo.Clue ADD staff_id INT NULL;
IF COL_LENGTH('dbo.Clue', 'clue_contact_source') IS NULL  ALTER TABLE dbo.Clue ADD clue_contact_source NVARCHAR(50) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_contact_detail') IS NULL  ALTER TABLE dbo.Clue ADD clue_contact_detail NVARCHAR(255) NULL;
IF COL_LENGTH('dbo.Clue', 'is_anonymous') IS NULL         ALTER TABLE dbo.Clue ADD is_anonymous BIT NOT NULL CONSTRAINT DF_Clue_Anonymous DEFAULT 0;
IF COL_LENGTH('dbo.Clue', 'informant_name') IS NULL       ALTER TABLE dbo.Clue ADD informant_name NVARCHAR(255) NULL;
IF COL_LENGTH('dbo.Clue', 'informant_phone') IS NULL      ALTER TABLE dbo.Clue ADD informant_phone NVARCHAR(30) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_date') IS NULL            ALTER TABLE dbo.Clue ADD clue_date DATE NULL;
IF COL_LENGTH('dbo.Clue', 'clue_time') IS NULL            ALTER TABLE dbo.Clue ADD clue_time TIME(0) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_confidence') IS NULL      ALTER TABLE dbo.Clue ADD clue_confidence NVARCHAR(50) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_location_detail') IS NULL ALTER TABLE dbo.Clue ADD clue_location_detail NVARCHAR(500) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_subdistrict') IS NULL     ALTER TABLE dbo.Clue ADD clue_subdistrict NVARCHAR(100) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_district') IS NULL        ALTER TABLE dbo.Clue ADD clue_district NVARCHAR(100) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_province') IS NULL        ALTER TABLE dbo.Clue ADD clue_province NVARCHAR(100) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_zipcode') IS NULL         ALTER TABLE dbo.Clue ADD clue_zipcode NVARCHAR(10) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_image_url') IS NULL       ALTER TABLE dbo.Clue ADD clue_image_url NVARCHAR(2083) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_status') IS NULL          ALTER TABLE dbo.Clue ADD clue_status NVARCHAR(50) NOT NULL CONSTRAINT DF_Clue_Status DEFAULT N'รอตรวจสอบ';
IF COL_LENGTH('dbo.Clue', 'clue_reviewed_by') IS NULL     ALTER TABLE dbo.Clue ADD clue_reviewed_by NVARCHAR(255) NULL;
IF COL_LENGTH('dbo.Clue', 'clue_reviewed_date') IS NULL   ALTER TABLE dbo.Clue ADD clue_reviewed_date DATETIME NULL;
GO

-- 3) เบาะแสเก่า: ใช้วันที่บันทึกเป็นวันที่พบเห็น แล้วบังคับให้ต้องมีค่า
UPDATE dbo.Clue SET clue_date = CAST(clue_created_date AS DATE) WHERE clue_date IS NULL;
UPDATE dbo.Clue SET clue_description = N'-' WHERE clue_description IS NULL;
ALTER TABLE dbo.Clue ALTER COLUMN clue_date DATE NOT NULL;
ALTER TABLE dbo.Clue ALTER COLUMN clue_description NVARCHAR(MAX) NOT NULL;
GO

-- 4) Foreign key / Check / Index
IF OBJECT_ID('FK_Clue_Staff', 'F') IS NULL
    ALTER TABLE dbo.Clue ADD CONSTRAINT FK_Clue_Staff FOREIGN KEY (staff_id) REFERENCES dbo.Staff(staff_id);
IF OBJECT_ID('CK_Clue_Status', 'C') IS NULL
    ALTER TABLE dbo.Clue ADD CONSTRAINT CK_Clue_Status CHECK (clue_status IN (N'รอตรวจสอบ', N'เป็นประโยชน์', N'ข้อมูลเท็จ'));
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Clue_Status' AND object_id = OBJECT_ID('dbo.Clue'))
    CREATE INDEX IX_Clue_Status ON dbo.Clue(clue_status);
GO
