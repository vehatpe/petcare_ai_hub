/* 016_Vet_Schedule_Mode.sql — B2: Che do lich bac si (theo co so / rieng) + chi muc PreferredVetId + chi muc Vet_Absences */

IF COL_LENGTH('dbo.Vet_Facilities', 'ScheduleCustom') IS NULL
BEGIN
  ALTER TABLE dbo.Vet_Facilities
    ADD ScheduleCustom BIT NOT NULL CONSTRAINT DF_VetFacilities_ScheduleCustom DEFAULT 0;
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Bookings_PreferredVet' AND object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  CREATE INDEX IX_Bookings_PreferredVet
    ON dbo.Bookings (PreferredVetId, BookingDate, BookingTime)
    WHERE PreferredVetId IS NOT NULL;
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_VetAbsences_Vet' AND object_id = OBJECT_ID('dbo.Vet_Absences'))
BEGIN
  CREATE INDEX IX_VetAbsences_Vet
    ON dbo.Vet_Absences (VetId, FromDate, ToDate);
END
GO
