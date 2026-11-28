/* =============================================================================
   PetCare AI Hub - Migration 009: PROVIDER LICENSE DOCUMENT (PRIVATE)
   - Thêm cột LicenseDocKey, LicenseDocMime, LicenseDocUpdatedAt vào dbo.Providers.
   - Ràng buộc CHECK CK_Providers_LicenseDoc_Trio: ba cột cùng NULL hoặc cùng NOT NULL.
   - Re-runnable (idempotent), mỗi ALTER ở batch GO riêng.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF COL_LENGTH('dbo.Providers', 'LicenseDocKey') IS NULL
BEGIN
    ALTER TABLE dbo.Providers ADD LicenseDocKey VARCHAR(200) NULL;
END
GO

IF COL_LENGTH('dbo.Providers', 'LicenseDocMime') IS NULL
BEGIN
    ALTER TABLE dbo.Providers ADD LicenseDocMime VARCHAR(40) NULL;
END
GO

IF COL_LENGTH('dbo.Providers', 'LicenseDocUpdatedAt') IS NULL
BEGIN
    ALTER TABLE dbo.Providers ADD LicenseDocUpdatedAt DATETIME2(3) NULL;
END
GO

IF OBJECT_ID('dbo.CK_Providers_LicenseDoc_Trio', 'C') IS NULL
BEGIN
    ALTER TABLE dbo.Providers WITH CHECK ADD CONSTRAINT CK_Providers_LicenseDoc_Trio
        CHECK (
            (LicenseDocKey IS NULL AND LicenseDocMime IS NULL AND LicenseDocUpdatedAt IS NULL)
            OR (LicenseDocKey IS NOT NULL AND LicenseDocMime IS NOT NULL AND LicenseDocUpdatedAt IS NOT NULL)
        );
END
GO
