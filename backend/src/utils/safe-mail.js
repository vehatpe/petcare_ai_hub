'use strict';
/**
 * R2A — Bọc việc gửi email cho các service nghiệp vụ (cùng tinh thần `safe-notifier.js`).
 *  - Chỉ gọi SAU khi transaction nghiệp vụ đã commit.
 *  - `dispatch` KHÔNG chờ SMTP (không await): thời gian phản hồi API không phụ thuộc máy chủ thư.
 *  - Mọi lỗi (dựng mẫu, mailer ném đồng bộ hoặc từ chối bất đồng bộ) đều bị nuốt: KHÔNG BAO GIỜ làm đổi kết quả nghiệp vụ.
 *  - Thiếu `mailer` (test cũ không truyền) → no-op, không chạy hàm dựng nội dung.
 *  - Log chỉ ghi LOẠI email (không ghi địa chỉ, nội dung, liên kết, token).
 */
const { safeErrorCode } = require('../services/mailer');

function createSafeMail({ mailer, logger = null }) {
  const enabled = Boolean(mailer && typeof mailer.send === 'function');
  return {
    enabled,
    /**
     * @param {string} type loại email (chỉ để log), ví dụ 'bookingConfirmed'
     * @param {() => ({to:string, subject:string, text:string, html?:string} | null)} build dựng nội dung; trả null = không gửi
     */
    dispatch(type, build) {
      if (!enabled) return;
      try {
        const message = build();
        if (!message || !message.to) return;
        Promise.resolve(mailer.send({ ...message, type })).catch((err) => {
          logger?.warn?.(`mail_failed:${String(type).slice(0, 30)}:${safeErrorCode(err)}`);
        });
      } catch (err) {
        logger?.warn?.(`mail_failed:${String(type).slice(0, 30)}:${safeErrorCode(err)}`);
      }
    }
  };
}

module.exports = { createSafeMail };
