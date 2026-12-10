# Database (SQL Server 2022)

| Thứ tự | Tệp | Nội dung |
|---|---|---|
| 1 | `scripts/001_Create_Schema.sql` | Tạo DB `PetCareAIHub` (nếu chưa có) + Users, Providers, Services, Pets, Health_Metrics, Vaccinations, Bookings, Medical_Records |
| 2 | `scripts/002_Create_AI_Knowledge.sql` | `Knowledge_Chunks` cho RAG |
| 3 | `seeds/001_Seed_Providers_And_Services.sql` | 4 cơ sở + 7 dịch vụ **minh họa** (`IsSample = 1`). Không có user/thú cưng/lịch hẹn/tiêm chủng/cân nặng giả. |

Mọi script chạy lại được nhiều lần (idempotent). Nếu dùng tên DB khác `PetCareAIHub`, sửa dòng `CREATE DATABASE`/`USE` ở đầu từng tệp và `DB_NAME` trong `backend/.env`.

## SSMS 2022
1. Connect tới instance, mở từng tệp theo thứ tự trên (File > Open), nhấn **Execute** (F5). Tệp dùng `GO`, SSMS tự tách batch.
2. Kiểm tra: `SELECT * FROM PetCareAIHub.dbo.Services;` phải có 7 dòng, `IsSample = 1`.

## sqlcmd
```
sqlcmd -S localhost -U sa -P "<mật khẩu>" -C -b -i database/scripts/001_Create_Schema.sql
sqlcmd -S localhost -U sa -P "<mật khẩu>" -C -b -i database/scripts/002_Create_AI_Knowledge.sql
sqlcmd -S localhost -U sa -P "<mật khẩu>" -C -b -i database/seeds/001_Seed_Providers_And_Services.sql
```
(`-C` tin cậy chứng chỉ tự ký, chỉ dùng khi dev; `-b` dừng với mã lỗi nếu có lỗi.) Dùng sqlcmd, `SET QUOTED_IDENTIFIER ON` đã nằm trong script (cần cho filtered index).

## Ghi chú thiết kế
- Id người dùng/thú cưng/lịch hẹn là `UNIQUEIDENTIFIER`; Providers/Services dùng slug (`medical-general`).
- `UX_Bookings_Pet_Slot`: filtered unique index, một bé không thể có hai lịch chưa hủy cùng ngày+giờ.
- `Bookings.PetId` là `ON DELETE SET NULL`; lịch hẹn giữ ảnh chụp `PetName/ServiceName/ProviderLabel/PriceVnd`. `Bookings.UserId` và `Medical_Records.VetId` cố ý để `NO ACTION` (tránh lỗi "multiple cascade paths"); chưa có chức năng xóa user.
- Cột `Medical_Records.PlanText` (không phải `Plan`, vì `PLAN` là từ khóa dành riêng của T-SQL).
- Mô tả dịch vụ (`Services.Description`) để trống vì bản mẫu không có mô tả; không bịa thêm.
- **Quy tắc không xóa cứng dịch vụ (Session S10):** Dịch vụ không bao giờ bị xóa cứng khỏi cơ sở dữ liệu (không có route DELETE). Khi ngừng cung cấp, hệ thống đặt `Services.IsActive = 0`. Dịch vụ ẩn sẽ không xuất hiện trên danh mục công khai (`GET /services`), không nhận lịch hẹn mới (`POST /bookings` từ chối), nhưng toàn bộ lịch sử lịch hẹn đã đặt trước đó vẫn được bảo toàn nguyên vẹn và Provider có thể kích hoạt lại (`enable`) bất kỳ lúc nào.

## Cơ chế Migration tự động
Dự án sử dụng cơ chế migration có phiên bản qua bảng `dbo.SchemaVersions` và script `backend/scripts/migrate.js`:
```bash
cd backend
npm run migrate         # Chạy các script schema và migration mới nhất
npm run migrate -- --seed # Chạy kèm script seed minh họa
```
- Tự động bỏ qua các file migration đã áp dụng trước đó (idempotent).
- Các migration tăng tiến tiếp theo được đặt trong thư mục `database/migrations/` (ví dụ `003_....sql`, `004_....sql`, `005_....sql`, `006_Provider_Profile_Legal.sql`).
  - `006_Provider_Profile_Legal.sql`: Thêm `OrgLicenseNo`, `OrgTaxCode` vào `Users` (lưu tạm thông tin pháp lý tùy chọn khi đăng ký provider); thêm `Address`, `Phone`, `Description`, `LicenseNo`, `TaxCode`, `UpdatedAt` vào `Providers` để quản lý hồ sơ cơ sở.

