# PetCare AI Hub – API v1 (hợp đồng giữa frontend và backend)

Base URL: `/api/v1`. Backend (Express) phục vụ cả thư mục `frontend/` ở cùng origin khi `SERVE_FRONTEND=true`.

## Quy ước chung
- Mọi phản hồi: `{ "success": boolean, "data": any, "message": string }`.
- Lỗi: `{ "success": false, "data": null, "message": "<tiếng Việt, nói rõ cách khắc phục>", "code": "<mã>", "errors": { "<field>": "<thông báo>" } }` (`code`, `errors` chỉ có khi liên quan).
- Xác thực: header `Authorization: Bearer <jwt>` (HS256). Token do `/auth/login` và `/auth/register` (khách hàng) trả về.
- Mọi bản ghi của chủ nuôi chỉ truy cập được bởi chính chủ (`UserId` lấy từ token, không bao giờ từ body). Sai chủ → `404` (không lộ sự tồn tại).
- Ngày: `YYYY-MM-DD`. Giờ: `HH:mm`. Thời điểm: ISO-8601 UTC. Tiền: số nguyên VND.
- Mã trạng thái: 200, 201, 400 (JSON hỏng), 401 (`unauthenticated`/`credentials`), 403 (`forbidden`/`pending`/`disabled`), 404, 409 (`duplicate`/`conflict`), 422 (`validation`), 429, 500, 503 (`ai_unavailable`).

## Đối tượng
```
User     { id, role: "customer"|"provider"|"vet"|"admin", status: "active"|"pending"|"disabled"|"rejected",
           fullName, email, phone, providerId?, mustChangePassword?, orgName?, orgType?, orgArea?, licenseNo?, taxCode?, hasLegalInfo?, createdAt }
           (provider đã duyệt: `orgName`/`orgType`/`orgArea` — kể cả ở `GET /auth/me` — lấy từ `Providers`; chỉ provider, vet/khác vẫn như cũ.)
Provider { id, name, area, type: "clinic"|"spa"|"hotel", address|null, phone|null, description|null, isSample, updatedAt|null }
Service  { id, category: "medical"|"grooming"|"hotel", categoryLabel, providerId, providerName,
           providerArea, providerAddress|null, providerPhone|null, providerDescription|null, name, description, priceVnd, unit, isSample }
Pet      { id, name, species: "dog"|"cat"|"rabbit"|"hamster"|"bird"|"fish"|"reptile"|"other", breed, sex: "male"|"female", birthDate, weightKg|null,
           color, neutered: "yes"|"no"|"unknown", microchip, conditions, photo|null, createdAt, updatedAt }
           // weightKg = số đo mới nhất trong Health_Metrics, null nếu chưa có.
Booking  { id, petId, petName, serviceId, serviceName, providerName, priceVnd, date, time, notes,
           status: "pending"|"confirmed"|"completed"|"cancelled", createdAt }
```

## Giám sát & Sức khỏe hệ thống
| Method | Path | Xác thực | Kết quả |
|---|---|---|---|
| GET | `/health` | Không yêu cầu | 200 `{status: "ok", database: "connected"}` khi hệ thống và kết nối CSDL bình thường; 503 `{status: "down", database: "disconnected"}` khi mất kết nối CSDL (không lộ chi tiết lỗi nội bộ). |

## Giới hạn tốc độ (Rate Limiting)
Khi vượt quá hạn mức yêu cầu trong cửa sổ thời gian (mặc định 15 phút), API phản hồi mã `429` với cấu trúc:
```json
{
  "success": false,
  "data": null,
  "code": "rate_limited",
  "message": "Bạn thử quá nhiều lần. Vui lòng đợi vài phút rồi thử lại."
}
```
Các tầng rate limiter được tách riêng:
- **Auth (`/auth/register`, `/auth/login`)**: Khóa theo cặp `IP` + `identifier` (email hoặc số điện thoại đã chuẩn hóa chữ thường).
- **Quên / đặt lại mật khẩu (`/auth/forgot-password`, `/auth/reset-password`)** (R2A): mỗi route một limiter RIÊNG (kho đếm tách khỏi login/register và tách nhau), khóa theo `IP`, hạn mức dùng `AUTH_RATE_LIMIT_MAX` (mặc định 15 / 15 phút). Ngoài ra `forgot-password` còn bị trần 3 yêu cầu/giờ/tài khoản (đếm theo bảng `Password_Resets`).
- **Session verification (`/auth/me`)**: Hạn mức rộng (mặc định 300 lượt / 15 phút / IP) cho phép client kiểm tra phiên khi chuyển trang.
- **AI Chat (`/ai/chat`)**: Khóa theo `UserId` đã xác thực (mặc định 20 lượt / 15 phút / tài khoản), ngăn chặn lạm dụng hạn ngạch Gemini API.
- **Đổi mật khẩu (`/auth/change-password`)**: Khóa theo `UserId` đã xác thực (hoặc IP), chống tấn công dò mật khẩu cũ brute-force.
- **Cập nhật hồ sơ (`PUT /auth/me`)**: Khóa theo `UserId` đã xác thực (mặc định 20 lượt / 15 phút / tài khoản), cấu hình bằng `PROFILE_RATE_LIMIT_MAX` và `PROFILE_RATE_LIMIT_WINDOW_MS`; không dùng chung limiter của login/register.

## Auth
| Method | Path | Body | Kết quả |
|---|---|---|---|
| POST | `/auth/register` | `{role:"customer"|"provider"|"vet", fullName, email, phone, password, orgName?, orgType?, orgArea?, licenseNo?, taxCode?}` | 201 `{user, token}` (customer) hoặc `{user, token:null}` (provider, status `pending`). Với provider: bắt buộc `orgName` (≤ 150 ký tự), `orgType` (clinic/spa/hotel/emergency) và `orgArea` (≤ 100 ký tự); `licenseNo` (≤ 50 ký tự chữ, số, khoảng trắng, `/ - .`) và `taxCode` (10 hoặc 13 chữ số) là tùy chọn. admin không tự đăng ký. **Bác sĩ độc lập (`role:"vet"`, B3d):** bắt buộc `licenseNo` (cùng chuẩn hóa như provider) và `orgArea` (≤ 100); gửi `orgName`/`orgType`/`taxCode` → 422. Kết quả `{user, token:null}`, `status:'pending'`, `providerId:null`; giấy phép không xuất hiện trong `user`. Đăng nhập khi `pending`/`rejected` → 403 `pending`/`rejected` (thông điệp trung tính cho bác sĩ). Role khác gửi legal info → 422. Không lộ giấy tờ trong `user` trả về. |
| POST | `/auth/login` | `{identifier, password, remember?}` | 200 `{user, token}`; sai thông tin/không tồn tại → `401 credentials` (thông báo chung). Sau khi mật khẩu đúng: nếu `pending` → `403 pending`, nếu `rejected` → `403 rejected` (kèm `RejectReason` nếu có), nếu `disabled` → `403 disabled`. Phản hồi 200 kèm `providerId`, `orgArea` và `mustChangePassword`. |
| POST | `/auth/forgot-password` | `{email}` | **Công khai.** 200 `{ success, data: null, message: "Nếu email tồn tại, chúng tôi đã gửi hướng dẫn đặt lại mật khẩu." }` — LUÔN cùng phản hồi dù email có tồn tại, bị khóa, chờ duyệt hay đã chạm trần hay không (sàn thời gian phản hồi `FORGOT_PASSWORD_MIN_MS` làm mờ chênh lệch). Thiếu/sai định dạng/không phải chuỗi → 422. Chỉ tài khoản `active` nhận thư: token ngẫu nhiên 32 byte (base64url), CSDL **chỉ lưu SHA-256**, hạn **30 phút**, dùng **một lần**; yêu cầu mới vô hiệu hóa token cũ chưa dùng; tối đa **3 yêu cầu/giờ/tài khoản** (vượt vẫn 200 nhưng không gửi). Liên kết trong email: `{APP_BASE_URL}/pages/reset-password.html#token=<token>` (token nằm trong fragment `#`, không vào log máy chủ). Email gửi sau commit, không chờ SMTP, lỗi gửi không đổi phản hồi. Header `Cache-Control: no-store`. |
| POST | `/auth/reset-password` | `{token, newPassword}` | **Công khai.** 200 `{ data: null, message }` (không tự đăng nhập). Trong MỘT transaction: dùng token (UPDATE có điều kiện `UsedAt IS NULL`, hai yêu cầu song song chỉ một cái thành công), đặt mật khẩu mới (≥ 8 ký tự, có chữ và số, ≤ 72), xóa `mustChangePassword`, tăng `TokenVersion` (mọi phiên cũ → `401 token_revoked`), ghi `AuditLog` `password_reset` (không chứa mật khẩu/token). Token sai/rác/hết hạn/đã dùng/tài khoản không còn `active` → **400 `invalid_or_expired_token`** (một thông báo chung). Mật khẩu yếu → 422 và token **chưa** bị đốt. |
| GET | `/auth/me` | – | 200 `{user}`; 401 nếu token sai/hết hạn. Phản hồi kèm `providerId`, `orgArea` và `mustChangePassword`. |
| PUT | `/auth/me` | `{fullName?, phone?}` (cập nhật từng phần) | 200 `{user}` (cùng hình dạng `GET /auth/me`, có `avatarUrl`; không có `token` mới). Mọi vai trò đã đăng nhập tự sửa hồ sơ của mình (không có tham số id). `fullName` cắt/gộp khoảng trắng, 2–100 ký tự; `phone` chuẩn hóa về `0xxxxxxxxx` (cùng quy tắc/thông điệp như đăng ký). Trường vắng mặt giữ nguyên; `null`/rỗng → 422. Trường khác (`email`, `role`, `orgName`…) → 422 `errors.<trường>` "Trường này không thể thay đổi tại đây."; body không có trường hợp lệ → 422 `errors.body` "Không có thông tin nào để cập nhật.". Giá trị sau chuẩn hóa không đổi → 200, không ghi DB/AuditLog. SĐT của tài khoản khác → 409 `duplicate` + `errors.phone` (kể cả khi đua nhau, nhờ unique index `UX_Users_Phone`). Không đổi `TokenVersion`: token hiện tại vẫn dùng được. Không đổi được email (xác minh email ngoài phạm vi). Lỗi khác: 401 chưa đăng nhập; 403 `must_change_password` nếu chưa đổi mật khẩu lần đầu (cổng hiện có); 429 `rate_limited`. `AuditLog`: `profile_updated`/`user`, `detail` chỉ liệt kê tên trường đã đổi (không ghi họ tên/SĐT). |
| POST | `/auth/change-password` | `{currentPassword, newPassword}` | 200 `{user, token}`; yêu cầu đăng nhập. Mật khẩu mới thỏa mãn độ phức tạp (≥ 8 ký tự, có chữ và số, tối đa 72 ký tự) và phải khác mật khẩu hiện tại (trùng → 422). Sai mật khẩu cũ → 422 kèm `errors.currentPassword`. Sau khi đổi thành công, `MustChangePassword = 0`, tăng `TokenVersion` làm vô hiệu hóa token cũ, và trả kèm `token` mới có hiệu lực ngay. |

Validation giống frontend: email hợp lệ; SĐT VN `^(?:\+?84|0)(?:3|5|7|8|9)\d{8}$` (chuẩn hóa về `0xxxxxxxxx`); mật khẩu ≥ 8 ký tự gồm chữ và số; provider cần `orgName` ≥ 2 ký tự, `orgType` ∈ clinic|spa|hotel|emergency, và `orgArea` ≤ 100 ký tự. Email/SĐT trùng → 409 `duplicate` kèm `errors.email`/`errors.phone`.
Mật khẩu băm bằng bcrypt (cost ≥ 10). Giới hạn tốc độ cho `/auth/*`.

### Cổng `must_change_password`
Khi tài khoản có cờ `mustChangePassword: true` (đặc biệt là bác sĩ mới tạo với mật khẩu tạm):
- Mọi route yêu cầu xác thực sẽ bị chặn với mã trạng thái `403` và mã lỗi `must_change_password`:
  ```json
  {
    "success": false,
    "data": null,
    "code": "must_change_password",
    "message": "Bạn phải đổi mật khẩu lần đầu trước khi tiếp tục sử dụng hệ thống."
  }
  ```
- **Ngoại lệ:** Chỉ `GET /api/v1/auth/me` và `POST /api/v1/auth/change-password` được phép đi qua.
- **Vô hiệu hóa phiên đăng nhập cũ (Token Revocation qua `TokenVersion`):** Mỗi token JWT mang claim `tv` đại diện cho phiên bản token của tài khoản. Khi người dùng đổi mật khẩu hoặc bị khóa tài khoản, `TokenVersion` trong DB được tăng thêm 1. Các yêu cầu mang token cũ mang `tv` lệch với giá trị trong DB sẽ bị từ chối ngay lập tức với mã `401` và mã lỗi `token_revoked`:
  ```json
  {
    "success": false,
    "data": null,
    "code": "token_revoked",
    "message": "Phiên đăng nhập đã hết hiệu lực. Vui lòng đăng nhập lại."
  }
  ```

## Quản trị hệ thống (Admin)
Mọi endpoint yêu cầu xác thực (`Authorization: Bearer <jwt>`) và tài khoản có role `admin`. Không bao giờ trả `PasswordHash`.

| Method | Path | Query / Body | Kết quả & Quy tắc |
|---|---|---|---|
| GET | `/admin/users?status=&role=&q=&page=&limit=` | Query: `status` (active/pending/disabled/rejected), `role` (customer/provider/vet/admin), `q` (tìm kiếm theo tên, email, SĐT), `page` (số nguyên ≥ 1, mặc định 1), `limit` (số nguyên ≥ 1, mặc định 20, tối đa 50). | 200 `data: { users: User[] }`, `meta: { page, limit, total, totalPages }` ở cấp ngoài. Với dòng provider trả thêm `licenseNo`, `taxCode`, `hasLegalInfo`. Với provider ĐÃ DUYỆT (có `providerId`): `orgName`/`orgType`/`orgArea` lấy từ bảng `Providers` (hồ sơ hiện hành) và có thêm `facility: { address, phone, description, licenseNo, taxCode, isActive, updatedAt }` (trường chưa nhập = `null`; `phone` là SĐT CƠ SỞ, khác `phone` của tài khoản). Provider `pending`/`rejected` không có khóa `facility` và vẫn dùng ảnh chụp lúc đăng ký (`Users.Org*`). `Cache-Control: no-store`. Không rò rỉ trường nhạy cảm (`passwordHash`, `tokenVersion`). |
| POST | `/admin/users/:id/approve` | Body: `{ area? }` (bắt buộc nếu tài khoản provider chưa có `orgArea`). | 200 `{ id, role, status: "active", providerId, orgArea, approvedBy, approvedAt }`. Chạy trong 1 transaction: tạo dòng `Providers` (slug từ `orgName` duy nhất ≤ 50 ký tự, `isActive=1`), cập nhật `Users.ProviderId`, `Status='active'`, `ApprovedBy/At`, ghi `AuditLog`. Chỉ áp dụng cho `provider` `pending` (duyệt lặp → 409 `conflict`, thiếu area → 422 `validation`). **B3d:** áp dụng cả cho `vet` `pending` có `ProviderId` NULL → `active`, không tạo `Providers`, không cần `area`, audit `approve_vet` (detail null); vet đã có `ProviderId` hoặc không `pending` → 409; role khác provider/vet → 400 `invalid_role`. `reject` cần `reason`, audit `reject_vet` cho vet. `GET /admin/users?role=vet&status=pending` trả thêm `licenseNo` và `orgArea` (chỉ admin). |
| POST | `/admin/users/:id/reject` | Body: `{ reason }` (bắt buộc, tối đa 200 ký tự). | 200 `{ id, status: "rejected", rejectReason }`. Chỉ áp dụng cho user `pending` (không áp dụng cho `admin`). Ghi `AuditLog`. Từ chối là kết thúc vòng đời. |
| POST | `/admin/users/:id/disable` | – | 200 `{ id, status: "disabled" }`. Chỉ áp dụng cho tài khoản `active`. Khóa `provider` sẽ cùng transaction khóa toàn bộ `vet` thuộc cơ sở đó và đặt `Providers.IsActive = 0`. Ràng buộc: Admin không tự khóa mình (403); không được khóa Admin `active` cuối cùng (403). Ghi `AuditLog`. |
| POST | `/admin/users/:id/enable` | – | 200 `{ id, status: "active" }`. Chỉ áp dụng cho tài khoản `disabled`. Mở khóa `provider` chỉ khôi phục provider và đặt `Providers.IsActive = 1` (các `vet` vẫn disabled, cần mở khóa riêng). Ghi `AuditLog`. |
| POST | `/admin/users/:id/temp-password` | – | 200 `{ id, temporaryPassword, mustChangePassword: true }` (R2A, dự phòng khi chưa có SMTP). Sinh mật khẩu 12 ký tự ngẫu nhiên (có chữ thường, chữ hoa, chữ số), bật `mustChangePassword`, tăng `TokenVersion` (thu hồi phiên cũ), vô hiệu hóa liên kết đặt lại mật khẩu còn hiệu lực, ghi `AuditLog` `temp_password_set` (**không** ghi mật khẩu). Mật khẩu chỉ hiện **đúng một lần** (header `Cache-Control: no-store`, `Pragma: no-cache`). Không áp dụng cho chính mình hoặc bất kỳ admin nào (403); tài khoản không `active` → 409 `not_active`; không thấy → 404. |

