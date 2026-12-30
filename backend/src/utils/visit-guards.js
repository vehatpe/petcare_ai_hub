'use strict';
const { conflict } = require('./errors');
const { minutesUntil } = require('./booking-state');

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

/** Vì sao lịch đã xác nhận chưa ghi được hồ sơ: 'not_started' | 'checkin' | null (ghi được). */
async function recordGate(models, config, clock, booking) {
  if (booking.status !== 'confirmed') return null;
  if (minutesUntil(booking.date, booking.etaTime || booking.time, clock, config.timezone) > 0) return 'not_started';
  if (!requireCheckin(config) || !models.care) return null;
  const s = await models.care.state(booking.id);
  return s && s.checkinRequired && !s.checkedInAt ? 'checkin' : null;
}

module.exports = { requireCheckin, assertCheckedIn, assertNotCheckedIn, recordGate };
