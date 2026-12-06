/* 020_Vet_Professional_Profile.sql — V1-BE: ho so chuyen mon bac si, han CCHN va chi muc duy nhat CCHN active */

/* Batch 1: them cac cot ho so chuyen mon va han CCHN tren dbo.Users */
IF COL_LENGTH('dbo.Users', 'OrgLicenseExpiresOn') IS NULL
  ALTER TABLE dbo.Users ADD OrgLicenseExpiresOn DATE NULL;
IF COL_LENGTH('dbo.Users', 'PendingLicenseExpiresOn') IS NULL
  ALTER TABLE dbo.Users ADD PendingLicenseExpiresOn DATE NULL;
IF COL_LENGTH('dbo.Users', 'PendingLicenseRequestedAt') IS NULL
  ALTER TABLE dbo.Users ADD PendingLicenseRequestedAt DATETIME2(3) NULL;
IF COL_LENGTH('dbo.Users', 'Specialty') IS NULL
  ALTER TABLE dbo.Users ADD Specialty NVARCHAR(120) NULL;
IF COL_LENGTH('dbo.Users', 'Qualifications') IS NULL
  ALTER TABLE dbo.Users ADD Qualifications NVARCHAR(500) NULL;
IF COL_LENGTH('dbo.Users', 'ExperienceYears') IS NULL
  ALTER TABLE dbo.Users ADD ExperienceYears TINYINT NULL;
IF COL_LENGTH('dbo.Users', 'Bio') IS NULL
  ALTER TABLE dbo.Users ADD Bio NVARCHAR(1000) NULL;
GO

/* Batch 2: rang buoc CHECK CK_Users_VetProfile */
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Users_VetProfile' AND parent_object_id = OBJECT_ID('dbo.Users'))
BEGIN
  ALTER TABLE dbo.Users WITH CHECK ADD CONSTRAINT CK_Users_VetProfile CHECK (
    (ExperienceYears IS NULL OR ExperienceYears <= 60)
    AND (
      Role = 'vet'
      OR (
        OrgLicenseExpiresOn IS NULL
        AND PendingLicenseExpiresOn IS NULL
        AND PendingLicenseRequestedAt IS NULL
        AND Specialty IS NULL
        AND Qualifications IS NULL
        AND ExperienceYears IS NULL
        AND Bio IS NULL
      )
    )
  );
END
GO

/* Batch 3: kiem tra trung OrgLicenseNo giua cac bac si active truoc khi tao chi muc duy nhat */
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'UX_Users_VetLicense_Active' AND object_id = OBJECT_ID('dbo.Users'))
BEGIN
  IF EXISTS (
    SELECT 1
    FROM dbo.Users
    WHERE Role = 'vet' AND Status = 'active' AND OrgLicenseNo IS NOT NULL
    GROUP BY OrgLicenseNo
    HAVING COUNT(*) > 1
  )
  BEGIN
    THROW 51020, 'Migration 020: co hai bac si active trung OrgLicenseNo. Xem truy van chan doan trong database/migrations/README.md.', 1;
  END

  CREATE UNIQUE NONCLUSTERED INDEX UX_Users_VetLicense_Active
    ON dbo.Users(OrgLicenseNo)
    WHERE Role = 'vet' AND Status = 'active' AND OrgLicenseNo IS NOT NULL;
END
GO
