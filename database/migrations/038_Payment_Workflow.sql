/* =============================================================================
   PetCare AI Hub - Migration 038: DOI CHIEU THANH TOAN, PHI PHAT SINH, LICH SU HO SO
   - Booking_Payments: trang thai (pending|confirmed|rejected|void), chi nhanh thu, ma giao dich.
   - Bookings.DepositForfeitLocked: doi/chuyen lich sat gio khong lam mat dieu kien mat coc.
   - Booking_Charges: phi phat sinh / giam gia. Record_Revisions: ban cu cua don thuoc, xet nghiem.
   - Idempotent.
   ============================================================================= */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO

IF COL_LENGTH('dbo.Booking_Payments', 'Status') IS NULL
  ALTER TABLE dbo.Booking_Payments ADD
    Status          VARCHAR(10)      NOT NULL CONSTRAINT DF_Payments_Status DEFAULT 'confirmed'
                    CONSTRAINT CK_Payments_Status CHECK (Status IN ('pending','confirmed','rejected','void')),
    ProviderId      VARCHAR(50)      NULL,
    Reference       NVARCHAR(100)    NULL,
    Note            NVARCHAR(300)    NULL,
    StatusReason    NVARCHAR(300)    NULL,
    DecidedAt       DATETIME2(0)     NULL,
    DecidedByUserId UNIQUEIDENTIFIER NULL;
GO

UPDATE p SET p.ProviderId = b.ProviderId
  FROM dbo.Booking_Payments p JOIN dbo.Bookings b ON b.BookingId = p.BookingId
 WHERE p.ProviderId IS NULL;
GO

IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Payments_Method' AND definition NOT LIKE '%transfer%')
  ALTER TABLE dbo.Booking_Payments DROP CONSTRAINT CK_Payments_Method;
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Payments_Method')
  ALTER TABLE dbo.Booking_Payments ADD CONSTRAINT CK_Payments_Method CHECK (Method IN ('online','cash','transfer','card'));
GO

/* Hoan tien co the tach theo chi nhanh da thu nen bo rang buoc "mot dong hoan"; viec chong hoan trung nam trong transaction khoa dong lich. */
IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_Payments_OneRefund' AND object_id = OBJECT_ID('dbo.Booking_Payments'))
  DROP INDEX UX_Payments_OneRefund ON dbo.Booking_Payments;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_Payments_OnePendingClaim' AND object_id = OBJECT_ID('dbo.Booking_Payments'))
  CREATE UNIQUE INDEX UX_Payments_OnePendingClaim ON dbo.Booking_Payments(BookingId) WHERE Status = 'pending' AND Kind <> 'refund';
GO

IF COL_LENGTH('dbo.Bookings', 'DepositForfeitLocked') IS NULL
  ALTER TABLE dbo.Bookings ADD DepositForfeitLocked BIT NOT NULL CONSTRAINT DF_Bookings_ForfeitLocked DEFAULT 0;
GO

IF OBJECT_ID('dbo.Booking_Charges', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Booking_Charges (
    ChargeId     UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Booking_Charges PRIMARY KEY,
    BookingId    UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Charges_Booking REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    Category     VARCHAR(10)      NOT NULL CONSTRAINT CK_Charges_Category CHECK (Category IN ('medicine','lab','vaccine','surcharge','discount')),
    Description  NVARCHAR(150)    NOT NULL,
    Quantity     INT              NOT NULL CONSTRAINT CK_Charges_Qty CHECK (Quantity BETWEEN 1 AND 999),
    UnitPriceVnd INT              NOT NULL CONSTRAINT CK_Charges_Price CHECK (UnitPriceVnd > 0),
    CreatedBy    UNIQUEIDENTIFIER NOT NULL,
    CreatedAt    DATETIME2(0)     NOT NULL,
    VoidedAt     DATETIME2(0)     NULL,
    VoidReason   NVARCHAR(300)    NULL
  );
  CREATE INDEX IX_Charges_Booking ON dbo.Booking_Charges(BookingId, CreatedAt);
END
GO

IF OBJECT_ID('dbo.Record_Revisions', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Record_Revisions (
    RevisionId  UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Record_Revisions PRIMARY KEY,
    BookingId   UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Revisions_Booking REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    Kind        VARCHAR(12)      NOT NULL CONSTRAINT CK_Revisions_Kind CHECK (Kind IN ('prescription','lab')),
    VetId       UNIQUEIDENTIFIER NOT NULL,
    ContentJson NVARCHAR(MAX)    NOT NULL,
    ReplacedAt  DATETIME2(0)     NOT NULL
  );
  CREATE INDEX IX_Revisions_Booking ON dbo.Record_Revisions(BookingId, ReplacedAt);
END
GO
