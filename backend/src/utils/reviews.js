'use strict';

const { addDays, isValidYmd } = require('./time');

const DEFAULT_REVIEW_WINDOW_DAYS = 30;

/**
 * Rút gọn họ tên người đánh giá để hiển thị công khai:
 * "Nguyễn Văn An" -> "Nguyễn A.", 1 từ -> giữ nguyên, rỗng -> "Ẩn danh".
 */
function maskReviewerName(fullName) {
  if (typeof fullName !== 'string') return 'Ẩn danh';
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'Ẩn danh';
  if (parts.length === 1) return parts[0];
  const first = parts[0];
  const lastInitial = Array.from(parts[parts.length - 1])[0] || '';
  return lastInitial ? `${first} ${lastInitial}.` : first;
}

/**
 * Kiểm tra ngày hôm nay (theo config.timezone) còn nằm trong thời hạn đánh giá
 * kể từ ngày hẹn (mặc định 30 ngày: ngày thứ 30 còn hợp lệ, ngày thứ 31 hết hạn).
 */
function isWithinReviewWindow(bookingDateYmd, todayYmd, days = DEFAULT_REVIEW_WINDOW_DAYS) {
  if (!isValidYmd(bookingDateYmd) || !isValidYmd(todayYmd)) return false;
  const deadline = addDays(bookingDateYmd, days);
  return todayYmd <= deadline;
}

module.exports = {
  DEFAULT_REVIEW_WINDOW_DAYS,
  maskReviewerName,
  isWithinReviewWindow
};
