-- Đơn thuốc có số lượng cấp và đường dùng, xét nghiệm dạng số đo/nhận xét, bảng giá thuốc của cơ sở (không quản lý kho).
SET XACT_ABORT ON;
GO

IF COL_LENGTH('dbo.Prescription_Items', 'Quantity') IS NULL
  ALTER TABLE dbo.Prescription_Items ADD
    Quantity INT NULL CONSTRAINT CK_Rx_Quantity CHECK (Quantity IS NULL OR Quantity BETWEEN 1 AND 999),
    Unit     NVARCHAR(20) NULL,
    Route    VARCHAR(10) NULL CONSTRAINT CK_Rx_Route CHECK (Route IS NULL OR Route IN ('oral','topical','drops','injection','other'));
GO

IF COL_LENGTH('dbo.Lab_Results', 'Kind') IS NULL
  ALTER TABLE dbo.Lab_Results ADD
    Kind VARCHAR(8) NOT NULL CONSTRAINT DF_Lab_Kind DEFAULT 'measure' CONSTRAINT CK_Lab_Kind CHECK (Kind IN ('measure','comment')),
    Flag VARCHAR(8) NULL CONSTRAINT CK_Lab_Flag CHECK (Flag IS NULL OR Flag IN ('normal','high','low','abnormal'));
GO

IF OBJECT_ID('dbo.Provider_Drugs', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Provider_Drugs (
    DrugId     UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Provider_Drugs PRIMARY KEY,
    ProviderId VARCHAR(50)      NOT NULL,
    Name       NVARCHAR(150)    NOT NULL,
    Unit       NVARCHAR(20)     NOT NULL,
    PriceVnd   INT              NOT NULL CONSTRAINT CK_Drug_Price CHECK (PriceVnd > 0),
    IsActive   BIT              NOT NULL CONSTRAINT DF_Drug_Active DEFAULT 1,
    CreatedAt  DATETIME2(0)     NOT NULL CONSTRAINT DF_Drug_Created DEFAULT SYSUTCDATETIME()
  );
  CREATE UNIQUE INDEX UX_Drug_Name ON dbo.Provider_Drugs(ProviderId, Name, Unit) WHERE IsActive = 1;
END
GO
