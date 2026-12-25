/* =============================================================================
   PetCare AI Hub - Migration 033: HEALTH METRICS TEMPERATURE & BOOKING LINK
   - Cho phép lưu nhiệt độ ('temperature') ngoài cân nặng ('weight') trong Health_Metrics
   - Liên kết chỉ số do bác sĩ ghi với lịch hẹn (BookingId) và nguồn ghi ('owner' | 'clinic')
   - Idempotent, giữ nguyên dữ liệu cũ.
   ============================================================================= */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_HM_Type' AND parent_object_id = OBJECT_ID('dbo.Health_Metrics'))
BEGIN
    ALTER TABLE dbo.Health_Metrics DROP CONSTRAINT CK_HM_Type;
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_HM_Type' AND parent_object_id = OBJECT_ID('dbo.Health_Metrics'))
BEGIN
    ALTER TABLE dbo.Health_Metrics ADD CONSTRAINT CK_HM_Type CHECK (MetricType IN ('weight', 'temperature'));
END
GO

IF COL_LENGTH('dbo.Health_Metrics', 'BookingId') IS NULL
BEGIN
    ALTER TABLE dbo.Health_Metrics ADD BookingId UNIQUEIDENTIFIER NULL;
END
GO

IF COL_LENGTH('dbo.Health_Metrics', 'Source') IS NULL
BEGIN
    ALTER TABLE dbo.Health_Metrics ADD Source VARCHAR(6) NOT NULL CONSTRAINT DF_HM_Source DEFAULT 'owner';
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_HM_Booking')
BEGIN
    ALTER TABLE dbo.Health_Metrics WITH CHECK ADD CONSTRAINT FK_HM_Booking FOREIGN KEY (BookingId) REFERENCES dbo.Bookings(BookingId);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_HM_Source' AND parent_object_id = OBJECT_ID('dbo.Health_Metrics'))
BEGIN
    ALTER TABLE dbo.Health_Metrics ADD CONSTRAINT CK_HM_Source CHECK (Source IN ('owner', 'clinic'));
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_HM_BookingSource' AND parent_object_id = OBJECT_ID('dbo.Health_Metrics'))
BEGIN
    ALTER TABLE dbo.Health_Metrics ADD CONSTRAINT CK_HM_BookingSource CHECK (BookingId IS NULL OR Source = 'clinic');
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = N'IX_HM_Booking' AND object_id = OBJECT_ID(N'dbo.Health_Metrics'))
BEGIN
    CREATE INDEX IX_HM_Booking ON dbo.Health_Metrics (BookingId) WHERE BookingId IS NOT NULL;
END
GO
