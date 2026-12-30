'use strict';
const { notFound, conflict, validation, forbidden } = require('../utils/errors');
const { netPaid, totalDue, refundDue, refundParts, isDisputed, ADMIN_REJECT_PREFIX } = require('../utils/payments');
const { formatWhen, NOTIFICATION_TYPES: NT } = require('../utils/notification-types');
const { createSafeNotifier } = require('../utils/safe-notifier');
const { todayInTz } = require('../utils/time');
const { createSettlementService } = require('./settlement.service');

const NOT_FOUND = 'Không tìm thấy lịch hẹn này.';
const PAYABLE = ['pending', 'confirmed', 'completed'];
const COUNTER_METHODS = ['cash', 'transfer', 'card'];
const CHARGE_CATEGORIES = ['medicine', 'lab', 'vaccine', 'surcharge', 'discount'];
const MAX_TOTAL = 2000000000;

const text = (v, max, field, { min = 0 } = {}) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) {
    const msg = min ? `Nhập từ ${min} đến ${max} ký tự.` : `Tối đa ${max} ký tự.`;
    throw validation(msg, { [field]: msg });
  }
  return s || null;
};
const whole = (v, min, max, field, label) => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw validation(`${label} không hợp lệ.`, { [field]: `${label} không hợp lệ.` });
  return n;
};

/** Tên dòng phí của một thuốc trong đơn (cũng dùng để chặn thêm trùng). */
const chargeName = (r) => (r.unit ? `${r.drugName.slice(0, 125)} (${r.unit})` : r.drugName);

function dispenseLine(r, index, charges, drugs) {
  const lower = (v) => String(v || '').toLowerCase();
  const sameName = drugs.filter((d) => lower(d.name) === lower(r.drugName));
  const drug = sameName.find((d) => lower(d.unit) === lower(r.unit)) || null;
  return {
    index, drugName: r.drugName, unit: r.unit || null, quantity: r.quantity || null,
    unitPriceVnd: drug ? drug.priceVnd : null,
    added: charges.some((c) => !c.voidedAt && c.category === 'medicine' && c.description === chargeName(r))
  };
}

/**
 * Đặt cọc và thanh toán (demo, không nối cổng): khách báo đã chuyển khoản, cơ sở đối chiếu rồi mới tính là đã nhận.
 * Sổ cái chỉ thêm dòng / đổi trạng thái, không xóa. Kèm phí phát sinh, hoàn tiền và phiếu thanh toán.
 */
