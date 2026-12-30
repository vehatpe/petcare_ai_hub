'use strict';
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { notFound, conflict, validation, forbidden } = require('../utils/errors');
const { minutesUntil } = require('../utils/booking-state');
const { nowInTz, isValidYmd, addDays } = require('../utils/time');
const { isUuid, normalizePhone, validatePet } = require('../utils/validators');
const { TIME_SLOTS } = require('../utils/time-slots');
const { isSlotOpen, toScheduleCheck } = require('../utils/schedule');
const { heldAmount, totalDue, refundParts } = require('../utils/payments');
const { NOTIFICATION_TYPES: NT } = require('../utils/notification-types');
const { createSafeNotifier } = require('../utils/safe-notifier');
const { requireCheckin } = require('../utils/visit-guards');

const HOUR = 60;
/** Lịch bỏ quá hạn mà đang giữ tiền: chờ admin tới mốc này, sau đó hoàn đủ để tiền không bị kẹt. */
const OVERDUE_DECIDE_LIMIT = 240 * HOUR;
const DAY_MS = 24 * 3600000;
const REASONS = {
  unattended: 'Quá 72 giờ không được cơ sở xử lý',
  declined: 'Bạn không đồng ý giờ mới cơ sở đề xuất'
};

const text = (v, min, max, field) => {
  const s = typeof v === 'string' ? v.trim() : '';
  if (s.length < min || s.length > max) {
    const msg = min ? `Nhập từ ${min} đến ${max} ký tự.` : `Tối đa ${max} ký tự.`;
    throw validation(msg, { [field]: msg });
  }
  return s || null;
};
const money = (v, max, field) => {
  const n = v === undefined || v === '' || v === null ? 0 : Number(v);
  if (!Number.isInteger(n) || n < 0 || n > max) throw validation('Số tiền không hợp lệ.', { [field]: `Nhập số từ 0 đến ${max}.` });
  return n;
};

