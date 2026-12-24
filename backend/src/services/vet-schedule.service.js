'use strict';

const crypto = require('node:crypto');
const { notFound, validation, conflict, AppError } = require('../utils/errors');
const { TIME_SLOTS } = require('../utils/time-slots');
const { nowInTz, todayInTz, isValidYmd, addDays } = require('../utils/time');
const { createSafeNotifier } = require('../utils/safe-notifier');
const { NOTIFICATION_TYPES: NT, formatWhen, MAX_WHEN_LIST } = require('../utils/notification-types');
const { overlapSlots, intersectMaps, conflictData } = require('../utils/work-mode');
const {
  LIMITS: PROVIDER_LIMITS,
  formatWeeklyDto,
  validateScheduleInput
} = require('./provider-schedule.service');

const VET_LIMITS = {
  reasonMax: PROVIDER_LIMITS.reasonMax,
  absencesMax: PROVIDER_LIMITS.daysOffMax,
  horizonDays: PROVIDER_LIMITS.horizonDays,
  rangeMaxDays: PROVIDER_LIMITS.rangeMaxDays
};

const VALID_SLOTS = new Set(TIME_SLOTS);
const { findOverlaps } = require('../utils/schedule-integrity');

function daysBetween(fromYmd, toYmd) {
  const a = new Date(`${fromYmd}T00:00:00Z`).getTime();
  const b = new Date(`${toYmd}T00:00:00Z`).getTime();
  return Math.round((b - a) / 86400000) + 1;
}

function validateAbsenceInput(body, today, maxDate) {
  const errors = {};
  const from = typeof body?.from === 'string' ? body.from.trim() : '';
  const to = typeof body?.to === 'string' ? body.to.trim() : (from || '');
  const mode = body?.mode === 'custom' ? 'custom' : (body?.mode === 'closed' || body?.mode === undefined ? 'closed' : null);

  if (!from || !isValidYmd(from)) {
    errors.from = 'Ngày bắt đầu phải có định dạng YYYY-MM-DD.';
  } else if (from < today) {
    errors.from = 'Không thể đăng ký lịch vắng trong quá khứ.';
  } else if (from > maxDate) {
    errors.from = `Chỉ được đăng ký trước tối đa ${VET_LIMITS.horizonDays} ngày.`;
  }

  if (!to || !isValidYmd(to)) {
    errors.to = 'Ngày kết thúc phải có định dạng YYYY-MM-DD.';
  } else if (from && isValidYmd(from) && to < from) {
    errors.to = 'Ngày kết thúc phải lớn hơn hoặc bằng ngày bắt đầu.';
  } else if (to > maxDate) {
    errors.to = `Chỉ được đăng ký trước tối đa ${VET_LIMITS.horizonDays} ngày.`;
  } else if (from && isValidYmd(from) && daysBetween(from, to) > VET_LIMITS.rangeMaxDays) {
    errors.to = `Khoảng thời gian vắng tối đa ${VET_LIMITS.rangeMaxDays} ngày.`;
  }

  if (!mode) {
    errors.mode = 'Chế độ vắng phải là closed hoặc custom.';
  }

  let slots = [];
  if (mode === 'custom') {
    if (!Array.isArray(body?.slots) || body.slots.length === 0) {
      errors.slots = 'Vui lòng chọn ít nhất một khung giờ vắng.';
    } else {
      const seen = new Set();
      for (const s of body.slots) {
        if (typeof s !== 'string' || !VALID_SLOTS.has(s)) {
          errors.slots = 'Khung giờ không hợp lệ.';
          break;
        }
        seen.add(s);
      }
      if (!errors.slots) {
        slots = TIME_SLOTS.filter((t) => seen.has(t));
      }
    }
  }

  let reason = null;
  if (body?.reason !== undefined && body?.reason !== null) {
    if (typeof body.reason !== 'string') {
      errors.reason = 'Lý do vắng phải là chuỗi ký tự.';
    } else {
      const trimmed = body.reason.trim();
      if (trimmed.length > VET_LIMITS.reasonMax) {
        errors.reason = `Lý do vắng tối đa ${VET_LIMITS.reasonMax} ký tự.`;
      } else if (trimmed.length > 0) {
        reason = trimmed;
      }
    }
  }

  if (Object.keys(errors).length) {
    throw validation('Dữ liệu lịch vắng không hợp lệ.', errors);
  }
  return { from, to, mode, slots, reason };
}

