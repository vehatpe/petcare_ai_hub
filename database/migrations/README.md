# Database Migrations

Thư mục chứa các migration có phiên bản (003 → 046), chạy theo thứ tự tên tệp bởi `backend/scripts/migrate.js`. **Đã áp dụng thì bất biến.** Tổng quan: [`../README.md`](../README.md).

## Chỉ mục

| # | Tệp | Chủ đề |
|---|---|---|
| 003 | `Expand_Pet_Species_And_Weight` | 8 loài, cân nặng DECIMAL(7,3) |
| 004 | `Roles_Lifecycle` | Vòng đời vai trò, `AuditLog` |
| 005 | `Users_TokenVersion` | Thu hồi phiên |
| 006 | `Provider_Profile_Legal` | Hồ sơ pháp lý cơ sở |
| 007 | `Bookings_Lifecycle` | Vòng đời lịch hẹn |
| 008 | `Photos_Cloud` | Ảnh local/cloud |
| 009 | `Providers_LicenseDoc` | Giấy phép cơ sở |
| 010 | `Chat_History` | Lịch sử chat AI |
| 011 | `Knowledge_Review` | Duyệt tri thức RAG |
| 012 | `Provider_Schedules` | Lịch làm việc cơ sở |
| 013 | `Reviews` | Đánh giá |
| 014 | `Date_Overrides` | Ngày ngoại lệ |
| 015–016 | `Vet_Chain_Foundation`, `Vet_Schedule_Mode` | Chuỗi chi nhánh, lịch bác sĩ |
| 017 | `Booking_Transfers` | Chuyển lịch |
| 018 | `Independent_Vet` | Bác sĩ độc lập |
| 019 | `Health_Screening_And_NextVisit` | Khai báo sức khỏe, tái khám |
| 020–021 | `Vet_Professional_Profile`, `Vet_Documents` | Hồ sơ & giấy tờ bác sĩ |
| 022 | `Notifications` | Thông báo |
| 023 | `Password_Resets` | Đặt lại mật khẩu |
| 024–025 | `Booking_System_Cancel`, `Booking_Reminders` | Hủy hệ thống, nhắc lịch |
| 026–029 | `Slot_Grid_90`, `Remove_Emergency`, `Service_Duration`, `Drop_Vet_Slot_Unique` | Đặt lịch theo ngân sách phút |
| 030 | `Vet_Work_Mode` | Hình thức làm việc bác sĩ |
| 031, 034 | `Booking_Stay_And_Reschedule`, `Booking_Stay_Hours` | Lưu trú, đổi lịch |
| 032 | `Clinical_Vaccination_Booking` | Mũi tiêm gắn lịch khám |
| 033 (2 tệp) | `Health_Metrics_Temperature_And_Booking`, `Medical_Record_Addenda` | Nhiệt độ, bổ sung bệnh án |
| 035, 037, 038 | `Payments_Deposits`, `Invoice_Issue`, `Payment_Workflow` | Cọc, hóa đơn, quy trình thu/hoàn |
| 036 | `Clinical_Documents` | Tài liệu khám |
| 039 | `Branch_Transfers` | Chuyển tiền thu hộ |
| 040–041 | `Chain_Requests`, `Chain_Leave_Requests` | Xin vào / rời chuỗi |
| 042–043 | `Checkin`, `Counter_Booking` | Check-in, đặt tại quầy |
| 044–045 | `Reschedule_Proposals`, `Complaints_Reviews` | Đề xuất dời lịch, khiếu nại, đánh giá |
| 046 | `Dispensing` | Số lượng và đường dùng trong đơn thuốc, loại kết quả xét nghiệm, bảng giá thuốc |

## Ghi chú theo migration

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

