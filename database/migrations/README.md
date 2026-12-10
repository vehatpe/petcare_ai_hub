# Database Migrations
This directory contains versioned incremental migrations (003+, etc.).
Executed in alphabetical order by `backend/scripts/migrate.js`.

- `012_Provider_Schedules.sql`: Thêm `Providers.ScheduleCustom` (BIT, mặc định 0) và hai bảng `dbo.ProviderSchedules`, `dbo.ProviderDaysOff` cho lịch làm việc theo tuần và ngày nghỉ của cơ sở.
- `013_Reviews.sql`: Tạo bảng `dbo.Reviews` (`ReviewId`, `BookingId` UNIQUE, `UserId`, `ProviderId`, `Rating` 1–5, `Comment` NVARCHAR(500), `CreatedAt`) và index `IX_Reviews_Provider_Created (ProviderId, CreatedAt DESC)`. Ba khóa ngoại (`Bookings`, `Users`, `Providers`) đều `NO ACTION` để tránh multiple cascade paths; mọi script dọn dẹp phải xóa `Reviews` TRƯỚC `Bookings`/`Users`/`Providers`.
- `014_Date_Overrides.sql`: Thêm cột `ProviderDaysOff.Mode` (`VARCHAR(10)`, mặc định `'closed'`, CHECK `IN ('closed', 'custom')`) và bảng `dbo.ProviderDayOffSlots (DayOffId, SlotTime)` (`ON DELETE CASCADE`) để hỗ trợ ngày ngoại lệ đóng cả ngày hoặc mở khung giờ riêng.


### 015_Vet_Chain_Foundation.sql (B1)
- Thêm `Providers.ParentProviderId`, `Vet_Facilities`, `Vet_Schedules`, `Vet_Absences`, `Vet_AbsenceSlots`, `Bookings.PreferredVetId`.
- Backfill `Vet_Facilities` cho mọi `Users` có `Role='vet' AND ProviderId IS NOT NULL`.
- Tạo `UX_Bookings_Vet_GlobalSlot` trên `Bookings(VetId, BookingDate, BookingTime)` (nếu dữ liệu cũ trùng giờ sẽ `THROW 51015`).
- Truy vấn chẩn đoán chỉ-đọc khi gặp `THROW 51015`:
```sql
SELECT VetId, BookingDate, BookingTime, COUNT(*) AS Cnt
FROM dbo.Bookings
WHERE VetId IS NOT NULL AND Status <> 'cancelled' AND Status <> 'no_show'
GROUP BY VetId, BookingDate, BookingTime
HAVING COUNT(*) > 1;
```

### 016_Vet_Schedule_Mode.sql (B2)
- Thêm `Vet_Facilities.ScheduleCustom` (`BIT NOT NULL DEFAULT 0`: `0` = theo lịch cơ sở, `1` = chỉ các khung trong `Vet_Schedules`).
- Tạo `IX_Bookings_PreferredVet (PreferredVetId, BookingDate, BookingTime) WHERE PreferredVetId IS NOT NULL` (không unique).
- Tạo `IX_VetAbsences_Vet (VetId, FromDate, ToDate)`.

### 017_Booking_Transfers.sql (B3c)
- Tạo `dbo.Booking_Transfers` (nhật ký chuyển lịch sang chi nhánh khác): `TransferId` (PK, `DEFAULT NEWID()`), `BookingId` (FK `ON DELETE CASCADE`), `FromProviderId`/`ToProviderId`, `FromServiceId`/`ToServiceId`, `FromDate`/`FromTime`/`ToDate`/`ToTime`, `FromPriceVnd`/`ToPriceVnd`, `ActorUserId`, `CreatedAt DATETIME2(3) DEFAULT SYSUTCDATETIME()`.
- `CK_BookingTransfers_Diff CHECK (FromProviderId <> ToProviderId)`; các FK còn lại `NO ACTION`.
- Chỉ mục `IX_BookingTransfers_Booking (BookingId, CreatedAt)` và `IX_BookingTransfers_To (ToProviderId, CreatedAt)`.
- Idempotent (`IF OBJECT_ID ... IS NULL`, mỗi chỉ mục một batch có điều kiện). Không sửa migration 001–016. Hash SHA-256 (CRLF→LF) đã khóa trong `migrations-immutable.test.js`.

### 018_Independent_Vet.sql (B3d)
- Thay `CK_Users_ProviderLink` (không thêm cột): `provider` khi `active` bắt buộc có `ProviderId`; `vet` được `ProviderId` NULL (bác sĩ độc lập) hoặc có giá trị (cơ sở chính); `customer`/`admin` không được có `ProviderId`. Dùng `OrgLicenseNo`/`OrgArea` có sẵn để lưu hồ sơ đăng ký của bác sĩ độc lập.
- Idempotent: đọc `sys.check_constraints`; chỉ khi còn là bản cũ (004) mới kiểm tra dữ liệu → `DROP` → `ADD ... WITH CHECK`, mỗi bước một batch `GO`. Chạy lại khi đã là bản 018 thì không làm gì.
- `THROW 51018` nếu có `Users` vi phạm định nghĩa mới. Truy vấn chẩn đoán chỉ-đọc:
```sql
SELECT UserId, Role, Status, ProviderId
FROM dbo.Users
WHERE NOT (
  (Role = 'provider' AND (Status <> 'active' OR ProviderId IS NOT NULL))
  OR (Role NOT IN ('vet', 'provider') AND ProviderId IS NULL)
  OR (Role = 'vet')
);
```
- Không sửa migration 001–017. Hash SHA-256 (CRLF→LF) đã khóa trong `migrations-immutable.test.js`.