## Hồ sơ Cơ sở Đối tác (Provider Profile)
Mọi endpoint yêu cầu xác thực (`Authorization: Bearer <jwt>`) và tài khoản có role `provider`. Cơ sở được quản lý lấy tự động từ `user.providerId`, không nhận `providerId` từ client. Luôn gửi header `Cache-Control: no-store`.

| Method | Path | Body | Kết quả & Quy tắc |
|---|---|---|---|
| GET | `/provider/overview` | – | 200 xem mục **Tổng quan cơ sở (S32)** bên dưới. `Cache-Control: no-store`. 401 chưa đăng nhập; 403 không phải provider hoặc tài khoản chưa `active`; 404 chưa gắn cơ sở. |
| GET | `/provider/profile` | – | 200 `{ id, name, area, type, address, phone, description, licenseNo, taxCode, hasLicenseDocument, licenseDocumentUpdatedAt, isActive, isSample, updatedAt }`. `serviceCategories: [{ category, categoryLabel, count }]` gồm các nhóm của dịch vụ ĐANG HOẠT ĐỘNG (`IsActive = 1`), sắp theo `category`, `count` = số dịch vụ đang hoạt động trong nhóm; không có dịch vụ → `[]`. 401 nếu chưa đăng nhập, 403 nếu không phải provider. |
| PUT | `/provider/profile` | `{ address?, phone?, description?, licenseNo?, taxCode? }` | 200 `{ id, name, area, type, address, phone, description, licenseNo, taxCode, hasLicenseDocument, licenseDocumentUpdatedAt, isActive, isSample, updatedAt }`. `serviceCategories` có ở mọi nhánh phản hồi (kể cả khi không có gì thay đổi), cùng định nghĩa như `GET`. Khóa vắng mặt giữ nguyên giá trị cũ; `null` hoặc chuỗi rỗng xóa giá trị (về null). Nếu body chứa `name`, `area` hoặc `type` → 422 "Tên, khu vực và loại hình cơ sở do quản trị viên quản lý.". Thực thi trong transaction kèm khóa dòng `UPDLOCK, HOLDLOCK`. Từ chối khi cơ sở `IsActive = 0` hoặc user không `active` (403). Ghi `AuditLog` với `action='provider_profile_updated'` và `Detail` chỉ chứa danh sách tên các trường đã đổi (không ghi giá trị). Dữ liệu mẫu (`IsSample = 1`) bị từ chối sửa (403). |
| PUT | `/provider/profile/license-document` | `multipart/form-data` (`document`: PDF/PNG/JPEG, ≤ 5 MB) | **Chỉ cơ sở đã duyệt** (`Providers`). 200 `{ hasLicenseDocument: true, licenseDocumentUpdatedAt }`. Tệp lưu riêng tư (không URL công khai, không lộ khóa/MIME trong JSON). Ghi/thay tệp: kiểm tra magic bytes, từ chối khi user không `active`, cơ sở `IsActive = 0`, hoặc `IsSample = 1` (403); quá 5 MB → 413; sai định dạng/thiếu/nhiều tệp → 422. Ghi `AuditLog` `license_doc_set`. |
| DELETE | `/provider/profile/license-document` | – | 200 `{ hasLicenseDocument: false, licenseDocumentUpdatedAt: null }`. Idempotent (chưa có tệp vẫn 200 và không ghi `AuditLog`). Kiểm quyền ghi như `PUT`. Ghi `AuditLog` `license_doc_clear` khi có xóa. |
| GET | `/provider/profile/license-document` | – | 200 nhị phân tệp giấy phép (không envelope). Header: `Content-Type` theo magic bytes, `Content-Disposition: inline; filename="giay-phep.<ext>"`, `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`. Cơ sở bị khóa (`IsActive = 0`) vẫn xem được. Chưa có tệp → 404. |
| GET | `/admin/providers/:id/license-document` | – | Chỉ `admin` (403 nếu khác). `:id` là `ProviderId` (`^[a-z0-9][a-z0-9-]{0,49}$`, sai/không tồn tại/chưa có tệp → 404). Trả nhị phân + header như trên. Ghi `AuditLog` `license_doc_viewed` (`TargetId = ProviderId`) mỗi lần xem thành công. |

## Quản lý Dịch vụ Cơ sở (Provider)
Mọi endpoint yêu cầu xác thực (`Authorization: Bearer <jwt>`) và tài khoản có role `provider` đang hoạt động (`status = active`, cơ sở `IsActive = 1`). `ProviderId` luôn lấy từ token người gọi. Không hỗ trợ xóa cứng (không có route DELETE). Dịch vụ cơ sở khác hoặc dữ liệu mẫu (`IsSample = 1`) trả về `404`.

> **Lưu ý mã lỗi khi cơ sở bị khóa:** `PUT /provider/profile` phản hồi mã `403` khi cơ sở bị khóa/ngưng hoạt động (`Providers.IsActive = 0`), trong khi các thao tác ghi dịch vụ (`POST /provider/services`, `PUT /provider/services/:id`, `/disable`, `/enable`) phản hồi mã `409 conflict` ("Cơ sở đang bị khóa hoặc ngưng hoạt động..."). Giao diện đối tác (S11) cần xử lý phù hợp cho cả 2 mã lỗi này.

| Method | Path | Query / Body | Kết quả & Quy tắc |
|---|---|---|---|
| GET | `/provider/services` | Query: `page`, `limit` | 200 `data: { services: Service[], options: { categories: [{ id, labels: [...] }], priceMaxVnd, capacityMax, nameMax, unitMax } }`, `meta: { page, limit, total, totalPages }` ở cấp ngoài. Trả về cả dịch vụ đang ẩn (`isActive: false`) của chính cơ sở. `options` chứa hằng số backend định nghĩa danh mục và nhãn dịch vụ động (frontend dùng trực tiếp từ options, không phụ thuộc cứng vào file seed). |
| POST | `/provider/services` | Body: `{ name, category, categoryLabel?, priceVnd, unit, slotCapacity?, durationMinutes?, description? }` | 201 `Service`. Server tự sinh `ServiceId` dạng `<providerId>-<slug-tên>` (rút gọn ≤ 50 ký tự; trùng thêm số `-2`, `-3`). Mặc định `IsSample = 0`, `IsActive = 1`. Kiểm tra: `name` 3–200 ký tự (trim); không trùng tên (không phân biệt hoa thường) với dịch vụ khác của cùng cơ sở, kể cả dịch vụ đang ẩn → 409 `duplicate`; `category` ∈ `medical | grooming | hotel | emergency`; `categoryLabel` phải thuộc nhãn của danh mục (thiếu mặc định nhãn đầu); `priceVnd` số nguyên 0 đến 100.000.000; `unit` 1–30 ký tự; `slotCapacity` 1–50 (mặc định 3); `description` ≤ 500 ký tự. Tối đa 50 dịch vụ/cơ sở → 409. Ghi AuditLog `service_created` (TargetType: `service`). |
| PUT | `/provider/services/:id` | Body: `{ name?, category?, categoryLabel?, priceVnd?, unit?, slotCapacity?, durationMinutes?, description? }` | 200 `Service`. Sửa thông tin dịch vụ. Không đổi được `ProviderId`. Kiểm tra trùng tên và tính tương thích của danh mục & nhãn. Khi không có trường nào thay đổi (kể cả body `{}` hoặc giá trị y nguyên): không cập nhật DB, không ghi AuditLog. Khi có thay đổi: ghi AuditLog `service_updated` (Detail chỉ lưu `serviceId` và danh sách tên các trường thật sự thay đổi). |
| POST | `/provider/services/:id/disable` | – | 200 `{ id, isActive: false }`. Ngừng cung cấp dịch vụ: ẩn khỏi trang công khai, không nhận lịch mới, lịch cũ giữ nguyên. Trùng trạng thái (đã tắt) → 409 conflict. Ghi AuditLog `service_disabled`. |
| POST | `/provider/services/:id/enable` | – | 200 `{ id, isActive: true }`. Kích hoạt lại dịch vụ. Trùng trạng thái (đã bật) → 409 conflict. Ghi AuditLog `service_enabled`. |

## Quản lý Bác sĩ Cơ sở (Provider & Admin)
Mọi endpoint yêu cầu xác thực (`Authorization: Bearer <jwt>`) và tài khoản có role `provider` (đang `active`) hoặc `admin`.

| Method | Path | Query / Body | Kết quả & Quy tắc |
|---|---|---|---|
| POST | `/provider/vets` | Body: `{ fullName, email, phone, providerId? }` | 201 `{ vet: User, tempPassword }`. Header kèm `Cache-Control: no-store`. Provider chỉ được tạo vet cho chính cơ sở của mình (`ProviderId` lấy từ tài khoản người gọi). Admin bắt buộc truyền `providerId` (cơ sở phải tồn tại và `IsActive = 1`, nếu không → 404/422). Mật khẩu tạm sinh ngẫu nhiên (≥ 12 ký tự, đủ hoa/thường/số) và chỉ trả **duy nhất một lần** trong phản hồi; không bao giờ lưu trữ dạng thô hoặc ghi log/AuditLog. Cờ `MustChangePassword = 1`. Trùng email/phone → 409 `duplicate` có `errors.email`/`errors.phone`. Ghi AuditLog `vet_created`. |
| GET | `/provider/vets` | Query: `page`, `limit`, `providerId?` (chỉ dành cho admin) | 200 `data: { vets: User[] }`, `meta: { page, limit, total, totalPages }` ở cấp ngoài. Chỉ trả danh sách bác sĩ thuộc cơ sở của provider gọi API (hoặc cơ sở do admin chỉ định). Tuyệt đối không trả `passwordHash` hay mật khẩu tạm. |
| GET | `/provider/vets/options` | Query: `providerId?` (chỉ dành cho admin) | 200 `data: { vets: [{ id, fullName }] }`. Chỉ trả Vet `active` của cơ sở (tối đa 200, sắp theo tên rồi `id`, không phân trang, không email/SĐT). |
| POST | `/provider/vets/:id/disable` | – | 200 `{ id, status: "disabled" }`. Chỉ áp dụng cho vet thuộc chính cơ sở của người gọi (vet thuộc cơ sở khác trả 404 để không lộ sự tồn tại). Vet phải đang ở trạng thái `active`. Ghi AuditLog `disable_vet`. |
| POST | `/provider/vets/:id/enable` | – | 200 `{ id, status: "active" }`. Chỉ áp dụng cho vet thuộc chính cơ sở của người gọi (vet thuộc cơ sở khác trả 404). Chỉ được mở khóa khi cơ sở của vet đang hoạt động (`Providers.IsActive = 1`), nếu cơ sở bị khóa → 409 conflict. Ghi AuditLog `enable_vet`. |

## Danh mục (công khai, không cần token)
| Method | Path | Ghi chú |
|---|---|---|
| GET | `/providers` | `Provider[]` đang hoạt động (trần tối đa `500` dòng, không phân trang, không `meta`) |
| GET | `/services?category=&providerId=&q=` | `Service[]` đang hoạt động (trần tối đa `500` dòng, không phân trang, không `meta`) |
| GET | `/services/:id` | `Service` |
| GET | `/services/:id/slots?date=YYYY-MM-DD` | `[{time, available, reason, note, remainingMinutes}]` (SLOT-B: `remainingMinutes` = phút còn lại của làn dịch vụ trong khung, không lộ số quầy; `null` với `hotel`). Lưới cố định 6 khung × 90 phút (SLOT-0): 07:00 08:30 10:00 (sáng, kết thúc 11:30) và 14:00 15:30 17:00 (chiều, kết thúc 18:30); `time` = giờ mở khung. Đặt mới/chuyển chi nhánh/lịch làm việc chỉ nhận 6 khung này (giờ cũ → 422); lịch đã đặt ở giờ cũ vẫn xem/hủy/xác nhận/hoàn tất bình thường. `available=false` khi `remainingMinutes < durationMinutes` của dịch vụ (SLOT-B; `hotel` vẫn theo số lịch chưa hủy ≥ `SlotCapacity`), hoặc giờ đã qua (ngày hôm nay, múi giờ `APP_TIMEZONE`). Ngày quá khứ → 422. |

`isSample=true` nghĩa là dữ liệu minh họa do seed; frontend phải gắn nhãn "minh họa" dựa trên cờ này, không hard-code.

## Thú cưng (customer)
| Method | Path | Body / Kết quả |
|---|---|---|
| GET | `/pets` | `Pet[]` của chủ, cũ → mới |
| POST | `/pets` | body: name, species, breed?, sex, birthDate, weightKg?, color?, neutered?, microchip?, conditions?, photo? (data URL ≤ 400 KB). 201 `Pet`. Tối đa 10 thú/chủ → 409 `conflict`. Có `weightKg` → tạo thêm 1 dòng Health_Metrics hôm nay. |
| GET | `/pets/:id` | `Pet` |
| PUT | `/pets/:id` | cùng body; `weightKg` khác số đo mới nhất → thêm dòng Health_Metrics hôm nay |
| DELETE | `/pets/:id` | 200 `{deleted:true}`. Xóa kèm cân nặng/tiêm chủng/bệnh án của bé; lịch hẹn giữ lại (PetName lưu trên Booking). |

Validation: name 1–40; species/sex thuộc tập; birthDate hợp lệ, không ở tương lai, ≥ 1995-01-01; weightKg 0,005–150 kg (làm tròn 3 chữ số; thú nhỏ như hamster 0,045 kg hợp lệ, ngoài khoảng → 422 `weightKg`: "Cân nặng cần trong khoảng 0,005 – 150 kg."); species ngoài 8 giá trị trên → 422 `species`: "Vui lòng chọn loài."; microchip đúng 15 chữ số nếu có; conditions ≤ 500.

## Sổ sức khỏe (customer, chủ của bé)
| Method | Path | Ghi chú |
|---|---|---|
| GET | `/health-records?petId=` | Tổng hợp (xem dưới) |
| POST | `/pets/:id/weights` | `{weightKg, measuredOn?}` (mặc định hôm nay; không ở tương lai) → 201 `WeightPoint` |
| DELETE | `/pets/:id/weights/:metricId` | xóa số đo nhập nhầm |
| POST | `/pets/:id/vaccinations` | `{vaccineName, administeredOn, nextDueOn?, providerName?, batchNo?}` → 201. Bản ghi do chủ nuôi nhập có `source:"owner"` (chưa được cơ sở xác nhận). |
| DELETE | `/pets/:id/vaccinations/:vaccinationId` | chỉ xóa được bản ghi `source:"owner"` |
| GET | `/pets/:id/medical-records` | Query: `page`, `limit` → 200 `data: { items: MedicalRecord[] }`, `meta` cấp ngoài; sắp theo `visitDate` giảm dần |
| POST | `/pets/:id/medical-records` | chỉ role `vet`/`admin`; `{visitDate, subjective, objective, assessment, plan, bookingId?}` |
| GET | `/vet/bookings` | chỉ role `vet`; lọc `status`, `date`, `from`/`to` (≤ 92 ngày), `q`, phân trang `page`, `limit` (trả `data: { items }` + `meta` cấp ngoài) |
| GET | `/vet/bookings/:id` | chỉ role `vet` được gán; trả chi tiết lịch + hồ sơ thú cưng (không `photo`), ghi `AuditLog` (`health_record_viewed`) |
| POST | `/vet/bookings/:id/medical-record` | chỉ role `vet` được gán, lịch `confirmed`/`completed`; `{subjective, objective, assessment, plan}` (mỗi lịch tối đa 1 bệnh án) |
| POST | `/vet/bookings/:id/vaccinations` | chỉ role `vet` được gán, lịch `confirmed`/`completed`; `{vaccineName, administeredOn, nextDueOn?, batchNo?}` (`source='clinic'`, `providerName` từ DB) |

Tổng hợp `GET /health-records?petId=`:
```
{ pet:{id,name},
  weights:[{id, weightKg, measuredOn}],            // tăng dần theo ngày
  weightChart:{ count, canRender },                // canRender = count >= 2 (nếu false frontend hiển thị empty state)
  vaccinations:[{id, vaccineName, administeredOn, nextDueOn|null, providerName, batchNo, source:"owner"|"clinic",
                 status:"ok"|"due-soon"|"overdue"|"recorded"}],   // status tính ở server theo ngày hiện tại
  vaccineSummary:{ total, upToDate, dueSoon, overdue, nextDue:{vaccineName, dueOn}|null },
  medicalRecords:[{id, visitDate, vetName|null, subjective, objective, assessment, plan}], // tối đa 10 bản ghi mới nhất
  medicalRecordsMeta:{ limit: 10, total } }
```
Quy tắc trạng thái tiêm: với mỗi `vaccineName` chỉ tính mũi có `administeredOn` mới nhất. `nextDueOn` null → `recorded`; `< hôm nay` → `overdue`; trong 30 ngày tới → `due-soon`; còn lại `ok`. `vaccineSummary` đếm trên các mũi mới nhất đó; `total` = số loại vắc-xin; không có dữ liệu thì mọi số bằng 0 và `nextDue:null`. Server **không** trả cờ kiểu "sổ tiêm hợp lệ" nào ngoài các số tính được.

