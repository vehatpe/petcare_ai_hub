# PetCare AI Hub — Backend

API REST của PetCare AI Hub: **Express 4 + SQL Server 2022 (`mssql`) + Gemini REST (embedding + generate) cho RAG**. Backend cũng phục vụ thư mục `../frontend` ở cùng origin khi `SERVE_FRONTEND=true`.

> Tổng quan dự án: [`../README.md`](../README.md) · Hợp đồng API: [`../docs/api/api-documentation.md`](../docs/api/api-documentation.md)

## Mục lục

- [Yêu cầu](#yêu-cầu)
- [Thiết lập](#thiết-lập)
- [Scripts npm](#scripts-npm)
- [Script vận hành](#script-vận-hành)
- [Biến môi trường](#biến-môi-trường)
- [Kiến trúc](#kiến-trúc)
- [Kiểm thử](#kiểm-thử)
- [Reverse proxy (`TRUST_PROXY`)](#reverse-proxy-trust_proxy)
- [Ví dụ curl](#ví-dụ-curl)
- [Giới hạn đã biết](#giới-hạn-đã-biết)

## Yêu cầu

Node.js **≥ 22**, SQL Server 2022 (Docker hoặc cài sẵn), khóa Gemini (tùy chọn, chỉ cho trợ lý AI).

## Thiết lập

```bash
cd backend
npm ci
cp .env.example .env        # điền DB_*, JWT_SECRET, GEMINI_API_KEY
```

1. Tạo schema: `npm run migrate -- --seed --pool-only` (xem [`../database/README.md`](../database/README.md)).
2. Tạo Admin: `ADMIN_PASSWORD='…' node scripts/create-admin.js --email … --name "…" --phone …`
3. Nạp tri thức RAG: `npm run ingest` (cần DB + `GEMINI_API_KEY`).
   - `npm run ingest -- --dry-run`: chỉ chia chunk, không gọi mạng/DB.
   - `npm run ingest -- --force`: bắt buộc nạp lại kể cả khi nội dung không đổi.
   - Chạy lại mỗi khi sửa `docs/knowledge-base/*.md`.
4. `npm start`, rồi mở <http://localhost:3000>.

**Production** (`NODE_ENV=production`) từ chối khởi động nếu `JWT_SECRET` ngắn hơn 32 ký tự hoặc giống giá trị mẫu.

**Không có SQL Server?** `node tests/helpers/dev-server.js 3000` chạy app thật trên dữ liệu giả trong bộ nhớ (chỉ để xem giao diện; AI trả 503).

## Scripts npm

| Lệnh | Tác dụng |
|---|---|
| `npm start` | Chạy server (`server.js`) |
| `npm test` | `node --test "tests/**/*.test.js"` — không cần mạng/SQL Server |
| `npm run migrate` | Áp dụng migration có phiên bản (`--seed` kèm dữ liệu minh họa, `--pool-only` ép chạy qua TCP) |
| `npm run smoke` | Smoke test cơ bản trên SQL Server thật |
| `npm run ingest` | Nạp tài liệu tri thức vào `Knowledge_Chunks` |
| `npm run check-sql` | Kiểm tra cú pháp T-SQL (một phần) |

## Script vận hành

Nằm trong `scripts/`:

| Script | Mục đích |
|---|---|
| `migrate.js` | Runner migration; ghi `dbo.SchemaVersions` kèm SHA-256, báo `CHECKSUM MISMATCH` nếu sửa tệp đã áp dụng |
| `create-admin.js` | Tạo Admin (idempotent; không nâng quyền ngầm; mật khẩu qua `ADMIN_PASSWORD` hoặc nhập ẩn) |
| `ingest-knowledge.js` | Chunk + embed tài liệu tri thức |
| `migrate-photos.js` | Chuyển ảnh Base64 cũ sang storage. **Sao lưu DB trước**, chạy `--dry-run` trước; khi lên production chạy với `STORAGE_DRIVER=cloudinary` |
| `check-frontend-csp.js` | Quét mọi trang HTML/JS, cấm `style=""`, `<style>`, handler inline |
| `smoke*.js` | Smoke test theo tính năng trên SQL Server thật; tự dọn dữ liệu, thoát mã ≠ 0 khi lệch baseline |
| `test-concurrent-bookings.js` | Kiểm tra đặt lịch đồng thời |
| `cleanup-smoke-leftovers.js` | Dọn dữ liệu còn sót của smoke |
| `handoff.js` | Tạo báo cáo bàn giao từ Git (`--out handoff.md [--test]`), không đọc `.env` |

## Biến môi trường

Mẫu đầy đủ có chú thích: [`.env.example`](.env.example). Bảng nhóm chính ở [README gốc](../README.md#-cấu-hình). Phần dưới là chi tiết theo nhóm.

**Mặc định AI/RAG:** `GEMINI_MODEL=gemini-3.5-flash-lite`, `GEMINI_EMBED_MODEL=gemini-embedding-001` (768 chiều, `GEMINI_EMBED_DIM`), `RAG_TOP_K=4`, `RAG_MIN_SCORE=0.6` (cần hiệu chỉnh trên dữ liệu thật), `APP_TIMEZONE=Asia/Ho_Chi_Minh`. Tên model chưa được kiểm chứng với mọi tài khoản Gemini; đổi trong env nếu cần.

### Lưu trữ ảnh (`STORAGE_DRIVER`)

- `STORAGE_DRIVER`: `local` (mặc định dev/CI) hoặc `cloudinary` (production).
- `UPLOAD_DIR`: thư mục ảnh khi dùng `local` (mặc định `backend/uploads`). **Nhớ sao lưu định kỳ.**
- `PRIVATE_UPLOAD_DIR`: tệp riêng tư (giấy phép) khi dùng `local` (mặc định `backend/private-uploads`; **không** được nằm trong hoặc trùng `UPLOAD_DIR`). Sao lưu cùng DB. Production dùng Cloudinary (`resource_type: 'raw'`, `type: 'authenticated'`).
- `UPLOAD_MAX_BYTES`: giới hạn dung lượng (mặc định `5242880` = 5 MB, từ 1024 đến 20971520).
- `PUBLIC_BASE_URL`: origin công khai để ghép URL `/uploads/...` khi dùng `local` (tùy chọn).
- `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET`: bắt buộc khi `STORAGE_DRIVER=cloudinary`.
- `PROFILE_RATE_LIMIT_MAX` (mặc định `20`, 1–1000) và `PROFILE_RATE_LIMIT_WINDOW_MS` (mặc định `900000`, 1.000–86.400.000): hạn mức riêng cho `PUT /auth/me`, khóa theo user. Giá trị sai làm server từ chối khởi động.

### Lịch sử chat AI

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `CHAT_MAX_SESSIONS` | `50` (1–200) | Số phiên tối đa mỗi người dùng |
| `CHAT_RETENTION_DAYS` | `180` (7–3650) | Số ngày lưu phiên trước khi tự dọn |
| `CHAT_HISTORY_TURNS` | `6` (0–10) | Số cặp hỏi–đáp gần nhất đưa vào prompt; `0` tắt ngữ cảnh |
| `CHAT_HISTORY_MAX_CHARS` | `4000` (500–20000) | Tổng ký tự tối đa của phần lịch sử |

### Duyệt tri thức RAG

- `RAG_REQUIRE_APPROVED` (`true`/`false`, mặc định `true`): AI chỉ dùng chunk `ReviewStatus='approved'`, nên cần Admin duyệt tài liệu sau khi nạp.
- `RAG_GENERAL_FALLBACK` (mặc định `false`): cho AI trả lời kiến thức chung khi không có tài liệu khớp.
- `RAG_CACHE_TTL_MS` (mặc định `0` = tắt): cache embedding trong bộ nhớ. Với nhiều instance, chunk mới được duyệt chỉ có hiệu lực sau khi TTL hết.

### Lịch hẹn, job nền, email

Các biến `BOOKING_*`, `JOBS_ENABLED`, `PENDING_EXPIRY_EVERY_MS`, `REMINDER_EVERY_MS`, `VET_*`, `MAIL_*`, `SMTP_*` có phạm vi giá trị và mặc định ghi ngay trong `.env.example`. Khi `MAIL_ENABLED=true` ở production, `SMTP_HOST`, `MAIL_FROM`, `APP_BASE_URL` là bắt buộc. Chưa có SMTP thì Admin dùng `POST /admin/users/:id/temp-password` để đặt mật khẩu tạm.

## Kiến trúc

`server.js` nối mô hình `mssql` thật → `createApp({ models, config, ai, clock? })` (`src/app.js`).

```text
route → controller (mỏng) → service (factory nhận phụ thuộc) → model (chỉ T-SQL tham số hóa)
```

### Dịch vụ nghiệp vụ chính (`src/services/`)

| Tệp | Phụ trách |
|---|---|
| `booking.service.js` | Đặt, xác nhận, hủy, hoàn tất, đổi/chuyển lịch, doanh thu |
| `care.service.js` | Check-in, đặt tại quầy, đề xuất dời lịch, đổi ca, khiếu nại, đánh giá, lịch quá giờ |
| `payment.service.js` | Báo cọc, xác nhận, thu, hoàn, phụ thu, hóa đơn |
| `settlement.service.js` | Phiếu chuyển tiền thu hộ giữa chi nhánh |
| `chain.service.js` | Yêu cầu liên kết/rời chuỗi chi nhánh |
| `clinical.service.js` | Bệnh án, đơn thuốc, xét nghiệm, tệp đính kèm |

Quy tắc tiền nằm ở `src/utils/payments.js` và `settlements.js`; máy trạng thái ở `booking-state.js`.

- SQL tham số hóa có kiểu (`src/models/db.js`); kiểm tra sức chứa và ghi lịch trong transaction với `UPDLOCK, HOLDLOCK`.
- "Hôm nay/bây giờ" theo `APP_TIMEZONE` (`src/utils/time.js`).
- Lỗi dùng `AppError`; dịch vụ ngoài không được gọi bên trong transaction.

### Job nền (đăng ký trong `server.js`)

| Job | Việc làm |
|---|---|
| `expirePending` | Hủy lịch chờ quá hạn |
| `sendReminders` | Nhắc lịch sắp tới |
| `healthReminders` | Nhắc tiêm và tái khám trong 7 ngày |
| `overdueTransfers` | Nhắc việc chuyển lịch/chi nhánh quá hạn |
| `careOverdue` | Nhắc và hủy lịch quá giờ, chuyển khiếu nại quá hạn |

### Công tắc đặt lịch

`BOOKING_REQUIRE_CHECKIN`, `BOOKING_AUTO_ALLOCATE`, `BOOKING_REQUIRE_STAY_DATES`, `BOOKING_PROTECT_ACTIVE_PETS`, `BOOKING_DURABLE_NOTIFICATIONS` (mặc định `true`), `BOOKING_VET_TRAVEL_MINUTES` (30). Xem bảng ở [README gốc](../README.md#-cấu-hình).

## Kiểm thử

```bash
npm test                              # 1391 test (139 tệp), DB giả (tests/helpers/fake-models.js)
node scripts/check-frontend-csp.js
node scripts/smoke.js                 # cần SQL Server thật đã migrate
```

Kiểm thử trên SQL Server thật tương ứng từng tính năng: `smoke-profile.js` (đổi hồ sơ, gồm đua SĐT), `smoke-uploads.js`, `smoke-migrate-photos.js`, `smoke-bookings.js`, … Danh sách đầy đủ ở `scripts/` và trong [`../.github/workflows/ci.yml`](../.github/workflows/ci.yml).

Test hợp đồng frontend có thể fail giả khi chạy song song trên máy yếu; chạy riêng tệp bằng `node --test tests/<tên>.test.js`.

## Reverse proxy (`TRUST_PROXY`)

Khi chạy sau reverse proxy (Nginx, Cloudflare, Traefik, AWS ALB, Ingress…), **bắt buộc** đặt `TRUST_PROXY` (ví dụ `TRUST_PROXY=1` hoặc `true`).

- **Lý do:** Express dựa vào `trust proxy` để đọc `X-Forwarded-For`. Nếu không bật, `req.ip` luôn là IP của proxy.
- **Hậu quả:** toàn bộ người dùng bị coi là một IP, các rate limit (`/auth/register`, `/auth/login`, `/auth/me`) tính chung hạn mức và đồng loạt trả `429 rate_limited`.

## Ví dụ curl

```bash
B=http://localhost:3000/api/v1
curl -s $B/auth/register -H 'Content-Type: application/json' \
  -d '{"role":"customer","fullName":"Nguyễn Văn A","email":"a@gmail.com","phone":"0912345678","password":"matkhau123"}'
TOKEN=$(curl -s $B/auth/login -H 'Content-Type: application/json' -d '{"identifier":"a@gmail.com","password":"matkhau123"}' | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.token')
curl -s $B/services
curl -s "$B/services/medical-general/slots?date=2026-12-20"
curl -s $B/pets -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Bơ","species":"dog","sex":"male","birthDate":"2024-01-15","weightKg":11.5}'
curl -s $B/dashboard/customer -H "Authorization: Bearer $TOKEN"
curl -s $B/ai/chat -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' -d '{"message":"Chó của tôi nôn 2 lần"}'
```

`/ai/chat` trả `503 ai_unavailable` nếu thiếu `GEMINI_API_KEY`, chưa nạp tài liệu hoặc Gemini lỗi; **không bao giờ** trả câu trả lời giả lập.

## Giới hạn đã biết

- CI chạy SQL Server 2022 thật (migrate + smoke), nhưng **chưa gọi Gemini thật** và **chưa thử Cloudinary thật** (đường `authenticated`/`raw`). Định dạng request/response Gemini và chất lượng truy hồi RAG cần thử trên môi trường thật.
- Tài liệu tri thức mẫu ở trạng thái `pending-veterinary-review`: cần bác sĩ thú y duyệt trước khi dùng cho người dùng thật.
- Thanh toán chỉ là ghi nhận thủ công, chưa nối cổng thanh toán.
- CI tắt một số công tắc đặt lịch cho smoke cũ; check-in, đặt tại quầy, khiếu nại và thu/hoàn tiền cần thử tay trên SQL Server thật.