### Migration `026_Slot_Grid_90.sql` (SLOT-0)
- Đổi lịch làm việc từ lưới 8 khung cũ sang **6 khung × 90 phút**: `07:00, 08:30, 10:00` (sáng) và `14:00, 15:30, 17:00` (chiều); khung `19:30` bị bỏ.
- Ánh xạ (khung mới ← khung cũ): `07:00←08:30` · `08:30←08:30,09:30` · `10:00←09:30,10:30` · `14:00←14:00` · `15:30←15:30,16:30` · `17:00←16:30,18:00`. Khung mới có mặt nếu có **ít nhất một** khung cũ tương ứng có mặt. Bảng ánh xạ này khớp `LEGACY_SLOT_MAP` trong `backend/src/utils/time-slots.js` (test `slot-grid.test.js` đối chiếu).
- Bốn bảng: `ProviderSchedules`, `ProviderDayOffSlots` (khung MỞ riêng của ngày ngoại lệ `custom`), `Vet_Schedules` (bỏ `CK_VetSchedules_SlotTime` 8 giờ), `Vet_AbsenceSlots` (khung bác sĩ vắng: khung mới đóng nếu có ≥ 1 khung cũ tương ứng đóng, bảo thủ). Mỗi bảng thêm `CK_<Bảng>_SlotTime6`.
- Không idempotent nếu chạy lại phép ánh xạ, nên mỗi bảng nằm trong MỘT `BEGIN TRAN … COMMIT` và chỉ chạy khi `CK_<Bảng>_SlotTime6` chưa tồn tại. Chạy lần hai không đổi gì.
- `Bookings.BookingTime` **không** bị đụng tới: lịch ở giờ cũ (`09:30, 10:30, 16:30, 18:00, 19:30`) vẫn xem/hủy/xác nhận/hoàn tất được, nhưng không đặt mới/chuyển chi nhánh sang giờ cũ được.
- Truy vấn chỉ-đọc liệt kê lịch tương lai còn hiệu lực đang ở giờ cũ (để chủ dự án liên hệ/hủy thủ công; hệ thống KHÔNG tự dời lịch):
```sql
SELECT BookingId, BookingCode, ProviderId, ServiceId, BookingDate, BookingTime, Status
FROM dbo.Bookings
WHERE Status IN ('pending', 'confirmed')
  AND BookingDate >= CAST(DATEADD(HOUR, 7, SYSUTCDATETIME()) AS DATE) /* hôm nay theo giờ VN (UTC+7) */
  AND BookingTime NOT IN ('07:00', '08:30', '10:00', '14:00', '15:30', '17:00')
ORDER BY BookingDate, BookingTime;
```
- Hash SHA-256 (CRLF→LF) đã khóa trong `migrations-immutable.test.js`. Không sửa migration 001–025.

### Migration `027_Remove_Emergency.sql` (SLOT-0)
- Gỡ nhóm `emergency`: `Providers.Type`, `Users.OrgType` → `clinic`; `Services.Category` → `medical` (và `Services.CategoryLabel` đổi sang nhãn đầu của nhóm `medical`).
- Bỏ các CHECK còn chứa `'emergency'` (tìm tên thật trong `sys.check_constraints`) rồi tạo lại `CK_Providers_Type`, `CK_Users_OrgType`, `CK_Services_Category` không còn `'emergency'`. Chạy lại không đổi gì.
- `001_Create_Schema.sql` và seed đã băm nên giữ nguyên: seed không chứa `emergency` nên chạy lại seed sau 027 không vi phạm CHECK. Trên DB trống thứ tự là 001 → 002 → seed → migration 003…027.
- Truy vấn đo ảnh hưởng (chạy TRƯỚC 027, chỉ-đọc):
```sql
SELECT (SELECT COUNT(*) FROM dbo.Providers WHERE Type = 'emergency') AS Providers,
       (SELECT COUNT(*) FROM dbo.Users WHERE OrgType = 'emergency') AS Users,
       (SELECT COUNT(*) FROM dbo.Services WHERE Category = 'emergency') AS Services;
```
- Hash SHA-256 (CRLF→LF) đã khóa trong `migrations-immutable.test.js`. Không sửa migration 001–026.


---

## Ghi chú chi tiết theo migration (chuyển từ `database/README.md`)

### Sửa chữ tiếng Việt bị hỏng (encoding)

Nguyên nhân thường gặp: `sqlcmd` đọc seed UTF-8 bằng ANSI. `migrate.js` hiện truyền `-f 65001` (qua `buildSqlcmdArgs()`) và sau mỗi seed tự đọc lại `CategoryLabel` của `medical-general` để phát hiện lỗi ("encoding corrupt").

Dòng seed đã ghi trong `SchemaVersions` bị bỏ qua, nên dữ liệu đã hỏng được sửa bằng file mới `seeds/002_Repair_Sample_Text.sql` (idempotent, chỉ cập nhật dòng `IsSample = 1`, không đụng dữ liệu thật):

```
node scripts/migrate.js --seed
```

Kiểm tra sau sửa:

