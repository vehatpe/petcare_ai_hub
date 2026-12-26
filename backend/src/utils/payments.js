'use strict';
const { minutesUntil } = require('./booking-state');
const { nowInTz } = require('./time');

/** Hủy trước mốc này (phút) thì được hoàn cả tiền cọc. */
const FREE_CANCEL_MINUTES = 24 * 60;

/** Số tiền đã thu trừ số đã hoàn. */
const netPaid = (payments) => payments.reduce((sum, p) => sum + (p.kind === 'refund' ? -p.amountVnd : p.amountVnd), 0);

/** Khách tự hủy muộn một lịch đã được xác nhận, hoặc vắng mặt: mất cọc. */
function forfeitsDeposit(booking, timezone) {
  if (booking.status === 'no_show') return true;
  if (booking.status !== 'cancelled' || booking.cancelledBy !== 'customer' || !booking.confirmedAt) return false;
  const at = new Date(booking.cancelledAt || Date.now());
  return minutesUntil(booking.date, booking.time, () => at, timezone) < FREE_CANCEL_MINUTES;
}

/** Số tiền phải hoàn cho khách theo trạng thái hiện tại của lịch (0 nếu không phải hoàn). */
function refundDue(booking, payments, timezone) {
  const paid = netPaid(payments);
  if (paid <= 0 || payments.some((p) => p.kind === 'refund')) return 0;
  if (booking.status === 'completed') return Math.max(0, paid - booking.priceVnd);
  if (booking.status !== 'cancelled' && booking.status !== 'no_show') return 0;
  return forfeitsDeposit(booking, timezone) ? Math.max(0, paid - booking.depositVnd) : paid;
}

/** Cộng tiền thực thu và còn phải thu: trong khoảng ngày [from, to] và tích lũy. */
function moneyTotals({ collected, outstanding }, from, to) {
  const sum = (rows, inRange) => rows.reduce((n, r) => (!inRange || (r.day >= from && r.day <= to) ? n + r.total : n), 0);
  return {
    collectedVnd: sum(collected, true), outstandingVnd: sum(outstanding, true),
    allTimeCollectedVnd: sum(collected, false), allTimeOutstandingVnd: sum(outstanding, false)
  };
}

/** Độ lệch phút của múi giờ dự án so với UTC tại thời điểm `at`. */
function offsetMinutes(timezone, at = new Date()) {
  const { date, time } = nowInTz(at, timezone);
  return Math.round((Date.parse(`${date}T${time}:00Z`) - at.getTime()) / 60000 / 15) * 15;
}

module.exports = { FREE_CANCEL_MINUTES, netPaid, forfeitsDeposit, refundDue, moneyTotals, offsetMinutes };
