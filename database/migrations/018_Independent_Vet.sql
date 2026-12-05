/* 018_Independent_Vet.sql — B3d: bac si doc lap (Users.Role='vet' va ProviderId NULL)
   Thay CK_Users_ProviderLink:
     - provider: khi active bat buoc co ProviderId
     - vet: ProviderId NULL (doc lap) hoac co gia tri (co so chinh); khong rang buoc Status
     - customer/admin: khong duoc co ProviderId
   Khong them cot moi (dung OrgLicenseNo/OrgArea). Chay lai duoc: chi thay khi dinh nghia con la ban cu (004). */

/* Batch 1: kiem tra du lieu hien co thoa dinh nghia moi truoc khi doi (vet khong bi rang buoc nen thuc te chi
   co the vi pham o provider/customer/admin; neu co, dung lai de chu du an xu ly). */
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Users_ProviderLink' AND parent_object_id = OBJECT_ID('dbo.Users')
           AND definition NOT LIKE '%[[]Role]=''provider'' AND%')
BEGIN
  IF EXISTS (
    SELECT 1 FROM dbo.Users
    WHERE NOT (
      (Role = 'provider' AND (Status <> 'active' OR ProviderId IS NOT NULL))
      OR (Role NOT IN ('vet', 'provider') AND ProviderId IS NULL)
      OR (Role = 'vet')
    )
  )
  BEGIN
    THROW 51018, 'Migration 018: co Users vi pham rang buoc moi CK_Users_ProviderLink. Xem truy van chan doan trong database/migrations/README.md.', 1;
  END
END
GO

/* Batch 2: bo rang buoc cu (neu la ban 004) */
IF EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Users_ProviderLink' AND parent_object_id = OBJECT_ID('dbo.Users')
           AND definition NOT LIKE '%[[]Role]=''provider'' AND%')
BEGIN
  ALTER TABLE dbo.Users DROP CONSTRAINT CK_Users_ProviderLink;
END
GO

/* Batch 3: them rang buoc moi WITH CHECK (bo qua neu da la ban 018) */
IF NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Users_ProviderLink' AND parent_object_id = OBJECT_ID('dbo.Users'))
BEGIN
  ALTER TABLE dbo.Users WITH CHECK ADD CONSTRAINT CK_Users_ProviderLink CHECK (
    (Role = 'provider' AND (Status <> 'active' OR ProviderId IS NOT NULL))
    OR (Role NOT IN ('vet', 'provider') AND ProviderId IS NULL)
    OR (Role = 'vet')
  );
END
GO
