/* 017_Booking_Transfers.sql — B3c: lich su chuyen lich hen sang chi nhanh khac trong cung chuoi */

IF OBJECT_ID('dbo.Booking_Transfers', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Booking_Transfers (
    TransferId     UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_BookingTransfers_Id DEFAULT NEWID(),
    BookingId      UNIQUEIDENTIFIER NOT NULL,
    FromProviderId VARCHAR(50)      NOT NULL,
    ToProviderId   VARCHAR(50)      NOT NULL,
    FromServiceId  VARCHAR(50)      NOT NULL,
    ToServiceId    VARCHAR(50)      NOT NULL,
    FromDate       DATE             NOT NULL,
    FromTime       CHAR(5)          NOT NULL,
    ToDate         DATE             NOT NULL,
    ToTime         CHAR(5)          NOT NULL,
    FromPriceVnd   INT              NOT NULL,
    ToPriceVnd     INT              NOT NULL,
    ActorUserId    UNIQUEIDENTIFIER NOT NULL,
    CreatedAt      DATETIME2(3)     NOT NULL CONSTRAINT DF_BookingTransfers_CreatedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Booking_Transfers PRIMARY KEY (TransferId),
    -- Bookings chi co mot duong xep tang toi bang nay (Bookings khong la dich cua cascade nao) nen CASCADE an toan.
    CONSTRAINT FK_BookingTransfers_Booking      FOREIGN KEY (BookingId)      REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    CONSTRAINT FK_BookingTransfers_FromProvider FOREIGN KEY (FromProviderId) REFERENCES dbo.Providers(ProviderId),
    CONSTRAINT FK_BookingTransfers_ToProvider   FOREIGN KEY (ToProviderId)   REFERENCES dbo.Providers(ProviderId),
    CONSTRAINT FK_BookingTransfers_FromService  FOREIGN KEY (FromServiceId)  REFERENCES dbo.Services(ServiceId),
    CONSTRAINT FK_BookingTransfers_ToService    FOREIGN KEY (ToServiceId)    REFERENCES dbo.Services(ServiceId),
    CONSTRAINT FK_BookingTransfers_Actor        FOREIGN KEY (ActorUserId)    REFERENCES dbo.Users(UserId),
    CONSTRAINT CK_BookingTransfers_Diff CHECK (FromProviderId <> ToProviderId)
  );
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_BookingTransfers_Booking' AND object_id = OBJECT_ID('dbo.Booking_Transfers'))
BEGIN
  CREATE INDEX IX_BookingTransfers_Booking ON dbo.Booking_Transfers (BookingId, CreatedAt);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_BookingTransfers_To' AND object_id = OBJECT_ID('dbo.Booking_Transfers'))
BEGIN
  CREATE INDEX IX_BookingTransfers_To ON dbo.Booking_Transfers (ToProviderId, CreatedAt);
END
GO
