/* =============================================================================
   PetCare AI Hub - Migration 011: KNOWLEDGE REVIEW (ReviewedBy / ReviewedAt)
   - Thêm cột ReviewedBy và ReviewedAt vào dbo.Knowledge_Chunks.
   - Thêm FK_KC_ReviewedBy -> dbo.Users(UserId) không cascade.
   - Thêm index IX_KC_Doc_Review (DocSlug, ReviewStatus).
   - Re-runnable (idempotent), mỗi ALTER/CREATE ở batch GO riêng.
   ============================================================================= */
USE PetCareAIHub;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF COL_LENGTH('dbo.Knowledge_Chunks', 'ReviewedBy') IS NULL
BEGIN
    ALTER TABLE dbo.Knowledge_Chunks ADD ReviewedBy UNIQUEIDENTIFIER NULL;
END
GO

IF COL_LENGTH('dbo.Knowledge_Chunks', 'ReviewedAt') IS NULL
BEGIN
    ALTER TABLE dbo.Knowledge_Chunks ADD ReviewedAt DATETIME2(3) NULL;
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.foreign_keys WHERE name = 'FK_KC_ReviewedBy' AND parent_object_id = OBJECT_ID('dbo.Knowledge_Chunks'))
BEGIN
    ALTER TABLE dbo.Knowledge_Chunks
        ADD CONSTRAINT FK_KC_ReviewedBy FOREIGN KEY (ReviewedBy) REFERENCES dbo.Users(UserId);
END
GO

IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_KC_Doc_Review' AND object_id = OBJECT_ID('dbo.Knowledge_Chunks'))
BEGIN
    CREATE INDEX IX_KC_Doc_Review ON dbo.Knowledge_Chunks (DocSlug, ReviewStatus);
END
GO
