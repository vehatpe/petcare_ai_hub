/* =============================================================================
   PetCare AI Hub - Migration 024: BOOKING SYSTEM CANCEL (R3 lich pending het han)
   - CK_Bookings_Cancel_Pair: cho phep CancelledBy = 'system' (he thong tu huy lich pending qua han xac nhan).
     Cac nhanh ghep cap con lai GIU NGUYEN dinh nghia o migration 007 (khong noi long dieu kien nao khac).
   - Cot CancelledBy VARCHAR(10) du cho 'system' (6 ky tu), khong doi cot.
   - IX_Bookings_Pending_Expiry: chi muc loc (Status, CreatedAt) INCLUDE (BookingDate, BookingTime)
     WHERE Status = 'pending', phuc vu job quet lich pending het han.
   - Re-runnable (idempotent), moi lenh DDL o batch GO rieng.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

/* Batch 1: go rang buoc cu (neu co) */
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Bookings_Cancel_Pair' AND parent_object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
    ALTER TABLE dbo.Bookings DROP CONSTRAINT CK_Bookings_Cancel_Pair;
END
GO

/* Batch 2: tao lai rang buoc, them 'system' vao CancelledBy */
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Bookings_Cancel_Pair' AND parent_object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
    ALTER TABLE dbo.Bookings ADD CONSTRAINT CK_Bookings_Cancel_Pair CHECK (
        (CancelledBy IS NULL OR CancelledBy IN ('customer', 'provider', 'system'))
        AND
        (
            (Status = 'cancelled' AND CancelledBy IS NOT NULL AND CancelledAt IS NOT NULL)
            OR
            (Status <> 'cancelled' AND CancelledBy IS NULL AND CancelledAt IS NULL AND CancelReason IS NULL)
        )
    );
END
GO

/* Batch 3: chi muc loc cho job quet lich pending het han (can QUOTED_IDENTIFIER ON, da bat o tren) */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Bookings_Pending_Expiry' AND object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
    CREATE NONCLUSTERED INDEX IX_Bookings_Pending_Expiry
        ON dbo.Bookings (Status, CreatedAt)
        INCLUDE (BookingDate, BookingTime)
        WHERE Status = 'pending';
END
GO