## Lịch hẹn (customer)
| Method | Path | Ghi chú |
|---|---|---|
| GET | `/bookings` | **Thay đổi hợp đồng (S18):** Query: `page`, `limit`, `scope?` (`all` \| `upcoming` \| `history`), `petId?` (GUID). Trả `data: { items: Booking[] }` + `meta` cấp ngoài. `scope=all` sắp nhóm "sắp tới" (`pending`/`confirmed` và ngày/giờ >= hiện tại theo `APP_TIMEZONE`) tăng dần trước, sau đó nhóm lịch sử giảm dần. |
| POST | `/bookings` | `{petId, serviceId, date, time, notes?}` → 201 `Booking` status `pending`. Kiểm tra: bé thuộc chủ; dịch vụ còn hoạt động; ngày không ở quá khứ; `time` thuộc khung giờ; còn chỗ (`SlotCapacity`); bé không trùng giờ → 409 `conflict` với `errors.time`. |
| GET | `/bookings/:id/transfer-options` | **B3c** (Customer, chủ lịch). Trả `{ transferable, reason, transferCount, maxTransfers, branches[] }`. `reason` ∈ `null` \| `status` \| `too_late` \| `limit` \| `no_branches`; khi `reason = 'too_late'` kèm thêm `providerPhone` (R4: số điện thoại công khai của cơ sở hiện tại hoặc `null`). `branches[]` = cơ sở **cùng chuỗi** (`COALESCE(ParentProviderId, ProviderId)`), đang hoạt động, không mẫu, khác cơ sở hiện tại, kèm dịch vụ **cùng `category`** còn hoạt động: chỉ `providerId, name, area, isCurrent, services[{id,name,category,priceVnd,unit,durationMinutes}]` (SLOT-B: thêm `durationMinutes` của dịch vụ đích; không SĐT/email/địa chỉ/giấy phép). Lịch của người khác/không tồn tại → 404 |
| POST | `/bookings/:id/transfer-branch` | **B3c** (Customer, chủ lịch). Body `{ serviceId, date, time, preferredVetId? }`. Giữ nguyên `BookingId`/`BookingCode`; đổi `ProviderId`, `ServiceId`, `ServiceName`, `ProviderLabel`, `PriceVnd` (snapshot giá mới), ngày/giờ; `Status` về `pending` (chi nhánh mới xác nhận lại), `VetId = NULL`, `ConfirmedAt = NULL`, `PreferredVetId` = bác sĩ mới hoặc `NULL`. Ghi `Booking_Transfers` + `AuditLog` (`booking_transfer`, `targetType=booking`, `targetId=BookingId`, detail `{from,to}`) trong cùng transaction. → 200 `Booking` (+ `transferCount`, `transferredFrom`, `transfer.{fromProviderName,toProviderName}`) |
| PATCH | `/bookings/:id/cancel` | Customer hủy (`pending` hoặc `confirmed` còn ≥ 2 giờ) hoặc Provider hủy (lý do 3–300 ký tự) → `Booking` status `cancelled` |
| PATCH | `/bookings/:id/confirm` | Provider xác nhận lịch `pending` → `confirmed` (409 `slot_passed` nếu đã qua giờ) |
| PATCH | `/bookings/:id/complete` | Provider hoàn tất lịch `confirmed` → `completed` (409 `too_early` nếu chưa tới giờ) |
| PATCH | `/bookings/:id/no-show` | Provider ghi vắng mặt `confirmed` → `no_show` (409 `too_early` nếu chưa tới giờ) |
| PATCH | `/bookings/:id/vet` | Provider gán/đổi/bỏ gán (`vetId: uuid \| null`) cho lịch `pending\|confirmed` (409 `already_recorded` nếu Vet cũ đã ghi bệnh án; SLOT-B: 409 `vet_slot_taken` khi bác sĩ không đủ phút trong khung — gán lại đúng bác sĩ hiện tại là idempotent) |
| GET | `/bookings/:id/assignable-vets` | **SLOT-B** (Provider, chỉ cơ sở sở hữu lịch; lịch của cơ sở khác/không tồn tại/id sai định dạng → 404). Chỉ lịch `medical` còn `pending\|confirmed` (khác → 409 `not_applicable`). Trả `[{ vetId, fullName, remainingMinutes, canAssign }]` cho MỌI bác sĩ đủ điều kiện nhận khung (liên kết `active`, tài khoản `active`, CCHN còn hạn vào ngày hẹn, lịch làm việc mở khung, không vắng/khóa khung); `remainingMinutes` = 90 trừ phút bác sĩ đang giữ trên toàn hệ thống (lịch đang thuộc chính bác sĩ đó không bị trừ hai lần), `canAssign = remainingMinutes ≥ durationMinutes của lịch`; sắp xếp `canAssign` trước, rồi `remainingMinutes` giảm dần. Chỉ mang tính tham khảo: `PATCH /bookings/:id/vet` vẫn là cổng cuối. Không trả thông tin cá nhân ngoài họ tên và id |
| GET | `/provider/bookings` | Provider xem lịch cơ sở mình (`status`, `date`, `from`/`to` ≤ 92 ngày, `vetId`, `q`; tối đa 200 dòng). Trả về `data = { items: [...], summary: { pending, confirmed, completed, cancelled, no_show } }` |

> **Chuyển chi nhánh (B3c):** tối đa **2 lần/lịch**; chỉ `pending`/`confirmed` chưa có bệnh án; `confirmed` sát giờ < `BOOKING_CANCEL_WINDOW_HOURS` bị chặn. Mã lỗi: `not_transferable` (409: sai trạng thái/đã có bệnh án), `transfer_too_late` (409), `transfer_limit` (409), tái dùng `slot_closed`, `vet_unavailable`, `vet_slot_taken` (409). `422` kèm `errors.serviceId|date|time|preferredVetId` (gồm: chính cơ sở hiện tại, khác chuỗi, khác loại dịch vụ, bác sĩ không thuộc cơ sở đích, ngày/giờ đã qua); đích không khả dụng (dịch vụ/cơ sở ngừng, mẫu, không tồn tại) → `404`. Đủ chỗ/thú cưng trùng giờ → `409` với `errors.time`. Hai yêu cầu đồng thời: đúng một yêu cầu thành công (yêu cầu còn lại `409`/`422`). Khách thấy `transferCount` + `transferredFrom{providerId,providerName,at}`; Provider (cơ sở mới) thấy `transferredFrom` trong `GET /provider/bookings`; cơ sở cũ không còn truy cập lịch (404). Bảng mới: `Booking_Transfers` (migration 017).
>
> **Trang giao diện sử dụng (B3c-FE):** `customer-dashboard.html` (`GET /bookings/:id/transfer-options`, `POST /bookings/:id/transfer-branch`, cùng `GET /services/:id/slots` và `GET /services/:id/vets` của dịch vụ đã chọn; đọc `transferredFrom` trong `GET /bookings`) và `provider-bookings.html` (đọc `transferredFrom` trong `GET /provider/bookings`). Không đổi API.

> **Mã lỗi nghiệp vụ C2:** `invalid_transition` (409), `cancel_window` (409), `slot_passed` (409), `too_early` (409), `facility_inactive` (409), `already_recorded` (409).

## Dashboard (customer) – mọi số được tính từ DB
`GET /dashboard/customer` →
```
{ petCount,
  bookings:{ total, upcomingCount, next:Booking|null },     // upcoming = chưa hủy, ngày+giờ >= hiện tại
  vaccines:{ dueSoonCount, overdueCount, nextDue:{petId, petName, vaccineName, dueOn}|null } }
```

## Trợ lý AI (customer)
`POST /ai/chat` `{message (1–1000 ký tự), petId?, sessionId?}` →
```
200 { text, disclaimer, sources:[{title}], grounded:boolean, sessionId, sessionTitle, messageId }
```
- Lỗi: `404` (không thấy `petId` hoặc `sessionId` không tồn tại/thuộc người khác), `422` (`message` hoặc `sessionId` sai định dạng), `503` (dịch vụ AI lỗi, không lưu phiên/tin nhắn).
- `GET /ai/sessions?page=&limit=` → `200` `{ data: [{ id, title, petId, petName, messageCount, createdAt, updatedAt }], meta }`.
- `GET /ai/sessions/:id/messages?page=&limit=` → `200` `{ data: [{ id, role, content, sources:[{title}], grounded, createdAt }], meta }`. Quy ước phân trang: **trang 1 = các tin mới nhất** (thứ tự trong trang là cũ → mới). Lỗi: `404` (không thấy phiên), `422` (`page`/`limit` sai).
- `DELETE /ai/sessions/:id` → `200 { deleted: true }`. Lỗi: `404` (không thấy phiên).
- RAG: nhúng câu hỏi bằng Gemini embeddings, lấy top-K từ `Knowledge_Chunks` theo cosine; nếu điểm cao nhất < `RAG_MIN_SCORE` → `grounded:false` và câu trả lời nói rõ chưa có tài liệu phù hợp, khuyên hỏi bác sĩ (không để mô hình tự bịa). Khi có `sessionId`, truy vấn embedding ghép tối đa 2 câu hỏi gần nhất và prompt đưa tối đa `CHAT_HISTORY_TURNS` cặp hỏi–đáp gần nhất có `grounded: true` trong thẻ `<lich_su>`.
- Ngữ cảnh bé (loài, giống, tuổi, cân nặng mới nhất, lưu ý sức khỏe) lấy từ DB theo `petId` của chính chủ.
- Chính sách lưu trữ: xem `docs/chat-history-policy.md`.
- `disclaimer` luôn do server gắn: "AI chỉ đóng vai trò tư vấn & sàng lọc ban đầu, không thay thế chẩn đoán lâm sàng của Bác sĩ thú y chuyên môn."
- Thiếu `GEMINI_API_KEY`, chưa có chunk nào, hoặc Gemini lỗi → 503 `ai_unavailable` với thông báo thật. Tuyệt đối không trả câu trả lời giả lập.
- `sources` chỉ gồm tiêu đề tài liệu thật trong `Knowledge_Chunks`.

## Ghi chú triển khai
Các điểm hợp đồng chưa nói rõ; backend chọn cách hiểu đơn giản nhất như sau.
- **Booking** có thêm trường `code` (mã hiển thị `BK-XXXXXXXX`); `id` là GUID chữ thường.
- **Sức chứa khung giờ** (`SlotCapacity`) là cột của bảng `Services` (mặc định 3), tính theo dịch vụ + ngày + giờ; không lộ ra API.
- **Đặt lịch**: bé/dịch vụ không tồn tại (hoặc không thuộc chủ) → `404`; giờ đã qua trong ngày hôm nay → `422 errors.time`; trùng giờ của cùng bé được kiểm tra trước, rồi mới đến hết chỗ; cả hai trả `409 conflict` với `errors.time`. `providerName` của Booking có dạng `"Tên cơ sở (Khu vực)"`.
- **Hủy lịch**: chỉ `pending`/`confirmed` hủy được; `cancelled`/`completed` → `409`.
- **`GET /health-records`** bắt buộc `petId` hợp lệ (thiếu/sai định dạng → `422`).
- **Tiêm chủng**: danh sách trả mọi mũi; chỉ mũi mới nhất của mỗi `vaccineName` (không phân biệt hoa thường/khoảng trắng) được đánh giá, các mũi cũ có `status:"recorded"`. `upToDate` = số vắc-xin có status `ok`. `nextDue` = `nextDueOn` sớm nhất trong các mũi mới nhất có `nextDueOn` (kể cả đã quá hạn). Dashboard đánh giá theo từng bé rồi cộng dồn.
- **Dashboard**: `bookings.total` = mọi lịch của chủ (kể cả đã hủy); `upcomingCount`/`next` chỉ tính `pending`/`confirmed` có ngày+giờ ≥ hiện tại (múi giờ `APP_TIMEZONE`).
- **`PUT /pets/:id`** thay toàn bộ trường; riêng `photo`: vắng mặt → giữ ảnh cũ, `null` → xóa ảnh. `GET /pets` trả cả ảnh (tối đa 10 × 400 KB).
- **Bệnh án**: vet/admin ghi được cho bất kỳ bé nào (chưa có khái niệm bác sĩ phụ trách bé); `bookingId` nếu có phải là lịch của chính bé đó (`422 errors.bookingId`).
- **Mã bổ sung**: `413 too_large` khi body > 600 KB; `400 bad_json`; `404 not_found` cho đường dẫn lạ; `429 rate_limited`; `403 disabled` khi token hợp lệ nhưng tài khoản bị khóa.
- **AI**: tài liệu có `ReviewStatus='rejected'` không bao giờ được dùng; `RAG_REQUIRE_APPROVED=true` chỉ dùng tài liệu đã `approved`. Nguồn hiển thị chỉ là tiêu đề tài liệu.
- Token: HS256, hết hạn 1 ngày (30 ngày nếu `remember`). Vắc-xin `source:"clinic"` chưa có API tạo (chờ luồng cơ sở xác nhận); hiện chỉ chủ nuôi nhập `owner`.

## Không phân trang và lý do
- `GET /pets`: tối đa 10 thú cưng/chủ.
- Cân nặng (`weights` trong `GET /health-records`): biểu đồ cần toàn bộ chuỗi thời gian.
- Tiêm chủng (`vaccinations` trong `GET /health-records`): trạng thái `ok` / `due-soon` / `overdue` tính trên toàn bộ các mũi cùng loại vắc-xin của một thú cưng nên phải đọc đủ (xem lại nếu đo được > 200 dòng/thú cưng).
- Danh mục công khai (`GET /providers`, `GET /services`): không phân trang, áp trần `500` dòng để bảo vệ truy vấn.

---

## Giai đoạn C2 — Vòng đời lịch hẹn & Hồ sơ khám (S12–S16)

### Bảng route C2

| Vai trò | Method & Path | Mô tả |
| :--- | :--- | :--- |
| Customer | `GET /bookings` | Danh sách lịch hẹn của chủ nuôi (kèm `cancelWindowHours`, ẩn `vetId`, có `providerIsSample`). **R4:** mỗi lịch có `provider: { phone }` — chỉ số điện thoại công khai của cơ sở (`Providers.Phone`, `null` nếu trống), không bao giờ là số cá nhân của bác sĩ/chủ cơ sở |
| Customer | `POST /bookings` | Đặt lịch mới (`status: "pending"`) |
| Hệ thống | _(job nền, không có endpoint)_ | **R4 — nhắc lịch:** mỗi `REMINDER_EVERY_MS` (mặc định 10 phút) quét lịch `confirmed` chưa nhắc còn **≤ `BOOKING_REMINDER_LEAD_HOURS`** (24) giờ và **> `BOOKING_REMINDER_MIN_MINUTES`** (60) phút tới giờ hẹn (theo `TIMEZONE`); mỗi lịch nhắc **một lần** (cờ `Bookings.ReminderSentAt`, migration 025; chuyển chi nhánh đặt lại cờ). Thông báo `booking.reminder` cho khách (kèm "Gọi cơ sở: <số công khai>" nếu có) và bác sĩ được gắn (không kèm số); email khách nếu có mailer. Khóa chống trùng `booking:<id>:reminder:<số lần chuyển>`. Lịch xác nhận khi chỉ còn ≤ 60 phút, và bác sĩ được gán sau lần nhắc, không được nhắc. Tài khoản bị khóa không nhận. R3: tự hủy lịch `pending` khi chờ xác nhận quá `BOOKING_PENDING_TTL_HOURS` (mặc định 24h) hoặc còn dưới `BOOKING_MIN_LEAD_MINUTES` (mặc định 120 phút) tới giờ hẹn (đặt gấp được ân hạn 30 phút kể từ lúc tạo hoặc lần chuyển chi nhánh gần nhất). Lịch có `cancelledBy = 'system'`, `cancelReason = 'Quá hạn xác nhận'`; thông báo `booking.expired` cho khách và cơ sở. DTO lịch của khách và cơ sở thêm `expiresAt` (ISO, hạn cơ sở phải xác nhận; `null` khi không còn `pending`) |
| Customer | `PATCH /bookings/:id/cancel` | Hủy lịch (`pending` bất kỳ lúc nào; `confirmed` cần ≥ `BOOKING_CANCEL_WINDOW_HOURS`, mặc định 2h) |
| Provider | `GET /provider/bookings` | Danh sách lịch hẹn của cơ sở (lọc theo `status`, `from`, `to`, `vetId`, `search`, phân trang `page`, `limit` + `meta` cấp ngoài) |
| Provider | `PATCH /bookings/:id/confirm` | Xác nhận lịch `pending → confirmed` (chặn nếu `slot_passed` hoặc `IsSample = 1`) |
| Provider | `PATCH /bookings/:id/cancel` | Hủy lịch `pending|confirmed → cancelled` (bắt buộc `reason` 3–300 ký tự) |
| Provider | `PATCH /bookings/:id/complete` | Hoàn tất lịch `confirmed → completed` (chặn nếu `too_early`) |
| Provider | `PATCH /bookings/:id/no-show` | Đánh dấu vắng mặt `confirmed → no_show` (chặn nếu `too_early`) |
| Provider | `PATCH /bookings/:id/vet` | Gán/đổi bác sĩ phụ trách cho lịch của cơ sở |
| Vet | `GET /vet/bookings` | Danh sách lịch hẹn được gán cho Vet (`VetId = mình`) |
| Vet | `GET /vet/bookings/:id` | Chi tiết lịch + hồ sơ thú cưng + lịch sử bệnh án/tiêm chủng/cân nặng (ghi `AuditLog`) |
| Vet | `POST /vet/bookings/:id/medical-record` | Ghi bệnh án (tối đa 1/booking, trạng thái `confirmed|completed`, `VisitDate` = ngày hẹn) |
| Vet | `POST /vet/bookings/:id/vaccinations` | Ghi tiêm chủng (`source = 'clinic'`, `providerName` từ cơ sở trong DB) |