function toWeeklySlotMap(custom, weeklyRows) {
  const map = new Map();
  for (let wd = 1; wd <= 7; wd += 1) {
    map.set(wd, custom ? new Set() : new Set(TIME_SLOTS));
  }
  if (custom && Array.isArray(weeklyRows)) {
    for (const r of weeklyRows) {
      const wd = Number(r.Weekday ?? r.weekday);
      if (map.has(wd)) map.get(wd).add(r.SlotTime ?? r.slotTime);
    }
  }
  return map;
}

function createVetScheduleService({ models, config, clock = () => new Date(), notificationService = null }) {
  const notifier = createSafeNotifier({ models, notificationService });
  /**
   * R1: khóa ứng dụng theo bác sĩ ở ĐẦU mọi transaction ghi lịch bác sĩ (lưu lịch tuần/ScheduleCustom, thêm/sửa/xóa ngày vắng),
   * cùng khóa với tạo lịch/xác nhận/gán bác sĩ nên hai bên không chạy đua. Hết hạn khóa -> 409 busy_retry.
   */
  async function lockVet(tx, vetId) {
    if (!(await models.schedule.acquireIntegrityLock(tx))) throw conflict('Hệ thống đang bận, vui lòng thử lại.', null, 'busy_retry');
    if (!(await models.vetSchedule.acquireVetLock(tx, vetId))) {
      throw conflict('Hệ thống đang bận, vui lòng thử lại.', undefined, 'busy_retry');
    }
  }
  /**
   * Cơ sở được thao tác: providerId truyền vào > cơ sở chính (Users.ProviderId) > (chỉ GET) liên kết active
   * đầu tiên theo DecidedAt tăng dần rồi ProviderId. Bác sĩ độc lập không có cơ sở chính.
   */
  async function resolveProviderId(actor, rawProviderId, { forWrite = false } = {}) {
    const pid = typeof rawProviderId === 'string' && rawProviderId.trim()
      ? rawProviderId.trim()
      : actor.providerId;
    if (pid) return pid;
    if (forWrite) {
      throw validation('Vui lòng chọn cơ sở cần cập nhật lịch.', { providerId: 'Vui lòng chọn cơ sở.' });
    }
    const links = (await models.vetFacilities.listByVet(actor.id)).filter((l) => l.status === 'active');
    links.sort((x, y) => {
      const dx = x.decidedAt ? new Date(x.decidedAt).getTime() : 0;
      const dy = y.decidedAt ? new Date(y.decidedAt).getTime() : 0;
      if (dx !== dy) return dx - dy;
      return String(x.providerId) < String(y.providerId) ? -1 : 1;
    });
    if (!links.length) throw new AppError(404, 'no_active_link', 'Bạn chưa có liên kết cơ sở nào đang hoạt động.');
    return links[0].providerId;
  }

  async function getSchedule(actor, query = {}) {
    const providerId = await resolveProviderId(actor, query.providerId);
    const today = todayInTz(clock(), config.timezone);

    const vetFac = await models.vetSchedule.getForVetFacility(actor.id, providerId);
    if (!vetFac) throw notFound('Không tìm thấy liên kết cơ sở đang hoạt động.');

    const facData = await models.schedule.getForProvider(providerId, today);
    const link = await models.vetFacilities.getLink(actor.id, providerId);
    const absences = await models.vetSchedule.listAbsences(actor.id, today);
    const absencesWithAffected = await Promise.all(
      absences.map(async (a) => ({
        ...a,
        affectedBookings: await models.vetSchedule.countAffectedBookingsForAbsence(
          actor.id,
          a.from,
          a.to,
          a.mode,
          a.slots
        )
      }))
    );

    return {
      providerId: vetFac.providerId,
      providerName: vetFac.providerName,
      custom: vetFac.custom,
      workMode: link ? link.workMode : null,
      weekly: formatWeeklyDto(vetFac.custom, vetFac.weeklyRows),
      facilityWeekly: formatWeeklyDto(facData.custom, facData.weeklyRows),
      absences: absencesWithAffected,
      limits: { ...VET_LIMITS }
    };
  }

  /**
   * Tổng quan lịch của bác sĩ ở MỌI cơ sở đang hoạt động (chỉ đọc) để giao diện phân màu và hiện giờ trực chéo.
   * Số truy vấn không tăng theo số cơ sở: listActiveByVet + 2 truy vấn theo lô + 1 truy vấn lịch vắng.
   * weekly = lịch hiệu lực = (custom ? khung bác sĩ bật : giờ mở cửa) GIAO với giờ mở cửa cơ sở (đúng isVetSlotOpen).
   * Thứ tự cơ sở = thứ tự listActiveByVet (DecidedAt tăng dần rồi ProviderId) vì giao diện gán màu theo thứ tự này.
   */
  async function getOverview(actor) {
    const today = todayInTz(clock(), config.timezone);
    const links = (await models.vetFacilities.listActiveByVet(actor.id)).filter((l) => l.isActive);
    if (!links.length) return { facilities: [], absences: [] };

    const providerIds = links.map((l) => l.providerId);
    const [vetMap, facMap, absenceRanges] = await Promise.all([
      models.vetSchedule.getForVetFacilities(actor.id, providerIds),
      models.schedule.getForProviders(providerIds, today),
      models.vetSchedule.listAbsenceRanges(actor.id, today)
    ]);

    const facilities = links.map((link) => {
      const fac = facMap.get(link.providerId) || { custom: false, weeklyRows: [] };
      const vet = vetMap.get(link.providerId) || { custom: false, weeklyRows: [] };
      const openWeekly = formatWeeklyDto(fac.custom, fac.weeklyRows);
      const vetWeekly = formatWeeklyDto(vet.custom, vet.weeklyRows);
      const weekly = openWeekly.map((day, i) => {
        const own = new Set(vetWeekly[i].slots);
        const slots = vet.custom ? day.slots.filter((s) => own.has(s)) : [...day.slots];
        return { weekday: day.weekday, slots };
      });
      return {
        providerId: link.providerId,
        name: link.name,
        isPrimary: Boolean(actor.providerId) && actor.providerId === link.providerId,
        workMode: link.workMode || null,
        custom: Boolean(vet.custom),
        weekly,
        openWeekly: openWeekly.map((day) => ({ weekday: day.weekday, slots: [...day.slots] }))
      };
    });

    return {
      facilities,
      absences: absenceRanges.map((a) => ({ fromDate: a.fromDate, toDate: a.toDate, mode: a.mode }))
    };
  }

  async function updateSchedule(actor, body) {
    const providerId = await resolveProviderId(actor, body?.providerId, { forWrite: true });
    const { errors, value } = validateScheduleInput(body);
    if (Object.keys(errors).length || !value) {
      throw validation('Dữ liệu lịch làm việc không hợp lệ.', errors);
    }

    const now = nowInTz(clock(), config.timezone);
    const today = now.date;
    const nowTime = now.time;
    const noticeDays = Number.isInteger(config?.vetScheduleNoticeDays) ? config.vetScheduleNoticeDays : 7;
    const noticeCutoffDate = addDays(today, noticeDays);
    const newRows = value.custom
      ? value.weekly.flatMap((w) => w.slots.map((s) => ({ Weekday: w.weekday, SlotTime: s })))
      : [];
    const newMap = toWeeklySlotMap(value.custom, newRows);

    // R1: mọi thứ đọc để quyết định (liên kết, lịch cũ, lịch bị ảnh hưởng) nằm TRONG transaction, SAU khóa bác sĩ,
    // để không dựa vào ảnh chụp cũ khi có lần đặt lịch/gán bác sĩ đồng thời.
    const { affectedTotal, conflictsWithFacility } = await models.transaction(async (tx) => {
      await lockVet(tx, actor.id);
      const vetFac = await models.vetSchedule.getForVetFacility(actor.id, providerId, tx);
      if (!vetFac) throw notFound('Không tìm thấy liên kết cơ sở đang hoạt động.');

      const facData = await models.schedule.getForProvider(providerId, today);
      const facMap = toWeeklySlotMap(facData.custom, facData.weeklyRows);

      // Khóa theo hình thức đã chốt: full_time theo giờ cơ sở (custom=false), shift tự chọn giờ (custom=true).
      // Chỉ chặn việc TẠO MỚI trạng thái lệch (bật lịch riêng cho full_time / tắt lịch riêng của shift); dữ liệu cũ đã lệch vẫn lưu được.
      const link = await models.vetFacilities.getLink(actor.id, providerId, tx);
      const workMode = link ? link.workMode : null;
      if (workMode === 'full_time' && value.custom && !vetFac.custom) {
        throw conflict(
          'Bạn làm toàn thời gian tại cơ sở này nên theo giờ mở cửa của cơ sở; không thể tự chọn khung giờ.',
          null,
          'work_mode_locked',
          { workMode }
        );
      }
      if (workMode === 'shift' && !value.custom && vetFac.custom) {
        throw conflict(
          'Bạn làm theo ca tại cơ sở này nên cần tự chọn khung giờ làm việc.',
          null,
          'work_mode_locked',
          { workMode }
        );
      }

      const conflicts = [];
      if (value.custom) {
        for (const item of value.weekly) {
          const facSlots = facMap.get(item.weekday) || new Set();
          for (const time of item.slots) {
            if (!facSlots.has(time)) {
              conflicts.push({ weekday: item.weekday, time });
            }
          }
        }
      }

      // Chặn cứng trùng lịch 2 chiều: khung giờ hiệu lực ở cơ sở này KHÔNG được giao với lịch hiệu lực của BẤT KỲ cơ sở active khác
      // (full_time lẫn shift). Lịch hiệu lực cơ sở khác = (lịch riêng ? khung đã bật : giờ mở cửa) GIAO giờ mở cửa cơ sở đó.
      if (value.custom) {
        const otherLinks = (await models.vetFacilities.listActiveByVet(actor.id, tx))
          .filter((l) => l.providerId !== providerId && l.isActive);
        if (otherLinks.length) {
          const otherIds = otherLinks.map((l) => l.providerId);
          const [otherFac, otherVet] = await Promise.all([
            models.schedule.getForProviders(otherIds, today),
            models.vetSchedule.getForVetFacilities(actor.id, otherIds)
          ]);
          // Chỉ xét ô thực sự hiệu lực tại cơ sở này (khung mới ∩ giờ mở cửa cơ sở này).
          const effectiveHere = intersectMaps(newMap, facMap);
          const overlaps = [];
          for (const l of otherLinks) {
            const f = otherFac.get(l.providerId) || { custom: false, weeklyRows: [] };
            const v = otherVet.get(l.providerId) || { custom: false, weeklyRows: [] };
            const open = toWeeklySlotMap(f.custom, f.weeklyRows);
            const effectiveThere = v.custom ? intersectMaps(open, toWeeklySlotMap(true, v.weeklyRows)) : open;
            for (const o of overlapSlots(effectiveHere, effectiveThere)) {
              overlaps.push({ providerId: l.providerId, providerName: l.name, ...o });
            }
          }
          if (overlaps.length) {
            throw conflict(
              'Khung giờ bạn chọn trùng với lịch làm việc của bạn ở cơ sở khác. Hãy tắt các khung đó ở cơ sở kia trước khi chọn ở đây.',
              null,
              'schedule_overlap',
              conflictData(overlaps)
            );
          }
        }
      }

      // Ngoại lệ giờ mở cửa có thể mở thêm ca ngoài mẫu tuần; kiểm tra cả những ngày này.
      const nextVet = { custom: value.custom, weeklyRows: newRows };
      const links = (await models.vetFacilities.listActiveByVet(actor.id, tx)).filter((l) => l.providerId !== providerId && l.isActive);
      for (const l of links) {
        const other = await models.vetSchedule.getForVetFacility(actor.id, l.providerId, tx);
        if (!other) continue;
        const otherFacility = await models.schedule.getForProvider(l.providerId, today, tx);
        const dates = [...new Set([...(facData.daysOff || []), ...(otherFacility.daysOff || [])].map(d => d.date))];
        const dateConflicts = findOverlaps(facData, nextVet, otherFacility, other, dates);
        if (dateConflicts.length) throw conflict('Lịch làm việc trùng với cơ sở khác vào ngày ngoại lệ.', null, 'schedule_overlap', {
          conflicts: dateConflicts.slice(0, 30), conflictTotal: dateConflicts.length
        });
      }

      const oldMap = toWeeklySlotMap(vetFac.custom, vetFac.weeklyRows);
      const removedByWeekday = new Map();
      for (let wd = 1; wd <= 7; wd += 1) {
        const oldSlots = oldMap.get(wd);
        const newSlots = newMap.get(wd);
        const removed = new Set();
        for (const t of oldSlots) {
          if (!newSlots.has(t)) removed.add(t);
        }
        if (removed.size > 0) removedByWeekday.set(wd, removed);
      }

      if (removedByWeekday.size > 0) {
        const initial = await models.vetSchedule.listAffectedBookingsForSchedule(
          actor.id,
          providerId,
          removedByWeekday,
          today,
          nowTime,
          500,
          tx
        );
        const locked = initial.items.filter((b) => b.date <= noticeCutoffDate);
        if (locked.length > 0) {
          throw conflict(
            `Không thể tắt khung giờ đã có lịch hẹn trong vòng ${noticeDays} ngày tới. Vui lòng liên hệ cơ sở để điều phối lại các ca này trước.`,
            null,
            'schedule_notice_7_days',
            { lockedBookings: locked.slice(0, 20), lockedTotal: locked.length }
          );
        }
        if (initial.total > 0 && !value.confirmAffected) {
          throw conflict(
            `Có ${initial.total} lịch hẹn bị ảnh hưởng sau ${noticeDays} ngày tới. Vui lòng xác nhận để tiếp tục.`,
            null,
            'schedule_affected_confirm',
            { affectedBookings: initial.items.slice(0, 20), affectedTotal: initial.total }
          );
        }
      }

      await models.vetSchedule.saveVetSchedule(actor.id, providerId, value.custom, value.weekly, tx);

      let total = 0;
      if (removedByWeekday.size > 0) {
        const recheck = await models.vetSchedule.listAffectedBookingsForSchedule(
          actor.id,
          providerId,
          removedByWeekday,
          today,
          nowTime,
          500,
          tx
        );
        const lockedAfter = recheck.items.filter((b) => b.date <= noticeCutoffDate);
        if (lockedAfter.length > 0) {
          throw conflict(
            `Không thể tắt khung giờ đã có lịch hẹn trong vòng ${noticeDays} ngày tới. Vui lòng liên hệ cơ sở để điều phối lại các ca này trước.`,
            null,
            'schedule_notice_7_days',
            { lockedBookings: lockedAfter.slice(0, 20), lockedTotal: lockedAfter.length }
          );
        }
        total = recheck.total;
      }

      await models.audit.log({
        actorUserId: actor.id,
        action: 'vet_schedule_update',
        targetType: 'vet_facility',
        targetId: actor.id,
        detail: JSON.stringify({ providerId, affectedCount: total })
      }, tx);
      return { affectedTotal: total, conflictsWithFacility: conflicts };
    });

    return {
      providerId,
      custom: value.custom,
      weekly: formatWeeklyDto(value.custom, newRows),
      conflictsWithFacility,
      affectedBookings: affectedTotal,
      affectedTotal
    };
  }

  /** Một truy vấn lấy lịch bị ảnh hưởng, gom theo khách (1 thông báo/khách/đợt vắng) và theo cơ sở (1 thông báo/cơ sở). */
  async function notifyAbsenceAffected(actor, absenceId, input) {
    const rows = await models.vetSchedule.listAffectedBookingsForAbsence(actor.id, input.from, input.to, input.mode, input.slots);
    if (!rows.length) return;
    // SLOT-B: một khung có thể có NHIỀU lịch của cùng bác sĩ/khách (cộng dồn phút) -> liệt kê mỗi mốc giờ MỘT lần.
    const summarize = (list) => {
      const whens = [...new Set(list.map((r) => formatWhen(r.date, r.time)))];
      return { whenList: whens.slice(0, MAX_WHEN_LIST), moreCount: Math.max(0, whens.length - MAX_WHEN_LIST) };
    };
    const group = (keyFn) => {
      const map = new Map();
      for (const r of rows) {
        const k = keyFn(r);
        if (!map.has(k)) map.set(k, []);
        map.get(k).push(r);
      }
      return map;
    };
    for (const [, list] of group((r) => r.ownerId)) {
      const names = [...new Set(list.map((r) => r.providerName).filter(Boolean))].slice(0, 2);
      await notifier.send([list[0].ownerId], {
        type: NT.SCHEDULE_ABSENCE_AFFECTED,
        params: { audience: 'customer', absenceId, providerName: names.join(', ') || 'cơ sở', ...summarize(list) },
        dedupeKey: `absence:${absenceId}:${list[0].bookingId}`
      }, { actorUserId: actor.id });
    }
    for (const [providerId, list] of group((r) => r.providerId)) {
      const ids = await models.notifications.listUserIdsByProvider(providerId, ['provider']);
      await notifier.send(ids, {
        type: NT.SCHEDULE_ABSENCE_AFFECTED,
        params: { audience: 'provider', absenceId, providerName: list[0].providerName || 'cơ sở', vetName: actor.fullName, ...summarize(list) },
        dedupeKey: `absence:${absenceId}:p:${providerId}`
      }, { actorUserId: actor.id });
    }
  }

  async function addAbsence(actor, body) {
    const today = todayInTz(clock(), config.timezone);
    const maxDate = addDays(today, VET_LIMITS.horizonDays);
    const input = validateAbsenceInput(body, today, maxDate);
    const absenceId = crypto.randomUUID();

    const result = await models.transaction(async (tx) => {
      await lockVet(tx, actor.id);
      const currentCount = await models.vetSchedule.countAbsences(actor.id, tx);
      if (currentCount >= VET_LIMITS.absencesMax) {
        throw conflict(`Bạn đã đạt giới hạn tối đa ${VET_LIMITS.absencesMax} lịch vắng.`);
      }
      const created = await models.vetSchedule.createAbsence(actor.id, { absenceId, ...input }, tx);
      const affectedBookings = await models.vetSchedule.countAffectedBookingsForAbsence(
        actor.id,
        input.from,
        input.to,
        input.mode,
        input.slots,
        tx
      );
      await models.audit.log({
        actorUserId: actor.id,
        action: 'vet_absence_add',
        targetType: 'vet_absence',
        targetId: absenceId,
        detail: null
      }, tx);
      return { ...created, affectedBookings };
    });

    // F6-C (sau commit, best-effort): báo khách và cơ sở có lịch bị ảnh hưởng. Không nêu lý do vắng, không tự hủy lịch.
    if (result.affectedBookings > 0) {
      await notifier.guard(() => notifyAbsenceAffected(actor, absenceId, input));
    }

    return result;
  }

  async function updateAbsence(actor, absenceId, body) {
    const today = todayInTz(clock(), config.timezone);
    const maxDate = addDays(today, VET_LIMITS.horizonDays);
    const input = validateAbsenceInput(body, today, maxDate);

    const result = await models.transaction(async (tx) => {
      await lockVet(tx, actor.id);
      const updated = await models.vetSchedule.updateAbsence(actor.id, absenceId, input, tx);
      if (!updated) throw notFound('Không tìm thấy lịch vắng.');
      const affectedBookings = await models.vetSchedule.countAffectedBookingsForAbsence(
        actor.id,
        input.from,
        input.to,
        input.mode,
        input.slots,
        tx
      );
      await models.audit.log({
        actorUserId: actor.id,
        action: 'vet_absence_update',
        targetType: 'vet_absence',
        targetId: absenceId,
        detail: null
      }, tx);
      return { ...updated, affectedBookings };
    });

    return result;
  }

  async function removeAbsence(actor, absenceId) {
    await models.transaction(async (tx) => {
      await lockVet(tx, actor.id);
      const removed = await models.vetSchedule.removeAbsence(actor.id, absenceId, tx);
      if (!removed) throw notFound('Không tìm thấy lịch vắng.');
      await models.audit.log({
        actorUserId: actor.id,
        action: 'vet_absence_remove',
        targetType: 'vet_absence',
        targetId: absenceId,
        detail: null
      }, tx);
    });
    return { id: absenceId };
  }

  return { getSchedule, getOverview, updateSchedule, addAbsence, updateAbsence, removeAbsence };
}

module.exports = { createVetScheduleService, VET_LIMITS, toWeeklySlotMap };
