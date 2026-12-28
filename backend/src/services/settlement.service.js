'use strict';
const { notFound, conflict, validation, forbidden } = require('../utils/errors');
const { plannedTransfers } = require('../utils/settlements');
const { netPaid, totalDue, offsetMinutes } = require('../utils/payments');
const { formatWhen, NOTIFICATION_TYPES: NT } = require('../utils/notification-types');
const { createSafeNotifier } = require('../utils/safe-notifier');
const { isUuid } = require('../utils/validators');

/** Phiếu chuyển tiền thu hộ: pending -> sent -> received; "chưa nhận được" đưa phiếu về pending. */
function createSettlementService({ models, config, clock = () => new Date(), logger = null, notificationService = null }) {
  const notifier = createSafeNotifier({ models, notificationService });
  const model = () => models.settlements;
  const now = () => clock().toISOString();

  async function notify(type, providerId, bookingId, dedupe) {
    await notifier.guard(async () => {
      const ctx = await models.bookings.getNotificationContext(bookingId);
      if (!ctx) return;
      await notifier.send(await models.notifications.listUserIdsByProvider(providerId, ['provider']), {
        type,
        params: {
          audience: 'provider', bookingId: ctx.id, serviceName: ctx.serviceName,
          providerName: ctx.providerName || '', whenText: formatWhen(ctx.date, ctx.time),
          ...(ctx.petName ? { petName: ctx.petName } : {})
        },
        dedupeKey: `transfer:${dedupe}`
      }, {});
    });
  }

  /** Đưa các phiếu "chờ chuyển" của một lịch về đúng số. Gọi trong transaction đã khóa dòng lịch. */
  async function apply(bookingId, tx) {
    const b = await models.payments.context(bookingId, tx, true);
    if (!b) return [];
    const payments = await models.payments.list(bookingId, tx);
    const transfers = await model().listByBooking(bookingId, tx);
    const plan = plannedTransfers({
      status: b.status, performerId: b.providerId, payments, transfers,
      totalVnd: totalDue(b.priceVnd, await models.payments.listCharges(bookingId, tx))
    });
    const same = (a, c) => a.fromProviderId === c.fromProviderId && a.toProviderId === c.toProviderId;
    for (const t of transfers.filter((x) => x.status === 'pending')) {
      const want = plan.find((p) => same(p, t));
      if (!want) await model().update({ ...t, status: 'cancelled' }, tx);
      else if (want.amountVnd !== t.amountVnd) await model().update({ ...t, amountVnd: want.amountVnd }, tx);
    }
    const created = [];
    for (const p of plan) {
      if (transfers.some((t) => t.status === 'pending' && same(p, t))) continue;
      const id = await model().insert({ bookingId, ...p, createdAt: now() }, tx);
      await models.audit.log({ actorUserId: null, action: 'transfer_create', targetType: 'booking', targetId: bookingId, detail: JSON.stringify(p) }, tx);
      created.push({ id, ...p });
    }
    return created;
  }

  async function sync(bookingId) {
    if (!model() || !models.payments) return;
    try {
      const created = await models.transaction((tx) => apply(bookingId, tx));
      for (const t of created) {
        await notify(NT.TRANSFER_CREATED, t.fromProviderId, bookingId, `${t.id}:created:from`);
        await notify(NT.TRANSFER_CREATED, t.toProviderId, bookingId, `${t.id}:created:to`);
      }
    } catch (_) {
      logger?.warn?.('settlement_sync_failed');
    }
  }

  const requireBranch = (user) => { if (user.role !== 'provider' || !user.providerId) throw forbidden(); };

  /** Khóa dòng lịch, đọc lại phiếu, kiểm đúng bên và đúng trạng thái rồi mới đổi. */
  async function transition(user, id, side, from, work) {
    requireBranch(user);
    const missing = () => notFound('Không tìm thấy phiếu chuyển tiền này.');
    const found = isUuid(id) ? await model().get(id) : null;
    if (!found || found[side] !== user.providerId) throw missing();
    return models.transaction(async (tx) => {
      await models.payments.context(found.bookingId, tx, true);
      const t = await model().get(id, tx);
      if (t.status !== from) throw conflict('Phiếu này đã được xử lý.', undefined, 'already_decided');
      await work(t, tx);
      await models.audit.log({ actorUserId: user.id, action: `transfer_${side === 'toProviderId' ? 'receive' : 'send'}`, targetType: 'booking', targetId: t.bookingId, detail: JSON.stringify({ transferId: t.id, amountVnd: t.amountVnd }) }, tx);
      return t;
    });
  }

  return {
    sync,

    async send(user, id, input = {}) {
      requireBranch(user);
      const method = input.method || 'transfer';
      if (method !== 'cash' && method !== 'transfer') throw validation('Hình thức chuyển không hợp lệ.', { method: 'Chọn tiền mặt hoặc chuyển khoản.' });
      const reference = String(input.reference || '').trim();
      if (reference.length > 100) throw validation('Mã giao dịch tối đa 100 ký tự.', { reference: 'Tối đa 100 ký tự.' });
      const found = isUuid(id) ? await model().get(id) : null;
      if (found && found.fromProviderId === user.providerId) await sync(found.bookingId);
      const t = await transition(user, id, 'fromProviderId', 'pending', async (row, tx) => {
        // Số tiền bên gửi nhìn thấy phải còn đúng tại thời điểm bấm.
        if (input.amountVnd !== undefined && Number(input.amountVnd) !== row.amountVnd) {
          throw conflict('Số tiền của phiếu vừa thay đổi, hãy tải lại.', undefined, 'amount_changed');
        }
        await model().update({ ...row, status: 'sent', method, reference: reference || null, rejectReason: null, sentAt: now() }, tx);
      });
      await notify(NT.TRANSFER_SENT, t.toProviderId, t.bookingId, `${t.id}:sent:${now()}`);
      return { ok: true };
    },

    async receive(user, id) {
      const t = await transition(user, id, 'toProviderId', 'sent', (row, tx) => model().update({ ...row, status: 'received', receivedAt: now() }, tx));
      await notify(NT.TRANSFER_RECEIVED, t.fromProviderId, t.bookingId, `${t.id}:received`);
      await sync(t.bookingId);
      return { ok: true };
    },

    async notReceived(user, id, input = {}) {
      const reason = String(input.reason || '').trim();
      if (reason.length < 3 || reason.length > 300) throw validation('Nhập lý do từ 3 đến 300 ký tự.', { reason: 'Nhập lý do từ 3 đến 300 ký tự.' });
      const t = await transition(user, id, 'toProviderId', 'sent', async (row, tx) => {
        for (const other of await model().listByBooking(row.bookingId, tx)) {
          if (other.status === 'pending' && other.fromProviderId === row.fromProviderId && other.toProviderId === row.toProviderId) {
            await model().update({ ...other, status: 'cancelled' }, tx);
          }
        }
        await model().update({ ...row, status: 'pending', rejectReason: reason, sentAt: null }, tx);
      });
      await notify(NT.TRANSFER_NOT_RECEIVED, t.fromProviderId, t.bookingId, `${t.id}:rejected:${now()}`);
      await sync(t.bookingId);
      return { ok: true };
    },

    /** Số liệu đối soát của một chi nhánh trong khoảng ngày [from, to] (theo giờ dự án). */
    async overview(user, query = {}) {
      requireBranch(user);
      const me = user.providerId;
      for (const bookingId of await model().syncCandidates(me)) await sync(bookingId);
      const ymd = /^\d{4}-\d{2}-\d{2}$/;
      const from = ymd.test(query.from) ? query.from : '0000-01-01';
      const to = ymd.test(query.to) ? query.to : '9999-12-31';
      const offset = offsetMinutes(config.timezone, clock()) * 60000;
      const inRange = (at, start = from) => { const day = new Date(Date.parse(at) + offset).toISOString().slice(0, 10); return day >= start && day <= to; };
      const sum = (rows) => rows.reduce((n, r) => n + r.amountVnd, 0);
      const all = await model().listByProvider(me);
      const out = all.filter((t) => t.fromProviderId === me);
      const inn = all.filter((t) => t.toProviderId === me);
      const money = await models.payments.money({ providerId: me, offsetMinutes: offset / 60000 });
      const collectedVnd = money.collected.filter((r) => r.day >= from && r.day <= to).reduce((n, r) => n + r.total, 0);
      // Chỉ tiền bên nhận đã xác nhận mới đổi "tiền thực giữ", nên cộng toàn chuỗi luôn triệt tiêu.
      const transferredOutVnd = sum(out.filter((t) => t.status === 'received' && inRange(t.receivedAt)));
      const transferredInVnd = sum(inn.filter((t) => t.status === 'received' && inRange(t.receivedAt)));
      return {
        payableVnd: sum(out.filter((t) => t.status === 'pending')),
        receivableVnd: sum(inn.filter((t) => t.status === 'pending' || t.status === 'sent')),
        inTransitOutVnd: sum(out.filter((t) => t.status === 'sent')),
        collectedVnd, transferredOutVnd, transferredInVnd,
        heldVnd: collectedVnd - transferredOutVnd + transferredInVnd,
        // Lũy kế từ đầu tới hết ngày `to`.
        balanceVnd: money.collected.filter((r) => r.day <= to).reduce((n, r) => n + r.total, 0)
          - sum(out.filter((t) => t.status === 'received' && inRange(t.receivedAt, '0000-01-01')))
          + sum(inn.filter((t) => t.status === 'received' && inRange(t.receivedAt, '0000-01-01'))),
        items: all.map(({ fromProviderId, toProviderId: _t, ...t }) => ({ ...t, direction: fromProviderId === me ? 'out' : 'in' })),
        moved: await model().movedCollections(me)
      };
    },

    /** Báo giá trước khi khách xác nhận chuyển chi nhánh. */
    async transferQuote(user, bookingId, query = {}) {
      if (user.role !== 'customer') throw forbidden();
      const b = await models.payments.context(bookingId);
      if (!b || b.ownerId !== user.id) throw notFound('Không tìm thấy lịch hẹn này.');
      const service = await models.payments.serviceQuote(String(query.serviceId || ''));
      if (!service) throw notFound('Dịch vụ đã chọn không còn khả dụng.');
      const units = Number(query.units);
      const newPriceVnd = service.priceVnd * (Number.isInteger(units) && units >= 1 && units <= 30 ? units : 1);
      const paidVnd = netPaid(await models.payments.list(bookingId));
      const soon = b.status === 'confirmed' && Date.parse(`${b.date}T${b.time}:00Z`) - clock().getTime() - offsetMinutes(config.timezone, clock()) * 60000 < 24 * 3600000;
      const depositVnd = soon || b.forfeitLocked ? Math.min(b.depositVnd, newPriceVnd) : Math.round(newPriceVnd * service.depositPercent / 100);
      return { newPriceVnd, paidVnd, remainingVnd: Math.max(0, newPriceVnd - paidVnd), refundVnd: Math.max(0, paidVnd - newPriceVnd), depositVnd };
    }
  };
}

module.exports = { createSettlementService };
