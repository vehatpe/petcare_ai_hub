# PetCare AI Hub — Frontend

Giao diện **HTML + CSS + JavaScript thuần**, không bundler, không bước build. Backend phục vụ trực tiếp thư mục này (`SERVE_FRONTEND=true`), nên giao diện và API cùng origin.

## Chạy

| Cách | Lệnh | Ghi chú |
|---|---|---|
| Qua backend (khuyên dùng) | `cd backend && npm start` → <http://localhost:3000> | Cùng origin, không cần CORS |
| Không cần DB | `cd backend && node tests/helpers/dev-server.js 3000` | Dữ liệu giả trong bộ nhớ |
| VS Code Live Server | Mở `index.html`, cổng `5500/5501` | `Api` tự gọi backend ở `:3000`; dev server cho phép CORS cho hai cổng này khi `CORS_ORIGIN` trống |

Có thể ép địa chỉ API bằng `window.PETCARE_API_BASE` (đặt trước khi tải `api.config.js`).

## Cấu trúc

```text
frontend/
├── index.html          # landing
├── pages/              # 32 trang, nhóm theo vai trò (xem bảng dưới)
├── css/
│   ├── style.css       # token (biến CSS), reset, tiện ích u-*
│   ├── components.css  # thành phần dùng chung
│   ├── animations.css
│   ├── landing.css · auth.css · pages.css · booking.css · health.css · dashboard.css
└── js/
    ├── config/         # api.config.js (window.Api), time-slots.js
    ├── services/       # lớp gọi API theo miền (booking, pet, ai-chat, …)
    ├── components/     # header, toast, dialog, panel, pager, rating, ai-widget, auth-boot, motion…
    ├── pages/          # logic từng trang
    ├── utils/format.js # window.Fmt (định dạng, escape)
    └── main.js
```

| Nhóm | Trang |
|---|---|
| Công khai | `index`, `services`, `providers`, `login`, `register`, `forgot-password`, `reset-password`, `ai-assistant` |
| Chủ nuôi | `customer-dashboard`, `pet-profile`, `health-records`, `booking` |
| Cơ sở | `provider-dashboard`, `provider-profile`, `provider-services`, `provider-schedule`, `provider-bookings`, `provider-reviews`, `provider-vet-links` |
| Bác sĩ | `vet-dashboard`, `vet-bookings`, `vet-booking`, `vet-schedule`, `vet-facilities` |
| Quản trị | `admin-dashboard`, `admin-users`, `admin-partners`, `admin-providers`, `admin-bookings` |
| Chung | `account`, `change-password`, `print` |

### Thành phần cho tính năng mới

| Tệp | Nội dung | Dùng ở |
|---|---|---|
| `js/components/care-panel.js` | Đặt tại quầy, nguồn lịch, khiếu nại, đánh giá, xin đổi ca | tổng quan khách, lịch cơ sở, lịch admin, đánh giá, ca bác sĩ |
| `js/components/booking-docs.js` | Thanh toán, hồ sơ khám, hóa đơn theo từng lịch | đặt lịch, lịch hẹn, hồ sơ sức khỏe |
| `js/components/chain-panel.js` | Chuỗi chi nhánh | `provider-dashboard` |
| `js/pages/revenue-panel.js` | Doanh thu | dashboard cơ sở, admin |

Menu theo vai trò dựng từ một nguồn duy nhất `NAV_BY_ROLE` trong `js/components/header.js` ([`docs/navigation.md`](../docs/navigation.md)).

## Quy ước bắt buộc

1. **Không ES Modules.** Mỗi tệp là IIFE gắn vào `window` (`window.Api`, `window.Fmt`, `window.PetService`…). Thứ tự `<script>` trong HTML quyết định phụ thuộc.
2. **CSP nghiêm ngặt**: không `style="..."`, không `<style>`, không handler inline (`onclick=`). Giá trị động gán bằng DOM: `el.style.width = …`. `node backend/scripts/check-frontend-csp.js` phải xanh.
3. **Chống XSS**: mọi chuỗi đưa vào `innerHTML` phải qua `Fmt.esc`.
4. **Gọi mạng chỉ qua `Api`** (không rải `fetch`). `Api` đã trả sẵn payload `data`; dùng `{ withMeta: true }` để lấy `{ data, meta }`. Không viết `res.data`.
5. **Mọi class dùng trong JS/HTML phải có trong `css/*.css`**; màu/bo góc dùng biến CSS, không ghi cứng hex. Tiền tố theo vùng và nơi đặt CSS: [`docs/css-conventions.md`](../docs/css-conventions.md).
6. **Mỗi danh sách có đủ trạng thái tải / lỗi / trống** (`components/panel.js`).
7. Phiên đăng nhập lưu ở khóa `petcare_session` (localStorage/sessionStorage tùy "ghi nhớ").

## Kiểm thử

Test hợp đồng frontend nằm ở `backend/tests/*.contract.test.js`. Chúng nạp **đúng các script thật** theo `<script src>` của từng trang HTML vào `node:vm` và chạy trên app thật qua harness (`tests/helpers/harness.js`, `page-dom.js`):

```bash
cd backend && npm test
```

Khi thêm trang mới: thêm vào `NAV_BY_ROLE` nếu cần, bảo đảm `html-scripts-exist.test.js` và `frontend-csp.test.js` vẫn xanh, và viết test hợp đồng khẳng định bằng nội dung hiển thị cụ thể.
