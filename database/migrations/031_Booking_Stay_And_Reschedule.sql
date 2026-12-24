/* Giai doan 3: ngay tra thu cung; NULL giu lich cu. Don vi ton kho = dem / dich vu.
   Cho phep nhat ky doi lich cung co so neu khung thay doi. Khong sua migrations cu. */
IF COL_LENGTH('dbo.Bookings', 'StayCheckoutDate') IS NULL
  ALTER TABLE dbo.Bookings ADD StayCheckoutDate DATE NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Bookings_StayCheckout' AND parent_object_id = OBJECT_ID('dbo.Bookings'))
  ALTER TABLE dbo.Bookings WITH CHECK ADD CONSTRAINT CK_Bookings_StayCheckout
    CHECK (StayCheckoutDate IS NULL OR DATEDIFF(DAY, BookingDate, StayCheckoutDate) BETWEEN 1 AND 30);
GO
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_BookingTransfers_Diff' AND parent_object_id = OBJECT_ID('dbo.Booking_Transfers'))
  ALTER TABLE dbo.Booking_Transfers DROP CONSTRAINT CK_BookingTransfers_Diff;
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_BookingTransfers_Changed' AND parent_object_id = OBJECT_ID('dbo.Booking_Transfers'))
  ALTER TABLE dbo.Booking_Transfers WITH CHECK ADD CONSTRAINT CK_BookingTransfers_Changed
    CHECK (FromProviderId <> ToProviderId OR FromDate <> ToDate OR FromTime <> ToTime);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Bookings_Stay' AND object_id = OBJECT_ID('dbo.Bookings'))
  CREATE INDEX IX_Bookings_Stay ON dbo.Bookings(ServiceId, BookingDate, StayCheckoutDate) INCLUDE (Status, PetId);
GO

IF COL_LENGTH('dbo.Bookings','QueueEnteredAt') IS NULL
  ALTER TABLE dbo.Bookings ADD QueueEnteredAt DATETIME2(3) NULL;
GO
