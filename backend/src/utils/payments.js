'use strict';
const { minutesUntil } = require('./booking-state');
const { nowInTz } = require('./time');

/** Hủy trước mốc này (phút) thì được hoàn cả tiền cọc. */
const FREE_CANCEL_MINUTES = 24 * 60;

const isConfirmed = (p) => !p.status || p.status === 'confirmed';

/** Lý do do quản trị viên từ chối mang tiền tố này: đó là quyết định cuối, khách không khiếu nại lại được. */
const ADMIN_REJECT_PREFIX = 'Quản trị viên: ';

/** Khoản cơ sở đã báo "chưa nhận" và khách khiếu nại: quay lại chờ đối chiếu nhưng vẫn giữ lý do cũ. */
const isDisputed = (p) => p.status === 'pending' && p.kind !== 'refund' && Boolean(p.statusReason);

/** Số tiền đã nhận (đã đối chiếu) trừ số đã hoàn thật. */
const netPaid = (payments) => payments.filter(isConfirmed).reduce((sum, p) => sum + (p.kind === 'refund' ? -p.amountVnd : p.amountVnd), 0);

/** Số tiền còn giữ của khách: đã nhận trừ mọi khoản hoàn (kể cả đang chờ hoàn). */
const heldAmount = (payments) => netPaid(payments)
  - payments.filter((p) => p.kind === 'refund' && p.status === 'pending').reduce((sum, p) => sum + p.amountVnd, 0);

/** Tổng phải trả = giá dịch vụ + phí phát sinh - giảm giá (bỏ dòng đã hủy). */
const totalDue = (priceVnd, charges = []) => priceVnd + charges.filter((c) => !c.voidedAt)
  .reduce((sum, c) => sum + (c.category === 'discount' ? -1 : 1) * c.quantity * c.unitPriceVnd, 0);

/** Khách tự hủy muộn một lịch đã được xác nhận (kể cả sau khi đổi lịch sát giờ), hoặc vắng mặt: mất cọc. */
function forfeitsDeposit(booking, timezone) {
  if (booking.status === 'no_show') return true;
  if (booking.status !== 'cancelled' || booking.cancelledBy !== 'customer') return false;
  if (booking.forfeitLocked) return true;
  if (!booking.confirmedAt) return false;
  const at = new Date(booking.cancelledAt || Date.now());
  return minutesUntil(booking.date, booking.time, () => at, timezone) < FREE_CANCEL_MINUTES;
}

/** Số tiền cần lập thêm phiếu hoàn (0 nếu không có). Gọi lặp lại không sinh trùng. */
function refundDue(booking, payments, timezone, totalVnd = booking.priceVnd) {
  const held = heldAmount(payments);
  if (held <= 0) return 0;
  // Lịch hoàn tất chỉ chốt tiền thừa khi đã phát hành phiếu thanh toán (trước đó phí còn có thể đổi).
  if (booking.status === 'completed') return booking.invoiceIssuedAt ? Math.max(0, held - totalVnd) : 0;
  if (booking.status !== 'cancelled' && booking.status !== 'no_show') return 0;
  return forfeitsDeposit(booking, timezone) ? Math.max(0, held - booking.depositVnd) : held;
}

/** Chia khoản hoàn về đúng chi nhánh đã thu, khoản thu mới nhất trước. */
function refundParts(payments, amountVnd, fallbackProviderId) {
  const groups = new Map();
  for (const p of payments) {
    const key = p.providerId || fallbackProviderId;
    const g = groups.get(key) || { providerId: key, method: p.method, net: 0 };
    if (p.kind === 'refund') {
      if (p.status !== 'rejected' && p.status !== 'void') g.net -= p.amountVnd;
    } else if (isConfirmed(p)) {
      g.net += p.amountVnd;
      g.method = p.method;
    }
    groups.set(key, g);
  }
  const parts = [];
  let left = amountVnd;
  for (const g of [...groups.values()].reverse()) {
    const take = Math.min(left, Math.max(0, g.net));
    if (take > 0) parts.push({ providerId: g.providerId, method: g.method, amountVnd: take });
    left -= take;
  }
  return parts;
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

module.exports = { ADMIN_REJECT_PREFIX, isDisputed, FREE_CANCEL_MINUTES, netPaid, heldAmount, totalDue, forfeitsDeposit, refundDue, refundParts, moneyTotals, offsetMinutes };