function createPaymentService({ models, config, clock = () => new Date(), logger = null, notificationService = null }) {
  const notifier = createSafeNotifier({ models, notificationService });
  const model = () => models.payments;
  const now = () => clock().toISOString();
  const settlement = createSettlementService({ models, config, clock, logger, notificationService });

  const isCurrent = (user, b) => user.role === 'provider' && b.providerId === user.providerId;
  /** Chi nhánh đã nhận (hoặc được báo đã nhận) khoản tiền này. */
  const collectorOf = (p, b) => p.providerId || b.providerId;

  async function loadOwned(user, bookingId, tx, lock) {
    const b = await model().context(bookingId, tx, lock);
    let ok = false;
    if (b) {
      if (user.role === 'customer') ok = b.ownerId === user.id;
      else if (user.role === 'admin') ok = true;
      else if (user.role === 'provider') {
        // Chi nhánh cũ vẫn vào được phần tiền mình đã thu sau khi lịch chuyển đi.
        ok = isCurrent(user, b) || (await model().list(bookingId, tx)).some((p) => collectorOf(p, b) === user.providerId);
      }
    }
    if (!ok) throw notFound(NOT_FOUND);
    return b;
  }

  /** Thao tác chỉ dành cho chi nhánh đang giữ lịch. */
  const assertCurrent = (user, b) => { if (!isCurrent(user, b)) throw notFound(NOT_FOUND); };
  /** Đối chiếu, hoàn, hủy phiếu: chỉ bên đã thu khoản đó. */
  const assertCollector = (user, p, b) => { if (collectorOf(p, b) !== user.providerId) throw notFound('Không tìm thấy giao dịch này.'); };

  async function money(bookingId, b, tx) {
    const payments = await model().list(bookingId, tx);
    const charges = await model().listCharges(bookingId, tx);
    return { payments, charges, totalVnd: totalDue(b.priceVnd, charges), paidVnd: netPaid(payments) };
  }

  function canCharge(b) {
    return !b.invoiceIssuedAt && (b.status === 'confirmed' || b.status === 'completed') && b.date <= todayInTz(clock(), config.timezone);
  }

  function summarize(user, b, { payments, charges, totalVnd, paidVnd }) {
    const open = PAYABLE.includes(b.status);
    const outstandingVnd = open ? Math.max(0, totalVnd - paidVnd) : 0;
    const depositDueVnd = b.status === 'pending' ? Math.max(0, b.depositVnd - paidVnd) : 0;
    const pendingClaim = payments.find((p) => p.status === 'pending' && p.kind !== 'refund') || null;
    const invoice = b.invoiceIssuedAt ? { number: `HD-${b.code}`, issuedAt: b.invoiceIssuedAt, totalVnd } : null;
    const canIssueInvoice = !invoice && b.status === 'completed' && paidVnd > 0 && outstandingVnd === 0 && !pendingClaim;
    const { ownerId: _owner, providerId: _provider, forfeitLocked, ...booking } = b;
    const asProvider = user.role === 'provider';
    const formerBranch = asProvider && !isCurrent(user, b);
    // Cơ sở chỉ thấy dòng tiền của chính mình; phần chi nhánh khác thu chỉ hiện tổng.
    const visible = asProvider ? payments.filter((p) => collectorOf(p, b) === user.providerId) : payments;
    const otherBranchPaidVnd = asProvider ? paidVnd - netPaid(visible) : 0;
    if (formerBranch) {
      return {
        booking: { ...booking, forfeitLocked: Boolean(forfeitLocked) },
        payments: visible.map(({ providerId: _p, ...p }) => p),
        formerBranch: true, charges: [], totalVnd, paidVnd: netPaid(visible), otherBranchPaidVnd: 0,
        outstandingVnd: 0, depositDueVnd: 0, pendingClaim: null, invoice: null, canIssueInvoice: false, canCharge: false
      };
    }
    return {
      booking: { ...booking, forfeitLocked: Boolean(forfeitLocked) },
      payments: visible.map(({ providerId: _p, ...p }) => p),
      formerBranch: false, otherBranchPaidVnd,
      charges, totalVnd, paidVnd, outstandingVnd, depositDueVnd, pendingClaim: pendingClaim ? pendingClaim.id : null,
      invoice, canIssueInvoice, canCharge: user.role === 'provider' && canCharge(b)
    };
  }

  const audit = (actorUserId, action, bookingId, detail, tx) => models.audit.log({
    actorUserId, action, targetType: 'booking', targetId: bookingId, detail: JSON.stringify(detail)
  }, tx);

  /** Lập phiếu hoàn "chờ hoàn" nếu lịch đang cần hoàn. Gọi lại nhiều lần vẫn an toàn. */
  async function settle(bookingId) {
    return models.transaction(async (tx) => {
      const b = await model().context(bookingId, tx, true);
      if (!b) return 0;
      const { payments, totalVnd } = await money(bookingId, b, tx);
      const amount = refundDue(b, payments, config.timezone, totalVnd);
      if (amount <= 0) return 0;
      for (const part of refundParts(payments, amount, b.providerId)) {
        await model().insert({ bookingId, kind: 'refund', ...part, status: 'pending', actorUserId: null, createdAt: now() }, tx);
      }
      await audit(null, 'payment_refund_due', bookingId, { amountVnd: amount }, tx);
      return amount;
    });
  }

  /** Bản "không làm hỏng luồng chính": lỗi sẽ được làm lại ở lần xem thanh toán kế tiếp. */
  async function settleQuietly(bookingId) {
    if (!model()) return;
    try {
      await settle(bookingId);
    } catch (_) {
      logger?.warn?.('payment_settle_failed');
    }
    // Phiếu chuyển tiền thu hộ đi theo số tiền hiện tại của lịch.
    await settlement.sync(bookingId);
  }

  /** Thông báo cho khách; lỗi thông báo không làm đổi kết quả nghiệp vụ. */
  async function notifyCustomer(type, bookingId, actorUserId, dedupe = type, providerName = null) {
    await notifier.guard(async () => {
      const ctx = await models.bookings.getNotificationContext(bookingId);
      if (!ctx) return;
      await notifier.send([ctx.ownerId], {
        type,
        params: {
          audience: 'customer', bookingId: ctx.id, serviceName: ctx.serviceName,
          providerName: providerName || ctx.providerName || '', whenText: formatWhen(ctx.date, ctx.time),
          ...(ctx.petName ? { petName: ctx.petName } : {})
        },
        dedupeKey: `booking:${bookingId}:${dedupe}`
      }, { actorUserId });
    });
  }

  /** Báo cơ sở đang giữ lịch là khách vừa báo chuyển khoản. */
  async function notifyProvider(type, bookingId, actorUserId, dedupe) {
    await notifier.guard(async () => {
      const ctx = await models.bookings.getNotificationContext(bookingId);
      if (!ctx || !ctx.providerId) return;
      await notifier.send(await models.notifications.listUserIdsByProvider(ctx.providerId, ['provider']), {
        type,
        params: {
          audience: 'provider', bookingId: ctx.id, serviceName: ctx.serviceName,
          providerName: ctx.providerName || '', whenText: formatWhen(ctx.date, ctx.time),
          ...(ctx.petName ? { petName: ctx.petName } : {})
        },
        dedupeKey: `booking:${bookingId}:${dedupe}`
      }, { actorUserId });
    });
  }

  /** Mở transaction, khóa dòng lịch, kiểm quyền rồi chạy `work`. */
  const locked = (user, bookingId, work) => models.transaction(async (tx) => {
    const b = await loadOwned(user, bookingId, tx, true);
    return work(tx, b, await money(bookingId, b, tx));
  });

  const findPayment = (payments, paymentId) => {
    const p = payments.find((x) => x.id === String(paymentId).toLowerCase());
    if (!p) throw notFound('Không tìm thấy giao dịch này.');
    return p;
  };

  return {
    settle,
    settleQuietly,
    settlement,

    /** Sau khi lịch hoàn tất mà còn thiếu tiền thì nhắc khách. */
    async remindDue(bookingId) {
      if (!model()) return;
      await settlement.sync(bookingId);
      try {
        const b = await model().context(bookingId);
        if (!b || b.status !== 'completed') return;
        const m = await money(bookingId, b);
        if (m.paidVnd < m.totalVnd) await notifyCustomer(NT.BOOKING_PAYMENT_DUE, bookingId, null);
      } catch (_) {
        logger?.warn?.('payment_reminder_failed');
      }
    },

    async summary(user, bookingId) {
      await loadOwned(user, bookingId);
      await settleQuietly(bookingId);
      const b = await loadOwned(user, bookingId);
      return summarize(user, b, await money(bookingId, b));
    },

    /** Khoản chờ đối chiếu / chờ hoàn: cơ sở thấy khoản mình thu, admin thấy khoản của cơ sở đã bị khóa. */
    async tasks(user) {
      if (user.role !== 'provider' && user.role !== 'admin') throw forbidden();
      const rows = await model().listPending(user.role === 'provider' ? user.providerId : null);
      // Admin xử lý: khoản khách đang khiếu nại, và mọi khoản của cơ sở đã bị khóa.
      if (user.role === 'provider') return { items: rows.map(({ providerId: _p, ...r }) => r) };
      const active = new Map();
      for (const id of new Set(rows.map((r) => r.providerId))) active.set(id, await models.bookings.isFacilityActive(id));
      return { items: rows.filter((r) => r.disputed || !active.get(r.providerId)).map(({ providerId: _p, ...r }) => r) };
    },

    /** Khách báo đã chuyển khoản (QR mẫu). Chưa tính là đã trả cho tới khi cơ sở đối chiếu. */
    async payOnline(user, bookingId, input = {}) {
      if (user.role !== 'customer') throw forbidden();
      const { purpose } = input;
      if (purpose !== 'deposit' && purpose !== 'full') throw validation('Hình thức thanh toán không hợp lệ.', { purpose: 'Chọn đặt cọc hoặc thanh toán đủ.' });
      const reference = text(input.reference, 100, 'reference');
      await locked(user, bookingId, async (tx, b, m) => {
        if (!PAYABLE.includes(b.status)) throw conflict('Lịch hẹn này không còn nhận thanh toán.', undefined, 'not_payable');
        if (purpose === 'deposit' && b.status !== 'pending') throw conflict('Chỉ đặt cọc khi lịch đang chờ xác nhận.', undefined, 'not_payable');
        if (m.payments.some((p) => p.status === 'pending' && p.kind !== 'refund')) {
          throw conflict('Bạn đã báo chuyển khoản, đang chờ cơ sở đối chiếu.', undefined, 'claim_pending');
        }
        const amountVnd = (purpose === 'deposit' ? b.depositVnd : m.totalVnd) - m.paidVnd;
        if (amountVnd <= 0) throw conflict('Khoản này đã được thanh toán.', undefined, 'already_paid');
        const kind = purpose === 'deposit' ? 'deposit' : 'balance';
        await model().insert({ bookingId, kind, method: 'transfer', amountVnd, reference, status: 'pending', providerId: b.providerId, actorUserId: user.id, createdAt: now() }, tx);
        await audit(user.id, 'payment_claim', bookingId, { kind, amountVnd }, tx);
      });
      await notifyProvider(NT.BOOKING_PAYMENT_CLAIMED, bookingId, user.id, `claimed:${now()}`);
      return this.summary(user, bookingId);
    },

    /** Cơ sở đối chiếu khoản khách báo chuyển: đã nhận hoặc chưa nhận được. */
    async decideClaim(user, bookingId, paymentId, input = {}) {
      if (user.role !== 'provider' && user.role !== 'admin') throw forbidden();
      const { decision } = input;
      if (decision !== 'confirm' && decision !== 'reject') throw validation('Lựa chọn không hợp lệ.', { decision: 'Chọn đã nhận hoặc chưa nhận được.' });
      const reason = decision === 'reject' ? text(input.reason, 300, 'reason', { min: 3 }) : null;
      await locked(user, bookingId, async (tx, b, m) => {
        const p = findPayment(m.payments, paymentId);
        if (user.role === 'provider') assertCollector(user, p, b);
        else if (!isDisputed(p) && await models.bookings.isFacilityActive(collectorOf(p, b), tx)) {
          throw conflict('Cơ sở còn hoạt động nên tự đối chiếu khoản này.', undefined, 'facility_active');
        }
        if (p.status !== 'pending' || p.kind === 'refund') throw conflict('Giao dịch này đã được xử lý.', undefined, 'already_decided');
        if (decision === 'reject') {
          if (user.role === 'provider' && isDisputed(p)) throw conflict('Khách đang khiếu nại khoản này: bạn chỉ có thể xác nhận đã nhận, hoặc chờ quản trị viên quyết định.', undefined, 'disputed');
          if (user.role === 'provider' && reason.startsWith(ADMIN_REJECT_PREFIX.trim())) throw validation('Lý do không hợp lệ.', { reason: 'Vui lòng nhập lý do khác.' });
        }
        const storedReason = reason && user.role === 'admin' ? `${ADMIN_REJECT_PREFIX}${reason}`.slice(0, 300) : reason;
        await model().setStatus({ id: p.id, status: decision === 'confirm' ? 'confirmed' : 'rejected', reason: storedReason, actorUserId: user.id, at: now() }, tx);
        await audit(user.id, decision === 'confirm' ? 'payment_confirm' : 'payment_reject', bookingId, { amountVnd: p.amountVnd }, tx);
      });
      // Không dùng câu "còn khoản chưa thanh toán": khách đã chuyển rồi sẽ bị xui chuyển lần hai.
      if (decision === 'reject') await notifyCustomer(NT.BOOKING_PAYMENT_CLAIM_REJECTED, bookingId, user.id, `claim:${paymentId}:${now()}`);
      return this.summary(user, bookingId);
    },

    /**
     * Khách khẳng định đã chuyển khoản dù cơ sở báo chưa nhận. Dùng được cả khi lịch đã hủy,
     * để tiền không bị mắc kẹt: xác nhận xong thì `settle` tự lập phiếu hoàn.
     */
    async disputeClaim(user, bookingId, paymentId, input = {}) {
      if (user.role !== 'customer') throw forbidden();
      let label = '';
      let isRefund = false;
      await locked(user, bookingId, async (tx, b, m) => {
        const p = findPayment(m.payments, paymentId);
        label = `${b.serviceName} · mã ${b.code}`;
        isRefund = p.kind === 'refund';
        // Chiều ngược lại: cơ sở ghi "đã hoàn" nhưng khách không nhận được -> mở lại phiếu hoàn.
        if (isRefund) {
          const note = text(input.note, 300, 'note', { min: 3 });
          if (p.status !== 'confirmed') throw conflict('Giao dịch này không khiếu nại được.', undefined, 'not_disputable');
          if ((p.statusReason || '').startsWith(ADMIN_REJECT_PREFIX)) throw conflict('Quản trị viên đã quyết định khoản này.', undefined, 'dispute_closed');
          await model().setStatus({ id: p.id, status: 'pending', reason: note, actorUserId: user.id, at: now() }, tx);
          await audit(user.id, 'refund_dispute', bookingId, { amountVnd: p.amountVnd }, tx);
          return;
        }
        const reference = text(input.reference, 100, 'reference', { min: 4 });
        if (p.status !== 'rejected') throw conflict('Giao dịch này không khiếu nại được.', undefined, 'not_disputable');
        if ((p.statusReason || '').startsWith(ADMIN_REJECT_PREFIX)) throw conflict('Quản trị viên đã quyết định khoản này.', undefined, 'dispute_closed');
        if (m.payments.some((x) => x.status === 'pending' && x.kind !== 'refund')) {
          throw conflict('Đang có một khoản khác chờ đối chiếu.', undefined, 'claim_pending');
        }
        await model().setStatus({ id: p.id, status: 'pending', reason: p.statusReason, reference, actorUserId: user.id, at: now() }, tx);
        await audit(user.id, 'payment_dispute', bookingId, { amountVnd: p.amountVnd }, tx);
      });
      await notifier.guard(async () => {
        await notifier.send(await models.notifications.listUserIdsByRole('admin'),
          { type: NT.PAYMENT_DISPUTED, params: { label }, dedupeKey: `payment:${paymentId}:disputed:${now()}` }, { actorUserId: user.id });
      });
      if (!isRefund) await notifyProvider(NT.BOOKING_PAYMENT_CLAIMED, bookingId, user.id, `disputed:${paymentId}`);
      return this.summary(user, bookingId);
    },

    /** Cơ sở ghi nhận thu tại quầy. Không gửi số tiền = thu toàn bộ phần còn lại bằng tiền mặt. */
    async recordCash(user, bookingId, input = {}) {
      if (user.role !== 'provider') throw forbidden();
      const method = input.method || 'cash';
      if (!COUNTER_METHODS.includes(method)) throw validation('Hình thức thu không hợp lệ.', { method: 'Chọn tiền mặt, chuyển khoản hoặc thẻ.' });
      const reference = text(input.reference, 100, 'reference');
      const note = text(input.note, 300, 'note');
      await locked(user, bookingId, async (tx, b, m) => {
        assertCurrent(user, b);
        if (!PAYABLE.includes(b.status)) throw conflict('Lịch hẹn này không còn nhận thanh toán.', undefined, 'not_payable');
        if (m.payments.some((p) => p.status === 'pending' && p.kind !== 'refund')) {
          throw conflict('Hãy đối chiếu khoản khách đã báo chuyển trước.', undefined, 'claim_pending');
        }
        const left = m.totalVnd - m.paidVnd;
        if (left <= 0) throw conflict('Lịch này đã thu đủ tiền.', undefined, 'already_paid');
        const amountVnd = input.amountVnd === undefined || input.amountVnd === '' ? left : whole(input.amountVnd, 1, left, 'amountVnd', 'Số tiền thu');
        const kind = b.status === 'pending' && m.paidVnd < b.depositVnd ? 'deposit' : 'balance';
        await model().insert({ bookingId, kind, method, amountVnd, reference, note, providerId: b.providerId, actorUserId: user.id, createdAt: now() }, tx);
        await audit(user.id, 'payment_record', bookingId, { kind, method, amountVnd }, tx);
      });
      return this.summary(user, bookingId);
    },

    /** Hủy một phiếu thu ghi nhầm (giữ dòng, ghi lý do). */
    async voidPayment(user, bookingId, paymentId, input = {}) {
      if (user.role !== 'provider') throw forbidden();
      const reason = text(input.reason, 300, 'reason', { min: 3 });
      await locked(user, bookingId, async (tx, b, m) => {
        const p = findPayment(m.payments, paymentId);
        assertCollector(user, p, b);
        if (p.status !== 'confirmed' || p.kind === 'refund' || b.invoiceIssuedAt || !PAYABLE.includes(b.status) || m.payments.some((x) => x.kind === 'refund')) {
          throw conflict('Không thể hủy phiếu thu này.', undefined, 'not_voidable');
        }
        await model().setStatus({ id: p.id, status: 'void', reason, actorUserId: user.id, at: now() }, tx);
        await audit(user.id, 'payment_void', bookingId, { amountVnd: p.amountVnd }, tx);
      });
      return this.summary(user, bookingId);
    },

    /** Xác nhận đã trả tiền hoàn cho khách (cơ sở, hoặc admin khi cơ sở bị khóa). */
    async markRefunded(user, bookingId, paymentId, input = {}) {
      if (user.role !== 'provider' && user.role !== 'admin') throw forbidden();
      const method = input.method || 'cash';
      if (!COUNTER_METHODS.includes(method)) throw validation('Hình thức hoàn không hợp lệ.', { method: 'Chọn tiền mặt, chuyển khoản hoặc thẻ.' });
      const reference = text(input.reference, 100, 'reference');
      let refundedBy = null;
      await locked(user, bookingId, async (tx, b, m) => {
        const p = findPayment(m.payments, paymentId);
        refundedBy = p.branchName;
        if (user.role === 'provider') assertCollector(user, p, b);
        if (p.kind !== 'refund' || p.status !== 'pending') throw conflict('Giao dịch này đã được xử lý.', undefined, 'already_decided');
        // Phiếu khách đã báo chưa nhận: cơ sở phải có mã giao dịch; admin chốt thì không khiếu nại lại được.
        const disputed = Boolean(p.statusReason);
        if (disputed && user.role === 'provider' && (reference || '').length < 4) {
          throw validation('Khách báo chưa nhận được: nhập mã giao dịch hoặc số phiếu chi.', { reference: 'Nhập từ 4 đến 100 ký tự.' });
        }
        const reason = disputed && user.role === 'admin' ? `${ADMIN_REJECT_PREFIX}đã xác nhận cơ sở hoàn tiền` : null;
        await model().setStatus({ id: p.id, status: 'confirmed', reason, method, reference, actorUserId: user.id, at: now() }, tx);
        await audit(user.id, 'payment_refund', bookingId, { amountVnd: p.amountVnd, method }, tx);
      });
      await notifyCustomer(NT.BOOKING_REFUND_DONE, bookingId, user.id, `refunded:${paymentId}:${now()}`, refundedBy);
      return this.summary(user, bookingId);
    },

    async addCharge(user, bookingId, input = {}) {
      if (user.role !== 'provider') throw forbidden();
      const { category } = input;
      if (!CHARGE_CATEGORIES.includes(category)) throw validation('Loại phí không hợp lệ.', { category: 'Chọn loại phí.' });
      const description = text(input.description, 150, 'description', { min: 2 });
      const quantity = whole(input.quantity ?? 1, 1, 999, 'quantity', 'Số lượng');
      const unitPriceVnd = whole(input.unitPriceVnd, 1, 100000000, 'unitPriceVnd', 'Đơn giá');
      const consent = category === 'discount' ? null : input.consent;
      if (category !== 'discount' && consent !== 'in_person' && consent !== 'phone') {
        throw validation('Ghi rõ cách khách đã đồng ý.', { consent: 'Chọn trực tiếp hoặc qua điện thoại.' });
      }
      await locked(user, bookingId, async (tx, b, m) => {
        assertCurrent(user, b);
        if (!canCharge(b)) throw conflict('Chỉ thêm phí cho lịch đã xác nhận, từ ngày hẹn, trước khi gửi phiếu thanh toán.', undefined, 'charges_locked');
        const next = m.totalVnd + (category === 'discount' ? -1 : 1) * quantity * unitPriceVnd;
        if (next < 0 || next > MAX_TOTAL) throw validation('Tổng tiền sau khi thêm không hợp lệ.', { unitPriceVnd: 'Kiểm tra lại số tiền.' });
        await model().insertCharge({ bookingId, category, description, quantity, unitPriceVnd, consent, actorUserId: user.id, createdAt: now() }, tx);
        await audit(user.id, 'charge_add', bookingId, { category, amountVnd: quantity * unitPriceVnd }, tx);
      });
      const result = await this.summary(user, bookingId);
      await notifier.guard(async () => {
        const ctx = await models.bookings.getNotificationContext(bookingId);
        if (ctx) await notifier.send([ctx.ownerId], { type: NT.CHARGE_ADDED, params: { label: `${ctx.serviceName} · ${description}` }, dedupeKey: `booking:${bookingId}:charge:${result.charges.length}` }, { actorUserId: user.id });
      });
      return result;
    },

    /** Đơn thuốc nhìn từ quầy: chỉ tên, đơn vị, số lượng và giá; không lộ bệnh án hay liều dùng. */
    async dispensable(user, bookingId) {
      if (user.role !== 'provider') throw forbidden();
      const b = await loadOwned(user, bookingId);
      assertCurrent(user, b);
      const [rx, charges, drugs] = await Promise.all([
        models.clinical.listPrescription(bookingId), model().listCharges(bookingId), models.drugs.list(user.providerId)
      ]);
      return { items: rx.map((r, index) => dispenseLine(r, index, charges, drugs)) };
    },

    /** Thêm một lượt các thuốc khách mua tại cơ sở. Tên và đơn vị lấy từ đơn, không nhận từ trình duyệt. */
    async dispense(user, bookingId, input = {}) {
      if (user.role !== 'provider') throw forbidden();
      const { consent } = input;
      if (consent !== 'in_person' && consent !== 'phone') throw validation('Ghi rõ cách khách đã đồng ý.', { consent: 'Chọn trực tiếp hoặc qua điện thoại.' });
      const picked = Array.isArray(input.items) ? input.items : [];
      if (!picked.length || picked.length > 30) throw validation('Chọn ít nhất một thuốc.', { items: 'Chọn thuốc khách mua.' });
      await locked(user, bookingId, async (tx, b, m) => {
        assertCurrent(user, b);
        if (!canCharge(b)) throw conflict('Chỉ thêm phí cho lịch đã xác nhận, từ ngày hẹn, trước khi gửi phiếu thanh toán.', undefined, 'charges_locked');
        const rx = await models.clinical.listPrescription(bookingId, tx);
        const charges = [...m.charges];
        let total = m.totalVnd;
        for (const x of picked) {
          const r = rx[Number(x?.index)];
          if (!r || r.drugName !== x.drugName) throw conflict('Đơn thuốc vừa thay đổi, hãy tải lại.', undefined, 'prescription_changed');
          const description = chargeName(r);
          if (charges.some((c) => !c.voidedAt && c.category === 'medicine' && c.description === description)) {
            throw conflict(`"${description}" đã được thêm vào thanh toán.`, undefined, 'already_added');
          }
          const quantity = whole(x.quantity, 1, r.quantity || 999, 'quantity', 'Số lượng');
          const unitPriceVnd = whole(x.unitPriceVnd, 1, 100000000, 'unitPriceVnd', 'Đơn giá');
          total += quantity * unitPriceVnd;
          if (total > MAX_TOTAL) throw validation('Tổng tiền sau khi thêm không hợp lệ.', { unitPriceVnd: 'Kiểm tra lại số tiền.' });
          const charge = { category: 'medicine', description, quantity, unitPriceVnd, consent };
          await model().insertCharge({ bookingId, ...charge, actorUserId: user.id, createdAt: now() }, tx);
          charges.push(charge);
          await audit(user.id, 'charge_add', bookingId, { category: 'medicine', amountVnd: quantity * unitPriceVnd }, tx);
        }
      });
      const result = await this.summary(user, bookingId);
      await notifier.guard(async () => {
        const ctx = await models.bookings.getNotificationContext(bookingId);
        if (ctx) await notifier.send([ctx.ownerId], { type: NT.CHARGE_ADDED, params: { label: `${ctx.serviceName} · ${picked.length} loại thuốc` }, dedupeKey: `booking:${bookingId}:charge:${result.charges.length}` }, { actorUserId: user.id });
      });
      return result;
    },

    async voidCharge(user, bookingId, chargeId, input = {}) {
      if (user.role !== 'provider') throw forbidden();
      const reason = text(input.reason, 300, 'reason', { min: 3 });
      await locked(user, bookingId, async (tx, b, m) => {
        assertCurrent(user, b);
        if (!canCharge(b)) throw conflict('Phí của lịch này đã khóa.', undefined, 'charges_locked');
        const c = m.charges.find((x) => x.id === String(chargeId).toLowerCase() && !x.voidedAt);
        if (!c) throw notFound('Không tìm thấy dòng phí này.');
        if (totalDue(b.priceVnd, m.charges.filter((x) => x !== c)) < 0) throw conflict('Hãy hủy dòng giảm giá trước.', undefined, 'negative_total');
        await model().voidCharge(c.id, reason, now(), tx);
        await audit(user.id, 'charge_void', bookingId, { chargeId: c.id }, tx);
      });
      return this.summary(user, bookingId);
    },

    /** Cơ sở phát hành phiếu thanh toán và gửi thông báo cho khách. Gọi lại không tạo thêm. */
    async issueInvoice(user, bookingId) {
      if (user.role !== 'provider') throw forbidden();
      const issued = await locked(user, bookingId, async (tx, b, m) => {
        assertCurrent(user, b);
        if (b.invoiceIssuedAt) return false;
        if (b.status !== 'completed') throw conflict('Hãy bấm Hoàn tất lịch trước khi gửi phiếu thanh toán.', undefined, 'not_completed');
        if (m.paidVnd <= 0 || m.paidVnd < m.totalVnd || m.payments.some((p) => p.status === 'pending' && p.kind !== 'refund')) {
          throw conflict('Khách chưa thanh toán đủ nên chưa thể gửi phiếu thanh toán.', undefined, 'not_fully_paid');
        }
        await model().markInvoiceIssued(bookingId, now(), tx);
        await audit(user.id, 'invoice_issue', bookingId, { totalVnd: m.totalVnd }, tx);
        return true;
      });
      if (issued) await notifyCustomer(NT.BOOKING_INVOICE_ISSUED, bookingId, user.id);
      return this.summary(user, bookingId);
    },

    /** Cơ sở chỉ được xác nhận khi đã NHẬN đủ tiền cọc. */
    async assertDepositPaid(bookingId, tx) {
      if (!model()) return;
      const b = await model().context(bookingId, tx);
      if (b && b.depositVnd > 0 && netPaid(await model().list(bookingId, tx)) < b.depositVnd) {
        throw conflict('Chưa nhận đủ tiền cọc nên chưa thể xác nhận lịch.', undefined, 'deposit_required');
      }
    }
  };
}

module.exports = { createPaymentService };