```sql
SELECT ServiceId, CategoryLabel, Name FROM dbo.Services;
SELECT ProviderId, Name, Area FROM dbo.Providers;
```

`CategoryLabel` của `medical-general` phải là `Khám & điều trị`. Không sửa nội dung các file đã áp dụng (checksum sẽ báo MISMATCH).

### Migration 003: loài thú cưng và cân nặng

`migrations/003_Expand_Pet_Species_And_Weight.sql` (chạy lại được): `Pets.Species` → `VARCHAR(12)` với 8 loài; `Health_Metrics.Value` → `DECIMAL(7,3)`, `CHECK (Value > 0)`. Dữ liệu cũ giữ nguyên.

### Migration 004: Vòng đời vai trò (Roles Lifecycle), liên kết Provider và AuditLog

`migrations/004_Roles_Lifecycle.sql` (chạy lại được):
- `Users`: thêm các cột `ProviderId VARCHAR(50) NULL` (FK → `Providers`), `OrgArea NVARCHAR(100) NULL`, `ApprovedBy UNIQUEIDENTIFIER NULL` (FK → `Users`), `ApprovedAt DATETIME2(3) NULL`, `MustChangePassword BIT NOT NULL DEFAULT 0`, `RejectReason NVARCHAR(200) NULL`.
- `Users`: nới rộng `CK_Users_Status` cho phép `'active'`, `'pending'`, `'disabled'`, `'rejected'`.
- `Users`: ràng buộc kiểm tra toàn vẹn tầng DB `CK_Users_ProviderLink` đảm bảo vai trò `provider` khi `active` bắt buộc phải có `ProviderId`, và người dùng không thuộc `vet`/`provider` không được gắn `ProviderId`. **Từ migration 018 (B3d):** `vet` được phép `ProviderId` NULL (bác sĩ độc lập) hoặc có giá trị (cơ sở chính), không phụ thuộc `Status`.
- `Users`: non-clustered filtered index `IX_Users_ProviderId` (WHERE `ProviderId IS NOT NULL`).
- `AuditLog`: bảng ghi vết kiểm toán quản trị (`AuditId`, `ActorUserId`, `Action`, `TargetType`, `TargetId`, `Detail`, `CreatedAt`) và index `IX_AuditLog_CreatedAt`. `Detail` không bao giờ chứa mật khẩu/token.

### Migration 005: Vô hiệu hóa token cũ bằng TokenVersion

`migrations/005_Users_TokenVersion.sql` (chạy lại được):
- `Users`: thêm cột `TokenVersion INT NOT NULL DEFAULT 0` (ràng buộc mặc định `DF_Users_TokenVersion`).
- Mọi token JWT mang claim `tv` tương ứng `user.tokenVersion`. Khi đổi mật khẩu hoặc bị khóa tài khoản (bao gồm cả cascade khóa vet khi provider bị khóa), `TokenVersion` tăng `+1` làm toàn bộ phiên cũ lập tức bị vô hiệu hóa (`401 token_revoked`).

#### Quy trình duyệt đối tác (Provider) & Ý nghĩa các trạng thái

1. **Khách hàng (`customer`):** Đăng ký công khai, nhận trạng thái `active` ngay và có thể đăng nhập tức thì.
2. **Đối tác (`provider`):** Đăng ký công khai với thông tin cơ sở (`orgName`, `orgType`, `orgArea`), nhận trạng thái `pending`.
   - Khi ở trạng thái `pending`, tài khoản không thể đăng nhập (API trả mã lỗi `403 pending` chỉ sau khi xác thực đúng mật khẩu).
   - **Admin duyệt (`POST /api/v1/admin/users/:id/approve`):** Tạo bản ghi mới trong bảng `Providers` (tự sinh slug duy nhất từ tên cơ sở, `IsActive = 1`), gán `Users.ProviderId`, chuyển trạng thái sang `active`, ghi nhận `ApprovedBy`, `ApprovedAt` và `AuditLog` trong cùng một transaction. Lúc này đối tác có thể đăng nhập và tạo bác sĩ.
   - **Admin từ chối (`POST /api/v1/admin/users/:id/reject`):** Chuyển trạng thái sang `rejected`, lưu lý do vào `RejectReason` (tối đa 200 ký tự) và ghi `AuditLog`.
   - **Từ chối là kết thúc:** Tài khoản đã bị từ chối (`rejected`) không thể tự kích hoạt lại hay nộp lại yêu cầu từ tài khoản đó. Người dùng phải đăng ký bằng email/SĐT khác hoặc quản trị viên phải xử lý thủ công ở cơ sở dữ liệu.
