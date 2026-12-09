# Luồng khai báo sức khỏe, thẩm định, điều phối & tái khám (S41)

## 1. Khai báo sức khỏe khi đặt lịch (`booking.html` / `booking-flow.js`)
- Khi khách chọn dịch vụ nhóm `grooming` (tắm/spa) hoặc `hotel` (lưu trú):
  - Bước 3 không hiển thị phần chọn bác sĩ (`#vetChoiceWrap` ẩn).
  - Bước 4 hiển thị khối **Sức khỏe thú cưng** (`#healthScreeningBox`): tóm tắt mũi tiêm từ `GET /health-records?petId=...`, cảnh báo trung tính nếu có mũi quá hạn (`overdue`), ô ghi chú sức khỏe (`≤ 500` ký tự), và hộp kiểm cam kết bắt buộc.
  - `POST /bookings` gửi kèm `healthDeclaration: true` và `healthNotes`.
- Khi khách chọn dịch vụ nhóm `medical` hoặc `emergency`: khối sức khỏe ẩn và không gửi 2 trường này.

## 2. Cơ sở thẩm định & cảnh báo điều phối (`provider-bookings.js`, `dashboard-provider.js`)
- Lịch nhóm `grooming`/`hotel` ở trạng thái `pending`/`confirmed` có nút **Xem sức khỏe**, gọi `GET /provider/bookings/:id/health-screening` và mở hộp thoại hiển thị cam kết, ghi chú (escape HTML), bảng tiêm chủng (≤ 10 mũi), và cảnh báo nếu `hasOverdueVaccine`.
- Lịch có `needsReassign: true` hiển thị huy hiệu **Cần điều phối lại bác sĩ**, ghi chú, và nút **Đổi bác sĩ**.
- Bộ lọc nhanh **Cần điều phối** (`?needsReassign=1`) hiển thị tổng `summary.needsReassign`. Trên `provider-dashboard.html`, thẻ cảnh báo chỉ hiện khi `needsReassignCount > 0`.

## 3. Bác sĩ báo vắng & ngày tái khám (`vet-schedule.js`, `vet-booking.js`, `dashboard-customer.js`, `health-records.js`)
- `vet-schedule.js`: khi lưu lịch vắng có `affectedBookings > 0`, hiển thị thông báo cảnh báo nhắc liên hệ cơ sở.
- `vet-booking.js`: form bệnh án có ô tùy chọn **Ngày tái khám (nếu cần)** (`nextVisitDate`, giới hạn từ ngày khám đến +366 ngày).
- `dashboard-customer.js` (khối Sắp tới) và `health-records.js` (bệnh án) hiển thị ngày tái khám nếu có.
