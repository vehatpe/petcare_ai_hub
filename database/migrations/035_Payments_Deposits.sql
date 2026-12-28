/* =============================================================================
   PetCare AI Hub - Migration 035: THANH TOAN, DAT COC, HOAN TIEN
   - Services.DepositPercent: % dat coc co so tu dat (0 = khong can coc).
   - Bookings.DepositVnd: so tien coc chot tai thoi diem dat lich.
   - Booking_Payments: so cai thu/hoan (chi them dong). Hoa don suy ra tu lich + so cai.
   - Idempotent.
   ============================================================================= */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF COL_LENGTH('dbo.Services', 'DepositPercent') IS NULL
  ALTER TABLE dbo.Services ADD DepositPercent INT NOT NULL CONSTRAINT DF_Services_DepositPercent DEFAULT 0
    CONSTRAINT CK_Services_DepositPercent CHECK (DepositPercent BETWEEN 0 AND 100);
GO

IF COL_LENGTH('dbo.Bookings', 'DepositVnd') IS NULL
  ALTER TABLE dbo.Bookings ADD DepositVnd INT NOT NULL CONSTRAINT DF_Bookings_DepositVnd DEFAULT 0;
GO

IF OBJECT_ID(N'dbo.Booking_Payments', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.Booking_Payments (
    PaymentId   UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_BookingPayments PRIMARY KEY,
    BookingId   UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Payments_Booking REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    Kind        VARCHAR(10)  NOT NULL CONSTRAINT CK_Payments_Kind CHECK (Kind IN ('deposit','balance','refund')),
    Method      VARCHAR(10)  NOT NULL CONSTRAINT CK_Payments_Method CHECK (Method IN ('online','cash')),
    AmountVnd   INT          NOT NULL CONSTRAINT CK_Payments_Amount CHECK (AmountVnd > 0),
    ActorUserId UNIQUEIDENTIFIER NULL,
    CreatedAt   DATETIME2(0) NOT NULL
  );
  CREATE INDEX IX_Payments_Booking ON dbo.Booking_Payments(BookingId, CreatedAt);
  -- Moi lich toi da mot dong hoan tien (chong hoan hai lan).
  CREATE UNIQUE INDEX UX_Payments_OneRefund ON dbo.Booking_Payments(BookingId) WHERE Kind = 'refund';
END
GO