## Đã kiểm chứng trên SQL Server 2022 thật
Toàn bộ các script tạo schema (`001_Create_Schema.sql`), tri thức RAG (`002_Create_AI_Knowledge.sql`) và dữ liệu mẫu (`001_Seed_Providers_And_Services.sql`) đã được thực thi và kiểm chứng thành công trên Microsoft SQL Server 2022 (RTM) thật và container Docker `mcr.microsoft.com/mssql/server:2022-latest`. Mọi cú pháp T-SQL, kiểu dữ liệu (`UNIQUEIDENTIFIER`, `DATETIME2(3)`, `NVARCHAR(MAX)` JSON check constraint), chỉ mục có điều kiện (`UX_Bookings_Pet_Slot`), và câu lệnh `MERGE` đều hoạt động trơn tru không phát sinh lỗi.


## Sửa chữ tiếng Việt bị hỏng (encoding)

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

## Migration 003: loài thú cưng và cân nặng

`migrations/003_Expand_Pet_Species_And_Weight.sql` (chạy lại được): `Pets.Species` → `VARCHAR(12)` với 8 loài; `Health_Metrics.Value` → `DECIMAL(7,3)`, `CHECK (Value > 0)`. Dữ liệu cũ giữ nguyên.

## Migration 004: Vòng đời vai trò (Roles Lifecycle), liên kết Provider và AuditLog

`migrations/004_Roles_Lifecycle.sql` (chạy lại được):
- `Users`: thêm các cột `ProviderId VARCHAR(50) NULL` (FK → `Providers`), `OrgArea NVARCHAR(100) NULL`, `ApprovedBy UNIQUEIDENTIFIER NULL` (FK → `Users`), `ApprovedAt DATETIME2(3) NULL`, `MustChangePassword BIT NOT NULL DEFAULT 0`, `RejectReason NVARCHAR(200) NULL`.
- `Users`: nới rộng `CK_Users_Status` cho phép `'active'`, `'pending'`, `'disabled'`, `'rejected'`.
- `Users`: ràng buộc kiểm tra toàn vẹn tầng DB `CK_Users_ProviderLink` đảm bảo vai trò `provider` khi `active` bắt buộc phải có `ProviderId`, và người dùng không thuộc `vet`/`provider` không được gắn `ProviderId`. **Từ migration 018 (B3d):** `vet` được phép `ProviderId` NULL (bác sĩ độc lập) hoặc có giá trị (cơ sở chính), không phụ thuộc `Status`.
- `Users`: non-clustered filtered index `IX_Users_ProviderId` (WHERE `ProviderId IS NOT NULL`).
- `AuditLog`: bảng ghi vết kiểm toán quản trị (`AuditId`, `ActorUserId`, `Action`, `TargetType`, `TargetId`, `Detail`, `CreatedAt`) và index `IX_AuditLog_CreatedAt`. `Detail` không bao giờ chứa mật khẩu/token.

## Migration 005: Vô hiệu hóa token cũ bằng TokenVersion

`migrations/005_Users_TokenVersion.sql` (chạy lại được):
- `Users`: thêm cột `TokenVersion INT NOT NULL DEFAULT 0` (ràng buộc mặc định `DF_Users_TokenVersion`).
- Mọi token JWT mang claim `tv` tương ứng `user.tokenVersion`. Khi đổi mật khẩu hoặc bị khóa tài khoản (bao gồm cả cascade khóa vet khi provider bị khóa), `TokenVersion` tăng `+1` làm toàn bộ phiên cũ lập tức bị vô hiệu hóa (`401 token_revoked`).

### Quy trình duyệt đối tác (Provider) & Ý nghĩa các trạng thái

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

### Tạo tài khoản Quản trị viên (Admin)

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

## Migration 008: Lưu trữ ảnh trên Cloud / Local (`PhotoUrl`, `PhotoPublicId`, `AvatarUrl`, `AvatarPublicId`)

