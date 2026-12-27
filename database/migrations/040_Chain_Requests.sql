/* =============================================================================
   PetCare AI Hub - Migration 040: YEU CAU LIEN KET CHI NHANH (con gui, cha duyet)
   - Khong dung toi lien ket ParentProviderId dang co. Idempotent.
   ============================================================================= */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
GO

IF OBJECT_ID('dbo.Chain_Requests', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Chain_Requests (
    RequestId        UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_Chain_Requests PRIMARY KEY,
    ChildProviderId  VARCHAR(50)      NOT NULL,
    ParentProviderId VARCHAR(50)      NOT NULL,
    Status           VARCHAR(10)      NOT NULL CONSTRAINT CK_Chain_Status CHECK (Status IN ('pending','approved','rejected','cancelled')),
    Reason           NVARCHAR(300)    NULL,
    CreatedAt        DATETIME2(0)     NOT NULL,
    DecidedAt        DATETIME2(0)     NULL
  );
  CREATE UNIQUE INDEX UX_Chain_OnePending ON dbo.Chain_Requests(ChildProviderId) WHERE Status = 'pending';
  CREATE INDEX IX_Chain_Parent ON dbo.Chain_Requests(ParentProviderId, Status);
END
GO
