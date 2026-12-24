# 🐾 PetCare AI Hub

**Bản giai đoạn 2–3:** xem [tài liệu bàn giao, nâng cấp và demo cuối kỳ](GIAI_DOAN_2_3.md).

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

</div>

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
2. **Tìm cơ sở và đặt lịch** — phòng khám, spa, khách sạn thú cưng; chọn dịch vụ, khung giờ và (nếu muốn) bác sĩ.
3. **Hỏi đáp nhanh với trợ lý AI** — câu trả lời dựa trên kho tài liệu thú y nội bộ, kèm nguồn và lời cảnh báo y tế; nếu AI không khả dụng, hệ thống báo lỗi chứ **không bao giờ trả câu trả lời giả**.

Hệ thống phục vụ **bốn vai trò** (chủ nuôi, đối tác/cơ sở, bác sĩ, quản trị viên) với quy trình duyệt tài khoản, vòng đời lịch hẹn đầy đủ, thông báo trong ứng dụng và email giao dịch tùy chọn.

> ⚠️ **Lưu ý y tế.** Trợ lý AI chỉ cung cấp thông tin tham khảo, **không thay thế bác sĩ thú y**. Bốn tài liệu tri thức đi kèm repo là nội dung mẫu ở trạng thái `pending-veterinary-review`; cần bác sĩ thú y thẩm định và Admin duyệt trước khi dùng cho người dùng thật (xem [Trợ lý AI](#-trợ-lý-ai-rag)).

---

## ✨ Tính năng

| Vai trò | Có thể làm gì |
|---|---|
| 🐶 **Chủ nuôi** (`customer`) | Đăng ký/đăng nhập · quản lý nhiều thú cưng (8 loài, ảnh, cân nặng, vi mạch) · sổ tiêm chủng & chỉ số sức khỏe · xem cơ sở/dịch vụ/khung giờ trống · **đặt lịch** (có chọn bác sĩ, khai báo sức khỏe cho grooming/lưu trú) · hủy, **chuyển lịch sang chi nhánh khác** · đánh giá sau dịch vụ · chat với trợ lý AI có lịch sử phiên · nhận thông báo |
| 🏥 **Đối tác / Cơ sở** (`provider`) | Đăng ký chờ duyệt · hồ sơ cơ sở & **giấy phép đính kèm (riêng tư)** · quản lý dịch vụ (ẩn/hiện, không xóa cứng) · giờ làm việc theo tuần + ngày nghỉ/ngày ngoại lệ · xác nhận/hoàn tất lịch hẹn, thẩm định sức khỏe · quản lý **chuỗi chi nhánh** · duyệt yêu cầu liên kết bác sĩ · xem đánh giá |
| 🩺 **Bác sĩ** (`vet`) | Tạo bởi cơ sở (mật khẩu tạm, bắt buộc đổi lần đầu) **hoặc đăng ký độc lập** · hồ sơ chuyên môn, **CCHN + hạn gia hạn**, tải giấy tờ · liên kết với một hoặc nhiều cơ sở · lịch làm việc và lịch vắng theo từng cơ sở (có cảnh báo báo trước 7 ngày) · khám, hoàn tất lịch, ghi bệnh án & mũi tiêm |
| 🛡️ **Quản trị** (`admin`) | Duyệt/từ chối/khóa/mở khóa tài khoản · cấp mật khẩu tạm khi chưa có SMTP · tổng quan hệ thống · nhật ký kiểm toán (`AuditLog`) · **duyệt tri thức RAG theo tài liệu** · xem giấy phép cơ sở (có ghi vết) · quản lý toàn bộ lịch hẹn |

**Tính năng xuyên suốt**

- **Đặt lịch theo ngân sách phút** — mỗi khung giờ có ngân sách thời lượng; kiểm tra sức chứa và ghi lịch trong một transaction (`UPDLOCK, HOLDLOCK`) để chống đặt trùng khi nhiều người cùng đặt.
- **Job nền trong tiến trình** — tự hủy lịch `pending` quá hạn, nhắc lịch `confirmed` sắp tới (an toàn khi chạy nhiều instance nhờ cờ `ReminderSentAt`).
- **Thông báo trong ứng dụng** (chuông + hộp thư, chống trùng bằng `DedupeKey`) và **email giao dịch** (mặc định tắt, bật bằng SMTP).
- **Quên/đặt lại mật khẩu** an toàn: token lưu dạng SHA-256, dùng một lần, hạn 30 phút, không lộ email có tồn tại hay không.
- **Thu hồi phiên tức thì** qua `TokenVersion` (đổi mật khẩu/bị khóa → mọi token cũ trả `401 token_revoked`).
- **Lưu ảnh** qua driver `local` hoặc `cloudinary`; tệp giấy tờ nhạy cảm lưu riêng tư, kiểm tra magic bytes.

---

## 🧰 Công nghệ

| Lớp | Công nghệ |
|---|---|
| **Runtime** | Node.js **≥ 22** |
| **Backend** | Express 4 · `mssql` (connection pool) · `helmet` · `cors` · `express-rate-limit` · `jsonwebtoken` (HS256) · `bcryptjs` · `multer` · `nodemailer` · `cloudinary` |
| **Cơ sở dữ liệu** | Microsoft **SQL Server 2022** · migration có phiên bản + checksum (`dbo.SchemaVersions`) |
| **AI** | **Google Gemini qua REST** (không dùng SDK): embedding `gemini-embedding-001` (768 chiều) + sinh văn bản `gemini-2.5-flash` · RAG truy hồi bằng cosine similarity |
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
│   │   ├── routes/           # ~118 route dưới /api/v1
│   │   ├── controllers/      # lớp HTTP mỏng
│   │   ├── services/         # nghiệp vụ (booking, auth, ai-rag, chat, storage, mailer…)
│   │   ├── models/           # truy cập SQL Server
│   │   ├── middlewares/      # auth, rate limit, upload, error
│   │   ├── jobs/             # bộ lập lịch trong tiến trình
│   │   └── utils/            # validators, thời gian, khung giờ, chunker, vector…
│   ├── scripts/              # migrate · create-admin · ingest-knowledge · smoke-* · …
│   ├── tests/                # ~125 tệp test + helpers (fake-models, harness, dev-server)
│   └── .env.example          # mẫu cấu hình
├── frontend/                 # giao diện tĩnh, không cần build
│   ├── index.html            # landing
│   ├── pages/                # 30 trang (đăng nhập, đặt lịch, dashboard theo vai trò…)
│   ├── css/                  # style · components · dashboard · booking · …
│   └── js/                   # config · services · components · pages · utils
├── database/
│   ├── scripts/              # schema nền + bảng tri thức RAG
│   ├── migrations/           # 003 → 029 (bất biến sau khi áp dụng)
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

Lệnh này tạo database `PetCareAIHub` (nếu chưa có), áp dụng `001 → 032` và seed 4 cơ sở + 7 dịch vụ minh họa. Chạy lại bao nhiêu lần cũng được: script đã áp dụng sẽ được bỏ qua sau khi kiểm tra checksum.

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
| | `GEMINI_MODEL` · `GEMINI_EMBED_MODEL` · `GEMINI_EMBED_DIM` | `gemini-2.5-flash` · `gemini-embedding-001` · `768` | Đổi nếu tài khoản của bạn dùng model khác |
| | `RAG_TOP_K` · `RAG_MIN_SCORE` | `4` · `0.6` | Số đoạn truy hồi · ngưỡng điểm tối thiểu (cần hiệu chỉnh trên dữ liệu thật) |
| | `RAG_REQUIRE_APPROVED` | `false` | `true` ⇒ chỉ dùng tài liệu đã được Admin duyệt. **Khuyến nghị bật ở production** |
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

### Lịch hẹn

```mermaid
stateDiagram-v2
    [*] --> pending: Chủ nuôi đặt lịch
    pending --> confirmed: Cơ sở xác nhận (có thể gán bác sĩ)
    pending --> cancelled: Chủ nuôi / cơ sở hủy · tự hủy khi quá hạn
    confirmed --> completed: Hoàn tất khám / dịch vụ
    confirmed --> cancelled: Hủy (trong cửa sổ cho phép)
    confirmed --> no_show: Khách không đến
    completed --> [*]
    cancelled --> [*]
    no_show --> [*]
```

Các trạng thái cuối (`completed`, `cancelled`, `no_show`) không chuyển tiếp được nữa; chuyển sai trả `409 invalid_transition`. Lịch `pending` quá `BOOKING_PENDING_TTL_HOURS` (hoặc sát giờ hẹn mà chưa được xác nhận) sẽ tự hủy.

---

## 🤖 Trợ lý AI (RAG)

```text
docs/knowledge-base/*.md ──ingest──► chunk (~800 ký tự) ──Gemini embed──► Knowledge_Chunks (pending)
                                                                              │ Admin duyệt theo tài liệu
Câu hỏi ─► embed ─► cosine top-K (chỉ chunk 'approved' nếu RAG_REQUIRE_APPROVED) ─► prompt + lịch sử ─► Gemini ─► trả lời + nguồn + cảnh báo y tế
```

- **Luôn có cảnh báo y tế**, do server gắn; nội dung AI không tự chứa lời cảnh báo.
- **Không bao giờ trả câu giả**: thiếu API key, chưa nạp tài liệu hoặc Gemini lỗi ⇒ `503 ai_unavailable`, không lưu phiên.
- **Lịch sử phiên chat** lưu trong DB (tối đa 50 phiên/người, tự dọn sau 180 ngày, người dùng xóa được vĩnh viễn); 6 cặp hỏi–đáp gần nhất được đưa vào ngữ cảnh.
- **Quy trình duyệt tri thức**: `npm run ingest` nạp tài liệu ở trạng thái `pending` → Admin duyệt từng tài liệu trong *Admin Dashboard → Tri thức RAG* → bật `RAG_REQUIRE_APPROVED=true`. Sửa nội dung tài liệu rồi nạp lại sẽ đặt tài liệu đó về `pending`; nội dung không đổi thì giữ nguyên quyết định duyệt.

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
| Chủ nuôi | `/pets` · `/health-records` · `/bookings` · `/dashboard/customer` · `/ai/chat` · `/ai/sessions` |
| Cơ sở | `/provider/profile` · `/provider/services` · `/provider/bookings` · `/provider/schedule` · `/provider/vets` |
| Bác sĩ | `/vet/overview` · `/vet/bookings` · `/vet/schedule` · `/vet/facilities` · `/vet/profile/documents/:type` |
| Quản trị | `/admin/users` · `/admin/overview` · `/admin/knowledge` · `/admin/bookings` |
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
| Smoke | `scripts/smoke-*.js` (28 script) | Luồng nghiệp vụ end-to-end qua REST trên **SQL Server 2022 thật**, tự dọn dữ liệu | **Có** |
| Đồng thời | `scripts/test-concurrent-bookings.js` | Nhiều request đặt cùng một khung giờ | **Có** |

Chạy một smoke test (cần DB đã migrate và `JWT_SECRET` trong `.env`):

```bash
node scripts/smoke.js
node scripts/smoke-bookings.js
```

**CI** (`.github/workflows/ci.yml`) chạy trên mỗi push vào `main`/`master`/`giai-doan-*` và mỗi PR vào `main`/`master`: dựng SQL Server 2022 container → `npm ci` → `migrate --seed` → các smoke test chính → `npm test`.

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
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Quy ước đóng góp |

---

## 🧭 Trạng thái và giới hạn đã biết

Dự án đã hoàn thành các giai đoạn A → F (migration, phân quyền 4 vai trò, upload ảnh, giấy phép, lịch sử chat, duyệt tri thức, đánh giá, chuỗi chi nhánh, bác sĩ độc lập, thông báo, quên mật khẩu, đặt lịch theo ngân sách phút). Những điều cần biết trước khi dùng thật:

- **Tri thức thú y là nội dung mẫu**, chưa được bác sĩ thú y thẩm định.
- **Cloudinary (đường `authenticated`/`raw` cho giấy phép) và Gemini thật** chưa được kiểm thử tự động trong CI (CI chạy SQL Server thật nhưng dùng driver `local` và không gọi Gemini). Cần thử với tài khoản thật trước khi production.
- `RAG_MIN_SCORE` là ngưỡng khởi điểm, cần hiệu chỉnh trên dữ liệu thật.
- **Chưa có**: thanh toán trực tuyến, refresh token, xác minh email khi đổi email, dark mode, Dockerfile/CD cho production.
- Job nền chạy trong tiến trình; nhiều instance vẫn an toàn nhưng sẽ quét trùng.

---

## 🤝 Đóng góp

Mọi đóng góp đều được hoan nghênh. Quy trình ngắn gọn:

1. Fork repo và tạo nhánh từ `main`: `git checkout -b feat/ten-tinh-nang`
2. Viết code **kèm test**; chạy `npm test` và `node scripts/check-frontend-csp.js` (trong `backend/`).
3. Cập nhật tài liệu liên quan (đặc biệt `docs/api/api-documentation.md` khi đổi API).
4. Commit theo [Conventional Commits](https://www.conventionalcommits.org/) (`feat(booking): …`, `fix(db): …`) và mở Pull Request.

Quy ước chi tiết (phân tầng, SQL, migration bất biến, frontend, CSP): xem [`CONTRIBUTING.md`](CONTRIBUTING.md).

---

## 📄 Giấy phép

Repo hiện **chưa có tệp `LICENSE`**; theo mặc định, mọi quyền được bảo lưu cho tác giả. Nếu muốn cho phép người khác sử dụng/đóng góp, hãy thêm giấy phép phù hợp (ví dụ MIT) rồi cập nhật mục này.

**Tác giả:** [@vehatpe](https://github.com/vehatpe) · Báo lỗi / góp ý: [Issues](https://github.com/vehatpe/petcare_ai_hub/issues)

Made with 🐾 for pets and the people who love them.

