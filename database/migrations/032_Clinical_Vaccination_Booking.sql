/* Lien ket mui tiem do bac si ghi voi lich hen; cac ban ghi cu/tu khai giu NULL. */
IF COL_LENGTH('dbo.Vaccinations','BookingId') IS NULL
  ALTER TABLE dbo.Vaccinations ADD BookingId UNIQUEIDENTIFIER NULL;
GO
IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name='FK_Vaccinations_Booking')
  ALTER TABLE dbo.Vaccinations WITH CHECK ADD CONSTRAINT FK_Vaccinations_Booking FOREIGN KEY (BookingId) REFERENCES dbo.Bookings(BookingId);
GO
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name='CK_Vaccinations_BookingSource')
  ALTER TABLE dbo.Vaccinations WITH CHECK ADD CONSTRAINT CK_Vaccinations_BookingSource CHECK (BookingId IS NULL OR Source='clinic');
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name='UX_Vaccinations_Booking_Dose' AND object_id=OBJECT_ID('dbo.Vaccinations'))
  CREATE UNIQUE INDEX UX_Vaccinations_Booking_Dose ON dbo.Vaccinations(BookingId,VaccineName,AdministeredOn) WHERE BookingId IS NOT NULL;
GO