> **Route đã gỡ ở S14:** `POST /pets/:id/medical-records` (thay bằng `POST /vet/bookings/:id/medical-record`).

### Mã lỗi C2
- `409 invalid_transition`: chuyển trạng thái không hợp lệ ngoài máy trạng thái 5×5.
- `409 cancel_window`: Customer hủy lịch `confirmed` sát giờ hơn `BOOKING_CANCEL_WINDOW_HOURS` (mặc định 2h theo `Asia/Ho_Chi_Minh`). **R4:** envelope lỗi kèm `data: { providerPhone }` (số công khai của cơ sở hoặc `null`). `409 transfer_too_late` (chuyển chi nhánh sát giờ) kèm `data` cùng dạng.
- `409 slot_passed`: Provider xác nhận lịch khi đã qua giờ hẹn.
- `409 too_early`: Provider đánh dấu `complete` hoặc `no-show`, hoặc Vet ghi bệnh án (`POST /vet/bookings/:id/medical-record`) / tiêm chủng (`POST /vet/bookings/:id/vaccinations`) khi chưa đến giờ hẹn.
- `409 already_recorded`: Vet ghi bệnh án lần thứ hai cho cùng một booking.
- `403 facility_inactive`: Cơ sở không ở trạng thái `active` khi thao tác.

### Ví dụ Request / Response

**`PATCH /bookings/:id/confirm`** (Provider)
```json
// Response 200
{ "success": true, "message": "Đã xác nhận lịch hẹn.", "data": { "id": "...", "status": "confirmed" } }
```

**`PATCH /bookings/:id/cancel`** (Provider — lý do bắt buộc 3–300 ký tự)
```json
// Request
{ "reason": "Bác sĩ phụ trách có lịch phẫu thuật đột xuất." }
// Response 200
{ "success": true, "message": "Đã hủy lịch hẹn.", "data": { "id": "...", "status": "cancelled", "cancelledBy": "provider" } }
```

**`POST /vet/bookings/:id/medical-record`** (Vet)
```json
// Request
{
  "subjective": "Bé ho nhẹ 2 ngày, ăn uống bình thường.",
  "objective": "Thân nhiệt 38.5°C, phổi nghe rõ.",
  "assessment": "Viêm họng nhẹ.",
  "plan": "Uống thuốc theo đơn 5 ngày, tái khám nếu không giảm."
}
// Response 201
{ "success": true, "message": "Đã lưu bệnh án.", "data": { "id": "...", "bookingId": "...", "visitDate": "2026-11-26" } }
```

### Quy tắc nghiệp vụ C2 (7–17) & Cấu hình
- Quy tắc 7–17: Máy trạng thái 5×5 (`pending`, `confirmed`, `completed`, `cancelled`, `no_show`); `BOOKING_CANCEL_WINDOW_HOURS` (mặc định `2` giờ theo `Asia/Ho_Chi_Minh`, có thể cấu hình qua env); Provider hủy bắt buộc lý do 3–300 ký tự; kiểm tra mốc thời gian cho `confirm` (`slot_passed`) và `complete`/`no-show` (`too_early`); Vet chỉ truy cập booking có `VetId = mình` (khác → `404`), ghi tối đa 1 bệnh án/booking, `VisitDate` lấy từ ngày hẹn, thú cưng đã xóa (`petDeleted`) → `409`; tiêm chủng gắn `source = 'clinic'` và `providerName` từ DB; mọi lần Vet đọc chi tiết lịch ghi `AuditLog`; cơ sở minh họa (`IsSample = 1`) luôn `pending` và không được xác nhận.
- Kiểm thử smoke C2 trên SQL Server thật: `node backend/scripts/smoke-bookings.js`.

### Không làm trong C2
- Email/SMS nhắc lịch, thanh toán trực tuyến, dashboard tổng hợp (F-1/F-2), cấu hình giờ làm/ngày nghỉ (F-3), đánh giá (F-3), phân trang `page`/`limit` (D), sửa/xóa bệnh án đã ghi, Admin thao tác lịch hẹn, tự động chuyển trạng thái lịch quá hạn.

---

## Upload ảnh thú cưng & Avatar (S21)

### Quy tắc tệp tải lên
- Định dạng hỗ trợ (kiểm tra bằng magic bytes, bỏ qua `Content-Type`/đuôi tệp): **PNG, JPEG, WEBP**.
- Kích thước tối đa: **5 MB** (`UPLOAD_MAX_BYTES`), vượt quá trả `413` với mã lỗi `file_too_large`.
- Gửi qua `multipart/form-data` (đúng 1 tệp, đúng tên trường).
- Lưu trữ qua `STORAGE_DRIVER` (`local` cho dev/CI phục vụ tại `/uploads/...`, `cloudinary` cho production).
- Bù trừ: ghi tệp mới → cập nhật DB (kèm `AuditLog`) → xóa tệp cũ best-effort; nếu DB lỗi, xóa tệp vừa upload. Xóa thú cưng (`DELETE /pets/:id`) cũng xóa tệp ảnh trên storage (best-effort).

### Endpoint mới
1. **`POST /api/v1/pets/:id/photo`** (Customer)
   - Trường form: `photo` (file PNG/JPEG/WEBP ≤ 5 MB).
   - Trả `200`: DTO thú cưng (`photo` là URL công khai).
2. **`DELETE /api/v1/pets/:id/photo`** (Customer)
   - Idempotent (`200` kể cả khi chưa có ảnh). Trả `200`: DTO thú cưng (`photo: null`).
3. **`PUT /api/v1/auth/me/avatar`** (Mọi vai trò đã đăng nhập)
   - Trường form: `avatar` (file PNG/JPEG/WEBP ≤ 5 MB).
   - Trả `200`: `{ user }` với `avatarUrl` là URL công khai.
4. **`DELETE /api/v1/auth/me/avatar`** (Mọi vai trò đã đăng nhập)
   - Idempotent (`200`). Trả `200`: `{ user }` với `avatarUrl: null`.

### Thay đổi DTO
- **User DTO** (`GET /auth/me`, `PUT /auth/me`, `POST /auth/login`, `PUT/DELETE /auth/me/avatar`): bổ sung trường `avatarUrl` (`string | null`).
- **Pet DTO** (`POST/PUT /pets`): trường `photo` (Base64) được đánh dấu **deprecated** (chỉ giữ chuyển tiếp tới S23); khuyến nghị dùng `POST /pets/:id/photo`.


---

## Duyệt tri thức RAG & Tổng quan Admin (S28 — F-2)

> Tất cả route trong mục này đều yêu cầu `Authorization: Bearer <token>` và vai trò **Admin**.
> Header `Cache-Control: no-store` được đặt trên mọi response.

### Tổng quan hệ thống

**`GET /api/v1/admin/overview`**

Trả về số liệu tổng hợp đếm trực tiếp từ DB (không cache).

```json
// Response 200
{
  "success": true,
  "data": {
    "providers": {
      "pending": 2,
      "active": 5,
      "disabled": 1,
      "rejected": 0
    },
    "facilitiesActive": 5,
    "vetsActive": 12,
    "customersActive": 304,
    "bookings": {
      "pending": 8,
      "confirmed": 14,
      "completed": 230,
      "cancelled": 17,
      "no_show": 3,
      "total": 272
    },
    "knowledge": {
      "docs": 4,
      "pendingDocs": 2,
      "approvedDocs": 1,
      "rejectedDocs": 1,
      "mixedDocs": 0,
      "chunks": 48,
      "approvedChunks": 12
    },
    "rag": {
      "requireApproved": false
    }
  }
}
```

- `facilitiesActive`: đếm `Providers` có `IsActive=1 AND IsSample=0`; cơ sở minh họa (`IsSample=1`) không được đếm.
- `knowledge.docs`: số slug phân biệt trong `Knowledge_Chunks`.
- `knowledge.pendingDocs / approvedDocs / rejectedDocs`: slug mà **toàn bộ** chunk cùng trạng thái đó.
- `knowledge.mixedDocs`: slug có chunk ở nhiều trạng thái khác nhau (xảy ra trong chạy ingest một phần hoặc rollback).
- `rag.requireApproved`: giá trị env `RAG_REQUIRE_APPROVED` tại thời điểm gọi.

---

### Danh sách tài liệu tri thức

**`GET /api/v1/admin/knowledge`**

Query params:
| Tham số | Kiểu | Mặc định | Mô tả |
|---------|------|----------|-------|
| `page`  | int ≥ 1 | `1` | Trang |
| `limit` | int 1–100 | `20` | Số tài liệu mỗi trang |
| `status` | `pending\|approved\|rejected\|mixed` | (tất cả) | Lọc theo reviewStatus |

```json
// Response 200
{
  "success": true,
  "data": {
    "docs": [
      {
        "slug": "nutrition-basics",
        "title": "Dinh dưỡng cơ bản cho thú cưng",
        "chunkCount": 12,
        "charCount": 4821,
        "reviewStatus": "pending",
        "reviewedBy": null,
        "reviewedAt": null
      },
      {
        "slug": "vaccination-schedule",
        "title": "Lịch tiêm phòng cho chó mèo",
        "chunkCount": 9,
        "charCount": 3650,
        "reviewStatus": "approved",
        "reviewedBy": { "id": "uuid...", "name": "Nguyễn Admin" },
        "reviewedAt": "2026-11-30T05:12:00.000Z"
      }
    ],
    "meta": {
      "page": 1,
      "limit": 20,
      "total": 4,
      "totalPages": 1
    }
  }
}
```

- `reviewStatus` phản ánh trạng thái **đa số** chunk của doc đó (nếu tất cả chunk cùng trạng thái thì đúng trạng thái đó; nếu hỗn hợp thì `mixed`).
- `reviewedBy` / `reviewedAt`: thông tin của lần duyệt gần nhất.

---

### Chi tiết tài liệu tri thức

**`GET /api/v1/admin/knowledge/:slug`**

```json
// Response 200
{
  "success": true,
  "data": {
    "slug": "nutrition-basics",
    "title": "Dinh dưỡng cơ bản cho thú cưng",
    "reviewStatus": "pending",
    "reviewedBy": null,
    "reviewedAt": null,
    "revision": "a3f9c1...",
    "chunks": [
      { "index": 1, "content": "Chó cần chế độ ăn cân bằng..." },
      { "index": 2, "content": "Mèo là động vật ăn thịt bắt buộc..." }
    ]
  }
}
```

- `revision`: SHA-256 hex của `title + tất cả chunk content` (xem `computeRevision`). Dùng để gửi kèm khi approve/reject.
- **`404`** nếu `slug` không tìm thấy hoặc `slug` dài hơn 50 ký tự.

---

### Duyệt tài liệu tri thức

**`POST /api/v1/admin/knowledge/:slug/approve`**

**`POST /api/v1/admin/knowledge/:slug/reject`**

Request body:
```json
{ "revision": "a3f9c1..." }
```

```json
// Response 200
{
  "success": true,
  "message": "Đã duyệt tài liệu.",
  "data": {
    "slug": "nutrition-basics",
    "reviewStatus": "approved",
    "reviewedAt": "2026-11-30T05:15:00.000Z",
    "chunks": 12
  }
}
```

**Mã lỗi:**

| Mã HTTP | `code` | Điều kiện |
|---------|--------|-----------|
| `422` | `validation_error` | Body thiếu `revision` hoặc `revision` không phải chuỗi hex 64 ký tự |
| `404` | `not_found` | `slug` không tồn tại trong DB hoặc dài hơn 50 ký tự |
| `409` | `already_reviewed` | Tất cả chunk của doc đã ở trạng thái đích (approve → `approved`, reject → `rejected`) |
| `409` | `stale_revision` | `revision` gửi lên không khớp với revision hiện tại (nội dung đã thay đổi kể từ khi Admin đọc) |

**Luồng an toàn cho concurrent edit:**
1. Admin gọi `GET /admin/knowledge/:slug` → nhận `revision`.
2. Admin gọi `POST /admin/knowledge/:slug/approve` với `{ revision }`.
3. Nếu trong lúc đó nội dung đã được ingest lại (revision thay đổi) → `409 stale_revision`.
4. Admin reload lại trang, nhận `revision` mới và thử lại.

**Ghi AuditLog:** `Action = 'knowledge_approved'` hoặc `'knowledge_rejected'`; `Detail` chứa `slug` và số chunk — không chứa nội dung tài liệu.

**Cache invalidation:** Sau khi duyệt thành công, `aiRagService.invalidateCache()` được gọi. Với `RAG_CACHE_TTL_MS > 0`, nhiều instance chỉ thấy thay đổi sau khi TTL hết hạn.

---

### Quy tắc nghiệp vụ F-2

- Tất cả route F-2 chỉ dành cho Admin (`403 forbidden` nếu không phải Admin).
- `AuditLog.Detail` không bao giờ chứa nội dung tài liệu (chỉ slug + chunk count).
- Ingest (`npm run ingest`) luôn đặt chunk về `pending` khi nội dung thay đổi; giữ nguyên `approved`/`rejected` nếu content không đổi (hash khớp).
- Khi `RAG_REQUIRE_APPROVED=true`, AI chat chỉ dùng chunk có `ReviewStatus = 'approved'`.
- Kiểm thử smoke F-2 trên SQL Server thật: `node backend/scripts/smoke-knowledge-review.js`.
- Tài liệu chi tiết về luồng ingest và revision: `docs/knowledge-review.md`.

### `GET /vet/overview` (S33 — F-3; V0 mở rộng)
- **Quyền:** `vet` (`Cache-Control: no-store`).
- **V0 — trường mới (không phá hợp đồng cũ):** `facilities` = các liên kết `Vet_Facilities.Status='active'` của bác sĩ (`providerId`, `name`, `isActive`), sắp theo `DecidedAt` tăng dần rồi `ProviderId`; `pendingLinkCount` = số liên kết đang `pending`. `facility` vẫn là **cơ sở chính** (`Users.ProviderId`) và là `null` với bác sĩ độc lập — giao diện dùng `facilities`, không dùng `facility`, để biết bác sĩ đang làm ở đâu.
- **Response `200`:**
```json
{
  "success": true,
  "data": {
    "today": "2026-12-01",
    "vet": { "name": "BS. Minh" },
    "facility": { "id": "...", "name": "Phòng khám PetCare", "isActive": true },
    "facilities": [{ "providerId": "...", "name": "Phòng khám PetCare", "isActive": true }],
    "pendingLinkCount": 0,
    "bookings": {
      "today": { "pending": 0, "confirmed": 1, "completed": 0, "cancelled": 0, "no_show": 0, "total": 1 },
      "upcoming7Days": 2,
      "needsRecord": 1
    },
    "records": { "total": 5, "last30Days": 2 },
    "upcoming": [
      {
        "id": "...",
        "code": "BK-123456",
        "date": "2026-12-01",
        "time": "09:00",
        "status": "confirmed",
        "serviceName": "Khám tổng quát",
        "petName": "Mimi",
        "petSpecies": "cat",
        "hasMedicalRecord": false
      }
    ]
  }
}
```
- `bookings.needsRecord`: số lịch "cần ghi bệnh án" (`confirmed`/`completed`, chưa có bệnh án, `date <= today`); danh sách tương ứng: `GET /vet/bookings?record=needed`.
- **Lỗi:** `401` (chưa đăng nhập), `403` (không phải `vet` hoặc tài khoản bị khóa/`mustChangePassword`).

### `GET /vet/bookings`
- **Query bổ sung (S33, S33.1):** `record=none|done|needed`; giá trị khác trả `422` `errors.record`.
  - `none`: lịch chưa có bệnh án (mọi trạng thái, mọi ngày). `done`: lịch đã có bệnh án.
  - `needed`: **"cần ghi bệnh án"** — lịch được gán cho bác sĩ có `status` là `confirmed`/`completed`, chưa có bệnh án và `date <= hôm nay` (theo `config.timezone`). Server tự áp điều kiện; `meta.total` luôn bằng `bookings.needsRecord` của `GET /vet/overview`. Các bộ lọc `status`/`date`/`from`/`to`/`q` gửi kèm vẫn được áp chồng (giao của hai điều kiện).

## Tổng quan cơ sở & nguồn dữ liệu hồ sơ (S32 — F-3)

**`GET /api/v1/provider/overview`** (provider đã duyệt; `Cache-Control: no-store`). Chỉ đếm dữ liệu của cơ sở của chính provider; không trả thông tin cá nhân của khách. `today` và các mốc ngày tính theo `config.timezone` (không theo giờ máy khách).

```json
{
  "success": true,
  "data": {
    "today": "2026-12-01",
    "facility": { "id": "pk-minh-an", "name": "Phòng khám Minh An", "isActive": true },
    "bookings": {
      "today": { "pending": 2, "confirmed": 1, "completed": 1, "cancelled": 1, "no_show": 1, "total": 6 },
      "pendingFromToday": 3,
      "pendingBeforeToday": 1,
      "upcoming7Days": 4
    },
    "vets": { "active": 2, "disabled": 1 },
    "services": { "active": 3, "inactive": 1 },
    "profile": { "missing": ["address", "licenseDocument"], "hasLicenseDocument": false }
  }
}
```

