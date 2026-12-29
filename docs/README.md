# Tài liệu PetCare AI Hub

Mục lục các tài liệu kỹ thuật và nghiệp vụ. Khi tài liệu mâu thuẫn với mã nguồn, **mã nguồn là sự thật** — hãy báo để sửa tài liệu.

## Hợp đồng API

| Tài liệu | Nội dung |
|---|---|
| [`api/api-documentation.md`](api/api-documentation.md) | Toàn bộ endpoint `/api/v1`, DTO, mã lỗi, quy tắc nghiệp vụ, rate limit |

## Luồng nghiệp vụ

Đặt lịch, đặt tại quầy, check-in, tiền cọc, khiếu nại, chuỗi chi nhánh và doanh thu được mô tả ở [README gốc](../README.md#-luồng-hoạt-động).

| Tài liệu | Nội dung |
|---|---|
| [`health-screening-flow.md`](health-screening-flow.md) | Khai báo sức khỏe khi đặt lịch, thẩm định, điều phối, ngày tái khám |
| [`vet-profile-and-license-flow.md`](vet-profile-and-license-flow.md) | Hồ sơ chuyên môn bác sĩ, hạn và gia hạn CCHN |
| [`vet-documents-flow.md`](vet-documents-flow.md) | Giấy tờ bác sĩ và cổng xin liên kết cơ sở |
| [`vet-schedule-notice-flow.md`](vet-schedule-notice-flow.md) | Cảnh báo báo trước 7 ngày khi bác sĩ cắt khung giờ |
| [`knowledge-review.md`](knowledge-review.md) | Nạp, duyệt và phục vụ tri thức RAG |
| [`chat-history-policy.md`](chat-history-policy.md) | Chính sách lưu trữ lịch sử chat AI |

## Quy ước giao diện

| Tài liệu | Nội dung |
|---|---|
| [`navigation.md`](navigation.md) | Điều hướng header theo vai trò |
| [`css-conventions.md`](css-conventions.md) | Quy ước CSS và CSP |
| [`facility-colors.md`](facility-colors.md) | Màu theo cơ sở trên lịch làm việc của bác sĩ |

## Kho tri thức cho trợ lý AI

`knowledge-base/*.md` — `nutrition-basics`, `parasite-control`, `vaccination-schedule`, `vomiting-and-appetite-loss`. Đây là **nội dung mẫu chưa được bác sĩ thú y thẩm định** (`reviewStatus: pending-veterinary-review`). Nạp bằng `npm run ingest` (trong `backend/`); chỉ trạng thái duyệt trong DB do Admin đặt mới có hiệu lực, frontmatter bị bỏ qua.

## Liên quan

- [README gốc](../README.md) · [Backend](../backend/README.md) · [Frontend](../frontend/README.md) · [Database](../database/README.md)
