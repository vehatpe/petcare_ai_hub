/* =============================================================================
   PetCare AI Hub - Migration 025: BOOKING REMINDERS (R4 nhac lich truoc gio hen)
   - Bookings.ReminderSentAt DATETIME2(3) NULL: thoi diem he thong da nhac lich (NULL = chua nhac).
     Moi lich chi duoc nhac MOT lan; chuyen chi nhanh dat lai ve NULL (xu ly o tang ung dung).
   - IX_Bookings_Reminder_Due: chi muc loc (Status, BookingDate) INCLUDE (BookingTime, ReminderSentAt)
     WHERE Status = 'confirmed' AND ReminderSentAt IS NULL, phuc vu job quet lich can nhac.
   - Re-runnable (idempotent), moi lenh DDL o batch GO rieng (cot phai ton tai truoc khi chi muc duoc bien dich).
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

/* Batch 1: them cot ReminderSentAt */
IF COL_LENGTH('dbo.Bookings', 'ReminderSentAt') IS NULL
BEGIN
    ALTER TABLE dbo.Bookings ADD ReminderSentAt DATETIME2(3) NULL;
END
GO

/* Batch 2: chi muc loc cho job nhac lich (chi muc loc can QUOTED_IDENTIFIER ON: bat lai trong chinh batch nay) */
SET QUOTED_IDENTIFIER ON;
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_Bookings_Reminder_Due' AND object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
    CREATE NONCLUSTERED INDEX IX_Bookings_Reminder_Due
        ON dbo.Bookings (Status, BookingDate)
        INCLUDE (BookingTime, ReminderSentAt)
        WHERE Status = 'confirmed' AND ReminderSentAt IS NULL;
END
GO
