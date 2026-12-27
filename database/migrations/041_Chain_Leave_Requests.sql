/* =============================================================================
   PetCare AI Hub - Migration 041: YEU CAU ROI CHUOI (chi nhanh gui, cha duyet)
   - Them Kind vao Chain_Requests: 'join' (mac dinh, du lieu cu) | 'leave'. Idempotent.
   ============================================================================= */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO

IF COL_LENGTH('dbo.Chain_Requests', 'Kind') IS NULL
  ALTER TABLE dbo.Chain_Requests ADD Kind VARCHAR(5) NOT NULL CONSTRAINT DF_Chain_Kind DEFAULT 'join'
    CONSTRAINT CK_Chain_Kind CHECK (Kind IN ('join','leave'));
GO