/** Tiếp đón, lịch quá giờ, đề xuất đổi giờ, xin đổi ca, khiếu nại, đánh giá và đặt lịch tại quầy. */
function createCareService({ models, config, clock = () => new Date(), notificationService = null, bookingService, paymentService, petService, logger = null }) {
  const notifier = createSafeNotifier({ models, notificationService });
  const care = () => models.care;
  const now = () => clock().toISOString();
  const today = () => nowInTz(clock(), config.timezone).date;
  const until = (date, time) => minutesUntil(date, time, clock, config.timezone);

  const audit = (actorUserId, action, targetId, detail = {}, tx) => models.audit.log({ actorUserId, action, targetType: 'booking', targetId, detail: JSON.stringify(detail) }, tx);

  /** to: 'customer' | 'provider' | 'admin'. */
  async function tell(to, type, b, dedupe, actorUserId = null) {
    await notifier.guard(async () => {
      let ids = [b.ownerId];
      if (to === 'provider') ids = await models.notifications.listUserIdsByProvider(b.providerId, ['provider']);
      if (to === 'admin') ids = await models.notifications.listUserIdsByRole('admin');
      await notifier.send(ids, { type, params: { label: `${b.serviceName} · mã ${b.code}` }, dedupeKey: `care:${b.id}:${dedupe}` }, { actorUserId });
    });
  }

  async function owned(user, bookingId, tx) {
    const b = isUuid(bookingId) ? await care().state(bookingId, tx) : null;
    const ok = b && (user.role === 'customer' ? b.ownerId === user.id : user.role === 'provider' ? b.providerId === user.providerId : user.role === 'vet' ? b.vetId === user.id : false);
    if (!ok) throw notFound('Không tìm thấy lịch hẹn này.');
    return b;
  }

  const locked = (work) => models.transaction(async (tx) => {
    if (!(await models.schedule.acquireIntegrityLock(tx))) throw conflict('Hệ thống đang bận, vui lòng thử lại.', undefined, 'busy');
    return work(tx);
  });

  const pendingProposal = async (bookingId, tx) => (await care().listProposals(bookingId, tx)).find((p) => p.status === 'pending') || null;

  /** Hệ thống hoặc khách từ chối đề xuất: hủy và hoàn đủ (cancelledBy = system). */
  async function systemCancel(b, reason, actorUserId = null) {
    const done = await locked(async (tx) => {
      const cur = await care().state(b.id, tx);
      if (!cur || !['pending', 'confirmed'].includes(cur.status) || cur.checkedInAt) return false;
      const row = await models.bookings.transition(tx, b.id, { from: cur.status, to: 'cancelled', fields: { cancelledAt: now(), cancelledBy: 'system', cancelReason: reason } });
      if (!row) return false;
      for (const p of await care().listProposals(b.id, tx)) if (p.status === 'pending') await care().closeProposal({ id: p.id, status: 'cancelled', at: now() }, tx);
      await audit(actorUserId, 'booking_system_cancel', b.id, { reason }, tx);
      return true;
    });
    if (done) await paymentService.settleQuietly(b.id);
    return done;
  }

  /* ---------- Check-in ---------- */
  async function checkIn(user, id, input = {}) {
    if (user.role !== 'provider') throw forbidden();
    const items = text(input.items || '', 0, 500, 'items');
    const note = text(input.note || '', 0, 500, 'note');
    const b = await locked(async (tx) => {
      const cur = await owned(user, id, tx);
      if (cur.status !== 'confirmed') throw conflict('Chỉ check-in lịch đã xác nhận.', undefined, 'invalid_transition');
      if (cur.checkedInAt) throw conflict('Lịch này đã check-in.', undefined, 'checked_in');
      if (until(cur.date, cur.time) > 60) throw conflict('Chỉ check-in từ 60 phút trước giờ hẹn.', undefined, 'too_early');
      await care().setCheckIn({ bookingId: id, at: now(), by: user.id, items, note }, tx);
      // Khách đến theo giờ cũ: đề xuất đổi giờ không còn ý nghĩa.
      const p = await pendingProposal(id, tx);
      if (p) await care().closeProposal({ id: p.id, status: 'cancelled', at: now() }, tx);
      await audit(user.id, 'booking_check_in', id, {}, tx);
      return cur;
    });
    await tell('customer', NT.VISIT_CHECKED_IN, b, `checkin:${now()}`, user.id);
    return care().state(id);
  }

  async function undoCheckIn(user, id) {
    if (user.role !== 'provider') throw forbidden();
    await locked(async (tx) => {
      const cur = await owned(user, id, tx);
      if (!cur.checkedInAt || cur.status !== 'confirmed') throw conflict('Lịch này không thể hoàn tác check-in.', undefined, 'invalid_transition');
      if (clock().getTime() - Date.parse(cur.checkedInAt) > 15 * 60000) throw conflict('Đã quá 15 phút nên không thể hoàn tác.', undefined, 'undo_expired');
      if (await models.health.hasClinicalRecord(id, tx)) throw conflict('Lịch đã có bệnh án, không thể hoàn tác.', undefined, 'already_recorded');
      await care().setCheckIn({ bookingId: id, at: null, by: null, items: null, note: null }, tx);
      await audit(user.id, 'booking_check_in_undo', id, {}, tx);
    });
    return care().state(id);
  }

  /** Số tiền khách đã trả (hoặc đang báo đã chuyển) cho lịch này. */
  async function moneyAtStake(bookingId, tx) {
    if (!models.payments) return 0;
    const payments = await models.payments.list(bookingId, tx);
    const claimed = payments.filter((p) => p.kind !== 'refund' && p.status === 'pending').reduce((n, p) => n + p.amountVnd, 0);
    return Math.max(0, heldAmount(payments)) + claimed;
  }

  const isAbandoned = (b) => Boolean(b) && b.status === 'confirmed' && b.checkinRequired && !b.checkedInAt && -until(b.date, b.time) >= 72 * HOUR;

  async function listOverdue(user) {
    if (user.role !== 'admin') throw forbidden();
    const items = [];
    if (requireCheckin(config)) {
      for (const b of await care().listUnattended(today())) {
        const heldVnd = isAbandoned(b) ? await moneyAtStake(b.id) : 0;
        if (heldVnd > 0) items.push({ bookingId: b.id, code: b.code, serviceName: b.serviceName, petName: b.petName, date: b.date, time: b.time, heldVnd });
      }
    }
    return { items };
  }

  /** Admin quyết định tiền của lịch bị bỏ: khách vắng mặt (mất cọc) hoặc cơ sở không phục vụ (hoàn đủ). */
  async function decideOverdue(user, id, input = {}) {
    if (user.role !== 'admin') throw forbidden();
    const { decision } = input;
    if (decision !== 'no_show' && decision !== 'refund') throw validation('Lựa chọn không hợp lệ.', { decision: 'Chọn vắng mặt hoặc hoàn đủ.' });
    const note = text(input.note, 3, 300, 'note');
    const b = await locked(async (tx) => {
      const cur = isUuid(id) ? await care().state(id, tx) : null;
      if (!cur) throw notFound('Không tìm thấy lịch hẹn này.');
      if (!requireCheckin(config) || !isAbandoned(cur)) throw conflict('Lịch này không còn chờ quyết định.', undefined, 'invalid_transition');
      if (decision === 'no_show' && await models.health.hasClinicalRecord(id, tx)) throw conflict('Lịch đã có bệnh án, không thể ghi vắng mặt.', undefined, 'already_recorded');
      const to = decision === 'no_show' ? 'no_show' : 'cancelled';
      const fields = to === 'no_show' ? { noShowAt: now() } : { cancelledAt: now(), cancelledBy: 'system', cancelReason: REASONS.unattended };
      const row = await models.bookings.transition(tx, cur.id, { from: 'confirmed', to, fields });
      if (!row) throw conflict('Lịch hẹn đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
      await audit(user.id, 'overdue_decision', cur.id, { decision, note }, tx);
      return cur;
    });
    await paymentService.settleQuietly(b.id);
    const type = decision === 'no_show' ? NT.VISIT_MARKED_NO_SHOW : NT.VISIT_CANCELLED_OVERDUE;
    await tell('customer', type, b, `overdue-decision:${decision}`, user.id);
    await tell('provider', type, b, `overdue-decision-provider:${decision}`, user.id);
    return { ok: true };
  }

  /* ---------- Tác vụ nền ---------- */
  async function runOverdue() {
    const result = { reminded: 0, cancelled: 0, expired: 0, escalated: 0 };
    for (const p of await care().listPendingProposals()) {
      const b = await care().state(p.bookingId);
      if (!b || until(b.date, b.time) > 0) continue;
      // Không trả lời: chỉ đề xuất hết hạn, lịch cũ giữ nguyên để cơ sở tự xử lý.
      await care().closeProposal({ id: p.id, status: 'expired', at: now() });
      await audit(null, 'proposal_expired', b.id);
      await tell('provider', NT.PROPOSAL_EXPIRED, b, `proposal:${p.id}:expired`);
      result.expired += 1;
    }
    if (requireCheckin(config)) {
      for (const b of await care().listUnattended(today())) {
        const late = -until(b.date, b.time);
        if (late < 2 * HOUR) continue;
        if (late >= 72 * HOUR) {
          // Không tự quyết tiền cọc: khách có thể đã không đến mà cơ sở quên bấm "Vắng mặt".
          if (late < OVERDUE_DECIDE_LIMIT && await moneyAtStake(b.id)) {
            await tell('admin', NT.VISIT_OVERDUE_ADMIN, b, `overdue-decide:${b.date}:${b.time}`);
            continue;
          }
          if (await systemCancel(b, REASONS.unattended)) {
            await tell('customer', NT.VISIT_CANCELLED_OVERDUE, b, 'unattended');
            await tell('provider', NT.VISIT_CANCELLED_OVERDUE, b, 'unattended-provider');
            result.cancelled += 1;
          }
          continue;
        }
        const stage = late >= 48 * HOUR ? 48 : late >= 24 * HOUR ? 24 : 2;
        await tell('provider', NT.VISIT_OVERDUE, b, `overdue:${b.date}:${b.time}:${stage}`);
        if (stage === 48) await tell('admin', NT.VISIT_OVERDUE_ADMIN, b, `overdue-admin:${b.date}:${b.time}`);
        result.reminded += 1;
      }
    }
    // Đã tiếp nhận mà chưa hoàn tất: chỉ nhắc, mỗi ngày một lần.
    for (const b of await care().listInProgress()) {
      if ((b.checkoutDate || b.date) < today()) await tell('provider', NT.VISIT_UNFINISHED, b, `unfinished:${today()}`);
    }
    for (const c of await care().listComplaints()) {
      if (c.status === 'open' && clock().getTime() - Date.parse(c.createdAt) > 3 * DAY_MS) {
        await care().updateComplaint({ ...c, status: 'escalated' });
        await tell('admin', NT.COMPLAINT_ESCALATED, { ...c, id: c.bookingId }, `complaint:${c.id}:escalated`);
        result.escalated += 1;
      }
    }
    return result;
  }

  /* ---------- Đề xuất đổi giờ ---------- */
  async function propose(user, id, input = {}) {
    if (user.role !== 'provider') throw forbidden();
    const date = String(input.date || '');
    const time = String(input.time || '');
    if (!isValidYmd(date) || !TIME_SLOTS.includes(time)) throw validation('Chọn ngày và khung giờ hợp lệ.', { time: 'Chọn khung giờ.' });
    const reason = text(input.reason, 3, 300, 'reason');
    if (until(date, time) < 2 * HOUR || date > addDays(today(), config.booking?.maxAdvanceDays || 90)) throw validation('Giờ mới phải cách hiện tại ít nhất 2 giờ.', { date: 'Chọn giờ khác.' });
    const b = await locked(async (tx) => {
      const cur = await owned(user, id, tx);
      if (!['pending', 'confirmed'].includes(cur.status) || cur.checkedInAt) throw conflict('Lịch này không còn đổi giờ được.', undefined, 'invalid_transition');
      if (cur.checkoutDate || cur.stayHours) throw conflict('Lịch lưu trú chưa hỗ trợ đề xuất đổi giờ.', undefined, 'stay_not_supported');
      if (until(cur.date, cur.time) < 2 * HOUR) throw conflict('Chỉ đề xuất khi còn ít nhất 2 giờ trước giờ hẹn cũ.', undefined, 'too_late');
      if (date === cur.date && time === cur.time) throw validation('Giờ mới phải khác giờ cũ.', { time: 'Chọn giờ khác.' });
      if (await pendingProposal(id, tx)) throw conflict('Đang có một đề xuất chờ khách trả lời.', undefined, 'proposal_pending');
      if (!isSlotOpen(toScheduleCheck(await models.schedule.getForProvider(cur.providerId, date, tx)), date, time)) {
        throw conflict('Cơ sở không nhận lịch vào khung giờ này.', { time: 'Chọn giờ khác.' }, 'slot_closed');
      }
      const service = await models.catalog.getService(cur.serviceId);
      const used = (await models.bookings.usedBySlot(cur.serviceId, date, id))[time] || { count: 0 };
      const held = await care().held({ serviceId: cur.serviceId, date, time, excludeId: id }, tx);
      if (service?.slotCapacity && used.count + held.count >= service.slotCapacity) throw conflict('Khung giờ này đã đủ chỗ.', { time: 'Chọn giờ khác.' }, 'full');
      await care().insertProposal({ bookingId: id, date, time, reason, createdAt: now() }, tx);
      await audit(user.id, 'proposal_create', id, { date, time }, tx);
      return cur;
    });
    await tell('customer', NT.PROPOSAL_CREATED, b, `proposal:${now()}`, user.id);
    return { ok: true };
  }

  async function answerProposal(user, proposalId, input = {}) {
    if (user.role !== 'customer') throw forbidden();
    const p = isUuid(proposalId) ? await care().getProposal(proposalId) : null;
    if (!p) throw notFound('Không tìm thấy đề xuất.');
    const b = await owned(user, p.bookingId);
    if (p.status !== 'pending') throw conflict('Đề xuất này đã được xử lý.', undefined, 'already_decided');
    if (until(b.date, b.time) <= 0) throw conflict('Đề xuất đã hết hạn.', undefined, 'proposal_expired');
    if (input.accept !== true && input.accept !== 'true') {
      await care().closeProposal({ id: p.id, status: 'declined', at: now() });
      await systemCancel(b, REASONS.declined, user.id);
    } else {
      const { needsVet } = await bookingService.applyProposal({ booking: b, date: p.date, time: p.time, proposalId: p.id });
      if (needsVet) await tell('provider', NT.VET_NEEDED, b, `proposal:${p.id}:vet-needed`, user.id);
    }
    await tell('provider', NT.PROPOSAL_ANSWERED, b, `proposal:${p.id}:answered`, user.id);
    return { ok: true };
  }

  /* ---------- Bác sĩ xin đổi ca ---------- */
  async function swapVet(user, id, input = {}) {
    if (user.role !== 'vet') throw forbidden();
    const reason = text(input.reason, 3, 300, 'reason');
    const b = await owned(user, id);
    if (!['pending', 'confirmed'].includes(b.status) || b.checkedInAt || until(b.date, b.time) <= 0) throw conflict('Chỉ xin đổi ca trước giờ hẹn.', undefined, 'invalid_transition');
    await audit(user.id, 'vet_swap_request', id, { reason });
    let replacement = null;
    try {
      replacement = (await bookingService.assignableVets(b.providerId, id)).find((v) => v.canAssign && v.vetId !== user.id) || null;
      if (replacement) await bookingService.assignVet(b.providerId, user.id, id, { vetId: replacement.vetId });
    } catch (_) {
      logger?.warn?.('vet_swap_failed');
      replacement = null;
    }
    if (!replacement) await tell('provider', NT.VET_SWAP_UNRESOLVED, b, `swap:${user.id}`, user.id);
    return { reassigned: Boolean(replacement), vetName: replacement ? replacement.fullName : null };
  }

  /* ---------- Khiếu nại ---------- */
  async function chargeTotals(bookingId, tx) {
    const charges = (await models.payments.listCharges(bookingId, tx)).filter((c) => !c.voidedAt);
    return { charges, extra: charges.filter((c) => c.category !== 'discount') };
  }

  async function createComplaint(user, bookingId, input = {}) {
    if (user.role !== 'customer') throw forbidden();
    const { kind } = input;
    if (kind !== 'no_show' && kind !== 'charge') throw validation('Chọn nội dung khiếu nại.', { kind: 'Vắng mặt hoặc phí phát sinh.' });
    const content = text(input.content, 5, 500, 'content');
    const b = await owned(user, bookingId);
    let since = null;
    if (kind === 'no_show' && b.status === 'no_show') since = Date.parse(`${b.date}T00:00:00Z`) + DAY_MS;
    if (kind === 'charge' && ['confirmed', 'completed'].includes(b.status)) {
      const { extra } = await chargeTotals(bookingId);
      if (extra.length) since = Math.max(...extra.map((c) => Date.parse(c.createdAt)));
    }
    if (since === null) throw conflict('Lịch này không có nội dung để khiếu nại.', undefined, 'not_applicable');
    if (clock().getTime() - since > 7 * DAY_MS) throw conflict('Đã quá thời hạn khiếu nại 7 ngày.', undefined, 'complaint_expired');
    if ((await care().listComplaints({ ownerId: user.id })).some((c) => c.bookingId === b.id && c.kind === kind)) throw conflict('Bạn đã khiếu nại nội dung này.', undefined, 'already_complained');
    await care().insertComplaint({ bookingId, kind, content, createdAt: now() });
    await audit(user.id, 'complaint_create', bookingId, { kind });
    await tell('provider', NT.COMPLAINT_NEW, b, `complaint:${kind}`, user.id);
    return { ok: true };
  }

  /** Số tiền tối đa có thể hoàn cho một khiếu nại. */
  async function refundable(c, tx) {
    const held = Math.max(0, heldAmount(await models.payments.list(c.bookingId, tx)));
    if (c.kind === 'no_show') return held;
    const { extra } = await chargeTotals(c.bookingId, tx);
    return extra.reduce((n, x) => n + x.quantity * x.unitPriceVnd, 0);
  }

  /** Khóa lịch, giảm giá (nếu khiếu nại phí) và lập phiếu hoàn chờ trả. */
  async function applyRefund(c, amountVnd, actorUserId, tx) {
    if (amountVnd <= 0) return;
    const ctx = await models.payments.context(c.bookingId, tx, true);
    let amount = amountVnd;
    if (c.kind === 'charge') {
      const total = totalDue(ctx.priceVnd, await models.payments.listCharges(c.bookingId, tx));
      const discount = Math.min(amountVnd, total);
      await models.payments.insertCharge({ bookingId: c.bookingId, category: 'discount', description: 'Điều chỉnh theo khiếu nại', quantity: 1, unitPriceVnd: discount, actorUserId, createdAt: now() }, tx);
      amount = Math.max(0, heldAmount(await models.payments.list(c.bookingId, tx)) - (total - discount));
    }
    const payments = await models.payments.list(c.bookingId, tx);
    amount = Math.min(amount, Math.max(0, heldAmount(payments)));
    for (const part of refundParts(payments, amount, ctx.providerId)) {
      await models.payments.insert({ bookingId: c.bookingId, kind: 'refund', ...part, status: 'pending', actorUserId, createdAt: now() }, tx);
    }
    await audit(actorUserId, 'complaint_refund', c.bookingId, { amountVnd: amount, discountVnd: c.kind === 'charge' ? amountVnd : 0 }, tx);
  }

  async function complaintFor(user, id, tx) {
    const c = isUuid(id) ? await care().getComplaint(id, tx) : null;
    const ok = c && (user.role === 'admin' || (user.role === 'provider' && c.providerId === user.providerId) || (user.role === 'customer' && c.ownerId === user.id));
    if (!ok) throw notFound('Không tìm thấy khiếu nại.');
    return c;
  }

  const resolutionOf = (amount, max) => (amount <= 0 ? 'keep' : amount >= max ? 'full' : 'partial');

  /** action: reply (cơ sở) | accept, escalate (khách) | resolve (admin). */
  async function actComplaint(user, id, input = {}) {
    const action = input.action;
    const need = { reply: 'provider', accept: 'customer', escalate: 'customer', resolve: 'admin' }[action];
    if (!need) throw validation('Lựa chọn không hợp lệ.', { action: 'Không hợp lệ.' });
    if (user.role !== need) throw forbidden();
    const c = await locked(async (tx) => {
      const cur = await complaintFor(user, id, tx);
      const allowed = { reply: ['open'], accept: ['answered'], escalate: ['answered'], resolve: ['escalated'] }[action];
      if (!allowed.includes(cur.status)) throw conflict('Khiếu nại không còn ở bước này.', undefined, 'already_decided');
      const max = await refundable(cur, tx);
      let next;
      if (action === 'reply') {
        next = { ...cur, status: 'answered', reply: text(input.reply, 3, 500, 'reply'), offerVnd: money(input.offerVnd, max, 'offerVnd'), repliedAt: now() };
      } else if (action === 'escalate') {
        next = { ...cur, status: 'escalated' };
      } else {
        let amount = cur.offerVnd || 0;
        if (action === 'resolve') {
          const { decision } = input;
          if (!['keep', 'partial', 'full'].includes(decision)) throw validation('Chọn quyết định.', { decision: 'Giữ nguyên, hoàn một phần hoặc hoàn đủ.' });
          amount = decision === 'keep' ? 0 : decision === 'full' ? max : money(input.refundVnd, max, 'refundVnd');
          if (decision === 'partial' && (amount <= 0 || amount >= max)) throw validation('Hoàn một phần phải nhỏ hơn mức tối đa.', { refundVnd: 'Nhập số tiền một phần.' });
        }
        await applyRefund(cur, amount, user.id, tx);
        next = { ...cur, status: 'closed', resolution: resolutionOf(amount, max), refundVnd: amount, adminNote: action === 'resolve' ? text(input.note || '', 0, 500, 'note') : cur.adminNote, resolvedAt: now() };
      }
      await care().updateComplaint(next, tx);
      await audit(user.id, `complaint_${action}`, cur.bookingId, {}, tx);
      return next;
    });
    await paymentService.settleQuietly(c.bookingId);
    const b = { ...c, id: c.bookingId };
    if (action === 'reply' || action === 'resolve') await tell('customer', NT.COMPLAINT_UPDATE, b, `complaint:${c.id}:${action}`, user.id);
    if (action === 'resolve' || action === 'accept') await tell('provider', NT.COMPLAINT_CLOSED, b, `complaint:${c.id}:closed`, user.id);
    if (action === 'escalate') await tell('admin', NT.COMPLAINT_ESCALATED, b, `complaint:${c.id}:escalated`, user.id);
    return { ok: true };
  }

  async function listComplaints(user) {
    const filter = user.role === 'customer' ? { ownerId: user.id } : user.role === 'provider' ? { providerId: user.providerId } : {};
    if (user.role === 'vet') throw forbidden();
    const items = await care().listComplaints(filter);
    return { items: await Promise.all(items.map(async ({ ownerId: _o, providerId: _p, ...c }) => ({ ...c, maxRefundVnd: c.status === 'closed' ? 0 : await refundable(c) }))) };
  }

  /* ---------- Đánh giá ---------- */
  async function listReviews(user) {
    if (user.role !== 'admin' && user.role !== 'provider') throw forbidden();
    const rows = await care().listReviews(user.role === 'provider' ? user.providerId : null);
    return { items: rows.map(({ userId: _u, providerId: _p, ...r }) => r) };
  }

  async function replyReview(user, id, input = {}) {
    if (user.role !== 'provider') throw forbidden();
    const reply = text(input.reply, 2, 500, 'reply');
    const r = isUuid(id) ? await care().getReview(id) : null;
    if (!r || r.providerId !== user.providerId || r.hiddenAt) throw notFound('Không tìm thấy đánh giá.');
    if (r.reply) throw conflict('Mỗi đánh giá chỉ trả lời một lần.', undefined, 'already_replied');
    await care().replyReview(id, reply, now());
    await models.audit.log({ actorUserId: user.id, action: 'review_reply', targetType: 'review', targetId: id, detail: null });
    await notifier.guard(() => notifier.send([r.userId], { type: NT.REVIEW_REPLIED, params: { label: r.providerName || '' }, dedupeKey: `review:${id}:reply` }, { actorUserId: user.id }));
    return { ok: true };
  }

  async function hideReview(user, id, input = {}) {
    if (user.role !== 'admin') throw forbidden();
    const reason = text(input.reason, 3, 300, 'reason');
    const r = isUuid(id) ? await care().getReview(id) : null;
    if (!r) throw notFound('Không tìm thấy đánh giá.');
    if (r.hiddenAt) throw conflict('Đánh giá này đã được ẩn.', undefined, 'already_hidden');
    await care().hideReview(id, reason, now());
    await models.audit.log({ actorUserId: user.id, action: 'review_hide', targetType: 'review', targetId: id, detail: JSON.stringify({ reason }) });
    return { ok: true };
  }

  /* ---------- Đặt lịch tại quầy ---------- */
  const petsOf = async (ownerId) => (await models.pets.listByOwner(ownerId)).map((p) => ({ id: p.id, name: p.name, species: p.species }));

  async function findCustomer(phone) {
    const user = await models.users.findByPhone(phone);
    return user && user.role === 'customer' && user.status === 'active' ? user : null;
  }

  async function lookup(user, input = {}) {
    if (user.role !== 'provider') throw forbidden();
    const phone = normalizePhone(input.phone);
    if (!/^\+?\d{9,15}$/.test(phone)) throw validation('Nhập đúng số điện thoại.', { phone: 'Số điện thoại chưa hợp lệ.' });
    const found = await findCustomer(phone);
    await models.audit.log({ actorUserId: user.id, action: 'counter_lookup', targetType: 'user', targetId: found ? found.id : user.id, detail: JSON.stringify({ found: Boolean(found) }) });
    return found ? { customer: { id: found.id, fullName: found.fullName }, pets: await petsOf(found.id) } : { customer: null, pets: [] };
  }

  async function createCustomer(user, input = {}) {
    if (user.role !== 'provider') throw forbidden();
    const fullName = String(input.fullName || '').trim().replace(/\s+/g, ' ');
    const email = String(input.email || '').trim().toLowerCase();
    const phone = normalizePhone(input.phone);
    const errors = {};
    if (!fullName || fullName.length < 2 || fullName.length > 100) errors.fullName = 'Nhập họ tên.';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) errors.email = 'Email chưa hợp lệ.';
    if (!/^\+?\d{9,15}$/.test(phone)) errors.phone = 'Số điện thoại chưa hợp lệ.';
    const pet = validatePet(input.pet || {}, today());
    for (const [k, v] of Object.entries(pet.errors || {})) errors[`pet.${k}`] = v;
    if (Object.keys(errors).length) throw validation(Object.values(errors)[0], errors);
    if (await models.users.findByPhone(phone) || await models.users.findByEmail(email)) throw conflict('Số điện thoại hoặc email đã có tài khoản.', undefined, 'account_exists');
    const password = `Pc${crypto.randomBytes(6).toString('base64url')}9a`;
    const id = crypto.randomUUID();
    await models.users.create({
      id, role: 'customer', status: 'active', fullName, email, phone, passwordHash: await bcrypt.hash(password, config.bcryptCost),
      mustChangePassword: true, createdAt: now()
    });
    await petService.create(id, input.pet);
    await models.audit.log({ actorUserId: user.id, action: 'counter_create_customer', targetType: 'user', targetId: id, detail: null });
    return { customer: { id, fullName }, pets: await petsOf(id), temporaryPassword: password };
  }

  async function counterBooking(user, input = {}) {
    if (user.role !== 'provider') throw forbidden();
    const service = await models.catalog.getService(String(input.serviceId || ''));
    if (!service || service.providerId !== user.providerId) throw notFound('Dịch vụ không thuộc cơ sở của bạn.');
    const customer = isUuid(input.customerId) ? await models.users.findById(input.customerId) : null;
    if (!customer || customer.role !== 'customer') throw notFound('Không tìm thấy khách hàng.');
    const checkInNow = input.checkInNow === true || input.checkInNow === 'true' || input.checkInNow === 'on';
    const booking = await bookingService.create(customer.id, { ...input, healthDeclaration: input.healthDeclaration === true || input.healthDeclaration === 'on' }, { counter: true });
    await audit(user.id, 'counter_booking', booking.id, {});
    // Chỉ tự check-in khi giờ hẹn còn trong 60 phút; đặt lịch đã xong nên không được báo lỗi.
    let checkedIn = false;
    if (checkInNow && until(String(input.date), String(input.time)) <= 60) {
      try {
        await checkIn(user, booking.id, {});
        checkedIn = true;
      } catch (_) {
        logger?.warn?.('counter_check_in_failed');
      }
    }
    return { id: booking.id, code: booking.code, checkedIn };
  }

  async function sourceReport(user, query = {}) {
    if (user.role !== 'provider') throw forbidden();
    const to = isValidYmd(query.to) ? query.to : today();
    const from = isValidYmd(query.from) ? query.from : `${to.slice(0, 7)}-01`;
    return { from, to, sources: await care().sourceReport(user.providerId, from, to) };
  }

  return {
    checkIn, undoCheckIn, runOverdue, listOverdue, decideOverdue, propose, answerProposal, swapVet,
    createComplaint, actComplaint, listComplaints, listReviews, replyReview, hideReview,
    lookup, createCustomer, counterBooking, sourceReport
  };
}

module.exports = { createCareService, REASONS };