- `bookings.today`: lịch có `BookingDate = today`, đếm theo trạng thái; `total` là tổng mọi trạng thái.
- `pendingFromToday` / `pendingBeforeToday`: lịch `pending` từ hôm nay trở đi / đã quá hạn (ngày < hôm nay).
- `upcoming7Days`: lịch `pending` + `confirmed` có ngày từ `today` đến `today+6` (gồm cả hai đầu).
- `vets`: bác sĩ của cơ sở theo `Status` (`active`/`disabled`). `services`: dịch vụ theo `IsActive`.
- `profile.missing` ⊆ `address, phone, description, licenseNo, taxCode, licenseDocument` (theo thứ tự này); rỗng = hồ sơ đầy đủ.
- Cơ sở bị khóa (`IsActive = 0`) vẫn trả 200 với `facility.isActive = false` (giao diện hiện chế độ chỉ đọc).
- Lỗi: 401 chưa đăng nhập; 403 không phải provider hoặc tài khoản chưa `active`; 404 tài khoản chưa gắn cơ sở hoặc không tìm thấy cơ sở.

**Nguồn dữ liệu hồ sơ cơ sở.** `Users.OrgName/OrgType/OrgArea` (và `LicenseNo/TaxCode`) chỉ là ảnh chụp lúc đăng ký. Sau khi Admin duyệt, bảng `Providers` là nguồn sự thật cho tên, khu vực, loại hình, địa chỉ, SĐT cơ sở, mô tả, số giấy phép, mã số thuế; `GET /admin/users` (khối `facility`) và `GET /auth/me` của provider đọc từ đây. `Users.Phone` là SĐT TÀI KHOẢN (đăng nhập/liên hệ chủ tài khoản), khác `Providers.Phone` là SĐT CƠ SỞ hiển thị cho khách; hai số độc lập.


---

## Lịch làm việc & Ngày nghỉ cơ sở (S34 — Giai đoạn F-4)

- `GET /provider/schedule` *(role: `provider`)*: Trả `{ custom, slotTimes, weekly: [{ weekday: 1..7, label, slots }], daysOff: [{ id, date, reason }], limits: { reasonMax: 200, daysOffMax: 200, horizonDays: 365 } }`. Khi `custom = false`, mọi thứ trả toàn bộ `TIME_SLOTS`. (Giao diện `provider-schedule.html` dùng các endpoint S34/S37; `booking.html` hiển thị `note` của `slots`; `vet-booking.html` xử lý mã `too_early`.)
- `PUT /provider/schedule` *(role: `provider`, cổng cơ sở `facility_inactive`)*: Body `{ custom: boolean, weekly?: [{ weekday, slots }] }`. Thay thế nguyên tử lịch tuần; cho phép `custom = true` với tất cả `slots` rỗng (đóng cửa hoàn toàn). Đổi lịch tuần không hủy/di chuyển lịch hẹn đã có. Ghi `AuditLog` `schedule_updated`.
- `GET /provider/schedule` *(role: `provider`)*: Trả `{ custom, slotTimes, weekly: [{ weekday, label, slots }], daysOff: [{ id, date, mode, slots, reason }], limits: { reasonMax: 200, daysOffMax: 200, horizonDays: 365, rangeMaxDays: 60 } }`. Ngoại lệ (`daysOff`) luôn ghi đè lịch tuần cho đúng ngày đó (`mode='closed'` đóng cả ngày; `mode='custom'` chỉ mở các khung trong `slots`, bất kể lịch tuần). `reason` là thông tin công khai (khách thấy khi đặt lịch).
- `POST /provider/days-off` *(role: `provider`, cổng cơ sở `facility_inactive`)*: Body `{ date }` hoặc `{ from, to }` (tối đa `rangeMaxDays = 60` ngày/lần), `mode?: 'closed'|'custom'` (mặc định `'closed'`), `slots?` (bắt buộc & ≥ 1 khung thuộc `TIME_SLOTS` khi `custom`), `reason?` (≤ 200 ký tự, công khai). Tất cả-hoặc-không-gì trong một transaction; trùng bất kỳ ngày nào → `409 day_off_exists`; vượt `200` ngày sắp tới → `409 limit_reached`. Trả `201` `{ created, dayOff, affectedBookings, affectedByDate }`. Không tự hủy lịch hẹn hiện có. Ghi 1 dòng `AuditLog` `day_off_added` (Detail không chứa `reason`).
- `PUT /provider/days-off/:id` *(role: `provider`, cổng cơ sở `facility_inactive`)*: Body `{ mode, slots?, reason? }` (không đổi ngày). Ngày đã qua → `409 day_off_past`; không thuộc cơ sở → `404`. Trả `{ dayOff, affectedBookings }`. Ghi `AuditLog` `day_off_updated`.
- `DELETE /provider/days-off/:id` *(role: `provider`, cổng cơ sở `facility_inactive`)*: Xóa ngày ngoại lệ thuộc cơ sở của người gọi (`404` nếu không tồn tại hoặc thuộc cơ sở khác). Ghi `AuditLog` `day_off_removed`.
- `GET /services/:id/slots?date=YYYY-MM-DD`: Mỗi phần tử trả `{ time, available, reason, note }` (`note` = lý do ngoại lệ ngày đó hoặc `null`).
- `GET /services/:id/slots?date=`: Mỗi phần tử trả `{ time, available, reason }` với `reason` là `null` hoặc `'day_off' | 'closed' | 'past' | 'full'` (ưu tiên `day_off > closed > past > full`).
- `POST /bookings`: Nếu khung giờ đóng hoặc ngày nghỉ, trả `409` với mã `slot_closed`.

---

## Đánh giá sau dịch vụ (S36 — Giai đoạn F-4)

- **Trang giao diện sử dụng (S39):** `customer-dashboard.html` (`POST /bookings/:id/review`), `providers.html` (`GET /providers/:id/reviews`), `services.html` (`providerRatingAvg`/`providerRatingCount`), `provider-reviews.html` (`GET /provider/reviews`).

- **Quy tắc chung:** Chỉ chủ của lịch hẹn ở trạng thái `completed`, không phải cơ sở mẫu (`IsSample = 0`), có `ProviderId`, và còn trong **30 ngày** kể từ `BookingDate` (tính theo `APP_TIMEZONE`: ngày thứ 30 còn được, ngày thứ 31 hết hạn) mới được đánh giá. Mỗi lịch hẹn tối đa **1** đánh giá; không hỗ trợ sửa hoặc xóa (không có `PUT`/`DELETE`). Tên người đánh giá hiển thị công khai được rút gọn (`"Nguyễn Văn An"` → `"Nguyễn A."`, 1 từ giữ nguyên, rỗng → `"Ẩn danh"`), không lộ email, SĐT hay `userId`.
- `POST /bookings/:id/review` *(role: `customer`, `uuidParam('id')`)*: Body `{ rating: 1..5, comment?: string }` (`comment` trim, tối đa 500 ký tự, rỗng → `null`). Trả `201` `{ review: { id, bookingId, rating, comment, createdAt } }`. Ghi `AuditLog` `review_created` (`Detail` JSON chỉ gồm `{ rating }`, không chứa `comment`).
  - Lỗi: `422` (`errors.rating` / `errors.comment`); `404` nếu lịch không tồn tại hoặc không thuộc người gọi; `409` với mã `not_reviewable` (cơ sở mẫu / thiếu `ProviderId`), `not_completed` (trạng thái ≠ `completed`), `review_window_closed` (quá 30 ngày), `already_reviewed` (đã có đánh giá).
- `GET /providers/:id/reviews` *(công khai, phân trang `page`/`limit`, mới nhất trước)*: Trả `data: { summary: { avg, count }, items: [{ id, rating, comment, reviewerName, createdAt }] }` và `meta` cấp ngoài. `avg` làm tròn 1 chữ số thập phân, `null` khi `count = 0`. Cơ sở không tồn tại hoặc `IsActive = 0` → `404`; cơ sở mẫu → `200` với `avg = null, count = 0`.
- `GET /provider/reviews` *(role: `provider`, `Cache-Control: no-store`, phân trang `page`/`limit`)*: Cùng cấu trúc, chỉ trả đánh giá của cơ sở người gọi, mỗi item thêm `bookingCode` và `serviceName`.
- **Trường cộng thêm (tương thích ngược):**
  - `GET /providers`: mỗi cơ sở thêm `ratingAvg` (số hoặc `null`) và `ratingCount` (cơ sở mẫu: `null`/`0`).
  - `GET /services`: mỗi dịch vụ thêm `providerRatingAvg` và `providerRatingCount` (cơ sở mẫu: `null`/`0`).
  - `GET /bookings` *(customer)*: mỗi lịch hẹn thêm `review: null | { id, rating, comment, createdAt }` và `canReview: boolean`.


---

## S40 — Bác sĩ hoàn tất lịch hẹn & Cờ `awaitingClose`

- **`PATCH /api/v1/vet/bookings/:id/complete`** (role: `vet`):
  - Hoàn tất lịch hẹn `confirmed` đã đến/quá giờ hẹn (`minutesUntil <= 0`) được gán cho bác sĩ gọi API.
  - Lỗi: `404` (không tồn tại hoặc của bác sĩ khác), `409 facility_inactive`, `409 invalid_transition` (pending / đã kết thúc), `409 too_early` (chưa đến giờ hẹn).
  - Trả về DTO chi tiết lịch hẹn kiểu bác sĩ (`awaitingClose: false`).
- **Cờ `awaitingClose` (`boolean`)**:
  - Có mặt trong DTO item của `GET /api/v1/provider/bookings`, `GET /api/v1/vet/bookings`, `GET /api/v1/vet/bookings/:id` và kết quả các thao tác chuyển trạng thái provider/vet. Không có trong DTO customer.
  - `GET /api/v1/provider/overview` và `GET /api/v1/vet/overview` bổ sung trường `awaitingClose` (số lượng lịch `confirmed` đã đến/quá giờ hẹn).
- **Bộ lọc `awaitingClose=1`**:
  - Hỗ trợ trên `GET /api/v1/provider/bookings?awaitingClose=1` và `GET /api/v1/vet/bookings?awaitingClose=1`. Giá trị khác `1` trả `422` (`errors.awaitingClose`).


---

## B1 — Chuỗi chi nhánh & Liên kết bác sĩ–cơ sở

- **`PATCH /api/v1/admin/providers/:id/parent`** (role: `admin`):
  - Body: `{ parentProviderId: string | null }`.
  - Lỗi: `404` (cơ sở không tồn tại), `422` (`errors.parentProviderId`: tự trỏ / cha không tồn tại / thiếu trường), `409 sample_provider`, `409 chain_depth` (tối đa 2 cấp), `409 chain_has_branches` (đang có chi nhánh con).
- **`GET /api/v1/admin/providers/:id/branches`** (role: `admin`): danh sách chi nhánh con `[{ providerId, name, isActive }]`.

- **`GET /api/v1/admin/bookings?status=&providerId=&from=&to=&q=&page=&limit=`** (role: `admin`, chỉ đọc, `Cache-Control: no-store`): `limit` mặc định 20, tối đa 50. `status` ∈ `pending|confirmed|completed|cancelled|no_show`; `providerId` khớp `^[a-z0-9][a-z0-9-]{0,49}$`; `from`/`to` `YYYY-MM-DD` (gồm hai đầu, `from ≤ to`); `q` ≤ 100 ký tự, chỉ khớp mã lịch / tên cơ sở / tên dịch vụ. Sắp xếp ngày↓, giờ↓, id↑. Trả `{ items: [{ id, code, status, date, time, serviceName, priceVnd, petName, customerName, provider: { id, name, isActive }, vet: { id, name } | null, cancelledBy, cancelReason, transferCount, createdAt, confirmedAt, completedAt, noShowAt, cancelledAt }] }` + `meta`. **Không** trả email/SĐT khách, ghi chú, ghi chú sức khỏe; `cancelReason` chỉ có khi `cancelledBy = 'system'`. Giá trị lọc sai → 422.
- **`GET /api/v1/admin/bookings/:id`** (role: `admin`): `{ booking }` cùng DTO. Không tồn tại/id sai → 404. Mỗi lần xem ghi `AuditLog` `admin_booking_view` (`TargetType = booking`, `TargetId` = id lịch, `Detail = NULL`).
- **`GET /api/v1/admin/providers?q=&chain=&page=&limit=`** (role: `admin`; B3b — danh sách cơ sở kèm thông tin chuỗi, chỉ đọc, không ghi `AuditLog`):
  - Query: `q` (tùy chọn, tối đa 100 ký tự; tìm không phân biệt hoa thường theo `Name` hoặc `ProviderId`; ký tự `%`, `_`, `[` được escape nên chỉ khớp nguyên văn); `chain` ∈ `all` (mặc định) | `root` (không có cơ sở cha) | `branch` (có cơ sở cha) | `standalone` (không cha, không chi nhánh) | `parent` (là cha của ≥ 1 chi nhánh); `page`, `limit` như `GET /admin/users` (`limit` mặc định 20, tối đa 50).
  - `200`: `data: { items: [{ providerId, name, area, isActive, isSample, parentProviderId, parentName, branchCount }] }`, `meta: { page, limit, total, totalPages }` ở cấp ngoài. Sắp xếp ổn định `Name ASC, ProviderId ASC`. `Cache-Control: no-store`.
  - **KHÔNG có dữ liệu pháp lý/liên hệ**: không trả `licenseNo`, `taxCode`, SĐT, email, địa chỉ chi tiết, đường dẫn giấy phép hay `OwnerUserId`.
  - Lỗi: `422` (`errors.chain` giá trị không hợp lệ; `errors.q` dài quá 100 ký tự; `errors.page`/`errors.limit`), `401` không token, `403` không phải `admin`.
  - Trang dùng endpoint này: `admin-providers.html` (cùng `PATCH …/parent` và `GET …/branches` để gán / đổi / gỡ chuỗi và xem chi nhánh).
- **Liên kết bác sĩ (`vet`)**:
  - `GET /api/v1/vet/facilities`: danh sách cơ sở liên kết (`providerId, providerName, status, isPrimary, isActive, requestedAt, decidedAt`; `isActive` = cơ sở đang hoạt động, `false` khi cơ sở bị khóa — trang lịch ẩn cơ sở này).
  - `POST /api/v1/vet/facilities/requests` body `{ providerId, workMode? }` (`workMode` = `shift` mặc định | `full_time`; lưu vào `RequestedWorkMode`) → `201`. Lỗi: `404`, `409 link_pending`, `409 link_exists`, `409 too_many_requests` (tối đa 10 pending), `409 full_time_conflict` (đã có liên kết toàn thời gian đang hoạt động hoặc đang chờ ở cơ sở khác), `422` (`workMode` lạ).
  - `POST /api/v1/vet/facilities/:id/leave` → `200`. Lỗi: `404`, `409 invalid_transition`, `409 primary_link`, `409 has_active_bookings`.
- **Duyệt liên kết (`provider`)**:
  - `GET /api/v1/provider/vet-links?status=&page=&limit=`: danh sách bác sĩ liên kết. Mỗi dòng: `vetId, vetName, status, isPrimary, requestedAt, decidedAt, licenseNo, area` (số CCHN và khu vực, **mọi** trạng thái — để cơ sở thẩm định yêu cầu) và `email, phone` **chỉ khi `status='active'`** (trạng thái khác trả `null`). Không trả mật khẩu/ngày sinh/giấy tờ nào khác. DTO bác sĩ công khai (`GET /services/:id/vets`) và DTO khách **không** có `licenseNo`.
  - `GET /api/v1/provider/vet-links/:vetId/schedule` (V0, chỉ đọc, không ghi `AuditLog`): giờ làm của bác sĩ **chỉ tại cơ sở của người gọi**. Liên kết phải thuộc cơ sở này và `active`, ngược lại `404` (không phân biệt "không tồn tại" và "của cơ sở khác"). Response `200`: `{ vetId, vetName, custom, weekly: [{ weekday 1..7, label, slots: ["HH:mm"] }], absences: [{ fromDate, toDate, mode }] }`. `weekly` là lịch **hiệu lực**: `custom=false` → theo lịch cơ sở; `custom=true` → khung giờ riêng của bác sĩ giao với giờ mở cửa cơ sở (đúng quy tắc `isVetSlotOpen`). `absences` chỉ gồm khoảng ngày + chế độ (`closed`|`custom`) còn hiệu lực từ hôm nay (`toDate ≥ hôm nay` theo `config.timezone`); **không** trả lý do vắng hay khung giờ vắng.
  - `POST /api/v1/provider/vet-links/:vetId/approve|reject|remove` (`approve` nhận thêm body tùy chọn `{ workMode }`, mặc định lấy nguyện vọng của bác sĩ): `409 facility_inactive`, `409 invalid_transition`, `409 primary_link`, `409 has_active_bookings`, `404`; khi duyệt `full_time` thêm `409 full_time_conflict`, `409 full_time_overlap_shift`, `422` (`workMode` lạ).
- **Làn bác sĩ theo phút (SLOT-B, thay chỉ mục toàn cục cũ)**: một bác sĩ có quỹ 90 phút mỗi khung trên toàn hệ thống; `PATCH /api/v1/bookings/:id/vet` trả `409 vet_slot_taken` khi các lịch còn hiệu lực bác sĩ đang giữ cộng thời lượng lịch này vượt 90 phút.

---

## Giai đoạn F-5 (B2): Lịch làm việc & lịch vắng bác sĩ, chọn bác sĩ khi đặt lịch

