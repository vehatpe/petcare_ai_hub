/* =============================================================================
   PetCare AI Hub - Migration 030: HINH THUC LAM VIEC CUA BAC SI (full_time / shift)
   - Vet_Facilities.RequestedWorkMode: nguyen vong luc bac si xin lien ket (mac dinh 'shift').
   - Vet_Facilities.WorkMode: hinh thuc DA CHOT khi lien ket 'active' ('full_time' | 'shift'); NULL khi chua duyet / khong con hieu luc.
   - Quy uoc: full_time <=> ScheduleCustom = 0 va Users.ProviderId = ProviderId cua lien ket (co so nha);
              shift     <=> ScheduleCustom = 1 (bac si tu chon khung gio), Users.ProviderId khong tro toi co so nay.
   - Backfill an toan (khong doi lich hieu luc dang co):
       * lien ket active ma Users.ProviderId = ProviderId  -> full_time (giu nguyen ScheduleCustom hien co);
       * cac lien ket active con lai -> shift. Neu dang ScheduleCustom = 0 (theo gio co so) thi CHEP gio mo cua co so hien tai
         vao Vet_Schedules roi dat ScheduleCustom = 1, nen lich hieu luc khong doi.
   - Chi muc duy nhat loc UX_VetFacilities_FullTime: mot bac si chi co toi da MOT lien ket full_time.
   - Re-runnable (idempotent), moi lenh DDL o batch GO rieng (chi muc loc can QUOTED_IDENTIFIER ON).
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

IF COL_LENGTH('dbo.Vet_Facilities', 'RequestedWorkMode') IS NULL
BEGIN
  ALTER TABLE dbo.Vet_Facilities
    ADD RequestedWorkMode VARCHAR(20) NOT NULL
      CONSTRAINT DF_VetFacilities_ReqMode DEFAULT 'shift';
END
GO

IF OBJECT_ID('dbo.CK_VetFacilities_ReqMode', 'C') IS NULL
BEGIN
  ALTER TABLE dbo.Vet_Facilities
    ADD CONSTRAINT CK_VetFacilities_ReqMode CHECK (RequestedWorkMode IN ('full_time', 'shift'));
END
GO

IF COL_LENGTH('dbo.Vet_Facilities', 'WorkMode') IS NULL
BEGIN
  ALTER TABLE dbo.Vet_Facilities ADD WorkMode VARCHAR(20) NULL;
END
GO

IF OBJECT_ID('dbo.CK_VetFacilities_WorkMode', 'C') IS NULL
BEGIN
  ALTER TABLE dbo.Vet_Facilities
    ADD CONSTRAINT CK_VetFacilities_WorkMode CHECK (WorkMode IN ('full_time', 'shift') OR WorkMode IS NULL);
END
GO

/* Batch backfill: chay trong MOT transaction; chi dong co WorkMode IS NULL nen chay lai khong doi gi. */
IF EXISTS (SELECT 1 FROM dbo.Vet_Facilities WHERE Status = 'active' AND WorkMode IS NULL)
BEGIN
  BEGIN TRY
    BEGIN TRAN;

    -- 1) full_time: co so nha (Users.ProviderId = ProviderId). Moi bac si chi co duy nhat mot Users.ProviderId nen toi da mot dong.
    UPDATE vf
       SET vf.WorkMode = 'full_time'
      FROM dbo.Vet_Facilities AS vf
      JOIN dbo.Users AS u ON u.UserId = vf.VetId
     WHERE vf.Status = 'active' AND vf.WorkMode IS NULL AND u.ProviderId = vf.ProviderId;

    -- 2) shift dang theo gio co so (ScheduleCustom = 0): chep gio mo cua co so hien tai de lich hieu luc khong doi.
    --    Co so ScheduleCustom = 0 => mo ca 6 khung x 7 ngay; nguoc lai lay tu ProviderSchedules.
    INSERT INTO dbo.Vet_Schedules (VetId, ProviderId, Weekday, SlotTime)
    SELECT vf.VetId, vf.ProviderId, d.Weekday, s.SlotTime
      FROM dbo.Vet_Facilities AS vf
      JOIN dbo.Providers AS p ON p.ProviderId = vf.ProviderId
     CROSS JOIN (VALUES (1),(2),(3),(4),(5),(6),(7)) AS d(Weekday)
     CROSS JOIN (VALUES ('07:00'),('08:30'),('10:00'),('14:00'),('15:30'),('17:00')) AS s(SlotTime)
     WHERE vf.Status = 'active' AND vf.WorkMode IS NULL AND vf.ScheduleCustom = 0
       AND (p.ScheduleCustom = 0
            OR EXISTS (SELECT 1 FROM dbo.ProviderSchedules AS ps
                        WHERE ps.ProviderId = vf.ProviderId AND ps.Weekday = d.Weekday AND ps.SlotTime = s.SlotTime))
       AND NOT EXISTS (SELECT 1 FROM dbo.Vet_Schedules AS vs
                        WHERE vs.VetId = vf.VetId AND vs.ProviderId = vf.ProviderId
                          AND vs.Weekday = d.Weekday AND vs.SlotTime = s.SlotTime);

    -- 3) cac lien ket active con lai -> shift, ScheduleCustom = 1.
    UPDATE dbo.Vet_Facilities
       SET WorkMode = 'shift', ScheduleCustom = 1
     WHERE Status = 'active' AND WorkMode IS NULL;

    COMMIT;
  END TRY
  BEGIN CATCH
    IF @@TRANCOUNT > 0 ROLLBACK;
    THROW;
  END CATCH
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_VetFacilities_FullTime' AND object_id = OBJECT_ID('dbo.Vet_Facilities'))
BEGIN
  CREATE UNIQUE INDEX UX_VetFacilities_FullTime
    ON dbo.Vet_Facilities (VetId)
    WHERE WorkMode = 'full_time';
END
GO
