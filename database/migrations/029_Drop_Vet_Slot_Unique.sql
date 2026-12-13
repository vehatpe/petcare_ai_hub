/* =============================================================================
   PetCare AI Hub - Migration 029: BO RANG BUOC "MOT BAC SI - MOT KHUNG" (SLOT-B)
   - Mo hinh moi: mot bac si co quy 90 phut MOI khung, nhieu lich cong don theo thoi luong dich vu (kham 45 + kham 45 = 90).
     Chi muc duy nhat UX_Bookings_Vet_GlobalSlot (015) dung 1 lich/khung nen phai BO.
   - LUA CHON (ghi ro): KHONG tao lai chi muc cung cot. Truy van cong don phut cua bac si dung
     IX_Bookings_Slot_Vet (028, loc VetId IS NOT NULL) va chi muc moi IX_Bookings_Slot_PreferredVet (loc PreferredVetId IS NOT NULL),
     vi bac si giu cho = COALESCE(VetId, PreferredVetId) va hai chi muc 028 chi phu VetId.
   - KHONG dung UX_Bookings_Pet_Slot (mot thu cung mot khung - giu nguyen).
   - Re-runnable (idempotent), moi lenh DDL o batch GO rieng (chi muc loc can QUOTED_IDENTIFIER ON).
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

/* Batch 1: bo chi muc duy nhat bac si - khung */
IF EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_Bookings_Vet_GlobalSlot' AND object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  DROP INDEX UX_Bookings_Vet_GlobalSlot ON dbo.Bookings;
END
GO

/* Batch 2: chi muc loc cho bac si DE NGHI (chua gan) */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Bookings_Slot_PreferredVet' AND object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  CREATE NONCLUSTERED INDEX IX_Bookings_Slot_PreferredVet
    ON dbo.Bookings (PreferredVetId, BookingDate, BookingTime)
    INCLUDE (DurationMinutes, Status, CreatedAt)
    WHERE PreferredVetId IS NOT NULL;
END
GO
