/* =============================================================================
   PetCare AI Hub - Migration 013: SERVICE REVIEWS
   - Tạo bảng dbo.Reviews cho đánh giá sau dịch vụ (mỗi lịch hẹn tối đa 1 đánh giá).
   - Ba khóa ngoại (Bookings, Users, Providers) đều NO ACTION để tránh multiple cascade paths.
     Hệ quả: mọi script dọn dẹp phải xóa dbo.Reviews TRƯỚC Bookings/Users/Providers.
   - Re-runnable (idempotent), mỗi lệnh DDL ở batch GO riêng.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

IF OBJECT_ID('dbo.Reviews', 'U') IS NULL
BEGIN
    CREATE TABLE dbo.Reviews (
        ReviewId UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_Reviews_ReviewId DEFAULT NEWID(),
        BookingId UNIQUEIDENTIFIER NOT NULL,
        UserId UNIQUEIDENTIFIER NOT NULL,
        ProviderId VARCHAR(50) NOT NULL,
        Rating TINYINT NOT NULL,
        Comment NVARCHAR(500) NULL,
        CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_Reviews_CreatedAt DEFAULT SYSUTCDATETIME(),
        CONSTRAINT PK_Reviews PRIMARY KEY (ReviewId),
        CONSTRAINT UX_Reviews_Booking UNIQUE (BookingId),
        CONSTRAINT CK_Reviews_Rating CHECK (Rating BETWEEN 1 AND 5),
        CONSTRAINT FK_Reviews_Bookings FOREIGN KEY (BookingId) REFERENCES dbo.Bookings(BookingId) ON DELETE NO ACTION,
        CONSTRAINT FK_Reviews_Users FOREIGN KEY (UserId) REFERENCES dbo.Users(UserId) ON DELETE NO ACTION,
        CONSTRAINT FK_Reviews_Providers FOREIGN KEY (ProviderId) REFERENCES dbo.Providers(ProviderId) ON DELETE NO ACTION
    );
END
GO

IF NOT EXISTS (
    SELECT 1
    FROM sys.indexes
    WHERE name = N'IX_Reviews_Provider_Created'
      AND object_id = OBJECT_ID(N'dbo.Reviews')
)
BEGIN
    CREATE NONCLUSTERED INDEX IX_Reviews_Provider_Created
        ON dbo.Reviews (ProviderId, CreatedAt DESC);
END
GO