### 019_Health_Screening_And_NextVisit.sql (F-6, S41-BE)
- `Bookings`: thêm `HealthDeclaration BIT NOT NULL` (`DF_Bookings_HealthDecl DEFAULT 0`), `HealthNotes NVARCHAR(500) NULL`, `HealthDeclaredAt DATETIME2(3) NULL`. `CK_Bookings_HealthNotes`: `HealthNotes IS NULL OR HealthDeclaration = 1` (ghi chú chỉ tồn tại khi đã cam kết).
- `Medical_Records`: thêm `NextVisitDate DATE NULL`; `CK_MedicalRecords_NextVisit`: `NextVisitDate IS NULL OR NextVisitDate >= VisitDate`.
- Dữ liệu cũ: `HealthDeclaration = 0`, KHÔNG backfill; `NextVisitDate` NULL. Lịch grooming/hotel cũ vì vậy có `healthDeclaration = false` (không phải lỗi).
- Idempotent: mỗi `ADD COLUMN`/`ADD CONSTRAINT` một batch `GO`, có `IF NOT EXISTS` theo `sys.columns`/`sys.check_constraints`. Không sửa migration 001–018. Hash SHA-256 (CRLF→LF) đã khóa trong `migrations-immutable.test.js`.

### Migration `020_Vet_Professional_Profile.sql`
- Thêm các cột trên `dbo.Users`: `OrgLicenseExpiresOn`, `PendingLicenseExpiresOn`, `PendingLicenseRequestedAt`, `Specialty`, `Qualifications`, `ExperienceYears`, `Bio`.
- Ràng buộc `CK_Users_VetProfile`: `ExperienceYears <= 60` và chỉ `Role = 'vet'` mới được có giá trị ở các cột này.
- Chỉ mục duy nhất lọc `UX_Users_VetLicense_Active` trên `(OrgLicenseNo) WHERE Role = 'vet' AND Status = 'active' AND OrgLicenseNo IS NOT NULL`.
- Truy vấn chẩn đoán nếu lỗi 51020 (trùng `OrgLicenseNo` giữa các bác sĩ `active`):
  ```sql
  SELECT OrgLicenseNo, COUNT(*) AS Cnt
  FROM dbo.Users
  WHERE Role = 'vet' AND Status = 'active' AND OrgLicenseNo IS NOT NULL
  GROUP BY OrgLicenseNo
  HAVING COUNT(*) > 1;
  ```

### Migration `021_Vet_Documents.sql` (DOC-BE)
- Tạo `dbo.Vet_Documents` (PK `VetId, DocType`), `CK_VetDocuments_Type` (4 loại), `FK_VetDocuments_Users` không cascade. Không đổi `dbo.Users`.
- Hash SHA-256 (CRLF→LF) đã khóa trong `migrations-immutable.test.js`. Không sửa migration 001–020.

### Migration `022_Notifications.sql` (F6-A)
- Tạo `dbo.Notifications` (hộp thông báo mỗi người dùng), `FK_Notifications_Users` **ON DELETE CASCADE**, `CK_Notifications_LinkUrl` (chỉ đường dẫn nội bộ), 3 chỉ mục: `IX_Notifications_User_Created`, `IX_Notifications_User_Unread` (lọc `IsRead = 0`), `UX_Notifications_User_Dedupe` (unique lọc `DedupeKey IS NOT NULL`). Không đổi bảng nào khác.
- Mọi script dọn dữ liệu thử không cần xóa `Notifications` trước `Users` (CASCADE).
- Hash SHA-256 (CRLF→LF) đã khóa trong `migrations-immutable.test.js`. Không sửa migration 001–021.

### Migration `023_Password_Resets.sql` (R2A)
- Tạo `dbo.Password_Resets` (`ResetId`, `UserId`, `TokenHash CHAR(64)`, `ExpiresAt`, `UsedAt`, `CreatedAt`, `RequestIpHash`), `FK_Password_Resets_Users` **ON DELETE CASCADE**, `UX_Password_Resets_TokenHash` (unique), `IX_Password_Resets_User (UserId, CreatedAt DESC)`.
- Chỉ lưu SHA-256 của token (token gốc chỉ nằm trong email); `RequestIpHash` là HMAC của IP, không lưu IP gốc.
- Hash SHA-256 (CRLF→LF) đã khóa trong `migrations-immutable.test.js`. Không sửa migration 001–022.
- Chưa chạy trên SQL Server thật trong phiên viết (chờ `migrate.js` hai lần và `smoke-password-reset.js`).
