-- SQL Server DDL Script generated from ER Diagram
-- Database Schema for Missing Persons Tracking System
-- (ฉบับแก้ไข: เปลี่ยนคอมเมนต์ // เป็น --, เพิ่ม IDENTITY ให้ PK ตามที่ Backend ใช้ SCOPE_IDENTITY())
-- ตาราง Clue มีคอลัมน์ครบตามที่ Backend ใช้ (แจ้งเบาะแส + ตรวจสอบเบาะแส)
-- วันเวลาทั้งหมดเก็บเป็น UTC (GETUTCDATE) หน้าเว็บจะแปลงเป็นเวลาไทยให้เอง

-- สร้างฐานข้อมูลถ้ายังไม่มี (ภาษาไทยเรียงและค้นหาถูกต้องด้วย Thai_CI_AS)
IF DB_ID('Missingperson') IS NULL
    CREATE DATABASE Missingperson COLLATE Thai_CI_AS;
GO

-- เลือกฐานข้อมูลก่อนเสมอ (ถ้าไม่ใส่ ตารางจะไปถูกสร้างใน master)
USE Missingperson;
GO

-- 0. ลบตารางเดิม (ถ้ามี) เพื่อให้รันซ้ำได้ — ลบจากตารางลูกไปหาตารางแม่
DROP TABLE IF EXISTS Found_Log;
DROP TABLE IF EXISTS Missingperson_Character_Log;
DROP TABLE IF EXISTS Last_Seen_Log;
DROP TABLE IF EXISTS PoliceReport;
DROP TABLE IF EXISTS StatusLog;
DROP TABLE IF EXISTS Clue;
DROP TABLE IF EXISTS MissingCase;
DROP TABLE IF EXISTS PoliceStation;
DROP TABLE IF EXISTS MissingPerson;
DROP TABLE IF EXISTS Staff;
DROP TABLE IF EXISTS People;
GO

-- 1. Create Independent Tables
CREATE TABLE People (                                   -- ผู้แจ้ง / ญาติ
    people_id INT IDENTITY(1,1) PRIMARY KEY,
    people_title NVARCHAR(50),                          -- คำนำหน้าผู้แจ้ง
    people_name NVARCHAR(255),                          -- ชื่อผู้แจ้ง
    people_phone NVARCHAR(MAX),                         -- เบอร์โทรศัพท์
    people_identity NVARCHAR(MAX),                      -- บัตรประชาชน/พาสปอร์ต/บัตรอื่นที่ยืนยันตัวตนได้ เช่น ใบขับขี่
    people_account NVARCHAR(100),                       -- id account ใช้เป็นเลขบัตรประชาชน
    people_password_hash NVARCHAR(255),                 -- รหัสผ่าน (hash)
    people_created_at DATETIME DEFAULT GETUTCDATE()        -- สร้างเมื่อวันที่
);

CREATE TABLE Staff (                                    -- เจ้าหน้าที่ / admin
    staff_id INT IDENTITY(1,1) PRIMARY KEY,
    staff_name NVARCHAR(255),                           -- ชื่อของ admin
    staff_phone NVARCHAR(MAX),                          -- โทรศัพท์ของ admin
    staff_account NVARCHAR(100),                        -- id account ของ admin
    staff_password_hash NVARCHAR(255),                  -- password ของ admin (hash)
    staff_position NVARCHAR(100),                       -- ตำแหน่ง
    staff_created_at DATETIME DEFAULT GETUTCDATE()         -- สร้างเมื่อวันที่
);

CREATE TABLE MissingPerson (
    missingperson_id INT IDENTITY(1,1) PRIMARY KEY,
    missingperson_title NVARCHAR(50),                   -- คำนำหน้าคนหาย
    missingperson_name NVARCHAR(255),                   -- ชื่อคนหาย
    missingperson_gender NVARCHAR(50),                  -- เพศ
    missingperson_birthday DATE,                        -- วันเกิด
    missingperson_age INT,                              -- อายุ
    missingperson_race NVARCHAR(100),                   -- สัญชาติ
    missingperson_identity NVARCHAR(MAX)                -- บัตรประชาชน/พาสปอร์ต/บัตรอื่นที่ยืนยันตัวตนได้
);

CREATE TABLE PoliceStation (
    policestation_id INT IDENTITY(1,1) PRIMARY KEY,
    policestation_name NVARCHAR(255),                   -- สถานีตำรวจ
    policestation_province NVARCHAR(100),               -- จังหวัด
    policestation_phone NVARCHAR(MAX)                   -- เบอร์โทรศัพท์
);

-- 2. Create MissingCase (Depends on People, Staff, MissingPerson, PoliceStation)
CREATE TABLE MissingCase (
    case_id INT IDENTITY(1,1) PRIMARY KEY,
    case_priority NVARCHAR(50),                         -- ลำดับความสำคัญ
    case_latest_status NVARCHAR(100),                   -- สถานะล่าสุดของเคส
    case_missing_reason NVARCHAR(MAX),                  -- สาเหตุการหาย
    case_received_date DATETIME,                        -- วันที่ได้รับแจ้งความ
    case_notes NVARCHAR(MAX),                           -- บันทึกเพิ่มเติม
    case_relation_to_missing NVARCHAR(100),             -- ความสัมพันธ์ของผู้แจ้งกับคนหาย
    staff_id INT,
    people_id INT,
    missingperson_id INT,
    police_station_id INT,
    CONSTRAINT FK_Case_Staff FOREIGN KEY (staff_id) REFERENCES Staff(staff_id),
    CONSTRAINT FK_Case_People FOREIGN KEY (people_id) REFERENCES People(people_id),
    CONSTRAINT FK_Case_MissingPerson FOREIGN KEY (missingperson_id) REFERENCES MissingPerson(missingperson_id),
    CONSTRAINT FK_Case_PoliceStation FOREIGN KEY (police_station_id) REFERENCES PoliceStation(policestation_id)
);

-- 3. Create Tables dependent on MissingCase
CREATE TABLE Clue (                                     -- เบาะแส
    clue_id INT IDENTITY(1,1) PRIMARY KEY,
    case_id INT NOT NULL,                               -- เบาะแสของเคสไหน
    people_id INT NULL,                                 -- ญาติที่ส่งเบาะแส (NULL = เจ้าหน้าที่บันทึก)
    staff_id INT NULL,                                  -- เจ้าหน้าที่ที่บันทึก (NULL = ญาติส่งเอง)
    clue_contact_source NVARCHAR(50),                   -- ช่องทางที่รับแจ้ง เช่น Facebook, LINE, โทรศัพท์
    clue_contact_detail NVARCHAR(255),                  -- รายละเอียดช่องทาง เช่น ชื่อเพจ / ID LINE
    is_anonymous BIT NOT NULL DEFAULT 0,                -- 1 = ผู้แจ้งไม่ประสงค์ออกนาม
    informant_name NVARCHAR(255),                       -- ชื่อผู้แจ้งเบาะแส
    informant_phone NVARCHAR(30),                       -- เบอร์โทรผู้แจ้งเบาะแส
    clue_date DATE NOT NULL,                            -- วันที่พบเห็น
    clue_time TIME(0),                                  -- เวลาที่พบเห็น
    clue_confidence NVARCHAR(50),                       -- ความมั่นใจว่าใช่ผู้สูญหาย
    clue_description NVARCHAR(MAX) NOT NULL,            -- ลักษณะที่พบเห็น / การแต่งกาย
    clue_location_detail NVARCHAR(500),                 -- จุดสังเกต
    clue_subdistrict NVARCHAR(100),                     -- ตำบล/แขวง
    clue_district NVARCHAR(100),                        -- อำเภอ/เขต
    clue_province NVARCHAR(100),                        -- จังหวัด
    clue_zipcode NVARCHAR(10),                          -- รหัสไปรษณีย์
    clue_image_url NVARCHAR(2083),                      -- ที่อยู่รูปประกอบ เช่น /uploads/clue/<uuid>.jpg
    clue_status NVARCHAR(50) NOT NULL DEFAULT N'รอตรวจสอบ', -- ผลการตรวจสอบ
    clue_reviewed_by NVARCHAR(255),                     -- เจ้าหน้าที่ที่ตรวจสอบล่าสุด
    clue_reviewed_date DATETIME,                        -- วันเวลาที่ตรวจสอบล่าสุด (UTC)
    clue_created_date DATETIME NOT NULL DEFAULT GETUTCDATE(), -- วันเวลาที่บันทึกเบาะแส (UTC)
    CONSTRAINT FK_Clue_Case FOREIGN KEY (case_id) REFERENCES MissingCase(case_id),
    CONSTRAINT FK_Clue_People FOREIGN KEY (people_id) REFERENCES People(people_id),
    CONSTRAINT FK_Clue_Staff FOREIGN KEY (staff_id) REFERENCES Staff(staff_id),
    CONSTRAINT CK_Clue_Status CHECK (clue_status IN (N'รอตรวจสอบ', N'เป็นประโยชน์', N'ข้อมูลเท็จ'))
);

CREATE TABLE StatusLog (
    log_id INT IDENTITY(1,1) PRIMARY KEY,
    case_id INT,
    log_case_status NVARCHAR(100),                      -- สถานะของเคส
    log_logged_by NVARCHAR(255),                        -- อัปเดตโดยใคร
    log_description NVARCHAR(MAX),                      -- เหตุผลการอัปเดตหรือการกระทำของ log
    log_logged_date DATETIME DEFAULT GETUTCDATE(),         -- วันของ log
    CONSTRAINT FK_StatusLog_Case FOREIGN KEY (case_id) REFERENCES MissingCase(case_id)
);

CREATE TABLE PoliceReport (                             -- ใบแจ้งความ
    policereport_id INT IDENTITY(1,1) PRIMARY KEY,
    policereport_number NVARCHAR(100),                  -- เลขใบแจ้งความ
    policereport_date DATETIME,                         -- วันที่แจ้งความ/ได้รับใบแจ้งความ
    policereport_time TIME,                             -- เวลาแจ้งความ
    policereport_location NVARCHAR(255),                -- สถานที่แจ้ง (สน. ไหน)
    policereport_purpose NVARCHAR(MAX),                 -- วัตถุประสงค์การแจ้งความ
    policereport_document NVARCHAR(2083),               -- ลิงก์ไฟล์ใบแจ้งความที่อัปโหลด (เก็บในโฟลเดอร์ Backend/uploads)
    policereport_name NVARCHAR(255),                    -- ชื่อตำรวจรับเรื่อง
    case_id INT,
    policestation_id INT,
    CONSTRAINT FK_PoliceReport_Case FOREIGN KEY (case_id) REFERENCES MissingCase(case_id),
    CONSTRAINT FK_PoliceReport_PoliceStation FOREIGN KEY (policestation_id) REFERENCES PoliceStation(policestation_id)
);

-- 4. Create Sub-logs dependent on StatusLog (ใช้ log_id เดียวกับ StatusLog จึงไม่ใส่ IDENTITY)
CREATE TABLE Last_Seen_Log (
    log_id INT PRIMARY KEY,
    Last_Seen_date DATE,                                -- วันที่พบเห็นล่าสุด
    Last_Seen_time TIME,                                -- เวลาที่พบเห็นล่าสุด
    Last_Seen_place NVARCHAR(255),                      -- สถานที่
    Last_Seen_subdistrict NVARCHAR(100),                -- ตำบล/แขวง
    Last_Seen_district NVARCHAR(100),                   -- อำเภอ/เขต
    Last_Seen_province NVARCHAR(100),                   -- จังหวัด
    CONSTRAINT FK_LastSeen_StatusLog FOREIGN KEY (log_id) REFERENCES StatusLog(log_id)
);

CREATE TABLE Missingperson_Character_Log (
    log_id INT PRIMARY KEY,
    character_image_url NVARCHAR(2083),                 -- ลิงก์รูป (ความยาว URL สูงสุดมาตรฐาน)
    character_skin_color NVARCHAR(50),                  -- สีผิว
    character_body_shape NVARCHAR(100),                 -- รูปร่าง
    character_hair_style NVARCHAR(100),                 -- ทรงผม
    character_hair_color NVARCHAR(50),                  -- สีผม
    character_height_cm INT,                            -- ส่วนสูง (ซม.)
    CONSTRAINT FK_Character_StatusLog_Log FOREIGN KEY (log_id) REFERENCES StatusLog(log_id)
);

CREATE TABLE Found_Log (                                -- ข้อมูลการพบตัว (ผูกกับ StatusLog ของสถานะ "พบเจอ - ...")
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
    CONSTRAINT FK_Found_StatusLog FOREIGN KEY (log_id) REFERENCES StatusLog(log_id)
);
GO

-- 5. Indexes
-- username ห้ามซ้ำ (filtered index เพราะผู้แจ้งที่ยังไม่สมัครมีค่า NULL ได้หลายแถว)
CREATE UNIQUE INDEX UX_People_Account ON People(people_account) WHERE people_account IS NOT NULL;
CREATE UNIQUE INDEX UX_Staff_Account  ON Staff(staff_account)   WHERE staff_account IS NOT NULL;

-- SQL Server ไม่สร้าง index ให้ Foreign Key อัตโนมัติ จึงสร้างเองให้ JOIN / ค้นหาเร็วขึ้น
CREATE INDEX IX_MissingCase_MissingPerson ON MissingCase(missingperson_id);
CREATE INDEX IX_MissingCase_People        ON MissingCase(people_id);
CREATE INDEX IX_MissingCase_Status        ON MissingCase(case_latest_status);
CREATE INDEX IX_StatusLog_Case            ON StatusLog(case_id);
CREATE INDEX IX_Clue_Case                 ON Clue(case_id);
CREATE INDEX IX_Clue_Status               ON Clue(clue_status);
CREATE INDEX IX_PoliceReport_Case         ON PoliceReport(case_id);
CREATE INDEX IX_MissingPerson_Name        ON MissingPerson(missingperson_name);
CREATE INDEX IX_Found_Province            ON Found_Log(found_province);
GO

-- 6. บัญชีเจ้าหน้าที่คนแรก: สร้างด้วยสคริปต์ (รหัสผ่านถูก hash ด้วย bcrypt)
--    cd Backend && npm run create-admin -- admin01 "ชื่อ-สกุล" "ตำแหน่ง"
