-- 033: đính chính bệnh án (chỉ thêm dòng, không sửa bản gốc). Chạy lại được.
IF OBJECT_ID(N'dbo.Medical_Record_Addenda', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.Medical_Record_Addenda (
    AddendumId UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_MedicalRecordAddenda PRIMARY KEY,
    RecordId   UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Addenda_Record REFERENCES dbo.Medical_Records(RecordId) ON DELETE CASCADE,
    VetId      UNIQUEIDENTIFIER NOT NULL CONSTRAINT FK_Addenda_Vet REFERENCES dbo.Users(UserId),
    Reason     NVARCHAR(300)  NOT NULL,
    Content    NVARCHAR(2000) NOT NULL,
    CreatedAt  DATETIME2(0)   NOT NULL
  );
  CREATE INDEX IX_Addenda_Record ON dbo.Medical_Record_Addenda(RecordId, CreatedAt);
END
GO
