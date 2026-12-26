'use strict';
const { notFound, conflict, validation, forbidden } = require('../utils/errors');
const { netPaid, refundDue } = require('../utils/payments');
const { formatWhen, NOTIFICATION_TYPES: NT } = require('../utils/notification-types');
const { createSafeNotifier } = require('../utils/safe-notifier');

const NOT_FOUND = 'Không tìm thấy lịch hẹn này.';

/** Đặt cọc, thanh toán (online mô phỏng / tiền mặt tại quầy), hoàn tiền tự động và hóa đơn. */
function createPaymentService({ models, config, clock = () => new Date(), logger = null, notificationService = null }) {
  const notifier = createSafeNotifier({ models, notificationService });
  const model = () => models.payments;

  function owns(user, b) {
    if (user.role === 'customer') return b.ownerId === user.id;
    if (user.role === 'provider') return b.providerId === user.providerId;
    return false;
  }

  function summarize(b, payments) {
    const paidVnd = netPaid(payments);
    const open = b.status === 'pending' || b.status === 'confirmed' || b.status === 'completed';
    const outstandingVnd = open ? Math.max(0, b.priceVnd - paidVnd) : 0;
    const depositDueVnd = b.status === 'pending' ? Math.max(0, b.depositVnd - paidVnd) : 0;
    // Hóa đơn do cơ sở xác nhận phát hành, sau khi dịch vụ hoàn tất và thu đủ tiền.
    const invoice = b.invoiceIssuedAt ? { number: `HD-${b.code}`, issuedAt: b.invoiceIssuedAt, totalVnd: b.priceVnd } : null;
    const canIssueInvoice = !invoice && b.status === 'completed' && payments.length > 0 && outstandingVnd === 0;
    const { ownerId: _owner, providerId: _provider, ...booking } = b;
    return { booking, payments, paidVnd, outstandingVnd, depositDueVnd, invoice, canIssueInvoice };
  }

  async function loadOwned(user, bookingId, tx, lock) {
    const b = await model().context(bookingId, tx, lock);
    if (!b || !owns(user, b)) throw notFound(NOT_FOUND);
    return b;
  }

  /** Ghi dòng hoàn tiền nếu lịch đang cần hoàn. Gọi lại nhiều lần vẫn an toàn. */
  async function settle(bookingId) {
    return models.transaction(async (tx) => {
      const b = await model().context(bookingId, tx, true);
      if (!b) return 0;
      const payments = await model().list(bookingId, tx);
      const amount = refundDue(b, payments, config.timezone);
      if (amount <= 0) return 0;
      const source = [...payments].reverse().find((p) => p.kind !== 'refund');
      await model().insert({ bookingId, kind: 'refund', method: source.method, amountVnd: amount, actorUserId: null, createdAt: clock().toISOString() }, tx);
      await models.audit.log({ actorUserId: null, action: 'payment_refund', targetType: 'booking', targetId: bookingId, detail: JSON.stringify({ amountVnd: amount }) }, tx);
      return amount;
    });
  }

  /** Bản "không làm hỏng luồng chính": hoàn tiền lỗi sẽ được ghi lại ở lần xem thanh toán kế tiếp. */
  async function settleQuietly(bookingId) {
    if (!model()) return;
    try {
      await settle(bookingId);
    } catch (_) {
      logger?.warn?.('payment_settle_failed');
    }
  }

  async function record(user, bookingId, method, decide) {
    await models.transaction(async (tx) => {
      const b = await loadOwned(user, bookingId, tx, true);
      const payments = await model().list(bookingId, tx);
      const { kind, amountVnd } = decide(b, netPaid(payments));
      await model().insert({ bookingId, kind, method, amountVnd, actorUserId: user.id, createdAt: clock().toISOString() }, tx);
      await models.audit.log({ actorUserId: user.id, action: 'payment_record', targetType: 'booking', targetId: bookingId, detail: JSON.stringify({ kind, method, amountVnd }) }, tx);
    });
  }

  /** Thông báo cho khách; lỗi thông báo không làm đổi kết quả nghiệp vụ. */
  async function notifyCustomer(type, bookingId, actorUserId) {
    await notifier.guard(async () => {
      const ctx = await models.bookings.getNotificationContext(bookingId);
      if (!ctx) return;
      await notifier.send([ctx.ownerId], {
        type,
        params: {
          audience: 'customer', bookingId: ctx.id, serviceName: ctx.serviceName,
          providerName: ctx.providerName || '', whenText: formatWhen(ctx.date, ctx.time),
          ...(ctx.petName ? { petName: ctx.petName } : {})
        },
        dedupeKey: `booking:${bookingId}:${type}`
      }, { actorUserId });
    });
  }

  return {
    settle,
    settleQuietly,

    /** Sau khi lịch hoàn tất mà còn thiếu tiền thì nhắc khách. */
    async remindDue(bookingId) {
      if (!model()) return;
      try {
        const b = await model().context(bookingId);
        if (b && b.status === 'completed' && netPaid(await model().list(bookingId)) < b.priceVnd) {
          await notifyCustomer(NT.BOOKING_PAYMENT_DUE, bookingId, null);
        }
      } catch (_) {
        logger?.warn?.('payment_reminder_failed');
      }
    },

    /** Cơ sở xác nhận đã thu đủ: phát hành hóa đơn và gửi thông báo cho khách. Gọi lại không tạo thêm. */
    async issueInvoice(user, bookingId) {
      if (user.role !== 'provider') throw forbidden();
      const issued = await models.transaction(async (tx) => {
        const b = await loadOwned(user, bookingId, tx, true);
        if (b.invoiceIssuedAt) return false;
        const payments = await model().list(bookingId, tx);
        if (b.status !== 'completed') throw conflict('Hãy bấm Hoàn tất lịch trước khi xuất hóa đơn.', undefined, 'not_completed');
        if (!payments.length || netPaid(payments) < b.priceVnd) throw conflict('Khách chưa thanh toán đủ nên chưa thể xuất hóa đơn.', undefined, 'not_fully_paid');
        await model().markInvoiceIssued(bookingId, clock().toISOString(), tx);
        await models.audit.log({ actorUserId: user.id, action: 'invoice_issue', targetType: 'booking', targetId: bookingId, detail: JSON.stringify({ totalVnd: b.priceVnd }) }, tx);
        return true;
      });
      if (issued) await notifyCustomer(NT.BOOKING_INVOICE_ISSUED, bookingId, user.id);
      return this.summary(user, bookingId);
    },

    async summary(user, bookingId) {
      await loadOwned(user, bookingId);
      await settleQuietly(bookingId);
      const b = await loadOwned(user, bookingId);
      return summarize(b, await model().list(bookingId));
    },

    /** Khách thanh toán trên web (mô phỏng cổng thanh toán, không lưu thông tin thẻ). */
    async payOnline(user, bookingId, input = {}) {
      if (user.role !== 'customer') throw forbidden();
      const purpose = input.purpose;
      if (purpose !== 'deposit' && purpose !== 'full') throw validation('Hình thức thanh toán không hợp lệ.', { purpose: 'Chọn đặt cọc hoặc thanh toán đủ.' });
      await record(user, bookingId, 'online', (b, paid) => {
        if (!['pending', 'confirmed', 'completed'].includes(b.status)) throw conflict('Lịch hẹn này không còn nhận thanh toán.', undefined, 'not_payable');
        const amountVnd = purpose === 'deposit' ? b.depositVnd - paid : b.priceVnd - paid;
        if (purpose === 'deposit' && b.status !== 'pending') throw conflict('Chỉ đặt cọc khi lịch đang chờ xác nhận.', undefined, 'not_payable');
        if (amountVnd <= 0) throw conflict('Khoản này đã được thanh toán.', undefined, 'already_paid');
        return { kind: purpose === 'deposit' ? 'deposit' : 'balance', amountVnd };
      });
      return this.summary(user, bookingId);
    },

    /** Cơ sở ghi nhận thu tiền mặt tại quầy (thu toàn bộ phần còn lại). */
    async recordCash(user, bookingId) {
      if (user.role !== 'provider') throw forbidden();
      await record(user, bookingId, 'cash', (b, paid) => {
        if (b.status !== 'confirmed' && b.status !== 'completed') throw conflict('Chỉ thu tiền cho lịch đã xác nhận hoặc đã hoàn tất.', undefined, 'not_payable');
        const amountVnd = b.priceVnd - paid;
        if (amountVnd <= 0) throw conflict('Lịch này đã thu đủ tiền.', undefined, 'already_paid');
        return { kind: 'balance', amountVnd };
      });
      return this.summary(user, bookingId);
    },

    /** Cơ sở chỉ được xác nhận khi khách đã đặt cọc đủ. */
    async assertDepositPaid(bookingId, tx) {
      if (!model()) return;
      const b = await model().context(bookingId, tx);
      if (b && b.depositVnd > 0 && netPaid(await model().list(bookingId, tx)) < b.depositVnd) {
        throw conflict('Khách chưa đặt cọc nên chưa thể xác nhận lịch.', undefined, 'deposit_required');
      }
    }
  };
}

module.exports = { createPaymentService };
