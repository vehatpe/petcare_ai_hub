/* 015_Vet_Chain_Foundation.sql — B1: Chuoi chi nhanh + Lien ket bac si - co so + Lich/vang bac si + PreferredVetId */

IF COL_LENGTH('dbo.Providers', 'ParentProviderId') IS NULL
BEGIN
  ALTER TABLE dbo.Providers ADD ParentProviderId VARCHAR(50) NULL;
END
GO

IF OBJECT_ID('dbo.FK_Providers_Parent', 'F') IS NULL
BEGIN
  ALTER TABLE dbo.Providers
    ADD CONSTRAINT FK_Providers_Parent FOREIGN KEY (ParentProviderId) REFERENCES dbo.Providers(ProviderId);
END
GO

IF OBJECT_ID('dbo.CK_Providers_Parent_NotSelf', 'C') IS NULL
BEGIN
  ALTER TABLE dbo.Providers
    ADD CONSTRAINT CK_Providers_Parent_NotSelf CHECK (ParentProviderId IS NULL OR ParentProviderId <> ProviderId);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Providers_Parent' AND object_id = OBJECT_ID('dbo.Providers'))
BEGIN
  CREATE INDEX IX_Providers_Parent ON dbo.Providers (ParentProviderId);
END
GO

IF OBJECT_ID('dbo.Vet_Facilities', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Vet_Facilities (
    VetId       UNIQUEIDENTIFIER NOT NULL,
    ProviderId  VARCHAR(50)      NOT NULL,
    Status      VARCHAR(10)      NOT NULL,
    RequestedAt DATETIME2(3)     NOT NULL CONSTRAINT DF_VetFacilities_RequestedAt DEFAULT SYSUTCDATETIME(),
    DecidedBy   UNIQUEIDENTIFIER NULL,
    DecidedAt   DATETIME2(3)     NULL,
    CONSTRAINT PK_Vet_Facilities PRIMARY KEY (VetId, ProviderId),
    CONSTRAINT FK_VetFacilities_Vet      FOREIGN KEY (VetId)      REFERENCES dbo.Users(UserId),
    CONSTRAINT FK_VetFacilities_Provider FOREIGN KEY (ProviderId) REFERENCES dbo.Providers(ProviderId),
    CONSTRAINT CK_VetFacilities_Status   CHECK (Status IN ('pending', 'active', 'rejected', 'removed'))
  );
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_VetFacilities_Provider' AND object_id = OBJECT_ID('dbo.Vet_Facilities'))
BEGIN
  CREATE INDEX IX_VetFacilities_Provider ON dbo.Vet_Facilities (ProviderId, Status);
END
GO

IF OBJECT_ID('dbo.Vet_Schedules', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Vet_Schedules (
    VetId      UNIQUEIDENTIFIER NOT NULL,
    ProviderId VARCHAR(50)      NOT NULL,
    Weekday    TINYINT          NOT NULL,
    SlotTime   CHAR(5)          NOT NULL,
    CONSTRAINT PK_Vet_Schedules PRIMARY KEY (VetId, ProviderId, Weekday, SlotTime),
    CONSTRAINT FK_VetSchedules_Facility FOREIGN KEY (VetId, ProviderId) REFERENCES dbo.Vet_Facilities(VetId, ProviderId),
    CONSTRAINT CK_VetSchedules_Weekday  CHECK (Weekday BETWEEN 1 AND 7),
    CONSTRAINT CK_VetSchedules_SlotTime CHECK (SlotTime IN ('08:30','09:30','10:30','14:00','15:30','16:30','18:00','19:30'))
  );
END
GO

IF OBJECT_ID('dbo.Vet_Absences', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Vet_Absences (
    AbsenceId UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Vet_Absences PRIMARY KEY,
    VetId     UNIQUEIDENTIFIER NOT NULL,
    FromDate  DATE             NOT NULL,
    ToDate    DATE             NOT NULL,
    Mode      VARCHAR(10)      NOT NULL,
    Reason    NVARCHAR(200)    NULL,
    CreatedAt DATETIME2(3)     NOT NULL CONSTRAINT DF_VetAbsences_CreatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT FK_VetAbsences_Vet   FOREIGN KEY (VetId) REFERENCES dbo.Users(UserId),
    CONSTRAINT CK_VetAbsences_Mode  CHECK (Mode IN ('closed', 'custom')),
    CONSTRAINT CK_VetAbsences_Dates CHECK (ToDate >= FromDate)
  );
END
GO

IF OBJECT_ID('dbo.Vet_AbsenceSlots', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Vet_AbsenceSlots (
    AbsenceId UNIQUEIDENTIFIER NOT NULL,
    SlotTime  CHAR(5)          NOT NULL,
    CONSTRAINT PK_Vet_AbsenceSlots PRIMARY KEY (AbsenceId, SlotTime),
    CONSTRAINT FK_VetAbsenceSlots_Absence FOREIGN KEY (AbsenceId) REFERENCES dbo.Vet_Absences(AbsenceId) ON DELETE CASCADE
  );
END
GO

IF COL_LENGTH('dbo.Bookings', 'PreferredVetId') IS NULL
BEGIN
  ALTER TABLE dbo.Bookings ADD PreferredVetId UNIQUEIDENTIFIER NULL;
END
GO

IF OBJECT_ID('dbo.FK_Bookings_PreferredVet', 'F') IS NULL
BEGIN
  ALTER TABLE dbo.Bookings
    ADD CONSTRAINT FK_Bookings_PreferredVet FOREIGN KEY (PreferredVetId) REFERENCES dbo.Users(UserId);
END
GO

INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt)
SELECT u.UserId,
       u.ProviderId,
       CASE WHEN u.Status = 'active' THEN 'active' ELSE 'removed' END,
       SYSUTCDATETIME()
FROM dbo.Users u
WHERE u.Role = 'vet'
  AND u.ProviderId IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM dbo.Vet_Facilities vf
    WHERE vf.VetId = u.UserId AND vf.ProviderId = u.ProviderId
  );
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_Bookings_Vet_GlobalSlot' AND object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  IF EXISTS (
    SELECT 1
    FROM dbo.Bookings
    WHERE VetId IS NOT NULL AND Status <> 'cancelled' AND Status <> 'no_show'
    GROUP BY VetId, BookingDate, BookingTime
    HAVING COUNT(*) > 1
  )
  BEGIN
    THROW 51015, 'Dữ liệu cũ có bác sĩ trùng khung giờ; xem truy vấn trong README migrations rồi xử lý thủ công, KHÔNG tự xóa.', 1;
  END

  CREATE UNIQUE INDEX UX_Bookings_Vet_GlobalSlot
    ON dbo.Bookings (VetId, BookingDate, BookingTime)
    WHERE VetId IS NOT NULL AND Status <> 'cancelled' AND Status <> 'no_show';
END
GO