### Quy ước giữ chỗ bác sĩ
Một lịch hẹn giữ chỗ bác sĩ `X` khi `COALESCE(VetId, PreferredVetId) = X` và `Status NOT IN ('cancelled', 'no_show')`. Khi cơ sở gán `VetId` khác `PreferredVetId`, bác sĩ ưu tiên được nhả chỗ.

### Lịch làm việc & lịch vắng của bác sĩ (`vet`)
- `GET /api/v1/vet/schedule?providerId=` (mặc định cơ sở chính; bác sĩ độc lập không có cơ sở chính → liên kết `active` đầu tiên theo `DecidedAt` tăng dần rồi `ProviderId`, không có liên kết `active` → `404` code `no_active_link`; `providerId` chưa liên kết `active` → `404`): trả `{ providerId, providerName, custom, weekly, facilityWeekly, absences, limits }`.
### Hình thức làm việc của bác sĩ (full_time / shift) — migration 030

- `Vet_Facilities.WorkMode` (đã chốt khi liên kết `active`; `NULL` khi chưa duyệt hoặc không còn hiệu lực) và `RequestedWorkMode` (nguyện vọng lúc xin, mặc định `shift`).
- `full_time`: theo giờ mở cửa cơ sở (`ScheduleCustom = 0`), cơ sở này là cơ sở nhà (`Users.ProviderId = ProviderId`, cơ sở chính — bác sĩ không tự rời được). `shift`: bác sĩ tự chọn khung giờ (`ScheduleCustom = 1`), không có cơ sở nhà. Mỗi bác sĩ tối đa MỘT liên kết `full_time` (chỉ mục duy nhất lọc `UX_VetFacilities_FullTime` + kiểm tra trong transaction).
- Tạo bác sĩ trực tiếp bởi cơ sở (`POST /provider/vets`) tạo liên kết `full_time`.
- `PATCH /api/v1/provider/vet-links/:vetId/work-mode` (provider `active`, body `{ workMode }`; cơ sở lấy từ tài khoản đăng nhập) → `200` DTO liên kết. Khóa theo bác sĩ (cùng khóa lịch/đặt lịch), ghi `AuditLog` `vet_link_work_mode` `{ providerId, from, to }` và gửi thông báo `vetlink.work_mode_changed` cho bác sĩ.
  - `shift → full_time`: không có `full_time` khác; giờ mở cửa cơ sở không được giao lịch hiệu lực `shift` của bác sĩ ở cơ sở khác; đặt `ScheduleCustom = 0` (xóa khung riêng) và `Users.ProviderId = cơ sở`.
  - `full_time → shift`: đặt `ScheduleCustom = 1`; nếu bác sĩ chưa có khung riêng tại đây thì chép giờ mở cửa hiện tại của cơ sở (lịch hiệu lực không đổi); `Users.ProviderId = NULL` khi đang trỏ tới cơ sở này (bác sĩ không còn xuất hiện ở "Quản lý bác sĩ" của cơ sở và cơ sở không còn khóa/mở khóa tài khoản đó; vẫn nhận lịch hẹn bình thường).
  - Lỗi: `404`, `409 invalid_transition` (liên kết không `active`), `409 work_mode_unchanged`, `409 full_time_conflict`, `409 full_time_overlap_shift` (kèm `data: { conflicts: [{ providerId, providerName, weekday, label, time }], conflictTotal }`, tối đa 30 ô), `409 busy_retry`, `422`.
- `PUT /api/v1/vet/schedule`: chặn cứng trùng lịch giữa MỌI cơ sở `active` của bác sĩ (full_time lẫn shift, hai chiều). Khi lưu lịch riêng (`custom: true`), khung hiệu lực ở cơ sở này (khung chọn ∩ giờ mở cửa) không được giao với lịch hiệu lực ở bất kỳ cơ sở active khác (lịch riêng ? khung đã bật : giờ mở cửa, ∩ giờ mở cửa cơ sở đó). Trùng → `409 schedule_overlap` với `data: { conflicts: [{ providerId, providerName, weekday, label, time }], conflictTotal }` (tối đa 30 ô), không lưu gì. Dữ liệu cũ đã trùng vẫn tồn tại nhưng chỉ lưu được khi bản mới hết trùng (bỏ dần ở cơ sở đang sửa). Thêm `409 work_mode_locked` (không bật lịch riêng cho `full_time`, không tắt lịch riêng của `shift`; dữ liệu cũ đã lệch vẫn lưu được). Frontend khóa ô đang do cơ sở khác giữ, dừng các nút Sáng/Chiều/Cả ngày/Áp dụng tất cả khi đụng khung đó (toast nêu tên cơ sở) và khóa nút Lưu lịch khi bản nháp còn khung trùng.
- `GET /vet/facilities`, `GET /provider/vet-links`, `GET /vet/schedule` trả thêm `workMode` (và `requestedWorkMode` ở hai danh sách liên kết).

- `GET /api/v1/vet/schedule/overview` (F-8; mỗi cơ sở có thêm `workMode`, chỉ `vet` đang `active`, chỉ đọc, không audit): lịch của bác sĩ ở MỌI cơ sở đang hoạt động để giao diện phân màu và hiện giờ trực chéo. Trả `{ facilities: [{ providerId, name, isPrimary, workMode, custom, weekly: [{ weekday, slots }], openWeekly: [{ weekday, slots }] }], absences: [{ fromDate, toDate, mode }] }`. `weekly` = lịch hiệu lực = (`custom` ? khung bác sĩ đã bật : giờ mở cửa) GIAO giờ mở cửa cơ sở; `openWeekly` = giờ mở cửa; 7 phần tử thứ 1..7, `slots` theo thứ tự khung giờ hệ thống. Thứ tự cơ sở = `DecidedAt` tăng dần rồi `ProviderId` (ổn định; giao diện gán màu theo thứ tự này). Cơ sở `IsActive = 0` bị loại; không có liên kết `active` còn hoạt động → `200` `{ facilities: [], absences: [] }`. `absences` chỉ có khoảng ngày + chế độ từ hôm nay, KHÔNG có lý do và KHÔNG có danh sách khung giờ. Số truy vấn không tăng theo số cơ sở.
- `PUT /api/v1/vet/schedule`: body `{ providerId?, custom: boolean, weekly?: [{ weekday: 1..7, slots: ['HH:MM'] }] }`. Khi `custom: false`, xóa lịch riêng và theo lịch cơ sở. Không có `providerId` và không có cơ sở chính (bác sĩ độc lập) → `422` `errors.providerId`. Trả thêm `conflictsWithFacility` và `affectedBookings`.
- `POST /api/v1/vet/absences`, `PUT /api/v1/vet/absences/:id`, `DELETE /api/v1/vet/absences/:id`: body `{ from, to, mode: 'closed'|'custom', slots?: ['HH:MM'], reason? }`. Giới hạn: `from..to` ≤ 60 ngày, trong 365 ngày, tối đa 200 bản ghi/bác sĩ, `reason` ≤ 200 ký tự. Lịch vắng áp dụng cho mọi cơ sở của bác sĩ.

### Công khai: danh sách bác sĩ & khung giờ trống theo dịch vụ
- `GET /api/v1/services/:id/vets?date=YYYY-MM-DD`: trả `{ vets: [{ vetId, fullName, slots: [{ time, available, reason }] }] }` (tối đa 50 bác sĩ `active`, cơ sở mẫu trả `[]`). `reason` ∈ `day_off | closed | past | full | vet_off | vet_busy | null`; SLOT-B: `vet_busy` ⇔ phút bác sĩ đang giữ (cả cơ sở khác) + thời lượng dịch vụ > 90. Không lộ email, SĐT, lý do vắng hay thông tin lịch của khách khác.

### Đặt lịch với `preferredVetId` & xác nhận/gán bác sĩ
- `POST /api/v1/bookings`: nhận thêm `preferredVetId` (tùy chọn UUID). Lỗi: `422` (`errors.preferredVetId`) nếu sai UUID hoặc bác sĩ không liên kết `active`; `409 vet_unavailable` nếu ngoài lịch/vắng; `409 vet_slot_taken` nếu đã bị giữ chỗ (bảo vệ đồng thời bằng `sp_getapplock`). DTO khách & cơ sở có thêm `preferredVet: { id, fullName } | null`.
- `PATCH /api/v1/bookings/:id/confirm`: nếu có `preferredVet` và chưa gán `vet`, tự động gán `VetId = PreferredVetId` nếu bác sĩ còn hợp lệ; nếu không hợp lệ vẫn xác nhận bình thường (`200`).
- `PATCH /api/v1/bookings/:id/vet`: kiểm tra liên kết `Vet_Facilities.Status='active'`, lịch làm việc/vắng (`409 vet_unavailable`) và giữ chỗ (`409 vet_slot_taken`).
- `GET /api/v1/provider/vets/options`: trả bác sĩ `Vet_Facilities.Status='active'` ∧ `Users.Status='active'` (gồm bác sĩ liên kết từ cơ sở khác), kèm `isPrimary`.

### Giao diện dùng các endpoint trên (B2-FE, không đổi API)
- `vet-schedule.html` (vai trò `vet`): `GET /vet/facilities`, `GET|PUT /vet/schedule`, `GET /vet/schedule/overview` (chỉ khi có ≥ 2 cơ sở đang hoạt động; lỗi không làm hỏng trang; dựng cả lưới "Lịch tổng hợp tuần của tôi" từ dữ liệu này, không gọi thêm API), `POST|PUT|DELETE /vet/absences`.
  - `PUT /vet/schedule`: nhận thêm `confirmAffected` (boolean tùy chọn; sai kiểu trả `422`). Khi cắt bớt khung giờ so với lịch đang áp dụng:
    - Nếu có lịch `pending`/`confirmed` chưa qua giờ hẹn (theo `APP_TIMEZONE`) trong vòng `VET_SCHEDULE_NOTICE_DAYS` ngày tới (mặc định `7`): trả `409` mã `schedule_notice_7_days` kèm `data: { lockedBookings (<= 20 dòng { date, time, petName }), lockedTotal }`, không lưu.
    - Nếu mọi lịch bị ảnh hưởng đều sau `VET_SCHEDULE_NOTICE_DAYS` ngày và thiếu `confirmAffected: true`: trả `409` mã `schedule_affected_confirm` kèm `data: { affectedBookings (<= 20 dòng { date, time, petName }), affectedTotal }`, không lưu.
    - Thành công (`200`): giữ nguyên `providerId, custom, weekly, conflictsWithFacility, affectedBookings` (số) và thêm `affectedTotal`.
    - Frontend (N7-FE): `Api` ném `ApiError` có thêm `err.data` (= `data` của phản hồi lỗi) để đọc `lockedBookings`/`affectedBookings`; luồng giao diện xem `docs/vet-schedule-notice-flow.md`.
- `vet-facilities.html` (vai trò `vet`, B3a): `GET /vet/facilities`, `POST /vet/facilities/requests` (body `{ providerId, workMode? }`; chọn hình thức làm việc, tùy chọn toàn thời gian bị vô hiệu khi đã có liên kết toàn thời gian), `POST /vet/facilities/:providerId/leave`; danh sách cơ sở để chọn lấy từ `GET /providers` (công khai) và lọc/tìm trên client (bỏ cơ sở mẫu và cơ sở đã `active`/`pending`).
- `provider-vet-links.html` (vai trò `provider`, B3a): `GET /provider/vet-links?status=&page=&limit=` (V0: tab mặc định `active`; `?status=pending|rejected|removed` mở thẳng tab đó; số chờ duyệt lấy bằng `status=pending&limit=1` đọc `meta.total`; `limit=20`), `POST /provider/vet-links/:vetId/approve|reject|remove` (duyệt chọn hình thức), `PATCH /provider/vet-links/:vetId/work-mode`, `GET /provider/vet-links/:vetId/schedule` (nút "Xem giờ làm"). Thẻ bác sĩ thống nhất: tên, trạng thái, số CCHN, khu vực; email/SĐT chỉ ở dòng `active`.
- `booking.html` (khách): `GET /services/:id/vets` + `POST /bookings` kèm `preferredVetId` (chỉ khi khách đã chọn bác sĩ); `customer-dashboard.html` và `provider-bookings.html` hiển thị `preferredVet`, hộp "Gán bác sĩ" xử lý `409 vet_unavailable` / `vet_slot_taken`.


### Bác sĩ độc lập (B3d)
- `Users.Role='vet'` với `ProviderId` NULL: mọi API `/vet/*` hoạt động; `GET /vet/facilities` trả `isPrimary:false` cho mọi liên kết; `POST /vet/facilities/:id/leave` cho phép rời bất kỳ liên kết `active` (vẫn chặn `has_active_bookings`).
- `/provider/vets*` không liệt kê bác sĩ độc lập; provider khóa/mở/reset mật khẩu bác sĩ độc lập → `404`. Chỉ admin khóa/mở (`/admin/users/:id/disable|enable`; mở khóa vet `ProviderId` NULL không cần cơ sở `active`).
- Cơ sở bị khóa: bác sĩ độc lập không bị khóa theo, chỉ biến mất khỏi `GET /services/:id/vets` của cơ sở đó; `assignVet` ở cơ sở đó → `409 facility_inactive`.

### Giao diện bác sĩ độc lập (B3d-FE)
- Luồng: `register.html` (chọn "Bác sĩ thú y", `?role=vet` chọn sẵn; chỉ gửi `role, fullName, email, phone, password, licenseNo, orgArea`) → trạng thái `pending` (đăng nhập báo 403 theo thông điệp server) → Admin duyệt ở `admin-partners.html`, tab "Bác sĩ" (`GET /admin/users?status=pending&role=vet`, `/approve` body `{}`, `/reject` `{reason}` ≤ 200) → bác sĩ đăng nhập, gửi yêu cầu liên kết ở `vet-facilities.html` → cơ sở duyệt ở `provider-vet-links.html` → bác sĩ đặt lịch làm việc ở `vet-schedule.html` (PUT luôn kèm `providerId`).
- Bác sĩ độc lập (`providerId: null`): `vet-schedule` hiển thị trạng thái rỗng khi chưa có liên kết active (kể cả `404 no_active_link`); `vet-facilities` hiện dòng giải thích khi không có cơ sở chính; `vet-dashboard` (V0) dùng `facilities`/`pendingLinkCount` — chỉ nhắc liên kết khi `facilities` rỗng, hiện "Làm việc tại …" và số yêu cầu đang chờ; `admin-users` (V0) hiện số CCHN + khu vực của bác sĩ ở mọi trạng thái; `admin-users` ghi "Bác sĩ độc lập" khi vet không có `providerId`.

## Giai đoạn F-6 (S41-BE): sàng lọc sức khỏe, ngày tái khám, điều phối khi bác sĩ vắng

Migration `019_Health_Screening_And_NextVisit.sql`. Nhóm dịch vụ: `grooming` = tắm/spa, `hotel` = lưu trú (cần khai báo, không có bác sĩ); `medical` có bác sĩ (`VET_CATEGORIES`); nhóm `emergency` đã bị gỡ (migration 027).

### Khai báo sức khỏe khi đặt lịch — `POST /bookings`
- Hai trường tùy chọn: `healthDeclaration` (boolean), `healthNotes` (chuỗi).
- `grooming`/`hotel`: `healthDeclaration` bắt buộc đúng `true` (thiếu/`false`/sai kiểu → `422`, `errors.healthDeclaration` = "Vui lòng xác nhận tình trạng sức khỏe của thú cưng trước khi đặt lịch này."). `healthNotes`: cắt khoảng trắng, ≤ 500 ký tự (dài hơn → `422 errors.healthNotes`), chuỗi rỗng → `null`. Backend **không lọc HTML** (lưu và trả nguyên văn, giao diện phải escape). `HealthDeclaredAt` = giờ server khi `true`.
- `medical`: bỏ qua cả hai trường (không lỗi); lưu `HealthDeclaration = 0`, `HealthNotes = NULL`, `HealthDeclaredAt = NULL`.
- DTO: khách (`GET /bookings`, kết quả đặt/hủy/chuyển chi nhánh) và cơ sở (`GET /provider/bookings`, các PATCH của cơ sở) có `healthDeclaration` (boolean) và `healthNotes` (string|null). Bác sĩ (`/vet/*`) và API công khai **không** có các trường này. `healthDeclaredAt` chỉ ở `health-screening`.
- Chuyển chi nhánh (`transfer-branch`) giữ nguyên khai báo (không ghi lại các cột này). Dữ liệu cũ: `healthDeclaration = false`, không backfill.

### Màn thẩm định — `GET /provider/bookings/:id/health-screening`
Chỉ vai trò `provider` của cơ sở sở hữu lịch. Cơ sở khác / id lạ → `404`. Lịch không ở `pending|confirmed` hoặc không thuộc `grooming|hotel` → `409` mã `not_applicable`. Không ghi audit.
```json
{ "bookingId": "…", "healthDeclaration": true, "healthDeclaredAt": "ISO", "healthNotes": "…|null",
  "pet": { "id": "…", "name": "…", "species": "dog" } /* null nếu thú cưng đã xóa */,
  "vaccinations": [ { "vaccineName": "", "administeredOn": "YYYY-MM-DD", "nextDueOn": "YYYY-MM-DD|null", "status": "ok|due-soon|overdue|recorded", "source": "owner|clinic" } ],
  "hasOverdueVaccine": false }
```
`vaccinations` tối đa 10 mũi gần nhất; `status` và `hasOverdueVaccine` dùng đúng luật `evaluateVaccinations` (liều mới nhất của từng vắc-xin; `hasOverdueVaccine` tính trên toàn bộ, không chỉ 10 mũi). Không trả cân nặng, bệnh án, SĐT/email chủ.

