'use strict';
const { notFound, conflict, validation, forbidden } = require('../utils/errors');
const { offsetMinutes } = require('../utils/payments');
const { formatWhen, NOTIFICATION_TYPES: NT } = require('../utils/notification-types');
const { createSafeNotifier } = require('../utils/safe-notifier');
const { isUuid } = require('../utils/validators');

const OVERDUE_MS = 7 * 24 * 3600000;
const isOpen = (t) => t.status === 'pending' || t.status === 'sent';

/** Liên kết cha - chi nhánh: chi nhánh xin, cơ sở cha duyệt; cha/admin gỡ khi không còn việc dở dang. */
function createChainService({ models, config, settlement, clock = () => new Date(), notificationService = null }) {
  const notifier = createSafeNotifier({ models, notificationService });
  const now = () => clock().toISOString();
  const admin = () => models.admin;
  const info = (id, tx) => admin().getProviderChainInfo(id, tx);
  const requireProvider = (user) => { if (user.role !== 'provider' || !user.providerId) throw forbidden(); };
  const audit = (actorUserId, action, targetId, detail, tx) => models.audit.log({ actorUserId, action, targetType: 'provider', targetId, detail: JSON.stringify(detail) }, tx);

  async function assertLinkable(childId, parentId, tx) {
    const [child, parent] = [await info(childId, tx), await info(parentId, tx)];
    if (!child || !parent || !parent.isActive) throw notFound('Không tìm thấy cơ sở.');
    if (childId === parentId) throw validation('Cơ sở không thể tự làm chi nhánh của chính mình.', { parentProviderId: 'Chọn cơ sở khác.' });
    if (child.isSample || parent.isSample) throw conflict('Cơ sở mẫu không tham gia chuỗi chi nhánh.', undefined, 'sample_provider');
    if (child.parentProviderId) throw conflict('Cơ sở đã thuộc một chuỗi.', undefined, 'chain_exists');
    if (parent.parentProviderId || (await admin().listProviderBranches(childId, tx)).length) {
      throw conflict('Chuỗi chi nhánh chỉ hỗ trợ tối đa 2 cấp.', undefined, 'chain_depth');
    }
  }

  /** Còn phiếu chưa đóng hoặc lịch đã chuyển đang hoạt động thì chưa được gỡ. */
  async function assertCanUnlink(childId) {
    for (const bookingId of await models.settlements.syncCandidates(childId)) await settlement.sync(bookingId);
    if ((await models.settlements.listByProvider(childId)).some(isOpen)) {
      throw conflict('Còn phiếu chuyển tiền chưa đóng nên chưa thể gỡ liên kết.', undefined, 'chain_open_slips');
    }
    if (await models.chain.countActiveTransferred(childId)) {
      throw conflict('Còn lịch đã chuyển chi nhánh đang hoạt động nên chưa thể gỡ liên kết.', undefined, 'chain_active_transfers');
    }
  }

  async function chainOf(me) {
    const self = await info(me);
    if (!self) throw notFound('Không tìm thấy cơ sở.');
    const branches = await admin().listProviderBranches(me);
    return { self, branches, role: self.parentProviderId ? 'branch' : branches.length ? 'parent' : 'standalone' };
  }

  /** Báo tài khoản của một cơ sở. Lỗi thông báo không làm đổi kết quả. */
  async function tell(providerId, type, params, dedupe, actorUserId) {
    await notifier.guard(async () => {
      await notifier.send(await models.notifications.listUserIdsByProvider(providerId, ['provider']),
        { type, params, dedupeKey: `chain:${dedupe}` }, { actorUserId });
    });
  }

  /** Sau khi gỡ (cha hoặc admin): đóng yêu cầu rời đang chờ và báo bên bị ảnh hưởng. */
  async function afterUnlink(childId, parentId, actorUserId, byAdmin) {
    await models.transaction(async (tx) => {
      for (const r of await models.chain.listRequests(childId, tx)) {
        if (r.childProviderId === childId && r.kind === 'leave' && r.status === 'pending') {
          await models.chain.closeRequest({ id: r.id, status: 'cancelled', at: now() }, tx);
        }
      }
    });
    const nameOf = async (id) => (await info(id))?.name;
    const stamp = now();
    await tell(childId, NT.CHAIN_REMOVED, { actorName: byAdmin ? 'Quản trị viên' : await nameOf(parentId) }, `removed:${childId}:${stamp}`, actorUserId);
    if (byAdmin) await tell(parentId, NT.CHAIN_REMOVED, { actorName: 'Quản trị viên' }, `removed:${childId}:${stamp}:parent`, actorUserId);
  }

  /** Phiếu quá 7 ngày chưa đóng: nhắc bên gửi, bên nhận và cơ sở cha, mỗi phiếu một lần. */
  async function remind(slip) {
    await notifier.guard(async () => {
      const ctx = await models.bookings.getNotificationContext(slip.bookingId);
      if (!ctx) return;
      const sides = [slip.fromProviderId, slip.toProviderId];
      for (const id of [...sides]) { const p = (await info(id))?.parentProviderId; if (p) sides.push(p); }
      for (const providerId of new Set(sides)) {
        await notifier.send(await models.notifications.listUserIdsByProvider(providerId, ['provider']), {
          type: NT.TRANSFER_OVERDUE,
          params: { audience: 'provider', bookingId: ctx.id, serviceName: ctx.serviceName, providerName: ctx.providerName || '', whenText: formatWhen(ctx.date, ctx.time), ...(ctx.petName ? { petName: ctx.petName } : {}) },
          dedupeKey: `transfer:${slip.id}:overdue:${providerId}`
        }, {});
      }
    });
  }

  const overdue = (t) => isOpen(t) && clock().getTime() - Date.parse(t.createdAt) > OVERDUE_MS;

  async function branchSlips(ids) {
    const all = new Map();
    for (const id of ids) for (const t of await models.settlements.listByProvider(id)) all.set(t.id, t);
    return [...all.values()];
  }

  const lateRequest = (r) => r.status === 'pending' && clock().getTime() - Date.parse(r.createdAt) > OVERDUE_MS;

  return {
    assertCanUnlink,
    afterUnlink,

    /** Admin: yêu cầu rời chuỗi quá 7 ngày cơ sở cha chưa trả lời. */
    async overdueLeaves(user) {
      if (user.role !== 'admin') throw forbidden();
      return { items: (await models.chain.listPendingLeaves()).filter(lateRequest) };
    },

    async requestLeave(user) {
      requireProvider(user);
      let parentId;
      await models.transaction(async (tx) => {
        await models.chain.lockProvider(user.providerId, tx);
        const self = await info(user.providerId, tx);
        if (!self?.parentProviderId) throw conflict('Cơ sở không thuộc chuỗi nào.', undefined, 'not_in_chain');
        parentId = self.parentProviderId;
        if ((await models.chain.listRequests(user.providerId, tx)).some((r) => r.childProviderId === user.providerId && r.status === 'pending')) {
          throw conflict('Bạn đang có một yêu cầu chờ duyệt.', undefined, 'request_pending');
        }
        await models.chain.insertRequest({ childProviderId: user.providerId, parentProviderId: parentId, kind: 'leave', createdAt: now() }, tx);
        await audit(user.id, 'chain_leave_request', user.providerId, { parentProviderId: parentId }, tx);
      });
      await tell(parentId, NT.CHAIN_REQUESTED, { actorName: (await info(user.providerId)).name, kind: 'leave' }, `leave:${user.providerId}:${now()}`, user.id);
      return this.view(user);
    },

    async view(user) {
      requireProvider(user);
      const { self, branches, role } = await chainOf(user.providerId);
      const requests = await models.chain.listRequests(user.providerId);
      const parent = self.parentProviderId ? await info(self.parentProviderId) : null;
      return {
        role,
        parent: parent ? { providerId: parent.providerId, name: parent.name } : null,
        branches,
        // Yêu cầu mới nhất do chính cơ sở này gửi, đúng loại với tình trạng hiện tại.
        outgoing: requests.find((r) => r.childProviderId === user.providerId && r.kind === (self.parentProviderId ? 'leave' : 'join')
          && (r.kind === 'join' || r.parentProviderId === self.parentProviderId)) || null,
        incoming: requests.filter((r) => r.parentProviderId === user.providerId && r.status === 'pending'),
        candidates: role === 'standalone' && !self.isSample ? await models.chain.listParentCandidates(user.providerId) : []
      };
    },

    async request(user, input = {}) {
      requireProvider(user);
      const parentId = typeof input.parentProviderId === 'string' ? input.parentProviderId.trim() : '';
      if (!parentId) throw validation('Chọn cơ sở cha.', { parentProviderId: 'Chọn cơ sở cha.' });
      await models.transaction(async (tx) => {
        await models.chain.lockProvider(user.providerId, tx);
        await assertLinkable(user.providerId, parentId, tx);
        if ((await models.chain.listRequests(user.providerId, tx)).some((r) => r.childProviderId === user.providerId && r.status === 'pending')) {
          throw conflict('Bạn đang có một yêu cầu chờ duyệt.', undefined, 'request_pending');
        }
        await models.chain.insertRequest({ childProviderId: user.providerId, parentProviderId: parentId, createdAt: now() }, tx);
        await audit(user.id, 'chain_request', user.providerId, { parentProviderId: parentId }, tx);
      });
      await tell(parentId, NT.CHAIN_REQUESTED, { actorName: (await info(user.providerId)).name, kind: 'join' }, `join:${user.providerId}:${now()}`, user.id);
      return this.view(user);
    },

    /** action = approve | reject (cơ sở cha) hoặc cancel (bên gửi). */
    async decide(user, id, action, input = {}) {
      requireProvider(user);
      if (!['approve', 'reject', 'cancel'].includes(action)) throw validation('Lựa chọn không hợp lệ.', { decision: 'Chọn duyệt hoặc từ chối.' });
      const reason = String(input.reason || '').trim().slice(0, 300) || null;
      // Kiểm tra việc dở dang trước transaction (bước này có đồng bộ lại phiếu).
      const before = isUuid(id) ? await models.chain.getRequest(id) : null;
      if (action === 'approve' && before?.kind === 'leave' && before.status === 'pending' && before.parentProviderId === user.providerId) {
        await assertCanUnlink(before.childProviderId);
      }
      let done = null;
      await models.transaction(async (tx) => {
        const r = isUuid(id) ? await models.chain.getRequest(id, tx) : null;
        const owner = r && (action === 'cancel' ? r.childProviderId : r.parentProviderId);
        if (owner !== user.providerId) throw notFound('Không tìm thấy yêu cầu.');
        for (const pid of [r.childProviderId, r.parentProviderId].sort()) await models.chain.lockProvider(pid, tx);
        if ((await models.chain.getRequest(id, tx)).status !== 'pending') throw conflict('Yêu cầu này đã được xử lý.', undefined, 'already_decided');
        if (action === 'approve' && r.kind === 'leave') {
          if ((await info(r.childProviderId, tx))?.parentProviderId !== r.parentProviderId) throw conflict('Liên kết này không còn.', undefined, 'not_in_chain');
          await admin().setProviderParent(r.childProviderId, null, tx);
        } else if (action === 'approve') {
          await assertLinkable(r.childProviderId, r.parentProviderId, tx);
          await admin().setProviderParent(r.childProviderId, r.parentProviderId, tx);
        }
        done = r;
        const status = { approve: 'approved', reject: 'rejected', cancel: 'cancelled' }[action];
        await models.chain.closeRequest({ id: r.id, status, reason, at: now() }, tx);
        await audit(user.id, `chain_${status}`, r.childProviderId, { parentProviderId: r.parentProviderId, kind: r.kind }, tx);
      });
      if (action !== 'cancel') {
        await tell(done.childProviderId, action === 'approve' ? NT.CHAIN_APPROVED : NT.CHAIN_REJECTED,
          { actorName: done.parentName, kind: done.kind }, `${action}:${done.id}`, user.id);
      }
      return this.view(user);
    },

    async removeBranch(user, childId) {
      requireProvider(user);
      const child = await info(childId);
      if (!child || child.parentProviderId !== user.providerId) throw notFound('Không tìm thấy chi nhánh.');
      await assertCanUnlink(childId);
      await models.transaction(async (tx) => {
        await admin().setProviderParent(childId, null, tx);
        await audit(user.id, 'chain_remove_branch', childId, { parentProviderId: user.providerId }, tx);
      });
      await afterUnlink(childId, user.providerId, user.id, false);
      return this.view(user);
    },

    /** Cơ sở cha xem doanh thu, đối soát và phiếu của cả chuỗi (chỉ xem, không có hồ sơ khách). */
    async report(user, query = {}) {
      requireProvider(user);
      const { self, branches, role } = await chainOf(user.providerId);
      if (role !== 'parent') throw forbidden();
      const offset = offsetMinutes(config.timezone, clock());
      const ymd = /^\d{4}-\d{2}-\d{2}$/;
      const today = new Date(clock().getTime() + offset * 60000).toISOString().slice(0, 10);
      const from = ymd.test(query.from) ? query.from : `${today.slice(0, 7)}-01`;
      const to = ymd.test(query.to) ? query.to : today;
      const members = [{ providerId: self.providerId, name: self.name }, ...branches.map((b) => ({ providerId: b.providerId, name: b.name }))];
      for (const m of members) for (const bookingId of await models.settlements.syncCandidates(m.providerId)) await settlement.sync(bookingId);
      const slips = await branchSlips(members.map((m) => m.providerId));
      const inRange = (at) => { const d = new Date(Date.parse(at) + offset * 60000).toISOString().slice(0, 10); return d >= from && d <= to; };
      const sum = (rows) => rows.reduce((n, r) => n + r.amountVnd, 0);
      const rows = [];
      for (const m of members) {
        const out = slips.filter((t) => t.fromProviderId === m.providerId);
        const inn = slips.filter((t) => t.toProviderId === m.providerId);
        const money = await models.payments.money({ providerId: m.providerId, offsetMinutes: offset });
        const collectedVnd = money.collected.filter((r) => r.day >= from && r.day <= to).reduce((n, r) => n + r.total, 0);
        const received = (list) => sum(list.filter((t) => t.status === 'received' && inRange(t.receivedAt)));
        const upTo = (at) => new Date(Date.parse(at) + offset * 60000).toISOString().slice(0, 10) <= to;
        const settled = (list) => sum(list.filter((t) => t.status === 'received' && upTo(t.receivedAt)));
        rows.push({
          ...m,
          revenueVnd: await models.chain.serviceRevenue(m.providerId, from, to),
          collectedVnd,
          heldVnd: collectedVnd - received(out) + received(inn),
          balanceVnd: money.collected.filter((r) => r.day <= to).reduce((n, r) => n + r.total, 0) - settled(out) + settled(inn),
          payableVnd: sum(out.filter((t) => t.status === 'pending')),
          receivableVnd: sum(inn.filter(isOpen))
        });
      }
      const total = {};
      for (const k of ['revenueVnd', 'collectedVnd', 'heldVnd', 'balanceVnd', 'payableVnd', 'receivableVnd']) total[k] = rows.reduce((n, r) => n + r[k], 0);
      for (const t of slips.filter(overdue)) await remind(t);
      return {
        from, to, branches: rows, total,
        slips: slips.map((t) => ({ id: t.id, code: t.code, serviceName: t.serviceName, fromName: t.fromName, toName: t.toName, amountVnd: t.amountVnd, status: t.status, createdAt: t.createdAt, overdue: overdue(t) }))
      };
    },

    /** Tác vụ nền. */
    async remindOverdue() {
      const late = (await models.settlements.listOpen()).filter(overdue);
      for (const t of late) await remind(t);
      return { overdue: late.length };
    }
  };
}

module.exports = { createChainService };
