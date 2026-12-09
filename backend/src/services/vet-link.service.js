'use strict';
const { AppError, validation, notFound, conflict } = require('../utils/errors');
const { nowInTz, todayInTz } = require('../utils/time');
const { isExpiredAt, licenseStatus } = require('../utils/vet-license');
const { parsePagination, buildMeta } = require('../utils/pagination');
const { formatWeeklyDto } = require('./provider-schedule.service');
const { PUBLIC_TO_FACILITY, missingForLinkRequest, missingErrors } = require('../utils/vet-documents');
const { createSafeNotifier } = require('../utils/safe-notifier');
const { NOTIFICATION_TYPES: NT } = require('../utils/notification-types');

const VALID_LINK_STATUSES = new Set(['pending', 'active', 'rejected', 'removed']);
const MAX_PENDING_REQUESTS = 10;

function createVetLinkService({ models, config, clock = () => new Date(), notificationService = null }) {
  const today = () => todayInTz(clock(), config.timezone);
  const notifier = createSafeNotifier({ models, notificationService });
  const stamp = () => Math.floor(clock().getTime() / 1000);

  async function _requireActiveFacility(providerId) {
    if (!providerId) throw notFound('Không tìm thấy cơ sở.');
    const fac = await models.vetFacilities.getFacilitySummary(providerId);
    if (!fac) throw notFound('Không tìm thấy cơ sở.');
    if (!fac.isActive) {
      throw conflict('Cơ sở đang tạm khóa, không thể thao tác liên kết.', undefined, 'facility_inactive');
    }
    return fac;
  }

  return {
    async listMyFacilities(vetUser) {
      return models.vetFacilities.listByVet(vetUser.id);
    },

    async requestLink(vetUser, input = {}) {
      const todayYmd = nowInTz(clock(), config.timezone).date;
      if (isExpiredAt(vetUser.orgLicenseExpiresOn, todayYmd)) {
        throw new AppError(
          422,
          'license_expired',
          'Chứng chỉ hành nghề của bạn đã hết hạn. Vui lòng gia hạn trước khi gửi yêu cầu liên kết.',
          { licenseExpiresOn: 'Chứng chỉ hành nghề đã hết hạn.' }
        );
      }
      // Cổng hồ sơ: phải điền đủ trường chuyên môn + hai giấy tờ bắt buộc mới được xin liên kết MỚI.
      // Không ảnh hưởng liên kết `active` hiện có và bác sĩ do cơ sở tạo (createVet liên kết thẳng, không qua đây).
      const docs = await models.vetDocuments.listTypesByVet(vetUser.id);
      const missing = missingForLinkRequest(vetUser, docs.map((d) => d.type));
      if (missing.length) {
        throw new AppError(
          422,
          'profile_incomplete',
          'Hồ sơ chưa đầy đủ. Vui lòng bổ sung trước khi gửi yêu cầu liên kết.',
          missingErrors(missing),
          { missing }
        );
      }
      const providerId = input && typeof input.providerId === 'string' ? input.providerId.trim() : '';
      if (!providerId) {
        throw validation('Vui lòng chọn cơ sở.', { providerId: 'Mã cơ sở là bắt buộc.' });
      }
      const fac = await models.vetFacilities.getFacilitySummary(providerId);
      if (!fac || !fac.isActive || fac.isSample) {
        throw notFound('Không tìm thấy cơ sở hợp lệ.');
      }

      const existing = await models.vetFacilities.getLink(vetUser.id, providerId);
      if (existing) {
        if (existing.status === 'pending') {
          throw conflict('Bạn đã gửi yêu cầu liên kết tới cơ sở này.', undefined, 'link_pending');
        }
        if (existing.status === 'active') {
          throw conflict('Bạn đã liên kết với cơ sở này.', undefined, 'link_exists');
        }
      }

      const pendingCount = await models.vetFacilities.countPendingByVet(vetUser.id);
      if (pendingCount >= MAX_PENDING_REQUESTS) {
        throw conflict(`Chỉ được gửi tối đa ${MAX_PENDING_REQUESTS} yêu cầu liên kết đang chờ duyệt.`, undefined, 'too_many_requests');
      }

      await models.transaction(async (tx) => {
        await models.vetFacilities.upsertRequest(vetUser.id, providerId, tx);
        await models.audit.log({
          actorUserId: vetUser.id,
          action: 'vet_link_request',
          targetType: 'vet_facility',
          targetId: vetUser.id,
          detail: JSON.stringify({ providerId })
        }, tx);
      });

      // F6-C (sau commit, best-effort): báo cho provider của cơ sở được xin.
      await notifier.guard(async () => {
        const ids = await models.notifications.listUserIdsByProvider(providerId, ['provider']);
        await notifier.send(ids, {
          type: NT.VETLINK_REQUESTED,
          params: { vetName: vetUser.fullName, providerName: fac.name, vetId: vetUser.id },
          dedupeKey: `vetlink:${vetUser.id}:${providerId}:requested:${stamp()}`
        }, { actorUserId: vetUser.id });
      });
      return models.vetFacilities.getLink(vetUser.id, providerId);
    },

    async leaveFacility(vetUser, providerId) {
      const link = await models.vetFacilities.getLink(vetUser.id, providerId);
      if (!link) throw notFound('Không tìm thấy liên kết với cơ sở này.');
      if (link.status !== 'active') {
        throw conflict('Chỉ có thể rời khỏi cơ sở đang liên kết.', undefined, 'invalid_transition');
      }
      if (link.isPrimary) {
        throw conflict('Không thể rời khỏi cơ sở chính.', undefined, 'primary_link');
      }
      const hasFuture = await models.vetFacilities.hasFutureBookings(vetUser.id, providerId, today());
      if (hasFuture) {
        throw conflict('Bạn vẫn còn lịch hẹn sắp tới tại cơ sở này.', undefined, 'has_active_bookings');
      }

      await models.transaction(async (tx) => {
        const ok = await models.vetFacilities.updateStatus(vetUser.id, providerId, {
          from: 'active',
          to: 'removed',
          decidedBy: vetUser.id
        }, tx);
        if (!ok) throw conflict('Trạng thái liên kết đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
        await models.audit.log({
          actorUserId: vetUser.id,
          action: 'vet_link_leave',
          targetType: 'vet_facility',
          targetId: vetUser.id,
          detail: JSON.stringify({ providerId })
        }, tx);
      });
      // Bác sĩ tự rút → báo cho provider của cơ sở (bác sĩ không tự nhận).
      await notifier.guard(async () => {
        const fac = await models.vetFacilities.getFacilitySummary(providerId);
        const ids = await models.notifications.listUserIdsByProvider(providerId, ['provider']);
        await notifier.send(ids, {
          type: NT.VETLINK_REMOVED,
          params: { audience: 'provider', providerName: fac ? fac.name : '', vetName: vetUser.fullName, vetId: vetUser.id },
          dedupeKey: `vetlink:${vetUser.id}:${providerId}:left:${stamp()}`
        }, { actorUserId: vetUser.id });
      });

      return models.vetFacilities.getLink(vetUser.id, providerId);
    },

    async listProviderVetLinks(providerUser, query = {}) {
      const filters = {};
      if (query.status !== undefined && query.status !== '') {
        if (!VALID_LINK_STATUSES.has(query.status)) {
          throw validation('Trạng thái liên kết không hợp lệ.', { status: 'Trạng thái không hợp lệ.' });
        }
        filters.status = query.status;
      }
      const { page, limit, offset } = parsePagination(query);
      const { rows, total } = await models.vetFacilities.listByProvider(providerUser.providerId, { ...filters, offset, limit });
      const todayYmd = nowInTz(clock(), config.timezone).date;
      // Giấy tờ chỉ mở cho liên kết pending|active và chỉ loại cơ sở được xem; MỘT truy vấn theo lô (không N+1).
      const visible = (r) => r.status === 'pending' || r.status === 'active';
      const docMap = await models.vetDocuments.listTypesByVets(
        rows.filter(visible).map((r) => r.vetId),
        PUBLIC_TO_FACILITY
      );
      const items = rows.map((r) => ({
        ...r,
        licenseStatus: licenseStatus(r.licenseExpiresOn, todayYmd, config.vetLicenseExpiringDays),
        documents: visible(r) ? (docMap.get(r.vetId) || []) : []
      }));
      return { items, meta: buildMeta({ page, limit, total }) };
    },

    /**
     * Giờ làm của một bác sĩ CHỈ tại cơ sở của người gọi (chỉ đọc).
     * weekly = lịch hiệu lực: giao của lịch cơ sở và lịch riêng của bác sĩ (khi `custom`), đúng quy tắc
     * `isVetSlotOpen` (cơ sở phải mở, rồi mới tới lịch bác sĩ). absences = chỉ khoảng ngày + chế độ, từ hôm nay;
     * không có lý do tự gõ, không có lịch ở cơ sở khác. Liên kết không `active`/của cơ sở khác → 404.
     */
    async getProviderVetSchedule(providerUser, vetId) {
      const providerId = providerUser.providerId;
      if (!providerId) throw notFound('Không tìm thấy liên kết này.');
      const link = await models.vetFacilities.getLinkSummary(vetId, providerId);
      if (!link || link.status !== 'active') throw notFound('Liên kết không còn hoạt động.');

      const todayYmd = today();
      const [vetFac, facData, absences] = await Promise.all([
        models.vetSchedule.getForVetFacility(vetId, providerId),
        models.schedule.getForProvider(providerId, todayYmd),
        models.vetSchedule.listAbsenceRanges(vetId, todayYmd)
      ]);
      if (!vetFac) throw notFound('Liên kết không còn hoạt động.');

      const facilityWeekly = formatWeeklyDto(facData.custom, facData.weeklyRows);
      const vetWeekly = formatWeeklyDto(vetFac.custom, vetFac.weeklyRows);
      const weekly = facilityWeekly.map((fd, i) => {
        const own = new Set(vetWeekly[i].slots);
        const slots = vetFac.custom ? fd.slots.filter((s) => own.has(s)) : [...fd.slots];
        return { weekday: fd.weekday, label: fd.label, slots };
      });

      return {
        vetId: link.vetId,
        vetName: link.vetName,
        custom: Boolean(vetFac.custom),
        weekly,
        absences: absences.map((a) => ({ fromDate: a.fromDate, toDate: a.toDate, mode: a.mode }))
      };
    },

    async approveLink(providerUser, vetId) {
      const fac = await _requireActiveFacility(providerUser.providerId);
      const link = await models.vetFacilities.getLink(vetId, providerUser.providerId);
      if (!link) throw notFound('Không tìm thấy yêu cầu liên kết này.');
      if (link.status !== 'pending') {
        throw conflict('Chỉ có thể duyệt yêu cầu đang chờ.', undefined, 'invalid_transition');
      }
      const vet = await models.users.findById(vetId);
      const todayYmd = nowInTz(clock(), config.timezone).date;
      if (vet && isExpiredAt(vet.orgLicenseExpiresOn, todayYmd)) {
        throw new AppError(
          422,
          'license_expired',
          'Chứng chỉ hành nghề của bác sĩ đã hết hạn. Không thể duyệt liên kết.'
        );
      }
      await models.transaction(async (tx) => {
        const ok = await models.vetFacilities.updateStatus(vetId, providerUser.providerId, {
          from: 'pending',
          to: 'active',
          decidedBy: providerUser.id
        }, tx);
        if (!ok) throw conflict('Trạng thái liên kết đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
        await models.audit.log({
          actorUserId: providerUser.id,
          action: 'vet_link_approve',
          targetType: 'vet_facility',
          targetId: vetId,
          detail: JSON.stringify({ providerId: providerUser.providerId })
        }, tx);
      });
      await notifier.send([vetId], {
        type: NT.VETLINK_APPROVED,
        params: { providerName: fac.name },
        dedupeKey: `vetlink:${String(vetId).toLowerCase()}:${providerUser.providerId}:approved:${stamp()}`
      }, { actorUserId: providerUser.id });
      return models.vetFacilities.getLink(vetId, providerUser.providerId);
    },

    async rejectLink(providerUser, vetId) {
      const fac = await _requireActiveFacility(providerUser.providerId);
      const link = await models.vetFacilities.getLink(vetId, providerUser.providerId);
      if (!link) throw notFound('Không tìm thấy yêu cầu liên kết này.');
      if (link.status !== 'pending') {
        throw conflict('Chỉ có thể từ chối yêu cầu đang chờ.', undefined, 'invalid_transition');
      }
      await models.transaction(async (tx) => {
        const ok = await models.vetFacilities.updateStatus(vetId, providerUser.providerId, {
          from: 'pending',
          to: 'rejected',
          decidedBy: providerUser.id
        }, tx);
        if (!ok) throw conflict('Trạng thái liên kết đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
        await models.audit.log({
          actorUserId: providerUser.id,
          action: 'vet_link_reject',
          targetType: 'vet_facility',
          targetId: vetId,
          detail: JSON.stringify({ providerId: providerUser.providerId })
        }, tx);
      });
      await notifier.send([vetId], {
        type: NT.VETLINK_REJECTED,
        params: { providerName: fac.name },
        dedupeKey: `vetlink:${String(vetId).toLowerCase()}:${providerUser.providerId}:rejected:${stamp()}`
      }, { actorUserId: providerUser.id });
      return models.vetFacilities.getLink(vetId, providerUser.providerId);
    },

    async removeLink(providerUser, vetId) {
      const fac = await _requireActiveFacility(providerUser.providerId);
      const link = await models.vetFacilities.getLink(vetId, providerUser.providerId);
      if (!link) throw notFound('Không tìm thấy liên kết này.');
      if (link.status !== 'active') {
        throw conflict('Chỉ có thể gỡ liên kết đang hoạt động.', undefined, 'invalid_transition');
      }
      if (link.isPrimary) {
        throw conflict('Không thể gỡ bác sĩ thuộc cơ sở chính bằng thao tác này.', undefined, 'primary_link');
      }
      const hasFuture = await models.vetFacilities.hasFutureBookings(vetId, providerUser.providerId, today());
      if (hasFuture) {
        throw conflict('Bác sĩ vẫn còn lịch hẹn sắp tới tại cơ sở này.', undefined, 'has_active_bookings');
      }
      await models.transaction(async (tx) => {
        const ok = await models.vetFacilities.updateStatus(vetId, providerUser.providerId, {
          from: 'active',
          to: 'removed',
          decidedBy: providerUser.id
        }, tx);
        if (!ok) throw conflict('Trạng thái liên kết đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
        await models.audit.log({
          actorUserId: providerUser.id,
          action: 'vet_link_remove',
          targetType: 'vet_facility',
          targetId: vetId,
          detail: JSON.stringify({ providerId: providerUser.providerId })
        }, tx);
      });
      // Provider gỡ → báo cho bác sĩ (provider thực hiện không tự nhận).
      await notifier.send([vetId], {
        type: NT.VETLINK_REMOVED,
        params: { audience: 'vet', providerName: fac.name },
        dedupeKey: `vetlink:${String(vetId).toLowerCase()}:${providerUser.providerId}:removed:${stamp()}`
      }, { actorUserId: providerUser.id });
      return models.vetFacilities.getLink(vetId, providerUser.providerId);
    }
  };
}

module.exports = { createVetLinkService };