### Ngày tái khám
- `POST /vet/bookings/:id/medical-record` nhận `nextVisitDate` (tùy chọn, `YYYY-MM-DD`; ≥ ngày khám của lịch và ≤ ngày khám + 366 ngày; sai → `422 errors.nextVisitDate`). Bệnh án trả `nextVisitDate` (`GET /pets/:id/medical-records`, `GET /health-records`, chi tiết bác sĩ).
- `GET /dashboard/customer` thêm `nextVisits: [{ petId, petName, date, recordId }]` (tối đa 5, `date ≥ hôm nay` theo múi giờ dự án, tăng dần).

### Dịch vụ không phải y tế không có bác sĩ
- `PATCH /bookings/:id/vet` với `vetId` khác `null` cho lịch `grooming`/`hotel` → `422`, mã `vet_not_applicable`, "Dịch vụ này không cần bác sĩ thú y." (`vetId: null` luôn được phép).
- `POST /bookings` có `preferredVetId` cho dịch vụ không phải y tế → cùng lỗi (`errors.preferredVetId`).
- `GET /services/:id/vets` cho dịch vụ không phải y tế → `200` với `vets: []`.
- Xác nhận lịch không tự gán `PreferredVetId` cho lịch không thuộc nhóm y tế. Dữ liệu cũ đã có `VetId`/`PreferredVetId` ở lịch grooming/hotel được giữ nguyên.

### Cảnh báo điều phối khi bác sĩ báo vắng (tính động, không thêm cột)
- Mỗi dòng của `GET /provider/bookings` (và kết quả PATCH của cơ sở) có `needsReassign` (boolean) và `reassignNote` ("Bác sĩ đã báo vắng vào thời gian này" hoặc `null`; **không** trả lý do vắng do bác sĩ tự gõ). Thêm `serviceCategory`.
- `needsReassign = true` khi lịch `pending|confirmed`, ngày ≥ hôm nay, có bác sĩ giữ chỗ `COALESCE(VetId, PreferredVetId)` và bác sĩ đó vắng đúng ngày (`closed`) hoặc đúng khung giờ (`custom`). Gán lại/gỡ bác sĩ hoặc xóa lịch vắng → cờ tự hết.
- `data.summary.needsReassign`: tổng trên toàn bộ lịch còn hiệu lực của cơ sở (không theo bộ lọc/trang). Bộ lọc `?needsReassign=1` (giá trị khác → `422 errors.needsReassign`; rỗng = bỏ lọc). `GET /provider/overview` thêm `needsReassignCount`.
- `POST/PUT /vet/absences` trả `affectedBookings` (đã có từ trước S41): số lịch `pending|confirmed` của bác sĩ trong khoảng vắng. Không chặn tạo lịch vắng, không tự hủy/đổi lịch.

## V1-BE (Giai đoạn F-7): Hồ sơ chuyên môn bác sĩ & hạn CCHN
- `POST /auth/register` (`role: 'vet'`): bắt buộc `licenseExpiresOn` (`YYYY-MM-DD`, sau hôm nay, ≤ hôm nay + 15 năm).
- `GET /auth/me` & `PUT /auth/me` (bác sĩ): trả thêm `vetProfile: { licenseNo, licenseExpiresOn, licenseStatus, pendingLicenseExpiresOn, area, specialty, qualifications, experienceYears, bio }`. `PUT /auth/me` cho phép bác sĩ cập nhật `orgArea`, `specialty`, `qualifications`, `experienceYears`, `bio`, `licenseExpiresOn` (lưu vào trường chờ xác minh); `orgLicenseNo` bị khóa (422).
- `GET /services/:id/vets`: trả thêm `specialty`, `experienceYears`, `bio`, `avatarUrl`; tự động loại bác sĩ có CCHN hết hạn tại ngày hẹn (`OrgLicenseExpiresOn < date`); không trả `licenseNo`, `licenseExpiresOn`, `licenseStatus`, `email`, `phone`.
- `GET /provider/vet-links`: trả thêm `licenseExpiresOn`, `licenseStatus`, `specialty`, `qualifications`, `experienceYears`, `bio` (không trả `pendingLicenseExpiresOn`).
- Chặn `license_expired` (HTTP 422): `POST /vet/facility-links`, `POST /provider/vet-links/:vetId/approve`, `POST /bookings` (`preferredVetId`), `PATCH /provider/bookings/:id/assign-vet`; xác nhận lịch (`confirm`) tự động bỏ qua `PreferredVetId` nếu hết hạn.
- `needsReassign`: bổ sung `reassignReason` (`'absence' | 'license_expired' | null`, ưu tiên `'license_expired'`).
- Admin:
  - `GET /admin/users`: thêm `licenseExpiresOn`, `licenseStatus`, `pendingLicenseExpiresOn`, `specialty`, `qualifications`, `experienceYears`, `bio` cho `vet`; hỗ trợ `licenseRenewal=pending` khi `role=vet`.
  - `POST /admin/users/:id/license-renewal/approve` (`{ expiresOn }`): xác nhận gia hạn (409 `renewal_changed` / `no_pending_renewal`).
  - `POST /admin/users/:id/license-renewal/reject`: từ chối gia hạn (409 `no_pending_renewal`).
  - `PATCH /admin/users/:id/vet-license` (`{ licenseNo?, licenseExpiresOn? }`): sửa CCHN/hạn CCHN bác sĩ (409 `license_duplicate`).

## DOC-BE (Giai đoạn F-9): Hồ sơ giấy tờ bác sĩ & cổng xin liên kết

Tệp giấy tờ lưu **riêng tư** (bảng `Vet_Documents`, kho `PRIVATE_UPLOAD_DIR`, thư mục `vet-docs/`), một tệp cho mỗi `(bác sĩ, type)`. `type` ∈ `practice_license` (CCHN, bắt buộc), `degree` (bằng chuyên môn, bắt buộc), `other` (tùy chọn), `license_renewal` (tệp CCHN mới kèm yêu cầu gia hạn). **Không lưu CCCD/giấy tờ tùy thân.** `:type` ngoài danh sách → `404`. Tệp: PDF/PNG/JPEG, kiểm magic bytes, ≤ 5 MB (`UPLOAD_MAX_BYTES`). Không DTO nào trả `FileKey`/đường dẫn/mime nội bộ.

| Route | Vai trò | Mô tả |
| --- | --- | --- |
| `PUT /vet/profile/documents/:type` | `vet` (active) | multipart, trường `document`. `200 { type, updatedAt }`; thay tệp thì tệp cũ bị xóa. `413 file_too_large`, `422` sai định dạng. Với `license_renewal` khi đang có yêu cầu gia hạn chờ duyệt: `409 renewal_pending` (không đổi dữ liệu/tệp; các loại khác vẫn thay được). Audit `vet_doc_upload`. |
| `GET /vet/profile/documents/:type` | `vet` | tải tệp của CHÍNH MÌNH; chưa có / tệp thất lạc → `404`. |
| `DELETE /vet/profile/documents/:type` | `vet` | chỉ `other`, `license_renewal`. Loại bắt buộc → `422 document_required`; `license_renewal` khi đang có yêu cầu gia hạn chờ → `409 renewal_pending`. Audit `vet_doc_clear`. |
| `GET /admin/users/:id/vet-documents/:type` | `admin` | mọi loại (kể cả `license_renewal`); người dùng không phải `vet` hoặc chưa có tệp → `404`. Audit `vet_doc_viewed`. |
| `GET /provider/vet-links/:vetId/documents/:type` | `provider` | chỉ khi cơ sở có liên kết `pending\|active` với bác sĩ và `type` ∈ `practice_license, degree, other`; mọi trường hợp khác `404` (không phân biệt nguyên nhân). Audit `vet_doc_viewed` (actor = tài khoản cơ sở). |

Audit: `targetType='user'`, `targetId` = UUID bác sĩ, `detail = {"type":"..."}` (không có tên tệp gốc, số CCHN).

### Cổng hồ sơ — `POST /vet/facilities/requests`
Sau kiểm CCHN hết hạn và trước khi ghi, hồ sơ phải đủ: `specialty`, `qualifications`, `experienceYears` (0 hợp lệ) và hai tệp `practice_license`, `degree` (`bio` không bắt buộc). Thiếu → `422 profile_incomplete`, `errors` theo từng khóa, `data.missing` theo thứ tự `specialty, qualifications, experienceYears, doc_practice_license, doc_degree`. Chỉ chặn yêu cầu MỚI; liên kết `active` hiện có và bác sĩ do cơ sở tạo (`POST /provider/vets`) không bị ảnh hưởng.

### Gia hạn CCHN phải kèm tệp
`PUT /auth/me` với `licenseExpiresOn` yêu cầu đã có tệp `license_renewal` (tải bằng `PUT /vet/profile/documents/license_renewal` trước), thiếu → `422 renewal_document_required`. Admin **duyệt** (`/license-renewal/approve`): tệp `license_renewal` thay `practice_license` trong cùng transaction, tệp CCHN cũ bị xóa. Admin **từ chối**: tệp gia hạn bị xóa. (Yêu cầu tạo trước migration 021 không có tệp: duyệt/từ chối vẫn chạy, không có gì để chuyển.)

### Thay đổi DTO
- `GET /auth/me`, `PUT /auth/me` (vet): `vetProfile.documents: [{ type, updatedAt }]`, `profileComplete: boolean`, `missing: string[]`.
- `GET /admin/users` (hàng vet): `documents: [{ type, updatedAt }]` (mọi loại).
- `GET /provider/vet-links`: `documents` chỉ gồm loại cơ sở được xem và chỉ cho hàng `pending|active` (`rejected|removed` → `[]`); lấy bằng một truy vấn theo lô.

**Giới hạn tốc độ (v2.1):** ba route XEM giấy tờ (`GET /vet/profile/documents/:type`, `GET /admin/users/:id/vet-documents/:type`, `GET /provider/vet-links/:vetId/documents/:type`) dùng chung `documentViewLimiter` (khóa theo người dùng, hạn mức = `ME_RATE_LIMIT_MAX` trong `RATE_LIMIT_WINDOW`); vượt → `429 rate_limited`. PUT/DELETE dùng `uploadLimiter`/không bị đếm chung.

## F6-A — Thông báo trong ứng dụng (nền tảng)

Hộp thông báo riêng cho **mọi vai trò đã đăng nhập** (customer, provider, vet, admin). Chỉ cần `Authorization: Bearer <token>`; KHÔNG phân quyền theo vai trò — mỗi người chỉ thấy và đánh dấu thông báo của **chính mình**. Mọi phản hồi gửi `Cache-Control: no-store`. F6-A chỉ dựng nền tảng: **chưa có sự kiện nghiệp vụ nào tạo thông báo** (F6-B/F6-C gắn sự kiện), nên hộp thư hiện trống.

| Method | Đường dẫn | Mô tả |
| --- | --- | --- |
| GET | `/notifications?limit=&before=&unread=1` | Danh sách, mới nhất trước, phân trang keyset. |
| GET | `/notifications/unread-count` | Số thông báo chưa đọc (dùng cho huy hiệu, hỏi định kỳ). |
| POST | `/notifications/:id/read` | Đánh dấu một thông báo đã đọc (gọi lại vẫn `200`). |
| POST | `/notifications/read-all` | Đánh dấu mọi thông báo chưa đọc của mình là đã đọc. |

### `GET /notifications`
- `limit`: số nguyên ≥ 1, mặc định **20**, tối đa **50** (lớn hơn được hạ về 50; không phải số nguyên dương → `422` với `errors.limit`).
- `before`: con trỏ mờ lấy từ `data.nextCursor` của trang trước (sai định dạng → `422` với `errors.before`). Không dùng `page`/`offset`.
- `unread`: `1`/`true` chỉ lấy chưa đọc; `0`/`false` hoặc bỏ trống lấy tất cả; giá trị khác → `422`.
- Phản hồi: `data: { items, nextCursor }` (`nextCursor` là `null` khi hết), `meta: { limit, hasMore }`. Mỗi phần tử: `{ id, type, title, body, linkUrl, entityType, entityId, isRead, readAt, createdAt }`. `linkUrl` là đường dẫn nội bộ (`/...` hoặc `trang.html?...`) hoặc `null`; giao diện phải dùng như liên kết nội bộ và đưa mọi chuỗi qua `Fmt.esc`. DTO không có `userId` và `dedupeKey`.
- Thứ tự `(createdAt DESC, id DESC)`; duyệt bằng `nextCursor` không trùng và không sót dòng, kể cả khi nhiều dòng cùng `createdAt`.

### `GET /notifications/unread-count`
`data: { count }`.

### `POST /notifications/:id/read`
`data: { id, isRead: true, unreadCount }`. `:id` không phải GUID → `422 validation`. Thông báo không tồn tại **hoặc của người khác** → `404 not_found` với cùng một thông điệp (không lộ sự tồn tại).

### `POST /notifications/read-all`
`data: { updated, unreadCount }` (`updated` là số dòng vừa đổi trạng thái).

**Giới hạn tốc độ:** cả 4 route dùng chung `notificationLimiter`, khóa theo **người dùng** (không theo IP, nên nhiều người sau một NAT không chia chung hạn mức), mặc định `NOTIFICATION_RATE_LIMIT_MAX=600` lượt / `RATE_LIMIT_WINDOW_MS` (15 phút), nhận giá trị 1–10000. Một tab hỏi `unread-count` mỗi 30 giây ≈ 30 lượt/15 phút, nên 3 tab ≈ 90 lượt, còn dư cho thao tác đọc. Vượt → `429 rate_limited`.

### Quy tắc cho nơi tạo thông báo (F6-B/F6-C)
- Gọi `notificationService.notify(userIds, { type, params, dedupeKey }, { tx?, excludeUserId? })`. Hàm này **không bao giờ ném lỗi** (lỗi chỉ ghi `logger.warn` với `type` và mã lỗi, không ghi tham số/nội dung) và trả `{ created }`. Nên gọi **sau khi nghiệp vụ gốc đã commit**; chỉ truyền `tx` khi thật sự cần thông báo cùng transaction.
- Nội dung do `utils/notification-types.js` dựng. `params` chỉ nhận id, tên dịch vụ/cơ sở/bác sĩ và ngày giờ đã định dạng; khóa ngoài danh sách `allowed` của loại đó bị từ chối. KHÔNG đưa ghi chú tự do, bình luận, nội dung chat, số điện thoại, email vào thông báo. Loại `system.*` chỉ để thử khung và bị từ chối khi `NODE_ENV=production`.
- `dedupeKey` (tùy chọn, ≤ 120 ký tự `A-Za-z0-9:._|#-`) khiến cùng một sự kiện không tạo hai thông báo cho cùng một người.
- Người gây ra sự kiện nên được loại qua `excludeUserId`.

## F6-B — Thông báo cho sự kiện đặt lịch

Không có endpoint mới và không đổi schema: `booking.service` phát thông báo vào hộp thư F6-A (`GET /notifications`) **sau khi nghiệp vụ đã commit**. Phát là best-effort: lỗi tra cứu hoặc lỗi ghi thông báo chỉ bị bỏ qua, mã trạng thái và nội dung phản hồi của API đặt lịch **không đổi**. Người thực hiện không tự nhận thông báo của mình; người nhận phải còn `active`.

| Loại (`type`) | Kích hoạt | Người nhận | `dedupeKey` |
| --- | --- | --- | --- |
| `booking.created` | `POST /bookings` | mọi user `provider` active của cơ sở (+ bác sĩ nếu lịch đã gắn bác sĩ; lúc tạo thường chưa có) | `booking:<id>:created` |
| `booking.confirmed` | `PATCH /bookings/:id/confirm` | khách chủ lịch + bác sĩ được gắn (kể cả bác sĩ ưa thích tự gắn khi xác nhận) | `booking:<id>:confirmed` |
| `booking.cancelled_by_customer` | `PATCH /bookings/:id/cancel` (khách) | provider của cơ sở + bác sĩ được gắn | `booking:<id>:cancelled_by_customer` |
| `booking.cancelled_by_provider` | `PATCH /bookings/:id/cancel` (provider) | khách + bác sĩ được gắn | `booking:<id>:cancelled_by_provider` |
| `booking.completed` | `PATCH /bookings/:id/complete` (provider) hoặc `PATCH /vet/bookings/:id/complete` | khách | `booking:<id>:completed` |
| `booking.transferred` | `POST /bookings/:id/transfer-branch` | provider cơ sở mới + provider cơ sở cũ (khách là người khởi xướng nên không nhận) | `booking:<id>:transferred:<số lần chuyển>` |
| `booking.vet_assigned` | `PATCH /bookings/:id/vet` (bác sĩ đổi) | bác sĩ mới | `booking:<id>:vet_assigned:<giây>` |
| `booking.vet_unassigned` | `PATCH /bookings/:id/vet` (bác sĩ đổi hoặc gỡ) | bác sĩ cũ | `booking:<id>:vet_unassigned:<giây>` |

