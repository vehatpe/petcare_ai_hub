/* 026_Slot_Grid_90.sql - SLOT-0: doi luoi 8 khung cu sang 6 khung x 90 phut cho lich lam viec.
   Khung moi: 07:00, 08:30, 10:00 (sang) va 14:00, 15:30, 17:00 (chieu). Khung 19:30 bi bo.
   Anh xa (khung moi <- khung cu): 07:00<-08:30 | 08:30<-08:30,09:30 | 10:00<-09:30,10:30 | 14:00<-14:00 | 15:30<-15:30,16:30 | 17:00<-16:30,18:00.
   Quy tac: khung moi CO MAT neu co IT NHAT MOT khung cu tuong ung co mat (SELECT DISTINCT tren phep noi voi bang anh xa).
     - ProviderSchedules, Vet_Schedules: danh sach khung MO -> khung moi mo neu co >= 1 khung cu tuong ung dang mo.
     - ProviderDayOffSlots (ngay ngoai le Mode='custom': cac khung MO rieng cua ngay do): cung quy tac "mo".
     - Vet_AbsenceSlots (bac si vang theo khung): danh sach khung DONG -> khung moi dong neu co >= 1 khung cu tuong ung dang dong
       (bao thu: thua dong con hon mo nham).
     - Co so ScheduleCustom = 0 va Vet_Absences.Mode = 'closed' khong co dong khung nen khong bi dung toi.
   Phep anh xa KHONG idempotent neu chay lai, nen moi bang duoc bao ve bang dau hieu da ap dung: rang buoc CK_<Bang>_SlotTime6.
   Moi bang nam trong MOT khoi BEGIN TRAN ... COMMIT (anh xa + doi rang buoc); chi chay khi rang buoc moi chua ton tai.
   Lich hen (Bookings.BookingTime) KHONG bi dung toi: lich o gio cu van doc/huy/xac nhan/hoan tat binh thuong.
   Khong sua migration 001-025. Bang anh xa o day phai khop utils/time-slots.js (LEGACY_SLOT_MAP); test slot-grid.test.js doi chieu. */