`migrations/008_Photos_Cloud.sql` (chạy lại được):
- `Pets`: thêm `PhotoUrl NVARCHAR(500) NULL`, `PhotoPublicId NVARCHAR(200) NULL`.
- `Users`: thêm `AvatarUrl NVARCHAR(500) NULL`, `AvatarPublicId NVARCHAR(200) NULL`.
- **Cột `Pets.Photo` (Base64 cũ):** đã lỗi thời, được **giữ lại có chủ đích** trong DB (không xóa cột ở Giai đoạn D) để chạy chuyển đổi an toàn qua `backend/scripts/migrate-photos.js` và tránh mất dữ liệu với các định dạng cũ không hợp lệ (ví dụ GIF). Sau khi chuyển đổi xong, API chỉ dùng `PhotoUrl`.

## Migration 009: Giấy phép cơ sở riêng tư (`LicenseDocKey`, `LicenseDocMime`, `LicenseDocUpdatedAt`)

`migrations/009_Providers_LicenseDoc.sql` (chạy lại được):
- `Providers`: thêm `LicenseDocKey VARCHAR(200) NULL`, `LicenseDocMime VARCHAR(40) NULL`, `LicenseDocUpdatedAt DATETIME2(3) NULL`.
- Ràng buộc `CK_Providers_LicenseDoc_Trio`: ba cột phải cùng `NULL` hoặc cùng `NOT NULL`.

`migrations/010_Chat_History.sql` (chạy lại được):
- Tạo bảng `dbo.ChatSessions` (`SessionId` PK, `UserId` FK → `Users`, `PetId` FK → `Pets ON DELETE SET NULL`, `Title`, `CreatedAt`, `UpdatedAt`) và `dbo.ChatMessages` (`MessageId` IDENTITY PK, `SessionId` FK → `ChatSessions ON DELETE CASCADE`, `Role`, `Content`, `Sources`, `Grounded`, `CreatedAt`, cùng các ràng buộc `CK_ChatMessages_Role`, `CK_ChatMessages_Sources_Json`, `CK_ChatMessages_Shape`).
- Tạo chỉ mục `IX_ChatSessions_User (UserId, UpdatedAt DESC)` và `IX_ChatMessages_Session (SessionId, CreatedAt, MessageId)`.

## Migration 011: Duyệt tri thức RAG (ReviewedBy, ReviewedAt)

`migrations/011_Knowledge_Review.sql` (chạy lại được):
- `Knowledge_Chunks`: thêm cột `ReviewedBy UNIQUEIDENTIFIER NULL` (FK → `Users(UserId)` NO CASCADE), `ReviewedAt DATETIME2(3) NULL`.
- Nới rộng CHECK constraint `CK_KC_ReviewStatus` để chấp nhận `'pending'`, `'approved'`, `'rejected'` (giá trị mặc định là `'pending'`).
- Tạo chỉ mục `IX_KC_Doc_Review (DocSlug, ReviewStatus)` để tăng tốc lọc tài liệu theo trạng thái.
- **FK_KC_ReviewedBy (NO CASCADE):** Admin đã duyệt ít nhất một chunk không thể bị xóa cứng khỏi `Users` khi chunk còn tồn tại. Phải xóa chunk trước khi xóa user (các smoke script đã xử lý đúng thứ tự).

## Migration 017: Chuyển lịch sang chi nhánh khác (`Booking_Transfers`)
Bảng nhật ký `dbo.Booking_Transfers` ghi mỗi lần khách chuyển lịch trong cùng chuỗi cơ sở (cùng `COALESCE(ParentProviderId, ProviderId)`): cơ sở/dịch vụ/ngày/giờ/giá trước và sau, người thực hiện, thời điểm. `BookingId` có `ON DELETE CASCADE` (xóa lịch xóa luôn nhật ký chuyển của lịch đó); các khóa ngoại khác `NO ACTION`; `CK_BookingTransfers_Diff` chặn chuyển về cùng cơ sở. Số lần chuyển (`transferCount`) = số dòng theo `BookingId`, giới hạn 2 ở tầng service. Xem `database/migrations/README.md`.

## Migration 019: Khai báo sức khỏe và ngày tái khám (F-6)

