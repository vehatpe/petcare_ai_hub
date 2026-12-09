# Hồ sơ giấy tờ bác sĩ và cổng xin liên kết (DOC-BE)

**Loại giấy tờ** (bảng `Vet_Documents`, tối đa 4 tệp/bác sĩ): `practice_license` (CCHN, bắt buộc), `degree` (bằng chuyên môn, bắt buộc), `other` (tùy chọn), `license_renewal` (tạm thời, kèm yêu cầu gia hạn). Không lưu CCCD.

**Luồng:** admin duyệt bác sĩ → bác sĩ điền chuyên khoa, bằng cấp, số năm kinh nghiệm và tải CCHN + bằng → mới gửi được yêu cầu liên kết cơ sở (`profile_incomplete` nếu thiếu) → cơ sở nhìn hồ sơ và tệp để duyệt.

**Ai xem được gì:** bác sĩ xem tệp của mình; admin xem mọi loại; cơ sở chỉ xem `practice_license/degree/other` khi có liên kết `pending|active` với bác sĩ đó. Mỗi lượt xem của admin/cơ sở có audit `vet_doc_viewed` (chỉ ghi `type`). Không có đường công khai hay cho khách.

**Giữ/xóa tệp:** thay tệp → xóa tệp cũ (sau commit, best-effort; DB lỗi thì xóa tệp mới ghi). Loại bắt buộc chỉ thay, không xóa. Khóa tài khoản **giữ** tệp để đối soát. Liên kết `rejected/removed` chỉ làm cơ sở mất quyền xem. Admin từ chối hồ sơ bác sĩ gọi `purgeVetDocuments`. Gia hạn: duyệt → tệp mới thay CCHN cũ; từ chối → xóa tệp gia hạn.

**Bác sĩ do cơ sở tạo** (`POST /provider/vets`) được liên kết `active` sẵn nên không bị cổng chặn; nếu sau này họ xin liên kết cơ sở khác thì cổng áp dụng.

**Hướng phát triển:** luồng "bác sĩ rời hệ thống" (xóa tài khoản) phải gọi `vetDocumentService.purgeVetDocuments(vetId)` trước khi xóa `Users` (FK không cascade). Giao diện gia hạn đã cập nhật ở DOC-FE (xem phần Giao diện).

**Khi đang chờ duyệt gia hạn:** không thay/xóa được tệp `license_renewal` (`409 renewal_pending`) để admin duyệt đúng tệp đã xem; ba đường xem giấy tờ có giới hạn tốc độ riêng (`documentViewLimiter`).

## Giao diện (DOC-FE v2)

Dịch vụ dùng chung: `frontend/js/services/vet-document.service.js` (`window.VetDocumentService`: nhãn, kiểm tệp ở client PDF/PNG/JPG ≤ 5 MB, tải/xem/xóa, xem của admin và cơ sở). Mọi lần xem mở tab TRƯỚC rồi `Api.download` + `Api.openBlob`.

**Ai thấy gì**
- **Bác sĩ** (`account.html#vetDocsCard`): trạng thái hồ sơ đủ/thiếu từ `profileComplete`/`missing`; ba hàng CCHN (bắt buộc), bằng chuyên môn (bắt buộc), giấy tờ khác (tùy chọn). Thay tệp luôn có xác nhận; chỉ `other` có nút Xóa. Không hiển thị lại tên tệp gốc.
- **Admin** (`admin-users.html`): nút "Xem …" cho mọi loại đang có; thiếu loại bắt buộc hiện "Chưa có CCHN"/"Chưa có bằng"; cạnh Duyệt/Từ chối gia hạn có "Xem tệp CCHN gia hạn" (yêu cầu cũ không có tệp: ghi chú "Yêu cầu tạo trước khi bắt buộc kèm tệp").
- **Cơ sở** (`provider-vet-links.js`): liên kết `pending|active` thấy nhãn "Đủ giấy tờ bắt buộc"/"Thiếu: …" tính từ `documents`, ngày cập nhật từng tệp, nhãn "Cập nhật sau khi duyệt liên kết" khi `updatedAt` muộn hơn `decidedAt`; chỉ xem 3 loại (không thấy tệp gia hạn). Hàng `rejected|removed` không có nút.

**Gia hạn CCHN (hai bước):** chọn tệp CCHN mới + ngày mới → giao diện tải `license_renewal` TRƯỚC rồi `PUT /auth/me`. Nếu `PUT` lỗi, tệp đã tải được GIỮ và lần gửi lại không tải lại. Đang chờ duyệt: khóa chọn tệp, không xóa được. Tệp đã tải nhưng chưa có yêu cầu: hiện nút "Xóa tệp gia hạn".

**Cổng xin liên kết** (`vet-facilities.html`): "Gửi yêu cầu"/"Gửi lại yêu cầu" khóa khi `profileComplete === false`, kèm khối "Hồ sơ chưa đầy đủ: …" và liên kết "Bổ sung hồ sơ". Nếu server vẫn trả `422 profile_incomplete`, khối nhắc dựng từ `err.data.missing`. Liên kết `active` không bị ảnh hưởng.
