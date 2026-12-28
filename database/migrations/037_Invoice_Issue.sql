-- Hóa đơn chỉ phát hành khi cơ sở xác nhận; lưu thời điểm phát hành (dùng làm ngày hóa đơn).
SET XACT_ABORT ON;
GO

IF COL_LENGTH('dbo.Bookings', 'InvoiceIssuedAt') IS NULL
  ALTER TABLE dbo.Bookings ADD InvoiceIssuedAt DATETIME2(3) NULL;
GO
