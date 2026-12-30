/* =============================================================================
   PetCare AI Hub - Migration 047: lich VANG MAT khong con giu gio cua thu cung
   - Tao lai UX_Bookings_Pet_Slot, loai ca 'cancelled' va 'no_show'.
   - Chay lai duoc: chi dung lai chi muc khi dieu kien loc chua co 'no_show'.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO
SET XACT_ABORT ON;
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes
               WHERE name = 'UX_Bookings_Pet_Slot' AND object_id = OBJECT_ID('dbo.Bookings')
                 AND filter_definition LIKE '%no_show%')
BEGIN
  BEGIN TRANSACTION;
  IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_Bookings_Pet_Slot' AND object_id = OBJECT_ID('dbo.Bookings'))
    DROP INDEX UX_Bookings_Pet_Slot ON dbo.Bookings;
  CREATE UNIQUE INDEX UX_Bookings_Pet_Slot ON dbo.Bookings (PetId, BookingDate, BookingTime)
    WHERE PetId IS NOT NULL AND Status <> 'cancelled' AND Status <> 'no_show';
  COMMIT TRANSACTION;
END
GO
