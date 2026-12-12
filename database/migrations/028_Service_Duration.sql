/* =============================================================================
   PetCare AI Hub - Migration 028: SERVICE DURATION (SLOT-A: nen tang khung gio co ngan sach phut)
   - Services.DurationMinutes INT NOT NULL DEFAULT 30, CK_Services_DurationMinutes (5..90, boi cua 5).
     Goi y chu du an: medical = 45 phut, grooming = 30 phut, hotel bo qua thoi luong (giu mac dinh 30, he thong khong dung).
   - Bookings.DurationMinutes INT NOT NULL DEFAULT 30: BAN CHUP thoi luong luc dat, de doi thoi luong dich vu ve sau
     khong lam lech ngan sach cua lich cu. Cung CK 5..90, boi cua 5.
   - IX_Bookings_Slot_Service (ProviderId, ServiceId, BookingDate, BookingTime) INCLUDE (DurationMinutes, Status, CreatedAt)
     va IX_Bookings_Slot_Vet (VetId, BookingDate, BookingTime) INCLUDE (DurationMinutes, Status, CreatedAt) WHERE VetId IS NOT NULL:
     phuc vu cong don phut theo khung (can QUOTED_IDENTIFIER ON cho chi muc loc).
   - Du lieu ban dau (CHI chay MOT LAN, ngay trong batch them cot Services.DurationMinutes / Bookings.DurationMinutes):
       Services: Category = 'medical' -> 45 (cac loai khac giu 30);
       Bookings: lich hien co lay thoi luong cua dich vu tuong ung luc migrate (ban chup khoi dau).
     Chay lai migration khong ghi de gia tri do nha cung cap da chinh sau do (cot da co thi bo qua).
   - KHONG bo UX_Bookings_Vet_GlobalSlot o migration nay: SLOT-B bo cung luc doi hanh vi dat lich/gan bac si.
     Dat lich van chua doi: cot moi chua duoc ung dung doc/ghi ngoai CRUD dich vu cho toi SLOT-B.
   - Re-runnable (idempotent), moi lenh DDL o batch GO rieng (cot phai ton tai truoc khi chi muc/rang buoc duoc bien dich).
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

/* Batch 1: Services.DurationMinutes (+ dat 45 phut cho medical dung MOT lan khi vua them cot) */
IF COL_LENGTH('dbo.Services', 'DurationMinutes') IS NULL
BEGIN
  ALTER TABLE dbo.Services
    ADD DurationMinutes INT NOT NULL CONSTRAINT DF_Services_DurationMinutes DEFAULT 30;
END
GO

/* Batch 2: CK_Services_DurationMinutes */
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Services_DurationMinutes' AND parent_object_id = OBJECT_ID('dbo.Services'))
BEGIN
  ALTER TABLE dbo.Services WITH CHECK
    ADD CONSTRAINT CK_Services_DurationMinutes CHECK (DurationMinutes BETWEEN 5 AND 90 AND DurationMinutes % 5 = 0);
END
GO

/* Batch 3: Bookings.DurationMinutes */
IF COL_LENGTH('dbo.Bookings', 'DurationMinutes') IS NULL
BEGIN
  ALTER TABLE dbo.Bookings
    ADD DurationMinutes INT NOT NULL CONSTRAINT DF_Bookings_DurationMinutes DEFAULT 30;
END
GO

/* Batch 4: CK_Bookings_DurationMinutes */
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Bookings_DurationMinutes' AND parent_object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  ALTER TABLE dbo.Bookings WITH CHECK
    ADD CONSTRAINT CK_Bookings_DurationMinutes CHECK (DurationMinutes BETWEEN 5 AND 90 AND DurationMinutes % 5 = 0);
END
GO

/* Batch 5: du lieu ban dau MOT LAN. Dau hieu 'chua ap dung': chi muc IX_Bookings_Slot_Service chua ton tai (no duoc tao o batch 6,
   SAU batch nay; neu migration dung giua chung thi lan chay lai van ap dung dung mot lan). */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Bookings_Slot_Service' AND object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  BEGIN TRY
    BEGIN TRAN;
    EXEC sp_executesql N'UPDATE dbo.Services SET DurationMinutes = 45 WHERE Category = ''medical'' AND DurationMinutes = 30;';
    EXEC sp_executesql N'UPDATE b SET b.DurationMinutes = s.DurationMinutes FROM dbo.Bookings AS b JOIN dbo.Services AS s ON s.ServiceId = b.ServiceId;';
    COMMIT;
  END TRY
  BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK;
    THROW;
  END CATCH
END
GO

/* Batch 6: IX_Bookings_Slot_Service */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Bookings_Slot_Service' AND object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  CREATE NONCLUSTERED INDEX IX_Bookings_Slot_Service
    ON dbo.Bookings (ProviderId, ServiceId, BookingDate, BookingTime)
    INCLUDE (DurationMinutes, Status, CreatedAt);
END
GO

/* Batch 7: IX_Bookings_Slot_Vet (chi muc loc: can QUOTED_IDENTIFIER ON) */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Bookings_Slot_Vet' AND object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  CREATE NONCLUSTERED INDEX IX_Bookings_Slot_Vet
    ON dbo.Bookings (VetId, BookingDate, BookingTime)
    INCLUDE (DurationMinutes, Status, CreatedAt)
    WHERE VetId IS NOT NULL;
END
GO
