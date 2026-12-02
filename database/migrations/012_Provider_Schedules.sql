/* =============================================================================
   PetCare AI Hub - Migration 012: PROVIDER WEEKLY SCHEDULES & DAYS OFF
   - Thêm cột Providers.ScheduleCustom (mặc định 0: mở mọi khung giờ).
   - Tạo bảng dbo.ProviderSchedules và dbo.ProviderDaysOff.
   - Re-runnable (idempotent), mỗi lệnh DDL ở batch GO riêng.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

IF COL_LENGTH('dbo.Providers', 'ScheduleCustom') IS NULL
BEGIN
    ALTER TABLE dbo.Providers
        ADD ScheduleCustom BIT NOT NULL CONSTRAINT DF_Providers_ScheduleCustom DEFAULT 0;
END
GO

IF OBJECT_ID('dbo.ProviderSchedules', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.ProviderSchedules (
        ProviderId VARCHAR(50) NOT NULL,
        Weekday TINYINT NOT NULL,
        SlotTime VARCHAR(5) NOT NULL,
        CONSTRAINT PK_ProviderSchedules PRIMARY KEY (ProviderId, Weekday, SlotTime),
        CONSTRAINT FK_ProviderSchedules_Providers FOREIGN KEY (ProviderId) REFERENCES dbo.Providers(ProviderId) ON DELETE CASCADE,
        CONSTRAINT CK_ProviderSchedules_Weekday CHECK (Weekday BETWEEN 1 AND 7)
    );
END
GO

IF OBJECT_ID('dbo.ProviderDaysOff', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.ProviderDaysOff (
        DayOffId INT IDENTITY(1,1) NOT NULL,
        ProviderId VARCHAR(50) NOT NULL,
        OffDate DATE NOT NULL,
        Reason NVARCHAR(200) NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ProviderDaysOff_CreatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_ProviderDaysOff PRIMARY KEY (DayOffId),
        CONSTRAINT UX_ProviderDaysOff_Provider_Date UNIQUE (ProviderId, OffDate),
        CONSTRAINT FK_ProviderDaysOff_Providers FOREIGN KEY (ProviderId) REFERENCES dbo.Providers(ProviderId) ON DELETE CASCADE
    );
END
GO
