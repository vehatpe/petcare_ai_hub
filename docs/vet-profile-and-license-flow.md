# Hồ sơ chuyên môn bác sĩ & Gia hạn CCHN (V1)

## 1. Luồng hồ sơ chuyên môn → xin liên kết → thẩm định
1. **Đăng ký bác sĩ (`register.html`)**: Bác sĩ nhập số CCHN, ngày hết hạn CCHN (`> hôm nay`, `≤ +15 năm`) và khu vực hoạt động.
2. **Hồ sơ chuyên môn (`account.html`)**: Sau khi được duyệt, bác sĩ xem số CCHN (chỉ đọc), hạn CCHN + huy hiệu trạng thái (`Còn hạn`, `Sắp hết hạn`, `Đã hết hạn`, `Chưa khai báo`) và cập nhật khu vực, chuyên khoa, số năm kinh nghiệm, bằng cấp, giới thiệu.
3. **Xin liên kết cơ sở (`vet-facilities.html`)**: Hệ thống ưu tiên sắp xếp các cơ sở cùng khu vực lên đầu (`Cùng khu vực`). Nếu CCHN đã hết hạn (`expired`), nút gửi yêu cầu bị khóa và hiển thị hướng dẫn gia hạn.
4. **Cơ sở thẩm định (`provider-vet-links.html`)**: Cơ sở xem đầy đủ hồ sơ chuyên môn và hạn CCHN của bác sĩ (không thấy ngày gia hạn đang chờ). Nếu CCHN bác sĩ hết hạn, cơ sở không thể duyệt yêu cầu.
5. **Khách chọn bác sĩ (`booking.html`)**: Khách hàng chỉ thấy ảnh đại diện, chuyên khoa, số năm kinh nghiệm và giới thiệu rút gọn — không hiển thị số CCHN hay hạn CCHN.

## 2. Luồng gia hạn CCHN
1. Bác sĩ nhập ngày hết hạn mới ở mục **Gia hạn: ngày hết hạn mới** trong `account.html`. Ngày hiệu lực cũ vẫn giữ nguyên cho đến khi được xác nhận.
2. Quản trị viên lọc danh sách qua chip **Chờ xác nhận gia hạn (n)** ở `admin-users.html`, chọn **Xác nhận** hoặc **Từ chối**.
3. Quản trị viên cũng có thể dùng nút **Sửa số CCHN** để chỉnh sửa trực tiếp số CCHN hoặc ngày hết hạn (mọi thay đổi đều được ghi nhật ký).
4. Khi bác sĩ có CCHN hết hạn ở các lịch hẹn đã gán, trang điều phối (`provider-bookings.html`) hiển thị cảnh báo phân biệt rõ nguyên nhân hết hạn CCHN với báo vắng.