/* Batch 1: ProviderSchedules (lich tuan co so; danh sach khung mo) */
IF OBJECT_ID('dbo.ProviderSchedules', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_ProviderSchedules_SlotTime6' AND parent_object_id = OBJECT_ID('dbo.ProviderSchedules'))
BEGIN
  BEGIN TRY
    BEGIN TRAN;
    SELECT DISTINCT s.ProviderId, s.Weekday, m.NewTime AS SlotTime
    INTO #slot6_ProviderSchedules
    FROM dbo.ProviderSchedules AS s
    JOIN (VALUES ('07:00','08:30'),('08:30','08:30'),('08:30','09:30'),('10:00','09:30'),('10:00','10:30'),('14:00','14:00'),('15:30','15:30'),('15:30','16:30'),('17:00','16:30'),('17:00','18:00')) AS m(NewTime, OldTime) ON m.OldTime = s.SlotTime;
    DELETE FROM dbo.ProviderSchedules;
    INSERT INTO dbo.ProviderSchedules (ProviderId, Weekday, SlotTime) SELECT ProviderId, Weekday, SlotTime FROM #slot6_ProviderSchedules;
    DROP TABLE #slot6_ProviderSchedules;
    ALTER TABLE dbo.ProviderSchedules ADD CONSTRAINT CK_ProviderSchedules_SlotTime6 CHECK (SlotTime IN ('07:00','08:30','10:00','14:00','15:30','17:00'));
    COMMIT;
  END TRY
  BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK;
    THROW;
  END CATCH
END
GO

/* Batch 2: ProviderDayOffSlots (ngay ngoai le custom; danh sach khung mo rieng) */
IF OBJECT_ID('dbo.ProviderDayOffSlots', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_ProviderDayOffSlots_SlotTime6' AND parent_object_id = OBJECT_ID('dbo.ProviderDayOffSlots'))
BEGIN
  BEGIN TRY
    BEGIN TRAN;
    SELECT DISTINCT s.DayOffId, m.NewTime AS SlotTime
    INTO #slot6_ProviderDayOffSlots
    FROM dbo.ProviderDayOffSlots AS s
    JOIN (VALUES ('07:00','08:30'),('08:30','08:30'),('08:30','09:30'),('10:00','09:30'),('10:00','10:30'),('14:00','14:00'),('15:30','15:30'),('15:30','16:30'),('17:00','16:30'),('17:00','18:00')) AS m(NewTime, OldTime) ON m.OldTime = s.SlotTime;
    DELETE FROM dbo.ProviderDayOffSlots;
    INSERT INTO dbo.ProviderDayOffSlots (DayOffId, SlotTime) SELECT DayOffId, SlotTime FROM #slot6_ProviderDayOffSlots;
    DROP TABLE #slot6_ProviderDayOffSlots;
    ALTER TABLE dbo.ProviderDayOffSlots ADD CONSTRAINT CK_ProviderDayOffSlots_SlotTime6 CHECK (SlotTime IN ('07:00','08:30','10:00','14:00','15:30','17:00'));
    COMMIT;
  END TRY
  BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK;
    THROW;
  END CATCH
END
GO

/* Batch 3: Vet_Schedules (lich tuan bac si; bo CK_VetSchedules_SlotTime cu chua 8 gio, thay bang 6 gio moi) */
IF OBJECT_ID('dbo.Vet_Schedules', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_VetSchedules_SlotTime6' AND parent_object_id = OBJECT_ID('dbo.Vet_Schedules'))
BEGIN
  BEGIN TRY
    BEGIN TRAN;
    IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_VetSchedules_SlotTime' AND parent_object_id = OBJECT_ID('dbo.Vet_Schedules'))
      ALTER TABLE dbo.Vet_Schedules DROP CONSTRAINT CK_VetSchedules_SlotTime;
    SELECT DISTINCT s.VetId, s.ProviderId, s.Weekday, m.NewTime AS SlotTime
    INTO #slot6_Vet_Schedules
    FROM dbo.Vet_Schedules AS s
    JOIN (VALUES ('07:00','08:30'),('08:30','08:30'),('08:30','09:30'),('10:00','09:30'),('10:00','10:30'),('14:00','14:00'),('15:30','15:30'),('15:30','16:30'),('17:00','16:30'),('17:00','18:00')) AS m(NewTime, OldTime) ON m.OldTime = s.SlotTime;
    DELETE FROM dbo.Vet_Schedules;
    INSERT INTO dbo.Vet_Schedules (VetId, ProviderId, Weekday, SlotTime) SELECT VetId, ProviderId, Weekday, SlotTime FROM #slot6_Vet_Schedules;
    DROP TABLE #slot6_Vet_Schedules;
    ALTER TABLE dbo.Vet_Schedules ADD CONSTRAINT CK_VetSchedules_SlotTime6 CHECK (SlotTime IN ('07:00','08:30','10:00','14:00','15:30','17:00'));
    COMMIT;
  END TRY
  BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK;
    THROW;
  END CATCH
END
GO

/* Batch 4: Vet_AbsenceSlots (bac si vang theo khung; danh sach khung dong) */
IF OBJECT_ID('dbo.Vet_AbsenceSlots', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_VetAbsenceSlots_SlotTime6' AND parent_object_id = OBJECT_ID('dbo.Vet_AbsenceSlots'))
BEGIN
  BEGIN TRY
    BEGIN TRAN;
    SELECT DISTINCT s.AbsenceId, m.NewTime AS SlotTime
    INTO #slot6_Vet_AbsenceSlots
    FROM dbo.Vet_AbsenceSlots AS s
    JOIN (VALUES ('07:00','08:30'),('08:30','08:30'),('08:30','09:30'),('10:00','09:30'),('10:00','10:30'),('14:00','14:00'),('15:30','15:30'),('15:30','16:30'),('17:00','16:30'),('17:00','18:00')) AS m(NewTime, OldTime) ON m.OldTime = s.SlotTime;
    DELETE FROM dbo.Vet_AbsenceSlots;
    INSERT INTO dbo.Vet_AbsenceSlots (AbsenceId, SlotTime) SELECT AbsenceId, SlotTime FROM #slot6_Vet_AbsenceSlots;
    DROP TABLE #slot6_Vet_AbsenceSlots;
    ALTER TABLE dbo.Vet_AbsenceSlots ADD CONSTRAINT CK_VetAbsenceSlots_SlotTime6 CHECK (SlotTime IN ('07:00','08:30','10:00','14:00','15:30','17:00'));
    COMMIT;
  END TRY
  BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK;
    THROW;
  END CATCH
END
GO