3. **Ý nghĩa các trạng thái (`Status`):**
   - `pending`: Chờ quản trị viên xem xét và duyệt (áp dụng cho đối tác đăng ký mới).
   - `active`: Đang hoạt động bình thường, có quyền truy cập các chức năng tương ứng vai trò.
   - `disabled`: Bị khóa tạm thời bởi quản trị viên (hoặc bị khóa liên đới khi cơ sở Provider chủ quản bị khóa). Mở khóa khôi phục về `active`.
   - `rejected`: Bị từ chối duyệt tham gia hệ thống (kết thúc vòng đời).

#### Tạo tài khoản Quản trị viên (Admin)

Admin chỉ được khởi tạo qua script dòng lệnh `scripts/create-admin.js`, không tạo qua form đăng ký công khai:

```bash
cd backend
# Cách 1: Thiết lập biến môi trường ADMIN_PASSWORD trước khi chạy
node scripts/create-admin.js --email <email-admin> --name "<Họ và tên>" --phone <số-điện-thoại>

# Cách 2: Chạy script và nhập mật khẩu ẩn trực tiếp qua stdin khi được nhắc
node scripts/create-admin.js --email <email-admin> --name "<Họ và tên>" --phone <số-điện-thoại>
```

- Mật khẩu tuân thủ nghiêm ngặt chuẩn hệ thống (ít nhất 8 ký tự, có cả chữ và số, tối đa 72 ký tự).
- Tuyệt đối không truyền mật khẩu qua tham số dòng lệnh CLI, không ghi log hay in ra stdout.
- Script có tính chất idempotent: nếu email đã là admin thì báo đã tồn tại và thoát 0; nếu email đã thuộc role khác thì từ chối (không nâng quyền ngầm). Ghi vết `admin_created` vào `AuditLog`.

### Migration 008: Lưu trữ ảnh trên Cloud / Local (`PhotoUrl`, `PhotoPublicId`, `AvatarUrl`, `AvatarPublicId`)

`migrations/008_Photos_Cloud.sql` (chạy lại được):
- `Pets`: thêm `PhotoUrl NVARCHAR(500) NULL`, `PhotoPublicId NVARCHAR(200) NULL`.
- `Users`: thêm `AvatarUrl NVARCHAR(500) NULL`, `AvatarPublicId NVARCHAR(200) NULL`.
- **Cột `Pets.Photo` (Base64 cũ):** đã lỗi thời, được **giữ lại có chủ đích** trong DB (không xóa cột ở Giai đoạn D) để chạy chuyển đổi an toàn qua `backend/scripts/migrate-photos.js` và tránh mất dữ liệu với các định dạng cũ không hợp lệ (ví dụ GIF). Sau khi chuyển đổi xong, API chỉ dùng `PhotoUrl`.

### Migration 009: Giấy phép cơ sở riêng tư (`LicenseDocKey`, `LicenseDocMime`, `LicenseDocUpdatedAt`)

`migrations/009_Providers_LicenseDoc.sql` (chạy lại được):
- `Providers`: thêm `LicenseDocKey VARCHAR(200) NULL`, `LicenseDocMime VARCHAR(40) NULL`, `LicenseDocUpdatedAt DATETIME2(3) NULL`.
- Ràng buộc `CK_Providers_LicenseDoc_Trio`: ba cột phải cùng `NULL` hoặc cùng `NOT NULL`.

`migrations/010_Chat_History.sql` (chạy lại được):
- Tạo bảng `dbo.ChatSessions` (`SessionId` PK, `UserId` FK → `Users`, `PetId` FK → `Pets ON DELETE SET NULL`, `Title`, `CreatedAt`, `UpdatedAt`) và `dbo.ChatMessages` (`MessageId` IDENTITY PK, `SessionId` FK → `ChatSessions ON DELETE CASCADE`, `Role`, `Content`, `Sources`, `Grounded`, `CreatedAt`, cùng các ràng buộc `CK_ChatMessages_Role`, `CK_ChatMessages_Sources_Json`, `CK_ChatMessages_Shape`).
- Tạo chỉ mục `IX_ChatSessions_User (UserId, UpdatedAt DESC)` và `IX_ChatMessages_Session (SessionId, CreatedAt, MessageId)`.

