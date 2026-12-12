/* 027_Remove_Emergency.sql - SLOT-0: go nhom dich vu cap cuu (emergency) khoi toan he thong. Nhom con lai: medical, grooming, hotel.
   Providers.Type 'emergency' -> 'clinic'; Users.OrgType 'emergency' -> 'clinic'; Services.Category 'emergency' -> 'medical'.
   Sau do bo cac rang buoc CHECK con chua 'emergency' va tao lai khong con 'emergency'. Ten rang buoc duoc tim that trong
   sys.check_constraints (theo bang + dinh nghia chua 'emergency'), khong doan ten; ten tao lai giu nguyen ten goc.
   Chay lai duoc: moi buoc chi hanh dong khi con rang buoc chua 'emergency' / chua co rang buoc moi. Lich hen cu khong co cot nhom
   (chi co ServiceName/ProviderName chup lai) nen khong bi dung toi.
   Khong sua migration/seed da ap dung (001-026). Thu tu: seed 001 khong chua 'emergency' nen chay lai seed sau 027 khong vi pham. */

/* Batch 1: Providers.Type - chuyen du lieu 'emergency' -> 'clinic' (chi khi con dong cu) */
IF OBJECT_ID('dbo.Providers', 'U') IS NOT NULL
   AND EXISTS (SELECT 1 FROM dbo.Providers WHERE Type = 'emergency')
BEGIN
  /* Rang buoc cu van cho phep gia tri moi nen UPDATE hop le; rang buoc cu duoc bo o batch ke tiep. */
  UPDATE dbo.Providers SET Type = 'clinic' WHERE Type = 'emergency';
END
GO

/* Batch 2: bo moi rang buoc CHECK cua Providers con chua 'emergency' (tim ten that) */
DECLARE @sql1 NVARCHAR(MAX) = N'';
SELECT @sql1 = @sql1 + N'ALTER TABLE dbo.Providers DROP CONSTRAINT ' + QUOTENAME(c.name) + N';'
FROM sys.check_constraints AS c
WHERE c.parent_object_id = OBJECT_ID('dbo.Providers') AND c.definition LIKE '%emergency%';
IF LEN(@sql1) > 0 EXEC sp_executesql @sql1;
GO

/* Batch 3: tao lai CK_Providers_Type khong con 'emergency' (bo qua neu da co) */
IF OBJECT_ID('dbo.Providers', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Providers_Type' AND parent_object_id = OBJECT_ID('dbo.Providers'))
BEGIN
  ALTER TABLE dbo.Providers WITH CHECK ADD CONSTRAINT CK_Providers_Type CHECK (Type IN ('clinic','spa','hotel'));
END
GO

/* Batch 4: Users.OrgType - chuyen du lieu 'emergency' -> 'clinic' (chi khi con dong cu) */
IF OBJECT_ID('dbo.Users', 'U') IS NOT NULL
   AND EXISTS (SELECT 1 FROM dbo.Users WHERE OrgType = 'emergency')
BEGIN
  /* Rang buoc cu van cho phep gia tri moi nen UPDATE hop le; rang buoc cu duoc bo o batch ke tiep. */
  UPDATE dbo.Users SET OrgType = 'clinic' WHERE OrgType = 'emergency';
END
GO

/* Batch 5: bo moi rang buoc CHECK cua Users con chua 'emergency' (tim ten that) */
DECLARE @sql2 NVARCHAR(MAX) = N'';
SELECT @sql2 = @sql2 + N'ALTER TABLE dbo.Users DROP CONSTRAINT ' + QUOTENAME(c.name) + N';'
FROM sys.check_constraints AS c
WHERE c.parent_object_id = OBJECT_ID('dbo.Users') AND c.definition LIKE '%emergency%';
IF LEN(@sql2) > 0 EXEC sp_executesql @sql2;
GO

/* Batch 6: tao lai CK_Users_OrgType khong con 'emergency' (bo qua neu da co) */
IF OBJECT_ID('dbo.Users', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Users_OrgType' AND parent_object_id = OBJECT_ID('dbo.Users'))
BEGIN
  ALTER TABLE dbo.Users WITH CHECK ADD CONSTRAINT CK_Users_OrgType CHECK (OrgType IS NULL OR OrgType IN ('clinic','spa','hotel'));
END
GO

/* Batch 7: Services.Category - chuyen du lieu 'emergency' -> 'medical' (chi khi con dong cu) */
IF OBJECT_ID('dbo.Services', 'U') IS NOT NULL
   AND EXISTS (SELECT 1 FROM dbo.Services WHERE Category = 'emergency')
BEGIN
  /* Rang buoc cu van cho phep gia tri moi nen UPDATE hop le; rang buoc cu duoc bo o batch ke tiep. */
  /* Nhan nhom cu ('Cap cuu 24/7', 'Hoi suc cap cuu') khong con hop le: doi sang nhan dau cua nhom medical, 'Kham & dieu tri'
     (dung NCHAR de file migration giu ASCII, tranh hong chu khi chay qua sqlcmd). */
  UPDATE dbo.Services SET Category = 'medical', CategoryLabel = N'Kh' + NCHAR(225) + N'm & ' + NCHAR(273) + N'i' + NCHAR(7873) + N'u tr' + NCHAR(7883) WHERE Category = 'emergency';
END
GO

/* Batch 8: bo moi rang buoc CHECK cua Services con chua 'emergency' (tim ten that) */
DECLARE @sql3 NVARCHAR(MAX) = N'';
SELECT @sql3 = @sql3 + N'ALTER TABLE dbo.Services DROP CONSTRAINT ' + QUOTENAME(c.name) + N';'
FROM sys.check_constraints AS c
WHERE c.parent_object_id = OBJECT_ID('dbo.Services') AND c.definition LIKE '%emergency%';
IF LEN(@sql3) > 0 EXEC sp_executesql @sql3;
GO

/* Batch 9: tao lai CK_Services_Category khong con 'emergency' (bo qua neu da co) */
IF OBJECT_ID('dbo.Services', 'U') IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM sys.check_constraints WHERE name = 'CK_Services_Category' AND parent_object_id = OBJECT_ID('dbo.Services'))
BEGIN
  ALTER TABLE dbo.Services WITH CHECK ADD CONSTRAINT CK_Services_Category CHECK (Category IN ('medical','grooming','hotel'));
END
GO
