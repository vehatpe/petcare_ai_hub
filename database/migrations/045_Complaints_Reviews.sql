/* PetCare AI Hub - Migration 045: KHIEU NAI VA DANH GIA. Idempotent. */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO

IF OBJECT_ID('dbo.Complaints', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Complaints (
    ComplaintId UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Complaints PRIMARY KEY,
    BookingId   UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Complaints_Booking REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    Kind        VARCHAR(8)       NOT NULL CONSTRAINT CK_Complaints_Kind CHECK (Kind IN ('no_show','charge')),
    Content     NVARCHAR(500)    NOT NULL,
    Status      VARCHAR(10)      NOT NULL CONSTRAINT CK_Complaints_Status CHECK (Status IN ('open','answered','escalated','closed')),
    Reply       NVARCHAR(500)    NULL,
    OfferVnd    INT              NULL,
    RepliedAt   DATETIME2(0)     NULL,
    Resolution  VARCHAR(8)       NULL,
    RefundVnd   INT              NULL,
    AdminNote   NVARCHAR(500)    NULL,
    CreatedAt   DATETIME2(0)     NOT NULL,
    ResolvedAt  DATETIME2(0)     NULL
  );
  CREATE UNIQUE INDEX UX_Complaints_Once ON dbo.Complaints(BookingId, Kind);
END
GO
IF COL_LENGTH('dbo.Booking_Charges', 'Consent') IS NULL
  ALTER TABLE dbo.Booking_Charges ADD Consent VARCHAR(10) NULL;
GO
IF COL_LENGTH('dbo.Reviews', 'Reply') IS NULL
  ALTER TABLE dbo.Reviews ADD Reply NVARCHAR(500) NULL, RepliedAt DATETIME2(0) NULL, HiddenAt DATETIME2(0) NULL, HiddenReason NVARCHAR(300) NULL;
GO