`migrations/019_Health_Screening_And_NextVisit.sql` (chạy lại được):
- `Bookings.HealthDeclaration` (BIT, mặc định 0), `Bookings.HealthNotes` (NVARCHAR(500) NULL), `Bookings.HealthDeclaredAt` (DATETIME2(3) NULL); `CK_Bookings_HealthNotes` chỉ cho phép ghi chú khi `HealthDeclaration = 1`.
- `Medical_Records.NextVisitDate` (DATE NULL); `CK_MedicalRecords_NextVisit` yêu cầu `NextVisitDate >= VisitDate`. Giới hạn trên (≤ ngày khám + 366 ngày) do tầng service kiểm.
- Không backfill. Lịch grooming/hotel tạo trước migration có `HealthDeclaration = 0`.
- Nhóm dịch vụ: `grooming` (tắm/spa) và `hotel` (lưu trú) bắt buộc khai báo; `medical`/`emergency` bỏ qua. Dữ liệu cũ có `VetId`/`PreferredVetId` ở lịch grooming/hotel được giữ nguyên (không sửa).

## Migration 021: Hồ sơ giấy tờ bác sĩ (`Vet_Documents`)

`migrations/021_Vet_Documents.sql` (chạy lại được, mỗi lệnh một batch `GO`):
- Bảng `dbo.Vet_Documents(VetId, DocType, FileKey, Mime, UploadedAt)`, khóa chính `(VetId, DocType)` — một tệp cho mỗi loại, tối đa 4 tệp/bác sĩ.
- `CK_VetDocuments_Type`: `DocType IN ('practice_license','degree','other','license_renewal')`. Không có loại nào cho giấy tờ tùy thân.
- `FK_VetDocuments_Users` → `Users(UserId)` **không** `ON DELETE CASCADE`: phải xóa dòng `Vet_Documents` trước khi xóa `Users` (các smoke và `cleanup-smoke-leftovers.js` đã xử lý). Không thêm cột nào vào `Users`; ràng buộc "chỉ role vet" kiểm ở tầng service.
- Chưa chạy trên SQL Server thật trong phiên viết (chờ `migrate.js` và `smoke-vet-document.js`).

## Migration 022: Thông báo trong ứng dụng (`Notifications`)

`migrations/022_Notifications.sql` (chạy lại được, mỗi lệnh DDL một batch `GO`):
- Bảng `dbo.Notifications(NotificationId, UserId, Type, Title, Body, LinkUrl, EntityType, EntityId, DedupeKey, IsRead, ReadAt, CreatedAt)`, khóa chính `NotificationId`.
- `FK_Notifications_Users` → `Users(UserId)` **`ON DELETE CASCADE`**: xóa tài khoản thì thông báo đi theo (không phải xóa tay như `Vet_Documents`).
- `CK_Notifications_LinkUrl`: `LinkUrl` chỉ là đường dẫn nội bộ — không chứa `://`, không bắt đầu `//`, bắt đầu `/` hoặc chứa `.html`, và chỉ gồm ký tự `A-Za-z0-9._~/?&=#%+-` (so sánh nhị phân nên không có `:`, `\`, khoảng trắng, dấu nháy).
- Chỉ mục: `IX_Notifications_User_Created (UserId, CreatedAt DESC, NotificationId DESC)` cho danh sách/keyset; `IX_Notifications_User_Unread (UserId) WHERE IsRead = 0` cho đếm chưa đọc; `UX_Notifications_User_Dedupe (UserId, DedupeKey) WHERE DedupeKey IS NOT NULL` (unique lọc) chống tạo trùng cùng sự kiện.
- Hai chỉ mục có `WHERE` cần `SET QUOTED_IDENTIFIER ON`; lệnh `SET` nằm cùng batch với `CREATE INDEX` để chạy đúng cả qua `sqlcmd` lẫn pool `mssql`.
- Chưa chạy trên SQL Server thật trong phiên viết (chờ `migrate.js` hai lần và `smoke-notifications.js`).

## Migration 023: Đặt lại mật khẩu (`Password_Resets`)

`migrations/023_Password_Resets.sql` (chạy lại được, mỗi lệnh DDL một batch `GO`): bảng `dbo.Password_Resets` lưu **chỉ SHA-256 của token** (dùng một lần, hạn 30 phút), `FK_Password_Resets_Users` **ON DELETE CASCADE** (xóa tài khoản thì yêu cầu đi theo, dọn dữ liệu thử không cần xóa trước), `UX_Password_Resets_TokenHash` unique, `IX_Password_Resets_User (UserId, CreatedAt DESC)` cho bộ đếm 3 yêu cầu/giờ. Chưa chạy trên SQL Server thật trong phiên viết (chờ `migrate.js` và `smoke-password-reset.js`).
