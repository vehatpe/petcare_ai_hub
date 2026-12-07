# Luồng cảnh báo báo trước khi bác sĩ lưu lịch làm việc (N7-FE)

Áp dụng cho `frontend/pages/vet-schedule.html` + `frontend/js/pages/vet-schedule.js`. API: `PUT /vet/schedule` (xem `docs/api/api-documentation.md`).

1. Nút **Lưu lịch** gọi `PUT /vet/schedule` **không** kèm `confirmAffected`. Không có lịch hẹn bị ảnh hưởng → lưu ngay như trước.
2. `409 schedule_notice_7_days` (có lịch `pending`/`confirmed` trong vòng `VET_SCHEDULE_NOTICE_DAYS` ngày bị cắt khung): **không lưu**. Hiện hộp thoại một nút "Đã hiểu" liệt kê ngày · giờ · tên thú cưng (tối đa 20 dòng, kèm "và còn N lịch khác" khi `lockedTotal` lớn hơn). Lưới giữ nguyên chỉnh sửa; các ô khung giờ bị khóa được viền cảnh báo và có nhãn "Có lịch hẹn" (suy ra từ ngày bằng quy ước thứ 1 = Thứ Hai … 7 = Chủ Nhật, trùng máy chủ). Bật lại khung đó thì viền biến mất.
3. `409 schedule_affected_confirm` (chỉ có lịch hẹn ở xa hơn số ngày báo trước): **không lưu**. Hộp thoại xác nhận: "Vẫn lưu lịch" gửi lại **cùng dữ liệu** kèm `confirmAffected: true`; "Quay lại chỉnh" không gửi gì.
4. Thành công: thông báo như cũ; nếu `affectedTotal > 0` thêm dòng "Có N lịch hẹn bị ảnh hưởng — cơ sở sẽ được nhắc điều phối lại".
5. Chống gửi đúp: nút khóa suốt luồng (kể cả lúc hộp thoại mở). Token `viewToken` tăng mỗi lần tải lại/đổi cơ sở; kết quả của yêu cầu cũ bị bỏ, không ghi đè cơ sở đang xem. Đóng hộp thoại xong, tiêu điểm trả về nút Lưu.

## Thay đổi dùng chung
- `Api` (`api.config.js`): `ApiError` có thêm `data` = `payload.data` của phản hồi lỗi (trước đây bị bỏ). Lỗi cũ không đổi (`status`, `code`, `message`, `errors`).
- `Dialog.confirm` (`dialog.js`): thêm tham số tùy chọn `items` (danh sách, được escape), `moreText`, `note`, `hideCancel`. Lời gọi cũ không đổi.
- CSS: tiền tố `vnote-` (`components.css`: `.vnote-list/.vnote-more/.vnote-hint`; `dashboard.css`: `.vnote-cell-warn/.vnote-cell-tag`).
