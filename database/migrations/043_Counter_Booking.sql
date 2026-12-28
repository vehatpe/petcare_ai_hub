/* PetCare AI Hub - Migration 043: DAT LICH TAI QUAY. Idempotent. */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO

IF COL_LENGTH('dbo.Bookings', 'Source') IS NULL
  ALTER TABLE dbo.Bookings ADD Source VARCHAR(7) NOT NULL CONSTRAINT DF_Bookings_Source DEFAULT 'online'
    CONSTRAINT CK_Bookings_Source CHECK (Source IN ('online','counter'));
GO
