/* PetCare AI Hub - Migration 044: DE XUAT DOI GIO. Idempotent. */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO

IF OBJECT_ID('dbo.Reschedule_Proposals', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Reschedule_Proposals (
    ProposalId  UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Reschedule_Proposals PRIMARY KEY,
    BookingId   UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Proposals_Booking REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    NewDate     DATE             NOT NULL,
    NewTime     VARCHAR(5)       NOT NULL,
    Reason      NVARCHAR(300)    NOT NULL,
    Status      VARCHAR(10)      NOT NULL CONSTRAINT CK_Proposals_Status CHECK (Status IN ('pending','accepted','declined','expired','cancelled')),
    CreatedAt   DATETIME2(0)     NOT NULL,
    DecidedAt   DATETIME2(0)     NULL
  );
  CREATE UNIQUE INDEX UX_Proposals_OnePending ON dbo.Reschedule_Proposals(BookingId) WHERE Status = 'pending';
END
GO