### Migration 011: Duyệt tri thức RAG (ReviewedBy, ReviewedAt)

`migrations/011_Knowledge_Review.sql` (chạy lại được):
- `Knowledge_Chunks`: thêm cột `ReviewedBy UNIQUEIDENTIFIER NULL` (FK → `Users(UserId)` NO CASCADE), `ReviewedAt DATETIME2(3) NULL`.
- Nới rộng CHECK constraint `CK_KC_ReviewStatus` để chấp nhận `'pending'`, `'approved'`, `'rejected'` (giá trị mặc định là `'pending'`).
- Tạo chỉ mục `IX_KC_Doc_Review (DocSlug, ReviewStatus)` để tăng tốc lọc tài liệu theo trạng thái.
- **FK_KC_ReviewedBy (NO CASCADE):** Admin đã duyệt ít nhất một chunk không thể bị xóa cứng khỏi `Users` khi chunk còn tồn tại. Phải xóa chunk trước khi xóa user (các smoke script đã xử lý đúng thứ tự).

### Migration 017: Chuyển lịch sang chi nhánh khác (`Booking_Transfers`)
Bảng nhật ký `dbo.Booking_Transfers` ghi mỗi lần khách chuyển lịch trong cùng chuỗi cơ sở (cùng `COALESCE(ParentProviderId, ProviderId)`): cơ sở/dịch vụ/ngày/giờ/giá trước và sau, người thực hiện, thời điểm. `BookingId` có `ON DELETE CASCADE` (xóa lịch xóa luôn nhật ký chuyển của lịch đó); các khóa ngoại khác `NO ACTION`; `CK_BookingTransfers_Diff` chặn chuyển về cùng cơ sở. Số lần chuyển (`transferCount`) = số dòng theo `BookingId`, giới hạn 2 ở tầng service. Xem `database/migrations/README.md`.

### Migration 019: Khai báo sức khỏe và ngày tái khám (F-6)

`migrations/019_Health_Screening_And_NextVisit.sql` (chạy lại được):
- `Bookings.HealthDeclaration` (BIT, mặc định 0), `Bookings.HealthNotes` (NVARCHAR(500) NULL), `Bookings.HealthDeclaredAt` (DATETIME2(3) NULL); `CK_Bookings_HealthNotes` chỉ cho phép ghi chú khi `HealthDeclaration = 1`.
- `Medical_Records.NextVisitDate` (DATE NULL); `CK_MedicalRecords_NextVisit` yêu cầu `NextVisitDate >= VisitDate`. Giới hạn trên (≤ ngày khám + 366 ngày) do tầng service kiểm.
- Không backfill. Lịch grooming/hotel tạo trước migration có `HealthDeclaration = 0`.
- Nhóm dịch vụ: `grooming` (tắm/spa) và `hotel` (lưu trú) bắt buộc khai báo; `medical` bỏ qua. Dữ liệu cũ có `VetId`/`PreferredVetId` ở lịch grooming/hotel được giữ nguyên (không sửa).

### Migration 021: Hồ sơ giấy tờ bác sĩ (`Vet_Documents`)

`migrations/021_Vet_Documents.sql` (chạy lại được, mỗi lệnh một batch `GO`):
- Bảng `dbo.Vet_Documents(VetId, DocType, FileKey, Mime, UploadedAt)`, khóa chính `(VetId, DocType)` — một tệp cho mỗi loại, tối đa 4 tệp/bác sĩ.
- `CK_VetDocuments_Type`: `DocType IN ('practice_license','degree','other','license_renewal')`. Không có loại nào cho giấy tờ tùy thân.
- `FK_VetDocuments_Users` → `Users(UserId)` **không** `ON DELETE CASCADE`: phải xóa dòng `Vet_Documents` trước khi xóa `Users` (các smoke và `cleanup-smoke-leftovers.js` đã xử lý). Không thêm cột nào vào `Users`; ràng buộc "chỉ role vet" kiểm ở tầng service.
- Chưa chạy trên SQL Server thật trong phiên viết (chờ `migrate.js` và `smoke-vet-document.js`).

### Migration 022: Thông báo trong ứng dụng (`Notifications`)

