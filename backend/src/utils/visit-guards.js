'use strict';
const { conflict } = require('./errors');

const requireCheckin = (config) => config?.booking?.requireCheckin !== false;

/** Phải check-in mới ghi bệnh án và hoàn tất (lịch xác nhận từ trước tính năng được miễn). */
async function assertCheckedIn(models, config, bookingId, tx) {
  if (!requireCheckin(config) || !models.care) return;
  const s = await models.care.state(bookingId, tx);
  if (s && s.status === 'confirmed' && s.checkinRequired && !s.checkedInAt) {
    throw conflict('Hãy bấm "Khách đã đến" trước khi ghi hồ sơ hoặc hoàn tất.', undefined, 'checkin_required');
  }
}

/** Đã check-in thì không hủy, đổi lịch hay ghi vắng mặt. */
async function assertNotCheckedIn(models, bookingId, message, tx) {
  if (!models.care) return;
  const s = await models.care.state(bookingId, tx);
  if (s?.checkedInAt) throw conflict(message, undefined, 'checked_in');
}

module.exports = { requireCheckin, assertCheckedIn, assertNotCheckedIn };
