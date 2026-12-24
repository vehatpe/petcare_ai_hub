'use strict';
const { AppError, validation, notFound, conflict } = require('../utils/errors');
const { nowInTz, todayInTz } = require('../utils/time');
const { isExpiredAt, licenseStatus } = require('../utils/vet-license');
const { parsePagination, buildMeta } = require('../utils/pagination');
const { formatWeeklyDto } = require('./provider-schedule.service');
const { PUBLIC_TO_FACILITY, missingForLinkRequest, missingErrors } = require('../utils/vet-documents');
const { parseWorkMode, overlapSlots, conflictData } = require('../utils/work-mode');
const { toWeeklySlotMap } = require('./vet-schedule.service');
const { findOverlaps } = require('../utils/schedule-integrity');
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


  /** Khóa theo bác sĩ (cùng khóa với lịch bác sĩ/đặt lịch/gán bác sĩ) ở ĐẦU transaction đổi hình thức làm việc. */
  async function _lockVet(tx, vetId) {
    if (!(await models.schedule.acquireIntegrityLock(tx))) throw conflict('Hệ thống đang bận, vui lòng thử lại.', null, 'busy_retry');
    if (!(await models.vetSchedule.acquireVetLock(tx, vetId))) {
      throw conflict('Hệ thống đang bận, vui lòng thử lại.', undefined, 'busy_retry');
    }
  }

  /** Bác sĩ chỉ được có MỘT liên kết full_time (active hoặc đang xin) — kiểm tra ở cơ sở KHÁC `providerId`. */
  async function _assertNoOtherFullTime(vetId, providerId, tx) {
    const others = await models.vetFacilities.listFullTimeOther(vetId, providerId, tx);
    if (others.length) {
      throw conflict(
        'Bác sĩ đã có liên kết toàn thời gian ở cơ sở khác (đang hoạt động hoặc đang chờ duyệt). Mỗi bác sĩ chỉ được làm toàn thời gian tại một cơ sở.',
        undefined,
        'full_time_conflict'
      );
    }
  }

  /**
   * Giờ mở cửa của `providerId` (toàn thời gian) KHÔNG được giao với lịch hiệu lực của các liên kết `shift` đang hoạt động
   * ở cơ sở khác. Lịch hiệu lực shift = khung bác sĩ tự bật GIAO giờ mở cửa cơ sở đó (đúng `isVetSlotOpen`).
   * Dùng lại toWeeklySlotMap/formatWeeklyDto của lịch bác sĩ; chỉ đọc, gọi TRƯỚC khi ghi và SAU khi đã khóa bác sĩ.
   */
  async function _assertNoShiftOverlap(vetId, providerId, tx) {
    const shifts = (await models.vetFacilities.listActiveByVet(vetId, tx))
      .filter((l) => l.providerId !== providerId && l.workMode === 'shift' && l.isActive);
    if (!shifts.length) return;
    const today = todayInTz(clock(), config.timezone);
    const shiftIds = shifts.map((l) => l.providerId);
    const [vetMap, facMap] = await Promise.all([
      models.vetSchedule.getForVetFacilities(vetId, shiftIds),
      models.schedule.getForProviders([providerId, ...shiftIds], today)
    ]);
    const target = facMap.get(providerId) || { custom: false, weeklyRows: [] };
    const targetOpen = toWeeklySlotMap(target.custom, target.weeklyRows);
    const overlaps = [];
    for (const l of shifts) {
      const fac = facMap.get(l.providerId) || { custom: false, weeklyRows: [] };
      const vet = vetMap.get(l.providerId) || { custom: false, weeklyRows: [] };
      const open = toWeeklySlotMap(fac.custom, fac.weeklyRows);
      const own = vet.custom ? toWeeklySlotMap(true, vet.weeklyRows) : null;
      const effective = new Map();
      for (let wd = 1; wd <= 7; wd += 1) {
        const o = open.get(wd) || new Set();
        effective.set(wd, own ? new Set([...o].filter((t) => (own.get(wd) || new Set()).has(t))) : o);
      }
      for (const o of overlapSlots(targetOpen, effective)) {
        overlaps.push({ providerId: l.providerId, providerName: l.name, ...o });
      }
    }
    if (!overlaps.length) {
      const targetFull = await models.schedule.getForProvider(providerId, today, tx);
      for (const l of shifts) {
        const otherFull = await models.schedule.getForProvider(l.providerId, today, tx);
        const otherVet = vetMap.get(l.providerId) || { custom: false, weeklyRows: [] };
        const dates = [...new Set([...(targetFull.daysOff || []), ...(otherFull.daysOff || [])].map(d => d.date))];
        for (const o of findOverlaps(targetFull, { custom: false, weeklyRows: [] }, otherFull, otherVet, dates)) {
          overlaps.push({ providerId: l.providerId, providerName: l.name, ...o });
        }
      }
    }
    if (overlaps.length) {
      throw conflict(
        'Giờ mở cửa của cơ sở này trùng với các khung giờ theo ca bạn đang làm ở cơ sở khác. Vui lòng bỏ các khung giờ trùng trước khi chuyển sang toàn thời gian.',
        null,
        'full_time_overlap_shift',
        conflictData(overlaps)
      );
    }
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
      const workMode = parseWorkMode(input && input.workMode, 'shift');
      if (!workMode) {
        throw validation('Hình thức làm việc không hợp lệ.', { workMode: 'Hình thức làm việc phải là full_time hoặc shift.' });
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
        await _lockVet(tx, vetUser.id);
        const fresh = await models.vetFacilities.getLink(vetUser.id, providerId, tx);
        if (fresh?.status === 'active' || fresh?.status === 'pending') {
          throw conflict('Bạn đã có liên kết hoặc yêu cầu đang chờ tại cơ sở này.', null, fresh.status === 'active' ? 'link_exists' : 'link_pending');
        }
        if (await models.vetFacilities.countPendingByVet(vetUser.id, tx) >= MAX_PENDING_REQUESTS) {
          throw conflict('Đã đạt giới hạn yêu cầu đang chờ duyệt.', null, 'too_many_requests');
        }
        if (workMode === 'full_time') await _assertNoOtherFullTime(vetUser.id, providerId, tx);
        await models.vetFacilities.upsertRequest(vetUser.id, providerId, workMode, tx);
        await models.audit.log({
          actorUserId: vetUser.id,
          action: 'vet_link_request',
          targetType: 'vet_facility',
          targetId: vetUser.id,
          detail: JSON.stringify({ providerId, workMode })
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
        throw conflict('Bạn vẫn còn lịch hẹn chưa xử lý tại cơ sở này.', undefined, 'has_active_bookings');
      }

      await models.transaction(async (tx) => {
        await _lockVet(tx, vetUser.id);
        const fresh = await models.vetFacilities.getLink(vetUser.id, providerId, tx);
        if (!fresh || fresh.status !== 'active' || fresh.isPrimary) throw conflict('Liên kết đã thay đổi, vui lòng tải lại.', null, 'invalid_transition');
        if (await models.vetFacilities.hasFutureBookings(vetUser.id, providerId, today(), tx)) {
          throw conflict('Bạn vẫn còn lịch hẹn chưa xử lý tại cơ sở này.', null, 'has_active_bookings');
        }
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

    async approveLink(providerUser, vetId, input = {}) {
      const fac = await _requireActiveFacility(providerUser.providerId);
      const link = await models.vetFacilities.getLink(vetId, providerUser.providerId);
      if (!link) throw notFound('Không tìm thấy yêu cầu liên kết này.');
      if (link.status !== 'pending') {
        throw conflict('Chỉ có thể duyệt yêu cầu đang chờ.', undefined, 'invalid_transition');
      }
      // Hình thức: cơ sở có thể chọn khác nguyện vọng; mặc định lấy nguyện vọng lúc bác sĩ xin.
      const workMode = parseWorkMode(input && input.workMode, link.requestedWorkMode || 'shift');
      if (!workMode) {
        throw validation('Hình thức làm việc không hợp lệ.', { workMode: 'Hình thức làm việc phải là full_time hoặc shift.' });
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
        await _lockVet(tx, vetId);
        // Đọc lại SAU khóa: trạng thái/hình thức có thể đã đổi.
        const fresh = await models.vetFacilities.getLink(vetId, providerUser.providerId, tx);
        if (!fresh || fresh.status !== 'pending') {
          throw conflict('Trạng thái liên kết đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
        }
        if (workMode === 'full_time') {
          await _assertNoOtherFullTime(vetId, providerUser.providerId, tx);
          await _assertNoShiftOverlap(vetId, providerUser.providerId, tx);
        }
        const ok = await models.vetFacilities.updateStatus(vetId, providerUser.providerId, {
          from: 'pending',
          to: 'active',
          decidedBy: providerUser.id
        }, tx);
        if (!ok) throw conflict('Trạng thái liên kết đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
        await models.vetFacilities.setWorkMode(vetId, providerUser.providerId, workMode, tx);
        // full_time theo giờ cơ sở (custom=false); shift tự chọn giờ (custom=true, chưa có khung nào cho tới khi bác sĩ chọn).
        await models.vetSchedule.saveVetSchedule(vetId, providerUser.providerId, workMode === 'shift', [], tx);
        if (workMode === 'full_time') {
          await models.vetFacilities.setHomeProvider(vetId, providerUser.providerId, tx);
        }
        await models.audit.log({
          actorUserId: providerUser.id,
          action: 'vet_link_approve',
          targetType: 'vet_facility',
          targetId: vetId,
          detail: JSON.stringify({ providerId: providerUser.providerId, workMode, requestedWorkMode: link.requestedWorkMode || 'shift' })
        }, tx);
      });
      await notifier.send([vetId], {
        type: NT.VETLINK_APPROVED,
        params: { providerName: fac.name },
        dedupeKey: `vetlink:${String(vetId).toLowerCase()}:${providerUser.providerId}:approved:${stamp()}`
      }, { actorUserId: providerUser.id });
      return models.vetFacilities.getLink(vetId, providerUser.providerId);
    },

    /**
     * Cơ sở đổi hình thức làm việc của bác sĩ đang liên kết `active`.
     * - shift -> full_time: không có full_time khác; giờ mở cửa cơ sở không giao lịch shift ở nơi khác (409 kèm danh sách ô vướng);
     *   ScheduleCustom=0 (xóa khung riêng), Users.ProviderId = cơ sở này.
     * - full_time -> shift: ScheduleCustom=1; nếu bác sĩ chưa có khung riêng tại đây thì chép giờ mở cửa hiện tại của cơ sở
     *   (lịch hiệu lực không đổi, lịch hẹn không bị ảnh hưởng); Users.ProviderId = NULL khi đang trỏ tới cơ sở này.
     */
    async changeWorkMode(providerUser, vetId, input = {}) {
      const fac = await _requireActiveFacility(providerUser.providerId);
      const providerId = providerUser.providerId;
      const workMode = parseWorkMode(input && input.workMode, null);
      if (!workMode) {
        throw validation('Hình thức làm việc không hợp lệ.', { workMode: 'Hình thức làm việc phải là full_time hoặc shift.' });
      }
      const todayYmd = todayInTz(clock(), config.timezone);
      let previous = null;
      await models.transaction(async (tx) => {
        await _lockVet(tx, vetId);
        const link = await models.vetFacilities.getLink(vetId, providerId, tx);
        if (!link) throw notFound('Không tìm thấy liên kết này.');
        if (link.status !== 'active') {
          throw conflict('Chỉ có thể đổi hình thức làm việc của liên kết đang hoạt động.', undefined, 'invalid_transition');
        }
        if (link.workMode === workMode) {
          throw conflict('Bác sĩ đang làm việc theo hình thức này.', undefined, 'work_mode_unchanged');
        }
        previous = link.workMode;

        if (workMode === 'full_time') {
          await _assertNoOtherFullTime(vetId, providerId, tx);
          await _assertNoShiftOverlap(vetId, providerId, tx);
          await models.vetSchedule.saveVetSchedule(vetId, providerId, false, [], tx);
          await models.vetFacilities.setWorkMode(vetId, providerId, 'full_time', tx);
          await models.vetFacilities.setHomeProvider(vetId, providerId, tx);
        } else {
          if (!link.scheduleCustom) {
            const facData = await models.schedule.getForProvider(providerId, todayYmd);
            const weekly = formatWeeklyDto(facData.custom, facData.weeklyRows);
            await models.vetSchedule.saveVetSchedule(vetId, providerId, true, weekly, tx);
          }
          await models.vetFacilities.setWorkMode(vetId, providerId, 'shift', tx);
          if (link.isPrimary) await models.vetFacilities.setHomeProvider(vetId, null, tx);
        }
        await models.audit.log({
          actorUserId: providerUser.id,
          action: 'vet_link_work_mode',
          targetType: 'vet_facility',
          targetId: vetId,
          detail: JSON.stringify({ providerId, from: previous, to: workMode })
        }, tx);
      });
      await notifier.guard(async () => {
        await notifier.send([vetId], {
          type: NT.VETLINK_WORKMODE_CHANGED,
          params: { providerName: fac.name, workMode },
          dedupeKey: `vetlink:${String(vetId).toLowerCase()}:${providerId}:workmode:${workMode}:${stamp()}`
        }, { actorUserId: providerUser.id });
      });
      return models.vetFacilities.getLink(vetId, providerId);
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
        throw conflict('Bác sĩ vẫn còn lịch hẹn chưa xử lý tại cơ sở này.', undefined, 'has_active_bookings');
      }
      await models.transaction(async (tx) => {
        await _lockVet(tx, vetId);
        const fresh = await models.vetFacilities.getLink(vetId, providerUser.providerId, tx);
        if (!fresh || fresh.status !== 'active' || fresh.isPrimary) throw conflict('Liên kết đã thay đổi, vui lòng tải lại.', null, 'invalid_transition');
        if (await models.vetFacilities.hasFutureBookings(vetId, providerUser.providerId, today(), tx)) {
          throw conflict('Bác sĩ vẫn còn lịch hẹn chưa xử lý tại cơ sở này.', null, 'has_active_bookings');
        }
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
