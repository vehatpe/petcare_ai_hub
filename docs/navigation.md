# Điều hướng theo vai trò (header)

Nguồn dữ liệu duy nhất: hằng số `NAV_BY_ROLE` trong `frontend/js/components/header.js`. Menu chính (nhóm thả xuống), ngăn kéo di động và khối chân trang đều dựng từ đó, nên không lệch nhau. HTML tĩnh `<nav class="main-nav">` trong từng trang chỉ là khung dự phòng khi chưa có JS; `renderMainNav` ghi đè khi có phiên đăng nhập.

| Vai trò | Menu chính (sau "Trang chủ") |
|---|---|
| Khách vãng lai | Dịch vụ Thú cưng · Cơ sở & Phòng khám · Đặt lịch hẹn · Trợ lý AI (HTML mặc định của trang) |
| Chủ nuôi | các liên kết trên + `Tổng quan` + `Của tôi ▾` (Lịch hẹn của tôi, Sổ sức khỏe, Hồ sơ thú cưng) |
| Đối tác | `Tổng quan` · `Vận hành ▾` (Lịch hẹn, Giờ làm việc) · `Dịch vụ ▾` (Dịch vụ của tôi, Đánh giá) · `Cơ sở ▾` (Hồ sơ cơ sở, Liên kết bác sĩ) |
| Bác sĩ | `Tổng quan` · `Khám bệnh ▾` (Lịch khám của tôi, Lịch làm việc) · `Cơ sở liên kết` |
| Quản trị | `Tổng quan quản trị` · `Đối tác ▾` (Duyệt đối tác, Chuỗi chi nhánh) · `Quản lý tài khoản` |

- **Menu avatar** (`account-popover`) chỉ có: khối tên/email/vai trò, Tài khoản của tôi, Đổi mật khẩu, Đăng xuất. Tài khoản `mustChangePassword`: chỉ Đổi mật khẩu và Đăng xuất.
- **Chân trang** (`footer-account`): Bảng điều khiển (theo vai trò), Tài khoản của tôi, Đổi mật khẩu, Đăng xuất.
- **Ngăn kéo** (≤ 860px): nhóm là `<details class="drawer-group">` (nhóm chứa trang hiện tại mở sẵn); cuối ngăn kéo chỉ có việc tài khoản.
- **Thả xuống**: nút `button.nav-group-btn` (`aria-haspopup`, `aria-expanded`, `aria-controls`), danh sách ẩn bằng `hidden`. Click/Enter/Space mở-đóng; mũi tên xuống mở và vào mục đầu, mũi tên lên/xuống/Home/End di chuyển; Esc đóng và trả tiêu điểm về nút; click ngoài hoặc Tab ra ngoài đóng; chỉ một nhóm mở một lúc; không phụ thuộc hover.
- **Trang hiện tại**: nhóm chứa trang có `active`, mục con có `aria-current="page"` (ví dụ `vet-booking.html` thuộc "Lịch khám của tôi").
- Thêm/đổi mục: sửa `NAV_BY_ROLE` và cập nhật `backend/tests/h1-header-nav.contract.test.js`.
- Trang "Quản lý bác sĩ" (`provider-vets`) đã bỏ khỏi giao diện; bác sĩ đăng ký độc lập và liên kết với cơ sở ở "Liên kết bác sĩ". API `/provider/vets*` vẫn còn ở backend.
