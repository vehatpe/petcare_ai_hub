/* 019_Health_Screening_And_NextVisit.sql — F-6: khai bao suc khoe truoc tam/spa & luu tru, ngay tai kham
   Bookings: HealthDeclaration (cam ket cua khach), HealthNotes (ghi chu, chi co khi da cam ket), HealthDeclaredAt.
   Medical_Records: NextVisitDate (ngay tai kham, khong som hon ngay kham VisitDate).
   Du lieu cu: HealthDeclaration mac dinh 0, KHONG backfill; NextVisitDate NULL.
   Chay lai duoc: moi ADD COLUMN / ADD CONSTRAINT o mot batch GO rieng, co IF NOT EXISTS. */

/* Batch 1: Bookings.HealthDeclaration */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Bookings') AND name = 'HealthDeclaration')
BEGIN
  ALTER TABLE dbo.Bookings ADD HealthDeclaration BIT NOT NULL CONSTRAINT DF_Bookings_HealthDecl DEFAULT 0;
END
GO

/* Batch 2: Bookings.HealthNotes */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Bookings') AND name = 'HealthNotes')
BEGIN
  ALTER TABLE dbo.Bookings ADD HealthNotes NVARCHAR(500) NULL;
END
GO

/* Batch 3: Bookings.HealthDeclaredAt */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Bookings') AND name = 'HealthDeclaredAt')
BEGIN
  ALTER TABLE dbo.Bookings ADD HealthDeclaredAt DATETIME2(3) NULL;
END
GO

/* Batch 4: ghi chu suc khoe chi ton tai khi da cam ket (du lieu cu: HealthNotes NULL nen khong vi pham) */
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Bookings_HealthNotes' AND parent_object_id = OBJECT_ID('dbo.Bookings'))
BEGIN
  ALTER TABLE dbo.Bookings WITH CHECK ADD CONSTRAINT CK_Bookings_HealthNotes CHECK (HealthNotes IS NULL OR HealthDeclaration = 1);
END
GO

/* Batch 5: Medical_Records.NextVisitDate */
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID('dbo.Medical_Records') AND name = 'NextVisitDate')
BEGIN
  ALTER TABLE dbo.Medical_Records ADD NextVisitDate DATE NULL;
END
GO

/* Batch 6: ngay tai kham khong som hon ngay kham (cot moi NULL nen du lieu cu khong vi pham) */
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_MedicalRecords_NextVisit' AND parent_object_id = OBJECT_ID('dbo.Medical_Records'))
BEGIN
  ALTER TABLE dbo.Medical_Records WITH CHECK ADD CONSTRAINT CK_MedicalRecords_NextVisit CHECK (NextVisitDate IS NULL OR NextVisitDate >= VisitDate);
END
GO