- Chỉ phát khi trạng thái/bác sĩ **thật sự đổi**: thao tác bị từ chối (409/422/404, hủy quá hạn `cancel_window`, bấm lại lịch đã `confirmed`) hoặc gán lại đúng bác sĩ hiện tại không phát. `no_show` không phát.
- `title` cố định theo loại; `body` chỉ gồm `<dịch vụ> [cho <tên thú cưng>] · <cơ sở> · dd/MM/yyyy HH:mm` (chuyển chi nhánh thêm tiền tố `Từ <cơ sở cũ> sang <cơ sở mới>`). KHÔNG có ghi chú khách, lý do hủy, khai báo sức khỏe, SĐT hay email.
- `linkUrl` theo vai trò người nhận, chỉ dùng trang sẵn có: khách `customer-dashboard.html#bookingList`; provider `provider-bookings.html` (`?status=pending` với `booking.created`); bác sĩ `vet-booking.html?id=<id>` (riêng `booking.vet_unassigned` → `vet-bookings.html` vì bác sĩ không còn xem được lịch đó). `entityType = booking`, `entityId = <id lịch>`.

## F6-C — Thông báo: liên kết bác sĩ, giấy tờ, đăng ký, lịch vắng

Không có endpoint mới và không đổi schema; các service dưới đây phát vào hộp thư F6-A **sau khi nghiệp vụ đã commit**, best-effort (lỗi thông báo không đổi mã trạng thái hay nội dung phản hồi). Người thực hiện không tự nhận; người nhận phải còn `active`; thao tác bị từ chối (409/422/404) hoặc không đổi gì thì không phát.

| Loại (`type`) | Kích hoạt | Người nhận | Liên kết |
| --- | --- | --- | --- |
| `vetlink.requested` | `POST /vet/facilities/requests` | provider active của cơ sở được xin | `provider-vet-links.html?status=pending` |
| `vetlink.approved` | `POST /provider/vet-links/:vetId/approve` | bác sĩ | `vet-facilities.html` |
| `vetlink.work_mode_changed` | `PATCH /provider/vet-links/:vetId/work-mode` | bác sĩ | `vet-schedule.html` |
| `vetlink.rejected` | `POST /provider/vet-links/:vetId/reject` | bác sĩ | `vet-facilities.html` |
| `vetlink.removed` | provider gỡ (`.../remove`) | bác sĩ | `vet-facilities.html` |
| `vetlink.removed` | bác sĩ tự rút (`POST /vet/facilities/:providerId/leave`) | provider active của cơ sở | `provider-vet-links.html` |
| `vet.registered` | `POST /auth/register` (vai trò `vet`/`provider`, trạng thái `pending`) | mọi admin active | `admin-partners.html` |
| `vetdoc.renewal_submitted` | `PUT /auth/me` ghi nhận yêu cầu gia hạn CCHN (kèm `license_renewal`) | mọi admin active | `admin-users.html` |
| `vetdoc.renewal_approved` | `POST /admin/users/:id/license-renewal/approve` | bác sĩ đó | `account.html` |
| `vetdoc.renewal_rejected` | `POST /admin/users/:id/license-renewal/reject` | bác sĩ đó | `account.html` |
| `vetdoc.practice_license_replaced` | `PUT /vet/profile/documents/practice_license` khi đã có CCHN (thay) | provider active của mọi cơ sở có liên kết `active` với bác sĩ | `provider-vet-links.html?status=active` |
| `schedule.absence_affected` | `POST /vet/absences` có lịch `pending/confirmed` bị ảnh hưởng | mỗi khách bị ảnh hưởng (1 thông báo/khách/đợt vắng) + provider active của từng cơ sở có lịch bị ảnh hưởng (1 thông báo/cơ sở) | khách `customer-dashboard.html#bookingList`; provider `provider-bookings.html` |

- `schedule.absence_affected`: nội dung chỉ nêu tối đa 3 mốc `dd/MM/yyyy HH:mm` (kèm "và N lịch khác"), tên cơ sở; KHÔNG nêu lý do vắng (bác sĩ gõ tay) và hệ thống KHÔNG tự hủy lịch. `dedupeKey`: khách `absence:<absenceId>:<bookingId đầu tiên>`, cơ sở `absence:<absenceId>:p:<providerId>`. Lịch bị ảnh hưởng lấy bằng MỘT truy vấn (cùng điều kiện với `countAffectedBookingsForAbsence`).
- **Giới hạn thực tế:** chuông chỉ tới được người ĐĂNG NHẬP ĐƯỢC. Tài khoản `pending`/`rejected`/`disabled` và luồng quên mật khẩu KHÔNG nhận được thông báo trong ứng dụng (thuộc kênh email, R2). Vì vậy `admin approve/reject/disable/enable` không phát thông báo cho chính tài khoản đó.
- Không có ghi chú, lý do vắng/hủy, SĐT, email trong bất kỳ thông báo nào; chỉ tên bác sĩ/cơ sở/dịch vụ, ngày giờ định dạng và id.

## Email giao dịch (R2A)
Cổng gửi thư duy nhất: `services/mailer.js` (nodemailer). `MAIL_ENABLED=false` (mặc định) → không gửi, chỉ log `mail_skipped:<loại>`. Mọi email gửi **sau commit**, **không chờ SMTP**, lỗi gửi **không** làm đổi kết quả nghiệp vụ; log chỉ ghi loại email + mã lỗi (không ghi người nhận, nội dung, token, liên kết). Nội dung chỉ gồm dữ liệu hệ thống (tên dịch vụ/cơ sở, giờ hẹn), **không** có lý do hủy/từ chối hay ghi chú do người dùng gõ.

| Sự kiện | Loại email | Người nhận |
|---|---|---|
| `POST /auth/forgot-password` | `passwordReset` | chính tài khoản `active` |
| `POST /admin/users/:id/approve` | `accountApproved` | người được duyệt (provider/vet) |
| `POST /admin/users/:id/reject` | `accountRejected` | người bị từ chối (xem lý do khi đăng nhập) |
| `PATCH /bookings/:id/confirm` (cơ sở) | `bookingConfirmed` | khách đặt lịch |
| `PATCH /bookings/:id/cancel` (cơ sở hủy) | `bookingCancelled` | khách đặt lịch |

Không gửi cho tài khoản đã bị khóa, người tự thao tác, hay khi khách tự hủy.

### SLOT-A: thời lượng dịch vụ (nền tảng khung giờ có ngân sách phút)
- `Service.durationMinutes`: số nguyên 5–90, bội của 5 (thiếu khi tạo → 30; sai → 422 `errors.durationMinutes`). Có trong body `POST/PUT /provider/services`, DTO của `/provider/services` và DTO công khai `GET /services`, `GET /services/:id` (DTO công khai vẫn KHÔNG có `slotCapacity`). Sửa thời lượng ghi `durationMinutes` vào `changedFields` của audit `service_updated`.
- Nhóm `hotel` lưu giá trị nhưng không dùng thời lượng. Ở SLOT-A thời lượng CHƯA ảnh hưởng đặt lịch (SLOT-B mới dùng để cộng dồn ngân sách khung và tính giờ dự kiến).
- Cấu hình `BOOKING_SLOT_MINUTES` (mặc định 90, 15–90) cũng chưa ảnh hưởng đặt lịch ở SLOT-A.

## SLOT-B — Đặt lịch theo ngân sách phút

**Migration 029** bỏ chỉ mục duy nhất `UX_Bookings_Vet_GlobalSlot` (một bác sĩ — một khung) và thêm chỉ mục lọc `IX_Bookings_Slot_PreferredVet` (bác sĩ đề nghị chưa gán). `UX_Bookings_Pet_Slot` giữ nguyên.

**Quy tắc nhận lịch** (`POST /bookings`, `POST /bookings/:id/transfer-branch`; lịch "còn hiệu lực" = `pending|confirmed|completed`, `no_show` KHÔNG còn giữ chỗ — thay đổi hành vi có chủ đích):
- Làn dịch vụ (`medical`, `grooming`): tổng `DurationMinutes` của dịch vụ tại cơ sở trong khung + thời lượng mới ≤ `BOOKING_SLOT_MINUTES × SlotCapacity` (mặc định 90 × capacity), ngược lại `409` `errors.time` (`full`). `hotel` giữ cách đếm cũ (số lịch chưa hủy ≥ `SlotCapacity` → `full`), không cộng phút.
- Làn bác sĩ (`medical` có `preferredVetId`): bác sĩ giữ chỗ = `VetId`, nếu chưa gán thì `PreferredVetId`; tổng phút trên TOÀN hệ thống + thời lượng mới ≤ 90, ngược lại `409 vet_slot_taken` — "Bác sĩ đã kín khung giờ này, vui lòng chọn khung khác hoặc bác sĩ khác."
- "Cơ sở tự sắp xếp" (`medical`, không chọn bác sĩ) khi cơ sở CÓ bác sĩ đủ điều kiện nhận khung: cần đồng thời (a) Σ phút còn lại của các bác sĩ đó − phút lịch y tế chưa có bác sĩ của cơ sở ≥ thời lượng; (b) ít nhất một bác sĩ còn ≥ thời lượng; (c) làn dịch vụ như trên; không thỏa → `409 full`. Cơ sở không có bác sĩ đủ điều kiện: chỉ áp (c) (giữ hành vi cũ).
- `DurationMinutes` của lịch = thời lượng dịch vụ tại thời điểm đặt (chuyển chi nhánh đổi theo dịch vụ đích). Xác nhận (tự gán bác sĩ đề nghị) kiểm làn bác sĩ theo phút; không vừa → `vetAutoAssign: 'unavailable'`, xác nhận vẫn thành công.
- Thứ tự khóa cố định (tránh deadlock): khóa bác sĩ → khóa khung bác sĩ → khóa quỹ chung y tế của cơ sở trong khung (`medical`) → khóa làn dịch vụ → hàng lịch.

**DTO lịch hẹn** (khách `GET /bookings`, cơ sở `GET /provider/bookings`, bác sĩ `GET /vet/bookings`) thêm `durationMinutes`, `queueOrder` (thứ tự trong làn, từ 1) và `etaTime` (`'HH:mm'` ước tính, tính khi đọc, KHÔNG lưu; `null` khi lịch không còn hiệu lực hoặc là `hotel`). Làn = bác sĩ giữ chỗ nếu có, ngược lại dịch vụ + cơ sở; thứ tự = (`CreatedAt`, `BookingId`). `time` giữ nguyên là mốc khung. Nhắc hẹn (R4) thêm "Dự kiến có mặt khoảng HH:mm (ước tính)" khi có ETA.

**Lịch vắng của bác sĩ:** số lịch bị ảnh hưởng vẫn đếm theo lịch (một khung có thể có nhiều lịch cùng bác sĩ); thông báo `schedule.absence_affected` gom theo khách và liệt kê mỗi mốc giờ một lần.

## Thanh toán, phí phát sinh (migration 038, demo, không nối cổng thanh toán)

| Method | Đường dẫn (dưới `/api/v1`) | Vai trò | Nội dung |
| --- | --- | --- | --- |
| GET | `/bookings/:id/payments` | customer, provider, admin | Tổng hợp: `totalVnd`, `paidVnd`, `charges`, `payments`, `pendingClaim` |
| POST | `/bookings/:id/payments` | customer | `{ purpose: deposit\|full, reference? }`: báo đã chuyển khoản, trạng thái `pending` |
| PATCH | `/bookings/:id/payments/:paymentId/decision` | provider | `{ decision: confirm\|reject, reason? }` |
| POST | `/bookings/:id/payments/cash` | provider | `{ method?: cash\|transfer\|card, amountVnd?, reference?, note? }` |
| POST | `/bookings/:id/payments/:paymentId/void` | provider | `{ reason }`: hủy phiếu thu ghi nhầm |
| PATCH | `/bookings/:id/payments/:paymentId/refunded` | provider, admin | `{ method?, reference? }`: xác nhận đã hoàn |
| POST | `/bookings/:id/charges` | provider | `{ category, description, quantity?, unitPriceVnd }` |
| POST | `/bookings/:id/charges/:chargeId/void` | provider | `{ reason }` |

- Chỉ khoản `confirmed` được tính là đã nhận. Khoản hoàn được lập ở trạng thái `pending` (chờ hoàn).
- Phí chỉ thêm cho lịch `confirmed`/`completed`, từ ngày hẹn, trước khi phát hành phiếu thanh toán.
- `GET /bookings/:id/records` trả thêm `history` (bản đơn thuốc, xét nghiệm trước khi sửa).
- Tiêm chủng và chỉ số do bác sĩ ghi: khóa sau 7 ngày kể từ ngày khám của lịch đã hoàn tất; ngày tiêm không được trước ngày khám.

### Bổ sung: chuyển chi nhánh và cơ sở bị khóa
- Đổi/chuyển lịch đã xác nhận trong vòng 24 giờ: tiền cọc giữ đúng số ban đầu (không vượt giá mới).
- Đối chiếu, hoàn, hủy phiếu chỉ do chi nhánh đã thu; chi nhánh đó vẫn gọi được `GET /bookings/:id/payments` (`formerBranch: true`).
- Admin được `PATCH .../decision` khi cơ sở đã thu bị khóa.
- `GET /provider/money-tasks`, `GET /admin/money-tasks`: khoản chờ đối chiếu hoặc chờ hoàn.
- Thông báo mới: `booking.payment_claimed` (cơ sở), `booking.refund_done` (khách).

## Chuyển tiền thu hộ giữa chi nhánh (migration 039)
- `GET /provider/settlements?from=&to=`: `payableVnd`, `receivableVnd`, `inTransitOutVnd`, `collectedVnd`, `transferredOutVnd`, `transferredInVnd`, `heldVnd`, `items`, `moved`.
- `PATCH /provider/settlements/:id/send` `{ method, reference?, amountVnd? }` (chỉ bên gửi); `.../receive`, `.../not-received` `{ reason }` (chỉ bên nhận). Không phải bên liên quan: 404.
- `GET /bookings/:id/transfer-quote?serviceId=&units=` (khách).
- Phiếu chỉ lập cho lịch hoàn tất. Số tiền = min(tiền bên thu hộ đang giữ, phần bên làm còn thiếu), chia lần lượt khi có nhiều bên thu hộ.
- Chỉ phiếu `received` làm đổi `heldVnd`.

## Liên kết chi nhánh (migration 040)
- `GET /provider/chain`; `POST /provider/chain/requests` `{ parentProviderId }`; `PATCH /provider/chain/requests/:id` `{ decision: approve|reject|cancel, reason? }`.
- `DELETE /provider/chain/branches/:id` (cơ sở cha). `GET /provider/chain/report?from=&to=` (cơ sở cha, chỉ xem).
- `PATCH /admin/providers/:id/parent` chỉ còn nhận `parentProviderId: null` (gỡ); giá trị khác trả 403.
- Gỡ bị chặn (409) khi còn phiếu chưa đóng (`chain_open_slips`) hoặc lịch đã chuyển đang hoạt động (`chain_active_transfers`).
- Phiếu quá 7 ngày chưa đóng: đánh dấu trong báo cáo và nhắc một lần (tác vụ `overdueTransfers`).

## Rời chuỗi (migration 041)
- `POST /provider/chain/leave` (chi nhánh); cơ sở cha duyệt/từ chối qua `PATCH /provider/chain/requests/:id`.
- `GET /admin/chain/overdue-leaves`: yêu cầu rời chuỗi quá 7 ngày chưa trả lời.
- Thông báo `chain.requested|approved|rejected|removed`, mở `provider-dashboard.html#providerChain`.
- Đối soát trả thêm `balanceVnd` (số dư lũy kế đến ngày `to`); `heldVnd` hiển thị là "Chênh lệch dòng tiền trong kỳ".

## Tiếp đón, tại quầy, đổi giờ, khiếu nại, đánh giá (migration 042–045)
- `POST|DELETE /bookings/:id/check-in`. Cấu hình `BOOKING_REQUIRE_CHECKIN` (mặc định `true`).
- Quá giờ chưa check-in: nhắc ở 2, 24, 48 giờ (48 giờ báo Admin), hủy ở 72 giờ (`cancelledBy = system`, hoàn đủ).
- `POST /bookings/:id/proposals` (cơ sở); `PATCH /proposals/:id` `{ accept }` (khách). `POST /vet/bookings/:id/swap` `{ reason }`.
- `POST /provider/counter/lookup|customers|bookings`; `GET /provider/source-report`.
- `POST /bookings/:id/complaints`; `GET /complaints`; `PATCH /complaints/:id` `{ action: reply|accept|escalate|resolve }`.
- `GET /provider/review-replies`; `POST /provider/reviews/:id/reply`; `GET /admin/reviews`; `POST /admin/reviews/:id/hide`.
- `POST /bookings/:id/charges` thêm `consent: in_person|phone` (trừ giảm giá).

- Đề xuất đổi giờ tự đóng khi lịch được đổi, chuyển chi nhánh, hủy, hoàn tất hoặc ghi vắng mặt. Không trả lời đến giờ cũ: đề xuất `expired`, lịch giữ nguyên, báo cơ sở.

### Điều kiện ghi hồ sơ khám

- `GET /vet/bookings/:id` trả thêm `booking.recordGate`: `not_started` (chưa tới giờ dự kiến), `checkin` (cơ sở chưa tiếp nhận) hoặc `null`.
- Đơn thuốc, xét nghiệm, tệp của lịch `confirmed` chỉ ghi được khi `recordGate` là `null`.
- Lịch khám (`medical`) chỉ hoàn tất khi đã có bệnh án; cân nặng, nhiệt độ, mũi tiêm không thay được.
