-- Đơn thuốc, kết quả xét nghiệm và tệp đính kèm mà bác sĩ gửi cho chủ nuôi, gắn theo lịch hẹn.
SET XACT_ABORT ON;
GO

IF OBJECT_ID('dbo.Prescription_Items', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Prescription_Items (
    ItemId     UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Prescription_Items PRIMARY KEY,
    BookingId  UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Rx_Booking REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    VetId      UNIQUEIDENTIFIER NOT NULL,
    SortOrder  INT NOT NULL,
    DrugName   NVARCHAR(150) NOT NULL,
    Dosage     NVARCHAR(100) NOT NULL,
    Frequency  NVARCHAR(100) NOT NULL,
    Days       INT NULL CONSTRAINT CK_Rx_Days CHECK (Days IS NULL OR Days BETWEEN 1 AND 365),
    Note       NVARCHAR(300) NULL,
    CreatedAt  DATETIME2 NOT NULL CONSTRAINT DF_Rx_Created DEFAULT SYSUTCDATETIME()
  );
  CREATE INDEX IX_Rx_Booking ON dbo.Prescription_Items(BookingId, SortOrder);
END
GO

IF OBJECT_ID('dbo.Lab_Results', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Lab_Results (
    ResultId   UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Lab_Results PRIMARY KEY,
    BookingId  UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Lab_Booking REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    VetId      UNIQUEIDENTIFIER NOT NULL,
    SortOrder  INT NOT NULL,
    TestName   NVARCHAR(150) NOT NULL,
    Indicator  NVARCHAR(100) NOT NULL,
    Value      NVARCHAR(100) NOT NULL,
    Unit       NVARCHAR(40) NULL,
    RefRange   NVARCHAR(100) NULL,
    Note       NVARCHAR(300) NULL,
    CreatedAt  DATETIME2 NOT NULL CONSTRAINT DF_Lab_Created DEFAULT SYSUTCDATETIME()
  );
  CREATE INDEX IX_Lab_Booking ON dbo.Lab_Results(BookingId, SortOrder);
END
GO

IF OBJECT_ID('dbo.Booking_Attachments', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Booking_Attachments (
    AttachmentId UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Booking_Attachments PRIMARY KEY,
    BookingId    UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Att_Booking REFERENCES dbo.Bookings(BookingId) ON DELETE CASCADE,
    UploadedBy   UNIQUEIDENTIFIER NOT NULL,
    Title        NVARCHAR(150) NOT NULL,
    FileKey      NVARCHAR(260) NOT NULL,
    Mime         VARCHAR(60) NOT NULL,
    SizeBytes    INT NOT NULL,
    CreatedAt    DATETIME2 NOT NULL CONSTRAINT DF_Att_Created DEFAULT SYSUTCDATETIME()
  );
  CREATE INDEX IX_Att_Booking ON dbo.Booking_Attachments(BookingId, CreatedAt);
END
GO
