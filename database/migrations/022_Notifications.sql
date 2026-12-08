/* =============================================================================
   PetCare AI Hub - Migration 022: IN-APP NOTIFICATIONS (F6-A nen tang)
   - Tao bang dbo.Notifications: hop thong bao rieng cho moi nguoi dung (moi vai tro).
   - FK UserId -> Users ON DELETE CASCADE: xoa tai khoan thi thong bao di theo.
   - LinkUrl chi la duong dan NOI BO (bat dau bang '/' hoac ten trang 'xxx.html?...'):
     CHECK chan '://', '//' o dau, ky tu ngoai danh sach cho phep (khong co ':' '\' khoang trang, nhay).
   - DedupeKey (tuy chon): unique theo (UserId, DedupeKey) de cung mot su kien khong tao hai thong bao.
   - Thong bao la ghi nhan phu, best-effort: loi tao thong bao khong duoc lam hong nghiep vu goc (xu ly o service).
   - Re-runnable (idempotent), moi lenh DDL o batch GO rieng. Chi muc co WHERE can QUOTED_IDENTIFIER ON.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

/* Batch 1: bang */
IF OBJECT_ID('dbo.Notifications', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Notifications (
        NotificationId UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_Notifications_Id DEFAULT NEWID(),
        UserId         UNIQUEIDENTIFIER NOT NULL,
        Type           VARCHAR(50)      NOT NULL,
        Title          NVARCHAR(200)    NOT NULL,
        Body           NVARCHAR(500)    NULL,
        LinkUrl        VARCHAR(300)     NULL,
        EntityType     VARCHAR(30)      NULL,
        EntityId       VARCHAR(50)      NULL,
        DedupeKey      VARCHAR(120)     NULL,
        IsRead         BIT              NOT NULL CONSTRAINT DF_Notifications_IsRead DEFAULT 0,
        ReadAt         DATETIME2(3)     NULL,
        CreatedAt      DATETIME2(3)     NOT NULL CONSTRAINT DF_Notifications_CreatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_Notifications PRIMARY KEY (NotificationId)
    );
END
GO

/* Batch 2: khoa ngoai toi Users (xoa tai khoan -> xoa thong bao) */
IF OBJECT_ID('dbo.FK_Notifications_Users', 'F') IS NULL
BEGIN
    ALTER TABLE dbo.Notifications
        ADD CONSTRAINT FK_Notifications_Users FOREIGN KEY (UserId) REFERENCES dbo.Users(UserId) ON DELETE CASCADE;
END
GO

/* Batch 3: LinkUrl chi la duong dan noi bo */
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Notifications_LinkUrl' AND parent_object_id = OBJECT_ID('dbo.Notifications'))
BEGIN
    ALTER TABLE dbo.Notifications WITH CHECK
        ADD CONSTRAINT CK_Notifications_LinkUrl CHECK (
            LinkUrl IS NULL
            OR (
                LEN(LinkUrl) > 0
                AND CHARINDEX('://', LinkUrl) = 0
                AND LEFT(LinkUrl, 2) <> '//'
                AND (LEFT(LinkUrl, 1) = '/' OR CHARINDEX('.html', LinkUrl) > 0)
                AND LinkUrl COLLATE Latin1_General_BIN2 NOT LIKE '%[^A-Za-z0-9._~/?&=#%+-]%'
            )
        );
END
GO

/* Batch 4: danh sach thong bao cua mot nguoi dung, moi nhat truoc (khoa phan trang keyset) */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Notifications_User_Created' AND object_id = OBJECT_ID('dbo.Notifications'))
BEGIN
    CREATE NONCLUSTERED INDEX IX_Notifications_User_Created
        ON dbo.Notifications (UserId, CreatedAt DESC, NotificationId DESC);
END
GO

/* Batch 5: dem thong bao chua doc (filtered) */
SET QUOTED_IDENTIFIER ON;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Notifications_User_Unread' AND object_id = OBJECT_ID('dbo.Notifications'))
BEGIN
    CREATE NONCLUSTERED INDEX IX_Notifications_User_Unread
        ON dbo.Notifications (UserId) WHERE IsRead = 0;
END
GO

/* Batch 6: chong tao trung thong bao cung su kien (filtered unique) */
SET QUOTED_IDENTIFIER ON;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_Notifications_User_Dedupe' AND object_id = OBJECT_ID('dbo.Notifications'))
BEGIN
    CREATE UNIQUE NONCLUSTERED INDEX UX_Notifications_User_Dedupe
        ON dbo.Notifications (UserId, DedupeKey) WHERE DedupeKey IS NOT NULL;
END
GO