`migrations/022_Notifications.sql` (chạy lại được, mỗi lệnh DDL một batch `GO`):
- Bảng `dbo.Notifications(NotificationId, UserId, Type, Title, Body, LinkUrl, EntityType, EntityId, DedupeKey, IsRead, ReadAt, CreatedAt)`, khóa chính `NotificationId`.
- `FK_Notifications_Users` → `Users(UserId)` **`ON DELETE CASCADE`**: xóa tài khoản thì thông báo đi theo (không phải xóa tay như `Vet_Documents`).
- `CK_Notifications_LinkUrl`: `LinkUrl` chỉ là đường dẫn nội bộ — không chứa `://`, không bắt đầu `//`, bắt đầu `/` hoặc chứa `.html`, và chỉ gồm ký tự `A-Za-z0-9._~/?&=#%+-` (so sánh nhị phân nên không có `:`, `\`, khoảng trắng, dấu nháy).
- Chỉ mục: `IX_Notifications_User_Created (UserId, CreatedAt DESC, NotificationId DESC)` cho danh sách/keyset; `IX_Notifications_User_Unread (UserId) WHERE IsRead = 0` cho đếm chưa đọc; `UX_Notifications_User_Dedupe (UserId, DedupeKey) WHERE DedupeKey IS NOT NULL` (unique lọc) chống tạo trùng cùng sự kiện.
- Hai chỉ mục có `WHERE` cần `SET QUOTED_IDENTIFIER ON`; lệnh `SET` nằm cùng batch với `CREATE INDEX` để chạy đúng cả qua `sqlcmd` lẫn pool `mssql`.
- Chưa chạy trên SQL Server thật trong phiên viết (chờ `migrate.js` hai lần và `smoke-notifications.js`).

### Migration 023: Đặt lại mật khẩu (`Password_Resets`)

`migrations/023_Password_Resets.sql` (chạy lại được, mỗi lệnh DDL một batch `GO`): bảng `dbo.Password_Resets` lưu **chỉ SHA-256 của token** (dùng một lần, hạn 30 phút), `FK_Password_Resets_Users` **ON DELETE CASCADE** (xóa tài khoản thì yêu cầu đi theo, dọn dữ liệu thử không cần xóa trước), `UX_Password_Resets_TokenHash` unique, `IX_Password_Resets_User (UserId, CreatedAt DESC)` cho bộ đếm 3 yêu cầu/giờ. Chưa chạy trên SQL Server thật trong phiên viết (chờ `migrate.js` và `smoke-password-reset.js`).

### 031–032 — Giai đoạn 2–3

- **031_Booking_Stay_And_Reschedule.sql:** cột ngày trả lưu trú nullable (giữ nguyên dữ liệu cũ), kiểm 1–30 đêm, chỉ mục theo dịch vụ, cột QueueEnteredAt cho thứ tự sau đổi lịch. Thay constraint nhật ký chuyển để chấp nhận cùng cơ sở nếu ngày/giờ thay đổi. Không reset database.
- **032_Clinical_Vaccination_Booking.sql:** liên kết Vaccinations.BookingId với Bookings, chỉ nguồn clinic được liên kết, chống ghi trùng cùng lịch/tên vắc-xin/ngày. Dữ liệu cũ giữ null.
- Sao lưu DB trước khi migrate và chạy theo trình tự.

### 038_Payment_Workflow.sql
- `Booking_Payments`: thêm `Status`, `ProviderId` (chi nhánh đã thu), `Reference`, `Note`, `StatusReason`, `DecidedAt`, `DecidedByUserId`; phương thức thêm `transfer`, `card`. Bỏ `UX_Payments_OneRefund`, thêm `UX_Payments_OnePendingClaim`.
- `Bookings.DepositForfeitLocked`; bảng mới `Booking_Charges`, `Record_Revisions`.

### 039_Branch_Transfers.sql
- Bảng `Branch_Transfers`: phiếu chuyển tiền thu hộ giữa chi nhánh (`pending|sent|received|cancelled`), một phiếu chờ cho mỗi (lịch, bên gửi, bên nhận).

### 040_Chain_Requests.sql
- Bảng `Chain_Requests`: chi nhánh xin liên kết, cơ sở cha duyệt. Không đổi liên kết đang có.

### 041_Chain_Leave_Requests.sql
- `Chain_Requests.Kind`: `join` | `leave`.

### 042–045
- 042 check-in (lịch đã xác nhận từ trước được miễn). 043 `Bookings.Source`. 044 `Reschedule_Proposals`. 045 `Complaints`, `Booking_Charges.Consent`, phản hồi/ẩn `Reviews`.
