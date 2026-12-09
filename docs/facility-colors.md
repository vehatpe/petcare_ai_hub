# Quy ước màu theo cơ sở (lịch làm việc của bác sĩ, F-8)

Trang `vet-schedule.html` tô màu mỗi cơ sở mà bác sĩ đang làm để bác sĩ tự chia ca giữa các cơ sở. Chỉ có bản sáng (dự án không có dark mode).

- 6 bộ màu `--fac-N-bg / --fac-N-border / --fac-N-text` (N = 0..5) nằm ở `:root` của `frontend/css/style.css`. Lớp `fac-theme-N` (`dashboard.css`) gán biến trung gian `--fac-bg / --fac-border / --fac-text`; mọi lớp `fac-*` dùng biến trung gian, không có hex rời.
- Cơ sở thứ k trong `GET /vet/schedule/overview` (`facilities`, sắp theo `DecidedAt` tăng dần rồi `ProviderId`) nhận `fac-theme-(k mod 6)`. Màu gắn theo `providerId` lấy từ overview, KHÔNG theo vị trí trong `<select id="vsFacility">`.
- **Lưu ý màu có thể dịch:** khi bác sĩ rời một cơ sở (hoặc cơ sở bị khóa), các cơ sở đứng sau trong thứ tự sẽ đổi sang màu của vị trí trước đó. Từ 7 cơ sở trở lên màu lặp lại (k mod 6).
- Không dựa vào màu đơn thuần: mỗi ô có chữ ("Đang trực", "Trực ở <tên rút gọn>", "Trực ở N cơ sở", "Cơ sở đóng", "Nghỉ", "Trùng: <tên>") và chấm màu có `aria-label`. Ô cơ sở khác dùng viền nét đứt, ô cơ sở đang chọn dùng viền liền.
- Độ tương phản: chữ/nền 8,4–10,2:1, viền/nền trắng 4,0–5,8:1; `backend/tests/facility-colors.test.js` đọc lại chính các giá trị này từ `style.css`.
- Trùng giờ giữa hai cơ sở chỉ được nhắc, không bị chặn; lịch đặt đến trước được giữ nhờ chỉ mục `UX_Bookings_Vet_GlobalSlot`.
- Trang chỉ tải overview khi bác sĩ có ≥ 2 cơ sở đang hoạt động.
