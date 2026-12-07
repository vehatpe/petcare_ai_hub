# Hồ sơ giấy tờ bác sĩ và cổng xin liên kết (DOC-BE)

**Loại giấy tờ** (bảng `Vet_Documents`, tối đa 4 tệp/bác sĩ): `practice_license` (CCHN, bắt buộc), `degree` (bằng chuyên môn, bắt buộc), `other` (tùy chọn), `license_renewal` (tạm thời, kèm yêu cầu gia hạn). Không lưu CCCD.

**Luồng:** admin duyệt bác sĩ → bác sĩ điền chuyên khoa, bằng cấp, số năm kinh nghiệm và tải CCHN + bằng → mới gửi được yêu cầu liên kết cơ sở (`profile_incomplete` nếu thiếu) → cơ sở nhìn hồ sơ và tệp để duyệt.

**Ai xem được gì:** bác sĩ xem tệp của mình; admin xem mọi loại; cơ sở chỉ xem `practice_license/degree/other` khi có liên kết `pending|active` với bác sĩ đó. Mỗi lượt xem của admin/cơ sở có audit `vet_doc_viewed` (chỉ ghi `type`). Không có đường công khai hay cho khách.

**Giữ/xóa tệp:** thay tệp → xóa tệp cũ (sau commit, best-effort; DB lỗi thì xóa tệp mới ghi). Loại bắt buộc chỉ thay, không xóa. Khóa tài khoản **giữ** tệp để đối soát. Liên kết `rejected/removed` chỉ làm cơ sở mất quyền xem. Admin từ chối hồ sơ bác sĩ gọi `purgeVetDocuments`. Gia hạn: duyệt → tệp mới thay CCHN cũ; từ chối → xóa tệp gia hạn.

**Bác sĩ do cơ sở tạo** (`POST /provider/vets`) được liên kết `active` sẵn nên không bị cổng chặn; nếu sau này họ xin liên kết cơ sở khác thì cổng áp dụng.

**Hướng phát triển:** luồng "bác sĩ rời hệ thống" (xóa tài khoản) phải gọi `vetDocumentService.purgeVetDocuments(vetId)` trước khi xóa `Users` (FK không cascade). DOC-FE cần cập nhật giao diện gia hạn (hiện sẽ báo `renewal_document_required` cho đến khi có bước tải tệp).

**Khi đang chờ duyệt gia hạn:** không thay/xóa được tệp `license_renewal` (`409 renewal_pending`) để admin duyệt đúng tệp đã xem; ba đường xem giấy tờ có giới hạn tốc độ riêng (`documentViewLimiter`).
