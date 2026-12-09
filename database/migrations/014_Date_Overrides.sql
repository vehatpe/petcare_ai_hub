/* =============================================================================
   PetCare AI Hub - Migration 014: DATE OVERRIDES (MODE & CUSTOM SLOTS)
   - Thêm cột ProviderDaysOff.Mode ('closed' | 'custom', mặc định 'closed').
   - Tạo bảng dbo.ProviderDayOffSlots cho danh sách khung giờ mở khi Mode='custom'.
   - Re-runnable (idempotent), mỗi lệnh DDL ở batch GO riêng.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

IF COL_LENGTH('dbo.ProviderDaysOff', 'Mode') IS NULL
BEGIN
    ALTER TABLE dbo.ProviderDaysOff
        ADD Mode VARCHAR(10) NOT NULL CONSTRAINT DF_ProviderDaysOff_Mode DEFAULT 'closed';
END
GO

IF OBJECT_ID('dbo.CK_ProviderDaysOff_Mode', 'C') IS NULL
BEGIN
    ALTER TABLE dbo.ProviderDaysOff
        ADD CONSTRAINT CK_ProviderDaysOff_Mode CHECK (Mode IN ('closed', 'custom'));
END
GO

IF OBJECT_ID('dbo.ProviderDayOffSlots', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.ProviderDayOffSlots (
        DayOffId INT NOT NULL,
        SlotTime VARCHAR(5) NOT NULL,
        CONSTRAINT PK_ProviderDayOffSlots PRIMARY KEY (DayOffId, SlotTime),
        CONSTRAINT FK_ProviderDayOffSlots_DaysOff FOREIGN KEY (DayOffId) REFERENCES dbo.ProviderDaysOff(DayOffId) ON DELETE CASCADE
    );
END
GO
