/* PetCare AI Hub - Migration 042: CHECK-IN. Idempotent. */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO

IF COL_LENGTH('dbo.Bookings', 'CheckedInAt') IS NULL
BEGIN
  ALTER TABLE dbo.Bookings ADD
    CheckedInAt     DATETIME2(0)     NULL,
    CheckedInBy     UNIQUEIDENTIFIER NULL,
    CheckinWeightKg DECIMAL(5,2)     NULL,
    CheckinItems    NVARCHAR(500)    NULL,
    CheckinNote     NVARCHAR(500)    NULL,
    CheckinRequired BIT NOT NULL CONSTRAINT DF_Bookings_CheckinRequired DEFAULT 1;
  /* Lich da xac nhan truoc khi co tinh nang duoc mien. EXEC vi cot vua them trong cung batch. */
  EXEC('UPDATE dbo.Bookings SET CheckinRequired = 0 WHERE Status = ''confirmed''');
END
GO
