/* =============================================================================
   PetCare AI Hub - Migration 039: PHIEU CHUYEN TIEN THU HO GIUA CAC CHI NHANH
   - Phieu khong bi xoa; 'cancelled' = tinh lai nen khong con hieu luc. Idempotent.
   ============================================================================= */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO

IF OBJECT_ID('dbo.Branch_Transfers', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Branch_Transfers (
    TransferId     UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Branch_Transfers PRIMARY KEY,
    BookingId      UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Transfers_Booking REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    FromProviderId VARCHAR(50)      NOT NULL,
    ToProviderId   VARCHAR(50)      NOT NULL,
    AmountVnd      INT              NOT NULL CONSTRAINT CK_Transfers_Amount CHECK (AmountVnd > 0),
    Status         VARCHAR(10)      NOT NULL CONSTRAINT CK_Transfers_Status CHECK (Status IN ('pending','sent','received','cancelled')),
    Method         VARCHAR(10)      NULL,
    Reference      NVARCHAR(100)    NULL,
    RejectReason   NVARCHAR(300)    NULL,
    CreatedAt      DATETIME2(0)     NOT NULL,
    SentAt         DATETIME2(0)     NULL,
    ReceivedAt     DATETIME2(0)     NULL
  );
  CREATE UNIQUE INDEX UX_Transfers_OnePending ON dbo.Branch_Transfers(BookingId, FromProviderId, ToProviderId) WHERE Status = 'pending';
  CREATE INDEX IX_Transfers_From ON dbo.Branch_Transfers(FromProviderId, Status);
  CREATE INDEX IX_Transfers_To ON dbo.Branch_Transfers(ToProviderId, Status);
END
GO
