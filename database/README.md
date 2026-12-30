# Database — SQL Server 2022

Schema, migration và dữ liệu minh họa của PetCare AI Hub. Database mặc định: `PetCareAIHub`.

## Cấu trúc

```text
database/
├── scripts/      # 001_Create_Schema.sql · 002_Create_AI_Knowledge.sql   (nền)
├── migrations/   # 003 → 046, áp dụng theo thứ tự tên tệp, BẤT BIẾN sau khi áp dụng
└── seeds/        # 001_Seed_Providers_And_Services.sql · 002_Repair_Sample_Text.sql
```

| Thứ tự | Tệp | Nội dung |
|---|---|---|
| 1 | `scripts/001_Create_Schema.sql` | Tạo DB (nếu chưa có) + `Users`, `Providers`, `Services`, `Pets`, `Health_Metrics`, `Vaccinations`, `Bookings`, `Medical_Records` |
| 2 | `scripts/002_Create_AI_Knowledge.sql` | `Knowledge_Chunks` cho RAG |
| 3 | `migrations/003…046` | Tiến hóa schema (xem [`migrations/README.md`](migrations/README.md)) |
| 4 | `seeds/001_Seed_Providers_And_Services.sql` | 4 cơ sở + 7 dịch vụ **minh họa** (`IsSample = 1`). Không có user, thú cưng, lịch hẹn, tiêm chủng hay cân nặng giả |

Mọi script chạy lại được nhiều lần (idempotent). Dùng tên DB khác `PetCareAIHub` thì sửa `CREATE DATABASE`/`USE` đầu từng tệp **và** `DB_NAME` trong `backend/.env`.

## Cách 1 — Migration tự động (khuyên dùng)

Runner `backend/scripts/migrate.js` ghi phiên bản và SHA-256 vào `dbo.SchemaVersions`, bỏ qua tệp đã áp dụng và dừng với `CHECKSUM MISMATCH` nếu tệp đã áp dụng bị sửa.

```bash
cd backend
npm run migrate -- --seed --pool-only   # schema + migration + seed, chạy qua TCP
npm run migrate                         # chỉ schema + migration
```

- `--pool-only`: ép dùng pool `mssql` qua TCP (Docker/CI). Không có cờ này, trên Windows với instance có tên (`localhost\SQLEXPRESS`) hoặc đăng nhập Windows, runner ưu tiên `sqlcmd` rồi fallback sang pool.
- Chạy lần hai phải báo `0 script(s) applied`.
- **Sao lưu DB trước khi migrate** trên dữ liệu thật.

**Docker:** `docker compose -f docker-compose.dev.yml up migrate` (đặt `DB_PASSWORD` trước; mật khẩu phải đạt chính sách SQL Server).

## Cách 2 — SSMS 2022

1. Connect tới instance, mở lần lượt từng tệp theo thứ tự (File > Open), nhấn **Execute** (F5). Tệp dùng `GO`, SSMS tự tách batch.
2. Kiểm tra: `SELECT * FROM PetCareAIHub.dbo.Services;` phải có 7 dòng, `IsSample = 1`.

## Cách 3 — sqlcmd

```bash
sqlcmd -S localhost -U sa -P "<mật khẩu>" -C -b -f 65001 -i database/scripts/001_Create_Schema.sql
sqlcmd -S localhost -U sa -P "<mật khẩu>" -C -b -f 65001 -i database/scripts/002_Create_AI_Knowledge.sql
# … lần lượt các tệp trong migrations/ …
sqlcmd -S localhost -U sa -P "<mật khẩu>" -C -b -f 65001 -i database/seeds/001_Seed_Providers_And_Services.sql
```

`-C` tin chứng chỉ tự ký (chỉ dev), `-b` dừng khi có lỗi, `-f 65001` đọc UTF-8 (thiếu cờ này tiếng Việt trong seed bị hỏng). `SET QUOTED_IDENTIFIER ON` đã nằm trong script (cần cho filtered index).

## Bảng thêm cho vận hành (031–045)

| Miền | Bảng |
|---|---|
| Tiền | `Booking_Payments`, `Booking_Charges`, `Branch_Transfers` |
| Đặt lịch | `Booking_Transfers`, `Reschedule_Proposals` |
| Khám & phản hồi | `Record_Revisions`, `Complaints`, `Reviews` |

## Các bảng chính

| Miền | Bảng |
|---|---|
| Tài khoản & kiểm toán | `Users`, `AuditLog`, `Password_Resets`, `Notifications`, `SchemaVersions` |
| Cơ sở & dịch vụ | `Providers` (có `ParentProviderId` cho chuỗi chi nhánh), `Chain_Requests`, `Services`, `ProviderSchedules`, `ProviderDaysOff`, `ProviderDayOffSlots` |
| Bác sĩ | `Vet_Facilities`, `Vet_Schedules`, `Vet_Absences`, `Vet_AbsenceSlots`, `Vet_Documents` |
| Thú cưng & sức khỏe | `Pets`, `Health_Metrics`, `Vaccinations`, `Medical_Records` |
| Lịch hẹn | `Bookings`, `Booking_Transfers`, `Reviews` |
| AI | `Knowledge_Chunks`, `ChatSessions`, `ChatMessages` |

## Ghi chú thiết kế

- Id người dùng/thú cưng/lịch hẹn là `UNIQUEIDENTIFIER`; `Providers`/`Services` dùng slug (ví dụ `medical-general`).
- `UX_Bookings_Pet_Slot`: filtered unique index — một bé không thể có hai lịch chưa hủy cùng ngày + giờ.
- `Bookings.PetId` là `ON DELETE SET NULL`; lịch hẹn giữ ảnh chụp `PetName/ServiceName/ProviderLabel/PriceVnd`. `Bookings.UserId` và `Medical_Records.VetId` cố ý `NO ACTION` (tránh lỗi *multiple cascade paths*); chưa có chức năng xóa user. Khi viết script dọn dữ liệu, xóa bảng con trước (`Reviews`, `Vet_Documents`, `ChatSessions`… trước `Bookings`/`Users`).
- `Medical_Records.PlanText` (không phải `Plan`, vì `PLAN` là từ khóa dành riêng T-SQL).
- **Không xóa cứng dịch vụ:** không có route DELETE; ngừng cung cấp = `Services.IsActive = 0` (ẩn khỏi danh mục công khai, từ chối lịch mới, giữ nguyên lịch sử, bật lại được).
- Migration đã áp dụng là **bất biến**; muốn đổi, thêm migration mới (hash khóa trong `backend/tests/migrations-immutable.test.js`).

## Xác minh

Các script nền và seed đã được thực thi trên SQL Server 2022 thật (và container `mcr.microsoft.com/mssql/server:2022-latest`), và CI áp dụng toàn bộ migration trên SQL Server 2022 ở mỗi lần push.

Sửa tiếng Việt bị hỏng sau seed (lỗi mã hóa) và ghi chú chi tiết từng migration: xem [`migrations/README.md`](migrations/README.md).
