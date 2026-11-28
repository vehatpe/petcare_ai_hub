# Chính sách lưu trữ lịch sử chat AI

- **Thời hạn lưu:** Các phiên chat có `UpdatedAt` cũ hơn `CHAT_RETENTION_DAYS` (mặc định **180 ngày**) sẽ tự động bị xóa.
- **Trần số phiên:** Mỗi người dùng có tối đa `CHAT_MAX_SESSIONS` (mặc định **50 phiên**).
- **Cơ chế dọn:** Việc dọn chạy trong cùng transaction khi người dùng tạo phiên mới (không dùng cron): xóa các phiên quá hạn trước, sau đó nếu số phiên còn lại vẫn ≥ trần thì xóa các phiên cập nhật cũ nhất để chừa chỗ cho phiên mới.
- **Quyền xóa của người dùng:** Chủ sở hữu có thể xóa vĩnh viễn bất kỳ phiên nào của chính mình qua `DELETE /api/v1/ai/sessions/:id` (toàn bộ tin nhắn trong phiên bị xóa theo `ON DELETE CASCADE`).
- **Riêng tư & log:** Nội dung câu hỏi của người dùng và câu trả lời của AI **không** được ghi vào `AuditLog`, log máy chủ, thông báo lỗi hay `console`. Mọi truy vấn chỉ lọc theo `UserId` của người gọi; phiên của người khác luôn trả `404`.
- **Hành vi khi lỗi:** Nếu Gemini/embedding lỗi (`503`), hệ thống không tạo phiên và không lưu tin nhắn nào. Nếu AI đã trả lời nhưng lưu DB gặp lỗi, transaction rollback hoàn toàn và trả lỗi `500` (không trả kết quả nửa vời). Lời cảnh báo y tế do server gắn mỗi lần trả lời và không lưu vào `Content`.
