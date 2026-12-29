# 🐾 PetCare AI Hub

**Nền tảng kết nối chủ nuôi thú cưng, cơ sở thú y/spa/khách sạn thú cưng và bác sĩ thú y — có trợ lý AI tư vấn dựa trên tài liệu thú y đã được duyệt (RAG).**

[![CI](https://github.com/vehatpe/petcare_ai_hub/actions/workflows/ci.yml/badge.svg)](https://github.com/vehatpe/petcare_ai_hub/actions/workflows/ci.yml)
![Node.js](https://img.shields.io/badge/Node.js-%E2%89%A5%2022-339933?logo=nodedotjs&logoColor=white)
![Express](https://img.shields.io/badge/Express-4-000000?logo=express&logoColor=white)
![SQL Server](https://img.shields.io/badge/SQL%20Server-2022-CC2927?logo=microsoftsqlserver&logoColor=white)
![Gemini](https://img.shields.io/badge/Gemini-RAG-4285F4?logo=googlegemini&logoColor=white)

![Frontend](https://img.shields.io/badge/frontend-HTML%20%7C%20CSS%20%7C%20vanilla%20JS-F7DF1E?logo=javascript&logoColor=black)

[Tính năng](#-tính-năng) ·
[Bắt đầu nhanh](#-bắt-đầu-nhanh) ·
[Kiến trúc](#-kiến-trúc) ·
[Cấu hình](#-cấu-hình) ·
[API](#-api) ·
[Kiểm thử](#-kiểm-thử--ci) ·
[Triển khai](#-triển-khai-production) ·
[Đóng góp](#-đóng-góp)

---

## Mục lục

- [Giới thiệu](#-giới-thiệu)
- [Tính năng](#-tính-năng)
- [Công nghệ](#-công-nghệ)
- [Kiến trúc](#-kiến-trúc)
- [Cấu trúc thư mục](#-cấu-trúc-thư-mục)
- [Bắt đầu nhanh](#-bắt-đầu-nhanh)
- [Cấu hình](#-cấu-hình)
- [Vai trò và vòng đời](#-vai-trò-và-vòng-đời)
- [Luồng hoạt động](#-luồng-hoạt-động)
- [Trợ lý AI (RAG)](#-trợ-lý-ai-rag)
- [API](#-api)
- [Kiểm thử và CI](#-kiểm-thử--ci)
- [Bảo mật](#-bảo-mật)
- [Triển khai production](#-triển-khai-production)
- [Tài liệu chi tiết](#-tài-liệu-chi-tiết)
- [Trạng thái và giới hạn đã biết](#-trạng-thái-và-giới-hạn-đã-biết)
- [Đóng góp](#-đóng-góp)
- [Giấy phép](#-giấy-phép)

---

## 📖 Giới thiệu

**PetCare AI Hub** giải quyết ba việc mà người nuôi thú cưng thường phải làm rời rạc:

1. **Quản lý sức khỏe thú cưng** — hồ sơ từng bé, sổ tiêm chủng, theo dõi cân nặng, bệnh án.
2. **Tìm cơ sở, đặt lịch và thanh toán** — phòng khám, spa, khách sạn thú cưng; đặt online hoặc tại quầy, đặt cọc, check-in, hóa đơn.
3. **Hỏi đáp nhanh với trợ lý AI** — câu trả lời dựa trên kho tài liệu thú y nội bộ, kèm nguồn và lời cảnh báo y tế; nếu AI không khả dụng, hệ thống báo lỗi chứ **không bao giờ trả câu trả lời giả**.

Hệ thống phục vụ **bốn vai trò** (chủ nuôi, đối tác/cơ sở, bác sĩ, quản trị viên) với quy trình duyệt tài khoản, vòng đời lịch hẹn đầy đủ, thông báo trong ứng dụng và email giao dịch tùy chọn.

> ⚠️ **Lưu ý y tế.** Trợ lý AI chỉ cung cấp thông tin tham khảo, **không thay thế bác sĩ thú y**. Bốn tài liệu tri thức đi kèm repo là nội dung mẫu ở trạng thái `pending-veterinary-review`; cần bác sĩ thú y thẩm định và Admin duyệt trước khi dùng cho người dùng thật (xem [Trợ lý AI](#-trợ-lý-ai-rag)).

---

## ✨ Tính năng

| Vai trò | Có thể làm gì |
|---|---|
| 🐶 **Chủ nuôi** (`customer`) | Quản lý thú cưng và sổ sức khỏe · đặt lịch (chọn bác sĩ, khai báo sức khỏe, lưu trú theo giờ hoặc đêm) · hủy, đổi lịch/chi nhánh, trả lời đề xuất dời lịch · báo đã cọc · đồng ý hoặc từ chối phụ thu · xem hồ sơ khám, tải hóa đơn · khiếu nại, đánh giá · chat AI · thông báo |
| 🏥 **Cơ sở** (`provider`) | Hồ sơ và giấy phép · dịch vụ, tỷ lệ cọc · lịch làm việc, ngày nghỉ · xác nhận, **check-in**, hoàn tất, vắng mặt · **đặt lịch tại quầy** · đề xuất dời lịch, gán bác sĩ · **thu tiền, xác nhận cọc, hoàn tiền, phụ thu** · việc cần xử lý về tiền · **doanh thu** và nguồn khách (online / tại quầy) · chuỗi chi nhánh, chuyển tiền thu hộ · khiếu nại, trả lời đánh giá |
| 🩺 **Bác sĩ** (`vet`) | Hồ sơ, CCHN, giấy tờ · liên kết nhiều cơ sở, chế độ làm việc `full_time` hoặc theo ca · lịch làm việc, lịch vắng, xin đổi ca · bệnh án, đơn thuốc, kết quả xét nghiệm, tệp đính kèm, mũi tiêm |
| 🛡️ **Quản trị** (`admin`) | Duyệt và khóa tài khoản · tổng quan, **doanh thu toàn hệ thống**, AuditLog · duyệt tri thức RAG · xử lý chi nhánh quá hạn rời chuỗi · phân xử khiếu nại, ẩn đánh giá · xem lịch hẹn toàn hệ thống |

**Xuyên suốt:** chống đặt trùng bằng transaction (`UPDLOCK, HOLDLOCK`) · tự phân bổ bác sĩ, có tính thời gian di chuyển giữa cơ sở · job nền (hết hạn lịch chờ, nhắc lịch, nhắc sức khỏe, nhắc chuyển tiền và lịch quá giờ) · thông báo trong ứng dụng, email tùy chọn · thu hồi phiên bằng `TokenVersion` · lưu tệp `local` hoặc `cloudinary`.

> 💳 **Thanh toán là sổ ghi nhận, chưa nối cổng thanh toán.** Hệ thống không tự chuyển tiền: khách báo đã chuyển cọc, cơ sở đối chiếu rồi xác nhận; tiền mặt, chuyển khoản, thẻ do cơ sở ghi nhận.

---

## 🧰 Công nghệ

| Lớp | Công nghệ |
|---|---|
| **Runtime** | Node.js **≥ 22** |
| **Backend** | Express 4 · `mssql` (connection pool) · `helmet` · `cors` · `express-rate-limit` · `jsonwebtoken` (HS256) · `bcryptjs` · `multer` · `nodemailer` · `cloudinary` |
| **Cơ sở dữ liệu** | Microsoft **SQL Server 2022** · migration có phiên bản + checksum (`dbo.SchemaVersions`) |
| **AI** | **Google Gemini qua REST** (không dùng SDK): embedding `gemini-embedding-001` (768 chiều) + sinh văn bản `gemini-3.5-flash-lite` · RAG truy hồi bằng cosine similarity |
| **Frontend** | HTML + CSS + **JavaScript thuần** (IIFE gắn `window`, không bundler, không ES Modules) · CSP nghiêm ngặt, không `unsafe-inline` |
| **Kiểm thử** | `node --test` (DB giả trong bộ nhớ) · bộ smoke test chạy trên SQL Server thật · test hợp đồng frontend chạy bằng `node:vm` |
| **CI** | GitHub Actions với SQL Server 2022 làm service container |
| **Hạ tầng dev** | Docker Compose (SQL Server + job migrate) |

---

## 🏗 Kiến trúc

```mermaid
flowchart LR
    subgraph Client["Trình duyệt"]
        FE["Frontend<br/>HTML · CSS · vanilla JS"]
    end

    subgraph Server["Backend — Express 4"]
        MW["Middleware<br/>helmet/CSP · CORS · rate limit · JWT"]
        R["Routes"] --> C["Controllers (mỏng)"] --> S["Services<br/>(nghiệp vụ, DI)"] --> M["Models<br/>(chỉ T-SQL tham số hóa)"]
        J["Job nền<br/>hết hạn lịch · nhắc lịch"]
    end

    DB[("SQL Server 2022")]
    G["Gemini API<br/>embed + generate"]
    ST["Lưu trữ ảnh/tệp<br/>local · Cloudinary"]
    SM["SMTP (tùy chọn)"]

    FE -- "REST /api/v1 (JSON, Bearer JWT)" --> MW --> R
    M --> DB
    S --> G
    S --> ST
    S --> SM
    J --> S
```

**Nguyên tắc thiết kế**

- **Phân tầng cứng**: `route → controller → service → model`. Controller mỏng; service là factory nhận phụ thuộc (`createXxxService({ models, config, clock })`) nên test được bằng DB giả; model chỉ chứa T-SQL.
- **Mọi SQL đều tham số hóa có kiểu** (`models/db.js`), không nối chuỗi.
- **Dịch vụ ngoài (Gemini/Cloudinary) không được gọi bên trong transaction**; chỉ ghi DB sau khi có kết quả.
- **"Hôm nay/bây giờ" luôn theo `APP_TIMEZONE`** (mặc định `Asia/Ho_Chi_Minh`), không theo múi giờ máy chủ.
- **Một origin**: backend phục vụ luôn thư mục `frontend/` khi `SERVE_FRONTEND=true`, nên không cần CORS ở cấu hình mặc định.
- **Envelope phản hồi thống nhất**: `{ success, data, message }`, lỗi có thêm `code` và `errors`.

---

## 📁 Cấu trúc thư mục

```text
petcare_ai_hub/
├── backend/                  # API Express + script vận hành + test
│   ├── server.js             # điểm vào: nối mssql thật → createApp()
│   ├── src/
│   │   ├── app.js            # lắp ráp app (CSP, CORS, DI)
│   │   ├── config/           # đọc & kiểm tra biến môi trường
│   │   ├── routes/           # route dưới /api/v1
│   │   ├── controllers/      # lớp HTTP mỏng
│   │   ├── services/         # nghiệp vụ (booking, auth, ai-rag, chat, storage, mailer…)
│   │   ├── models/           # truy cập SQL Server
│   │   ├── middlewares/      # auth, rate limit, upload, error
│   │   ├── jobs/             # bộ lập lịch trong tiến trình
│   │   └── utils/            # validators, thời gian, khung giờ, chunker, vector…
│   ├── scripts/              # migrate · create-admin · ingest-knowledge · smoke-* · …
│   ├── tests/                # 139 tệp test + helpers (fake-models, harness, dev-server)
│   └── .env.example          # mẫu cấu hình
├── frontend/                 # giao diện tĩnh, không cần build
│   ├── index.html            # landing
│   ├── pages/                # 32 trang (đăng nhập, đặt lịch, dashboard theo vai trò…)
│   ├── css/                  # style · components · dashboard · booking · …
│   └── js/                   # config · services · components · pages · utils
├── database/
│   ├── scripts/              # schema nền + bảng tri thức RAG
│   ├── migrations/           # 003 → 045 (bất biến sau khi áp dụng)
│   └── seeds/                # dữ liệu minh họa (IsSample = 1)
├── docs/
│   ├── api/                  # api-documentation.md — hợp đồng API
│   ├── knowledge-base/       # tài liệu thú y nạp vào RAG
│   └── *.md                  # tài liệu luồng nghiệp vụ & quy ước
├── .github/workflows/ci.yml  # CI
├── docker-compose.dev.yml    # SQL Server 2022 + job migrate cho dev
└── README.md
```

---

## 🚀 Bắt đầu nhanh

### Yêu cầu

| Công cụ | Phiên bản | Ghi chú |
|---|---|---|
| Node.js | **≥ 22** | kiểm tra: `node -v` |
| Git | bất kỳ | |
| SQL Server | **2022** | dùng Docker (khuyên dùng) hoặc bản cài sẵn / SSMS |
| Docker + Compose | tùy chọn | chỉ cần nếu chạy SQL Server bằng container |
| Khóa Gemini | tùy chọn | chỉ cần cho trợ lý AI; lấy tại [Google AI Studio](https://aistudio.google.com/) |

### Cách 1 — Xem thử nhanh, **không cần SQL Server, không cần API key**

Chạy app thật trên dữ liệu **giả trong bộ nhớ** (mất khi tắt). Chỉ nhằm xem giao diện và thử luồng; **không thay thế** việc kiểm thử trên SQL Server thật.

```bash
git clone https://github.com/vehatpe/petcare_ai_hub.git
cd petcare_ai_hub/backend
npm ci
node tests/helpers/dev-server.js 3000
```

Mở <http://localhost:3000>. Trợ lý AI sẽ trả `503 ai_unavailable` ở chế độ này (đúng thiết kế).

### Cách 2 — Chạy đầy đủ với SQL Server 2022 (Docker)

**Bước 1. Clone và khởi động SQL Server**

```bash
git clone https://github.com/vehatpe/petcare_ai_hub.git
cd petcare_ai_hub

# Mật khẩu SA phải đủ mạnh theo chính sách SQL Server (≥ 8 ký tự, có hoa/thường/số/ký hiệu)
export DB_PASSWORD='PetCare@2026Strong'          # PowerShell: $env:DB_PASSWORD = 'PetCare@2026Strong'
docker compose -f docker-compose.dev.yml up -d mssql
```

Đợi container báo `healthy` (`docker compose -f docker-compose.dev.yml ps`).

**Bước 2. Cài backend và tạo `.env`**

```bash
cd backend
npm ci
cp .env.example .env
```

Mở `backend/.env` và sửa tối thiểu:

```ini
DB_PASSWORD=PetCare@2026Strong        # trùng mật khẩu ở bước 1 (mẫu "123456" KHÔNG đạt chính sách SQL Server)
JWT_SECRET=<chuỗi ngẫu nhiên>         # node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
GEMINI_API_KEY=<khóa của bạn>         # tùy chọn; bỏ trống thì /ai/chat trả 503
```

**Bước 3. Tạo schema và dữ liệu minh họa**

```bash
npm run migrate -- --seed --pool-only
```

Lệnh này tạo database `PetCareAIHub` (nếu chưa có), áp dụng `001 → 045` và seed 4 cơ sở + 7 dịch vụ minh họa. Chạy lại bao nhiêu lần cũng được: script đã áp dụng sẽ được bỏ qua sau khi kiểm tra checksum.

> 💡 Muốn gộp bước 1–3 vào một lệnh: `docker compose -f docker-compose.dev.yml up migrate` (dịch vụ `migrate` tự chờ SQL Server sẵn sàng rồi chạy migrate + seed trong container Node 22).

**Bước 4. Tạo tài khoản Admin** (Admin không đăng ký công khai)

```bash
ADMIN_PASSWORD='MatKhau12345' node scripts/create-admin.js \
  --email admin@example.com --name "Quản trị viên" --phone 0912345678
```

Nếu không đặt `ADMIN_PASSWORD`, script sẽ nhắc nhập mật khẩu ẩn. Mật khẩu: 8–72 ký tự, có cả chữ và số. Không bao giờ truyền mật khẩu qua tham số CLI.

**Bước 5. Nạp kho tri thức cho trợ lý AI** (cần `GEMINI_API_KEY`)

```bash
npm run ingest -- --dry-run     # chỉ chia chunk, không gọi mạng/DB — nên chạy thử trước
npm run ingest                  # embed bằng Gemini và ghi vào Knowledge_Chunks
```

**Bước 6. Chạy server**

```bash
npm start
```

Mở <http://localhost:3000> (giao diện) · <http://localhost:3000/api/v1/health> (kiểm tra sống).

### Cách 3 — SQL Server có sẵn (SSMS / sqlcmd)

Chạy tay các tệp trong [`database/`](database/README.md) theo thứ tự, hoặc trỏ `backend/.env` vào instance của bạn rồi dùng `npm run migrate -- --seed`. Hướng dẫn SSMS/sqlcmd và xử lý lỗi mã hóa tiếng Việt nằm trong [`database/README.md`](database/README.md).

### Thử nhanh bằng `curl`

```bash
B=http://localhost:3000/api/v1

# Đăng ký chủ nuôi
curl -s $B/auth/register -H 'Content-Type: application/json' \
  -d '{"role":"customer","fullName":"Nguyễn Văn A","email":"a@gmail.com","phone":"0912345678","password":"matkhau123"}'

# Đăng nhập, lấy token
TOKEN=$(curl -s $B/auth/login -H 'Content-Type: application/json' \
  -d '{"identifier":"a@gmail.com","password":"matkhau123"}' \
  | node -pe 'JSON.parse(require("fs").readFileSync(0)).data.token')

curl -s $B/services                                         # danh mục công khai
curl -s "$B/services/medical-general/slots?date=2026-12-20" # khung giờ trống
curl -s $B/pets -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"name":"Bơ","species":"dog","sex":"male","birthDate":"2024-01-15","weightKg":11.5}'
curl -s $B/dashboard/customer -H "Authorization: Bearer $TOKEN"
curl -s $B/ai/chat -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"message":"Chó của tôi nôn 2 lần"}'
```

---

## ⚙ Cấu hình

Toàn bộ cấu hình đi qua biến môi trường (nạp từ `backend/.env`). Mẫu đầy đủ, có chú thích: [`backend/.env.example`](backend/.env.example). Nhóm quan trọng nhất:

| Nhóm | Biến | Mặc định | Ý nghĩa |
|---|---|---|---|
| **Database** | `DB_SERVER` `DB_PORT` `DB_NAME` `DB_USER` `DB_PASSWORD` | `localhost` · `1433` · `PetCareAIHub` · `sa` | Kết nối SQL Server |
| | `DB_ENCRYPT` `DB_TRUST_SERVER_CERT` | `true` · `true` | `TRUST_SERVER_CERT=true` **chỉ cho dev** (chứng chỉ tự ký) |
| **Auth** | `JWT_SECRET` | — | **Bắt buộc ≥ 32 ký tự ở production**, không được giống giá trị mẫu |
| **AI** | `GEMINI_API_KEY` | — | Thiếu thì `/ai/chat` trả `503 ai_unavailable` |
| | `GEMINI_MODEL` · `GEMINI_EMBED_MODEL` · `GEMINI_EMBED_DIM` | `gemini-3.5-flash-lite` · `gemini-embedding-001` · `768` | Đổi nếu tài khoản của bạn dùng model khác |
| | `RAG_TOP_K` · `RAG_MIN_SCORE` | `4` · `0.6` | Số đoạn truy hồi · ngưỡng điểm tối thiểu (cần hiệu chỉnh trên dữ liệu thật) |
| | `RAG_REQUIRE_APPROVED` | `true` | Chỉ dùng tài liệu đã được Admin duyệt |
| | `RAG_GENERAL_FALLBACK` | `false` | `true` ⇒ cho AI trả lời kiến thức chung khi không có tài liệu khớp |
| **Server** | `PORT` · `SERVE_FRONTEND` · `APP_TIMEZONE` | `3000` · `true` · `Asia/Ho_Chi_Minh` | |
| | `CORS_ORIGIN` | rỗng | Dev: cho phép Live Server `5500/5501`; production: không CORS |
| | `TRUST_PROXY` | — | **Bắt buộc** khi chạy sau reverse proxy (xem [Triển khai](#-triển-khai-production)) |
| **Lưu trữ** | `STORAGE_DRIVER` | `local` | `local` hoặc `cloudinary` (khuyến nghị production) |
| | `UPLOAD_DIR` · `PRIVATE_UPLOAD_DIR` · `UPLOAD_MAX_BYTES` | `backend/uploads` · `backend/private-uploads` · 5 MB | Hai thư mục phải tách nhau |
| | `CLOUDINARY_CLOUD_NAME` `CLOUDINARY_API_KEY` `CLOUDINARY_API_SECRET` | — | Bắt buộc khi `cloudinary` |
| **Email** | `MAIL_ENABLED` | `false` | Tắt thì chỉ ghi log `mail_skipped`; bật thì cần `SMTP_HOST`, `MAIL_FROM`, `APP_BASE_URL` |
| **Lịch hẹn** | `BOOKING_CANCEL_WINDOW_HOURS` · `BOOKING_PENDING_TTL_HOURS` · `BOOKING_REMINDER_LEAD_HOURS` · `BOOKING_SLOT_MINUTES` | `2` · `24` · `24` · `90` | Cửa sổ hủy, hạn chờ xác nhận, nhắc lịch, ngân sách phút/khung |
| **Job nền** | `JOBS_ENABLED` | `true` (tắt khi `NODE_ENV=test`) | Bật/tắt job hết hạn & nhắc lịch |
| **Rate limit** | `AUTH_RATE_LIMIT_MAX` · `AI_RATE_LIMIT_MAX` · `UPLOAD_RATE_LIMIT_MAX` … | `15` · `20` · `30` / 15 phút | Xem `.env.example` |

### Công tắc nghiệp vụ đặt lịch

| Biến | Mặc định | Ý nghĩa |
|---|---|---|
| `BOOKING_REQUIRE_CHECKIN` | `true` | Phải check-in trước khi hoàn tất |
| `BOOKING_AUTO_ALLOCATE` | `true` | Tự phân bổ bác sĩ |
| `BOOKING_VET_TRAVEL_MINUTES` | `30` | Thời gian di chuyển giữa hai cơ sở (0–90) |
| `BOOKING_REQUIRE_STAY_DATES` | `true` | Lưu trú phải có thời gian trả |
| `BOOKING_PROTECT_ACTIVE_PETS` | `true` | Bảo vệ thú cưng đang có lịch mở |
| `BOOKING_DURABLE_NOTIFICATIONS` | `true` | Gửi thông báo lịch hẹn theo cơ chế bền |
| `BOOKING_MIN_LEAD_MINUTES` · `BOOKING_MAX_ADVANCE_DAYS` · `BOOKING_MAX_PENDING` | `120` · `90` · `10` | Đặt trước tối thiểu · xa nhất · số lịch chờ mỗi khách |

Chi tiết từng nhóm (lưu trữ ảnh, lịch sử chat, duyệt RAG, rate limit) có trong [`backend/README.md`](backend/README.md).

---

## 👥 Vai trò và vòng đời

### Tài khoản

| Vai trò | Cách có tài khoản | Trạng thái ban đầu |
|---|---|---|
| `customer` | Đăng ký công khai | `active` — đăng nhập ngay |
| `provider` | Đăng ký công khai (kèm thông tin cơ sở) | `pending` — **Admin duyệt** mới đăng nhập được; duyệt xong hệ thống tạo bản ghi `Providers` |
| `vet` | Cơ sở tạo (mật khẩu tạm, **bắt buộc đổi lần đầu**) hoặc **đăng ký độc lập** kèm số CCHN | `active` (do cơ sở tạo) / `pending` (độc lập, chờ Admin) |
| `admin` | **Chỉ** qua script `create-admin.js` | `active` |

Trạng thái: `pending` → `active` ⇄ `disabled`; `pending` → `rejected` (kết thúc vòng đời, phải đăng ký lại bằng email/SĐT khác). Khóa một cơ sở sẽ khóa liên đới các bác sĩ thuộc cơ sở đó.

Khách đến quầy chưa có tài khoản được cơ sở tạo hộ với mật khẩu tạm (hiện một lần, bắt buộc đổi khi đăng nhập).

---

## 🔄 Luồng hoạt động

### Vòng đời lịch hẹn

```mermaid
stateDiagram-v2
    [*] --> pending: Đặt online
    [*] --> confirmed: Đặt tại quầy
    pending --> confirmed: Cơ sở xác nhận
    pending --> cancelled: Hủy, từ chối, quá hạn
    confirmed --> completed: Check-in rồi hoàn tất
    confirmed --> cancelled: Hủy
    confirmed --> no_show: Khách không đến
```

`completed`, `cancelled`, `no_show` là trạng thái cuối; chuyển sai trả `409 invalid_transition`.

### Đặt lịch online

1. Khách chọn thú cưng, dịch vụ, ngày, khung giờ (và bác sĩ nếu muốn).
2. Hệ thống kiểm tra lịch cơ sở và ngân sách phút của khung, rồi tạo lịch `pending`. Nếu dịch vụ có tỷ lệ cọc thì tính tiền cọc.
3. Khách chuyển cọc rồi **báo đã cọc**; cơ sở **xác nhận đã nhận** hoặc **từ chối** khoản báo.
4. Cơ sở xác nhận lịch (gán bác sĩ nếu cần), hoặc đề xuất ngày giờ khác để khách chấp nhận/từ chối.
5. Check-in (mở từ 60 phút trước giờ hẹn; hoàn tác được trong 15 phút nếu chưa có bệnh án hay phụ thu sau đó).
6. Khám hoặc làm dịch vụ. Lịch khám phải có bệnh án mới hoàn tất được.
7. Thu phần còn lại → hoàn tất → có hóa đơn khi đã thu đủ → khách đánh giá.

### Đặt lịch tại quầy

Cơ sở tra số điện thoại → dùng tài khoản sẵn có hoặc tạo khách mới → thêm thú cưng nếu cần → đặt lịch. Lịch vào thẳng `confirmed`, không yêu cầu cọc, được đánh dấu nguồn `counter`. Cơ sở chỉ thấy lịch sử của khách tại chính cơ sở mình.

### Tiền cọc, hoàn tiền, phụ thu

| Tình huống | Xử lý |
|---|---|
| Khách hủy lịch đã xác nhận khi còn dưới 24 giờ, hoặc vắng mặt | Cơ sở giữ cọc |
| Hủy sớm hơn, hoặc cơ sở/hệ thống hủy | Hoàn toàn bộ số đã thu |
| Phát sinh thêm chi phí | Cơ sở lập phụ thu kèm sự đồng ý của khách (trên ứng dụng hoặc trực tiếp tại quầy) |

Số còn phải thu = giá dịch vụ (đơn giá × số giờ/đêm nếu lưu trú) + phụ thu khách đã đồng ý − số đã thu.

### Khiếu nại

Khách khiếu nại trong 7 ngày (chất lượng dịch vụ, hoặc bị báo vắng sai) → cơ sở phản hồi, có thể đề nghị hoàn tiền → khách chấp nhận hoặc chuyển Admin. Quá 3 ngày không phản hồi thì tự chuyển Admin.

### Lịch quá giờ chưa chốt

Cơ sở được nhắc sau 2, 24 và 48 giờ; sau 72 giờ lịch chưa check-in, không có bệnh án sẽ bị hệ thống hủy.

### Chuỗi chi nhánh và doanh thu

- Chi nhánh gửi yêu cầu liên kết (hoặc rời chuỗi), cơ sở cha duyệt. Admin chỉ xem và gỡ.
- Khách có thể đổi lịch hoặc chuyển sang chi nhánh khác. Tiền chi nhánh cũ đã thu được theo dõi bằng **phiếu chuyển tiền thu hộ**: `pending → sent → received`.
- Cơ sở và Admin xem doanh thu theo khoảng thời gian; cơ sở xem thêm nguồn lịch online / tại quầy.

---

## 🤖 Trợ lý AI (RAG)

```text
docs/knowledge-base/*.md ──ingest──► chunk (~800 ký tự) ──Gemini embed──► Knowledge_Chunks (pending)
                                                                              │ Admin duyệt theo tài liệu
Câu hỏi ─► embed ─► cosine top-K (mặc định chỉ chunk 'approved') ─► prompt + lịch sử ─► Gemini ─► trả lời + nguồn + cảnh báo y tế
```

- **Luôn có cảnh báo y tế**, do server gắn; nội dung AI không tự chứa lời cảnh báo.
- **Không bao giờ trả câu giả**: thiếu API key, chưa có tài liệu được duyệt (khi không bật `RAG_GENERAL_FALLBACK`) hoặc Gemini lỗi ⇒ `503 ai_unavailable`, không lưu phiên.
- **Lịch sử phiên chat** lưu trong DB (tối đa 50 phiên/người, tự dọn sau 180 ngày, người dùng xóa được vĩnh viễn); 6 cặp hỏi–đáp gần nhất được đưa vào ngữ cảnh.
- **Quy trình duyệt tri thức**: `npm run ingest` nạp tài liệu ở trạng thái `pending` → Admin duyệt từng tài liệu trong *Admin Dashboard → Tri thức RAG* (`RAG_REQUIRE_APPROVED` mặc định đã bật). Sửa nội dung tài liệu rồi nạp lại sẽ đặt tài liệu đó về `pending`; nội dung không đổi thì giữ nguyên quyết định duyệt.

Chi tiết: [`docs/knowledge-review.md`](docs/knowledge-review.md) · [`docs/chat-history-policy.md`](docs/chat-history-policy.md).

---

## 🔌 API

- **Base URL:** `/api/v1` · **Xác thực:** `Authorization: Bearer <jwt>` · **Định dạng:** JSON (UTF-8)
- **Phản hồi thành công:** `{ "success": true, "data": …, "message": "…" }`
- **Phản hồi lỗi:** `{ "success": false, "data": null, "message": "…", "code": "validation", "errors": { "email": "…" } }`
- **Phân trang:** `?page=&limit=` kèm `meta: { page, limit, total, totalPages }`
- **Quy ước:** ngày `YYYY-MM-DD`, giờ `HH:mm`, thời điểm ISO-8601 UTC, tiền là số nguyên VND.
- **Mã lỗi chính:** `401 unauthenticated|credentials|token_revoked` · `403 forbidden|pending|disabled|must_change_password` · `404` · `409 duplicate|conflict|invalid_transition` · `422 validation` · `429 rate_limited` · `503 ai_unavailable`

| Nhóm | Ví dụ endpoint |
|---|---|
| Hệ thống | `GET /health` |
| Auth | `POST /auth/register` · `POST /auth/login` · `GET\|PUT /auth/me` · `POST /auth/forgot-password` · `POST /auth/change-password` |
| Danh mục (công khai) | `GET /providers` · `GET /services` · `GET /services/:id/slots` · `GET /services/:id/vets` |
| Chủ nuôi | `/pets` · `/bookings` · `/bookings/:id/payments` · `/bookings/:id/records` · `/complaints` · `/dashboard/customer` · `/ai/chat` · `/ai/sessions` |
| Cơ sở | `/provider/profile` · `/provider/services` · `/provider/bookings` · `/provider/schedule` · `/provider/vets` · `/provider/counter/*` · `/provider/revenue` · `/provider/money-tasks` · `/provider/settlements` · `/provider/chain` |
| Bác sĩ | `/vet/overview` · `/vet/bookings` · `/vet/schedule` · `/vet/facilities` · `/vet/profile/documents/:type` |
| Quản trị | `/admin/users` · `/admin/overview` · `/admin/knowledge` · `/admin/bookings` · `/admin/revenue` |
| Thông báo | `/notifications` · `/notifications/unread-count` |

📚 **Đặc tả đầy đủ (DTO, quy tắc nghiệp vụ, mã lỗi, ví dụ):** [`docs/api/api-documentation.md`](docs/api/api-documentation.md)

---

## 🧪 Kiểm thử và CI

```bash
cd backend

npm test                          # toàn bộ unit/contract test — không cần mạng hay SQL Server
npm run check-sql                 # kiểm tra cú pháp T-SQL (một phần)
node scripts/check-frontend-csp.js   # đảm bảo frontend không vi phạm CSP (style="", <style>…)
```

| Tầng | Công cụ | Phạm vi | Cần DB thật? |
|---|---|---|---|
| Unit / integration | `node --test` + `tests/helpers/fake-models.js` | Service, route, validator, frontend contract (`node:vm`) | Không |
| Smoke | `scripts/smoke*.js` | Luồng nghiệp vụ end-to-end qua REST trên **SQL Server 2022 thật**, tự dọn dữ liệu | **Có** |
| Đồng thời | `scripts/test-concurrent-bookings.js` | Nhiều request đặt cùng một khung giờ | **Có** |

Chạy một smoke test (cần DB đã migrate và `JWT_SECRET` trong `.env`):

```bash
node scripts/smoke.js
node scripts/smoke-bookings.js
```

**CI** (`.github/workflows/ci.yml`) chạy trên mỗi push vào `main`/`master`/`giai-doan-*` và mỗi PR vào `main`/`master`: dựng SQL Server 2022 container → `npm ci` → `migrate --seed` → các smoke test chính → `npm test`.

CI đặt một số công tắc nghiệp vụ về `false` (check-in, tự phân bổ bác sĩ, ngày trả lưu trú…) cho các smoke cũ, nên **CI không kiểm chứng các luồng này trên SQL Server thật**.

Một số test hợp đồng frontend phụ thuộc thời gian tải trang và có thể fail giả khi chạy song song trên máy yếu; chạy lại riêng tệp đó để xác nhận.

> Ghi chú: DB giả **không** bắt được lỗi kiểu dữ liệu hay ràng buộc của SQL Server, vì vậy mọi đường SQL mới phải kèm smoke test chạy trên SQL Server thật.

---

## 🔒 Bảo mật

- **Mật khẩu** băm bằng bcrypt; tối thiểu 8 ký tự gồm chữ và số, tối đa 72.
- **JWT HS256** mang `tv` (TokenVersion) — đổi mật khẩu hoặc khóa tài khoản vô hiệu hóa ngay mọi phiên cũ. Production từ chối khởi động nếu `JWT_SECRET` ngắn hơn 32 ký tự hoặc trùng giá trị mẫu.
- **Phân quyền theo chủ sở hữu**: `UserId` luôn lấy từ token, không từ body; truy cập sai chủ trả `404` để không lộ sự tồn tại.
- **CSP chặt** (`script-src 'self'`, không `unsafe-inline`), `helmet`, `x-powered-by` tắt, giới hạn JSON 100 KB; test tự động cấm `style=""` và handler inline ở frontend.
- **Rate limit tách tầng**: login/register, quên/đặt lại mật khẩu, `/auth/me`, đổi mật khẩu, cập nhật hồ sơ, upload, thông báo, AI chat (khóa theo user).
- **Upload**: kiểm tra magic bytes, giới hạn dung lượng; giấy phép cơ sở/bác sĩ lưu **riêng tư** (không có URL công khai).
- **Audit log** cho thao tác quản trị; không ghi mật khẩu, token hay nội dung chat người dùng.
- **Dữ liệu sức khỏe** (chat, bệnh án) chỉ chủ sở hữu đọc được và có đường xóa.
- **Lỗi 5xx** không lộ chi tiết nội bộ; API khóa tài khoản không tiết lộ email có tồn tại.

Phát hiện lỗ hổng? Vui lòng **không** mở issue công khai — liên hệ riêng với chủ repo (xem [Liên hệ](#-giấy-phép)).

---

## 🚢 Triển khai production

Danh sách kiểm tra trước khi lên môi trường thật:

- [ ] `NODE_ENV=production`
- [ ] `JWT_SECRET` ≥ 32 ký tự ngẫu nhiên: `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"`
- [ ] `DB_TRUST_SERVER_CERT=false` và dùng chứng chỉ hợp lệ; không dùng tài khoản `sa`
- [ ] **`TRUST_PROXY`** được đặt đúng khi chạy sau Nginx/Cloudflare/ALB/Ingress (ví dụ `TRUST_PROXY=1`)
- [ ] `STORAGE_DRIVER=cloudinary` (đĩa nhiều nền tảng là tạm thời) hoặc có sao lưu `UPLOAD_DIR` + `PRIVATE_UPLOAD_DIR` cùng DB
- [ ] `RAG_REQUIRE_APPROVED=true` sau khi bác sĩ thú y thẩm định và Admin duyệt tài liệu
- [ ] `MAIL_ENABLED=true` với `SMTP_HOST`, `MAIL_FROM`, `APP_BASE_URL` (https)
- [ ] `CORS_ORIGIN` chỉ khi frontend chạy ở origin khác
- [ ] **Sao lưu DB trước mỗi lần migrate**; chạy `npm run migrate` hai lần (lần hai phải `0 applied`)
- [ ] Nếu chạy nhiều instance: cân nhắc tách job nền sang worker/cron riêng (hiện job chạy trong tiến trình, idempotent)

> **Vì sao `TRUST_PROXY` quan trọng?** Nếu thiếu, Express thấy mọi request đến từ IP của reverse proxy, các rate limiter coi toàn bộ người dùng là *một* địa chỉ và cùng chặn `429 rate_limited`.

---

## 📚 Tài liệu chi tiết

| Tài liệu | Nội dung |
|---|---|
| [`docs/api/api-documentation.md`](docs/api/api-documentation.md) | Hợp đồng API đầy đủ |
| [`backend/README.md`](backend/README.md) | Cấu hình, script vận hành, kiến trúc backend |
| [`frontend/README.md`](frontend/README.md) | Cấu trúc frontend, quy ước, cách dev |
| [`database/README.md`](database/README.md) · [`migrations/README.md`](database/migrations/README.md) | Schema, migration, ghi chú từng phiên bản |
| [`docs/README.md`](docs/README.md) | Mục lục các tài liệu luồng nghiệp vụ |

---

## 🧭 Trạng thái và giới hạn đã biết

Dự án đã hoàn thành các giai đoạn A → F (migration, phân quyền 4 vai trò, upload ảnh, giấy phép, lịch sử chat, duyệt tri thức, đánh giá, chuỗi chi nhánh, bác sĩ độc lập, thông báo, quên mật khẩu, đặt lịch theo ngân sách phút, check-in, đặt tại quầy, thanh toán ghi nhận, doanh thu, khiếu nại). Những điều cần biết trước khi dùng thật:

- **Tri thức thú y là nội dung mẫu**, chưa được bác sĩ thú y thẩm định.
- **Cloudinary (đường `authenticated`/`raw` cho giấy phép) và Gemini thật** chưa được kiểm thử tự động trong CI (CI chạy SQL Server thật nhưng dùng driver `local` và không gọi Gemini). Cần thử với tài khoản thật trước khi production.
- `RAG_MIN_SCORE` là ngưỡng khởi điểm, cần hiệu chỉnh trên dữ liệu thật.
- **Chưa có**: cổng thanh toán trực tuyến (VNPay, PayOS…), tài khoản lễ tân riêng, refresh token, xác minh email khi đổi email, dark mode, Dockerfile/CD cho production.
- Job nền chạy trong tiến trình; nhiều instance vẫn an toàn nhưng sẽ quét trùng.

---

## 🤝 Đóng góp

Mọi đóng góp đều được hoan nghênh. Quy trình ngắn gọn:

1. Fork repo và tạo nhánh từ `main`: `git checkout -b feat/ten-tinh-nang`
2. Viết code **kèm test**; chạy `npm test` và `node scripts/check-frontend-csp.js` (trong `backend/`).
3. Cập nhật tài liệu liên quan (đặc biệt `docs/api/api-documentation.md` khi đổi API).
4. Commit theo [Conventional Commits](https://www.conventionalcommits.org/) (`feat(booking): …`, `fix(db): …`) và mở Pull Request.

---

## 📄 Giấy phép

Repo hiện **chưa có tệp `LICENSE`**; theo mặc định, mọi quyền được bảo lưu cho tác giả. Nếu muốn cho phép người khác sử dụng/đóng góp, hãy thêm giấy phép phù hợp (ví dụ MIT) rồi cập nhật mục này.

**Tác giả:** [@vehatpe](https://github.com/vehatpe) · Báo lỗi / góp ý: [Issues](https://github.com/vehatpe/petcare_ai_hub/issues)

Made with 🐾 for pets and the people who love them.

