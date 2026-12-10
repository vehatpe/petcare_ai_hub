/* =============================================================================
   PetCare AI Hub - Migration 023: PASSWORD RESETS (R2A quen mat khau)
   - Tao bang dbo.Password_Resets: moi dong la MOT yeu cau dat lai mat khau, dung duoc dung MOT lan.
   - CHI luu TokenHash = SHA-256 (hex, 64 ky tu) cua token; token goc chi nam trong email, khong bao gio vao CSDL/log.
   - UsedAt: danh dau da dung HOAC da bi vo hieu hoa boi yeu cau moi / admin dat mat khau tam.
   - RequestIpHash: HMAC cua IP (khong luu IP goc), chi de dieu tra lam dung.
   - FK UserId -> Users ON DELETE CASCADE: xoa tai khoan thi yeu cau di theo.
   - Re-runnable (idempotent), moi lenh DDL o batch GO rieng.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

/* Batch 1: bang */
IF OBJECT_ID('dbo.Password_Resets', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Password_Resets (
        ResetId       UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_Password_Resets_Id DEFAULT NEWID(),
        UserId        UNIQUEIDENTIFIER NOT NULL,
        TokenHash     CHAR(64)         NOT NULL,
        ExpiresAt     DATETIME2(3)     NOT NULL,
        UsedAt        DATETIME2(3)     NULL,
        CreatedAt     DATETIME2(3)     NOT NULL CONSTRAINT DF_Password_Resets_CreatedAt DEFAULT SYSUTCDATETIME(),
        RequestIpHash CHAR(64)         NULL,
        CONSTRAINT PK_Password_Resets PRIMARY KEY (ResetId)
    );
END
GO

/* Batch 2: khoa ngoai toi Users (xoa tai khoan -> xoa yeu cau) */
IF OBJECT_ID('dbo.FK_Password_Resets_Users', 'F') IS NULL
BEGIN
    ALTER TABLE dbo.Password_Resets
        ADD CONSTRAINT FK_Password_Resets_Users FOREIGN KEY (UserId) REFERENCES dbo.Users(UserId) ON DELETE CASCADE;
END
GO

/* Batch 3: token la duy nhat (tra cuu theo hash khi dat lai mat khau) */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_Password_Resets_TokenHash' AND object_id = OBJECT_ID('dbo.Password_Resets'))
BEGIN
    CREATE UNIQUE NONCLUSTERED INDEX UX_Password_Resets_TokenHash
        ON dbo.Password_Resets (TokenHash);
END
GO

/* Batch 4: dem so yeu cau gan day cua mot nguoi dung (gioi han 3 yeu cau/gio) */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Password_Resets_User' AND object_id = OBJECT_ID('dbo.Password_Resets'))
BEGIN
    CREATE NONCLUSTERED INDEX IX_Password_Resets_User
        ON dbo.Password_Resets (UserId, CreatedAt DESC);
END
GO
