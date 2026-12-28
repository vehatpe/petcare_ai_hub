/* =============================================================================
   PetCare AI Hub - Migration 034: BOOKING STAY HOURS (LUU TRU THEO GIO TRONG NGAY)
   - Them cot StayHours INT NULL vao dbo.Bookings cho dich vu luu tru theo gio (1..12 gio).
   - Rang buoc loai tru lan nhau voi StayCheckoutDate (luu tru qua dem).
   - Idempotent, khong sua migrations cu, giu nguyen du lieu cu.
   ============================================================================= */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF COL_LENGTH('dbo.Bookings', 'StayHours') IS NULL
BEGIN
  ALTER TABLE dbo.Bookings ADD StayHours INT NULL;
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Bookings_StayHours' AND parent_object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  ALTER TABLE dbo.Bookings WITH CHECK ADD CONSTRAINT CK_Bookings_StayHours
    CHECK (StayHours IS NULL OR (StayHours BETWEEN 1 AND 12 AND StayCheckoutDate IS NULL));
END
GO
