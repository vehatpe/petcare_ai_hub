/* 021_Vet_Documents.sql — DOC-BE: ho so giay to chinh thuc cua bac si (luu RIENG TU)
   Bang dbo.Vet_Documents: mot tep cho moi (bac si, loai giay to), toi da 4 tep/bac si.
   Loai: practice_license (CCHN, bat buoc), degree (bang chuyen mon, bat buoc), other (tuy chon),
         license_renewal (tep CCHN moi kem yeu cau gia han, tam thoi cho admin duyet).
   KHONG co loai nao cho giay to tuy than (khong luu CCCD). KHONG them cot nao vao dbo.Users.
   Quy tac "chi role = vet" kiem o tang service (CHECK khong kiem cheo bang duoc).
   FK toi Users KHONG ON DELETE CASCADE: phai xoa dong Vet_Documents truoc khi xoa Users.
   Chay lai duoc: moi lenh tao bang/rang buoc o mot batch GO rieng, co kiem tra ton tai. */

/* Batch 1: bang */
IF OBJECT_ID('dbo.Vet_Documents', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Vet_Documents (
    VetId      UNIQUEIDENTIFIER NOT NULL,
    DocType    VARCHAR(20)      NOT NULL,
    FileKey    VARCHAR(200)     NOT NULL,
    Mime       VARCHAR(40)      NOT NULL,
    UploadedAt DATETIME2(3)     NOT NULL CONSTRAINT DF_VetDocuments_UploadedAt DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_Vet_Documents PRIMARY KEY (VetId, DocType)
  );
END
GO

/* Batch 2: khoa ngoai toi Users (khong cascade) */
IF OBJECT_ID('dbo.FK_VetDocuments_Users', 'F') IS NULL
BEGIN
  ALTER TABLE dbo.Vet_Documents
    ADD CONSTRAINT FK_VetDocuments_Users FOREIGN KEY (VetId) REFERENCES dbo.Users(UserId);
END
GO

/* Batch 3: gioi han loai giay to */
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_VetDocuments_Type' AND parent_object_id = OBJECT_ID('dbo.Vet_Documents'))
BEGIN
  ALTER TABLE dbo.Vet_Documents WITH CHECK
    ADD CONSTRAINT CK_VetDocuments_Type CHECK (DocType IN ('practice_license', 'degree', 'other', 'license_renewal'));
END
GO
