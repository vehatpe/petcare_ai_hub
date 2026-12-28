'use strict';

const { AppError, notFound, validation, conflict } = require('../utils/errors');
const { TIME_SLOTS } = require('../utils/time-slots');
const { todayInTz, isValidYmd, addDays } = require('../utils/time');
const { WEEKDAY_LABELS, isSlotOpen, toScheduleCheck } = require('../utils/schedule');

const { rowsFor, findOverlaps, overlapKey } = require('../utils/schedule-integrity');

const LIMITS = {
  reasonMax: 200,
  daysOffMax: 200,
  horizonDays: 365,
  rangeMaxDays: 60
};

const VALID_SLOTS = new Set(TIME_SLOTS);

function formatWeeklyDto(custom, weeklyRows) {
  const byDay = new Map();
  for (const r of weeklyRows) {
    const wd = Number(r.Weekday);
    if (!byDay.has(wd)) byDay.set(wd, new Set());
    byDay.get(wd).add(r.SlotTime);
  }
  const weekly = [];
  for (let wd = 1; wd <= 7; wd += 1) {
    const slots = custom
      ? TIME_SLOTS.filter((t) => byDay.get(wd)?.has(t))
      : [...TIME_SLOTS];
    weekly.push({ weekday: wd, label: WEEKDAY_LABELS[wd], slots });
  }
  return weekly;
}

function validateScheduleInput(body) {
  const errors = {};
  if (body && body.confirmAffected !== undefined && typeof body.confirmAffected !== 'boolean') {
    errors.confirmAffected = 'Giá trị xác nhận lịch bị ảnh hưởng phải là kiểu boolean.';
  }
  const confirmAffected = body?.confirmAffected === true;
  if (!body || typeof body.custom !== 'boolean') {
    errors.custom = 'Trạng thái tùy chỉnh lịch phải là kiểu boolean.';
    return { errors, value: null };
  }
  if (!body.custom) {
    return { errors, value: { custom: false, weekly: [], confirmAffected } };
  }
  if (!Array.isArray(body.weekly)) {
    errors.weekly = 'Danh sách lịch theo tuần là bắt buộc khi bật tùy chỉnh.';
    return { errors, value: null };
  }
  const seenWeekdays = new Set();
  const normalized = [];
  body.weekly.forEach((item, idx) => {
    if (!item || !Number.isInteger(item.weekday) || item.weekday < 1 || item.weekday > 7) {
      errors[`weekly.${idx}`] = 'Thứ trong tuần phải là số nguyên từ 1 đến 7.';
      return;
    }
    if (seenWeekdays.has(item.weekday)) {
      errors[`weekly.${idx}`] = 'Thứ trong tuần bị trùng lặp.';
      return;
    }
    seenWeekdays.add(item.weekday);
    if (!Array.isArray(item.slots)) {
      errors[`weekly.${idx}`] = 'Danh sách khung giờ phải là mảng.';
      return;
    }
    const seenSlots = new Set();
    for (const slot of item.slots) {
      if (typeof slot !== 'string' || !VALID_SLOTS.has(slot)) {
        errors[`weekly.${idx}`] = 'Khung giờ không hợp lệ.';
        return;
      }
      if (seenSlots.has(slot)) {
        errors[`weekly.${idx}`] = 'Khung giờ trong ngày bị trùng lặp.';
        return;
      }
      seenSlots.add(slot);
    }
    normalized.push({
      weekday: item.weekday,
      slots: TIME_SLOTS.filter((t) => seenSlots.has(t))
    });
  });
  return { errors, value: { custom: true, weekly: normalized, confirmAffected } };
}

function createProviderScheduleService({ models, config, clock = () => new Date() }) {
  async function assertFacilityActive(providerId) {
    const provider = await models.providerMember.getProviderProfile(providerId);
    if (!provider) throw notFound('Không tìm thấy cơ sở đối tác.');
    if (!provider.isActive) {
      throw new AppError(403, 'facility_inactive', 'Cơ sở đối tác đã bị khóa hoặc ngừng hoạt động.');
    }
  }

  async function getSchedule(actor) {
    const today = todayInTz(clock(), config.timezone);
    const data = await models.schedule.getForProvider(actor.providerId, today);
    return {
      custom: data.custom,
      slotTimes: [...TIME_SLOTS],
      weekly: formatWeeklyDto(data.custom, data.weeklyRows),
      daysOff: data.daysOff,
      limits: { ...LIMITS }
    };
  }

  // Khóa chung thay đổi lịch/liên kết trước khóa từng bác sĩ, tránh hai cơ sở cùng mở ca.
  async function prepareChange(providerId, tx) {
    if (!(await models.schedule.acquireIntegrityLock(tx))) throw conflict('Hệ thống đang bận, vui lòng thử lại.', null, 'busy_retry');
    const vetIds = await models.vetFacilities.listLinkedVetIds(providerId, tx);
    for (const id of [...new Set(vetIds)].sort()) {
      if (!(await models.vetSchedule.acquireVetLock(tx, id))) throw conflict('Hệ thống đang bận, vui lòng thử lại.', null, 'busy_retry');
    }
    return { vetIds, old: await models.schedule.getForProvider(providerId, todayInTz(clock(), config.timezone), tx) };
  }

  async function assertNoNewOverlaps(providerId, context, next, tx, datesOnly = null) {
    const today = todayInTz(clock(), config.timezone);
    const conflicts = [];
    for (const vetId of context.vetIds) {
      const here = await models.vetSchedule.getForVetFacility(vetId, providerId, tx);
      if (!here) continue;
      const links = await models.vetFacilities.listActiveByVet(vetId, tx);
      for (const link of links.filter((l) => l.providerId !== providerId && l.isActive)) {
        const other = await models.vetSchedule.getForVetFacility(vetId, link.providerId, tx);
        if (!other) continue;
        const fac = await models.schedule.getForProvider(link.providerId, today, tx);
        const before = new Set(findOverlaps(context.old, here, fac, other, datesOnly).map(overlapKey));
        for (const x of findOverlaps(next, here, fac, other, datesOnly)) {
          // Không tạo giao ca mới; vẫn cho sửa từng phần dữ liệu cũ đã trùng.
          if (!before.has(overlapKey(x))) conflicts.push({ ...x, vetId });
        }
      }
    }
    if (conflicts.length) throw conflict('Giờ mở cửa mới làm trùng ca của bác sĩ tại cơ sở khác. Vui lòng điều chỉnh ca làm trước.', null, 'schedule_overlap', {
      conflicts: conflicts.slice(0, 30), conflictTotal: conflicts.length
    });
  }

  function withOverrides(raw, changes) {
    const byDate = new Map((raw.daysOff || []).map((d) => [d.date, d]));
    for (const [date, value] of changes) {
      if (value) byDate.set(date, value);
      else byDate.delete(date);
    }
    return { ...raw, daysOff: [...byDate.values()] };
  }

  async function updateSchedule(actor, body) {
    await assertFacilityActive(actor.providerId);
    const { errors, value } = validateScheduleInput(body);
    if (Object.keys(errors).length) {
      throw validation('Dữ liệu lịch làm việc chưa hợp lệ.', errors);
    }
    const openCounts = {};
    for (let wd = 1; wd <= 7; wd += 1) {
      const found = value.weekly.find((d) => d.weekday === wd);
      openCounts[wd] = value.custom ? (found ? found.slots.length : 0) : TIME_SLOTS.length;
    }
    await models.transaction(async (tx) => {
      const context = await prepareChange(actor.providerId, tx);
      const next = { ...context.old, custom: value.custom, weeklyRows: rowsFor(value.weekly) };
      await assertNoNewOverlaps(actor.providerId, context, next, tx);
      // Không đóng khung tuần nếu lịch hẹn đã tiếp nhận sẽ bị ảnh hưởng.
      const today = todayInTz(clock(), config.timezone);
      const oldSchedule = toScheduleCheck(context.old), newSchedule = toScheduleCheck(next);
      const bookings = await models.schedule.listActiveBookingTimes(actor.providerId, today, null, tx);
      const affected = bookings.filter((b) => isSlotOpen(oldSchedule, b.date, b.time) && !isSlotOpen(newSchedule, b.date, b.time));
      if (affected.length) throw conflict('Có lịch hẹn đang chờ hoặc đã xác nhận trong khung giờ bị đóng. Vui lòng điều phối hoặc hủy lịch trước khi lưu.', null, 'schedule_affected_bookings', {
        affectedTotal: affected.length, affectedBookings: affected.slice(0, 20)
      });
      await models.schedule.replaceWeekly(actor.providerId, value, tx);
      await models.audit.log({
        actorUserId: actor.id,
        action: 'schedule_updated',
        targetType: 'Provider',
        targetId: actor.providerId,
        detail: JSON.stringify({ custom: value.custom, openCounts })
      }, tx);
    });
    return getSchedule(actor);
  }

  function parsePositiveId(idParam) {
    const raw = String(idParam || '');
    if (!/^\d+$/.test(raw)) return null;
    const id = Number(raw);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  function validateOverridePayload(body, { requireMode = false } = {}) {
    const errors = {};
    let mode = 'closed';
    if (body?.mode === undefined || body?.mode === null) {
      if (requireMode) errors.mode = 'Chế độ ngoại lệ là bắt buộc (closed hoặc custom).';
    } else if (body.mode !== 'closed' && body.mode !== 'custom') {
      errors.mode = 'Chế độ ngoại lệ chỉ chấp nhận closed hoặc custom.';
    } else {
      mode = body.mode;
    }

    let slots = [];
    if (mode === 'custom') {
      if (!Array.isArray(body?.slots) || body.slots.length === 0) {
        errors.slots = 'Phải chọn ít nhất một khung giờ khi dùng chế độ custom.';
      } else {
        const seen = new Set();
        for (const s of body.slots) {
          if (typeof s !== 'string' || !VALID_SLOTS.has(s)) {
            errors.slots = 'Khung giờ không hợp lệ.';
            break;
          }
          if (seen.has(s)) {
            errors.slots = 'Khung giờ bị trùng lặp.';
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
        errors.reason = 'Lý do nghỉ phải là chuỗi ký tự.';
      } else {
        const trimmed = body.reason.trim();
        if (trimmed.length > LIMITS.reasonMax) {
          errors.reason = `Lý do nghỉ tối đa ${LIMITS.reasonMax} ký tự.`;
        } else if (trimmed.length > 0) {
          reason = trimmed;
        }
      }
    }

    return { errors, mode, slots, reason };
  }

  function countAffected(bookingTimes, createdRows) {
    const overridesMap = new Map();
    for (const r of createdRows) {
      overridesMap.set(r.date, {
        mode: r.mode,
        slots: new Set(r.mode === 'custom' ? r.slots : [])
      });
    }
    const scheduleCheck = { custom: false, weeklyMap: new Map(), overridesMap };
    const byDate = new Map();
    let total = 0;
    for (const b of bookingTimes) {
      if (!isSlotOpen(scheduleCheck, b.date, b.time)) {
        total += 1;
        byDate.set(b.date, (byDate.get(b.date) || 0) + 1);
      }
    }
    const affectedByDate = createdRows
      .filter((r) => byDate.has(r.date))
      .map((r) => ({ date: r.date, count: byDate.get(r.date) }));
    return { affectedBookings: total, affectedByDate };
  }

  async function addDayOff(actor, body) {
    await assertFacilityActive(actor.providerId);
    const today = todayInTz(clock(), config.timezone);
    const maxDate = addDays(today, LIMITS.horizonDays);
    const { errors, mode, slots, reason } = validateOverridePayload(body, { requireMode: false });

    const hasDate = body?.date !== undefined && body?.date !== null;
    const hasFrom = body?.from !== undefined && body?.from !== null;
    const hasTo = body?.to !== undefined && body?.to !== null;
    const hasRange = hasFrom || hasTo;

    let from = '';
    let to = '';
    const dates = [];

    if ((hasDate && hasRange) || (!hasDate && !hasRange)) {
      errors.date = 'Phải cung cấp đúng một trong hai dạng: date hoặc from/to.';
    } else if (hasDate) {
      const date = typeof body.date === 'string' ? body.date.trim() : '';
      if (!isValidYmd(date)) {
        errors.date = 'Ngày ngoại lệ phải có định dạng YYYY-MM-DD hợp lệ.';
      } else if (date < today) {
        errors.date = 'Không thể thêm ngày ngoại lệ trong quá khứ.';
      } else if (date > maxDate) {
        errors.date = `Chỉ có thể thiết lập ngày ngoại lệ trong vòng ${LIMITS.horizonDays} ngày tới.`;
      } else {
        from = date;
        to = date;
        dates.push(date);
      }
    } else {
      from = typeof body.from === 'string' ? body.from.trim() : '';
      to = typeof body.to === 'string' ? body.to.trim() : '';
      if (!isValidYmd(from) || !isValidYmd(to)) {
        errors.date = 'Ngày bắt đầu và kết thúc phải có định dạng YYYY-MM-DD hợp lệ.';
      } else if (from > to) {
        errors.date = 'Ngày bắt đầu không được lớn hơn ngày kết thúc.';
      } else if (from < today) {
        errors.date = 'Không thể thêm ngày ngoại lệ trong quá khứ.';
      } else if (to > maxDate) {
        errors.date = `Chỉ có thể thiết lập ngày ngoại lệ trong vòng ${LIMITS.horizonDays} ngày tới.`;
      } else {
        let cur = from;
        while (cur <= to) {
          dates.push(cur);
          if (dates.length > LIMITS.rangeMaxDays) {
            errors.date = `Khoảng ngày tối đa ${LIMITS.rangeMaxDays} ngày mỗi lần thêm.`;
            break;
          }
          cur = addDays(cur, 1);
        }
      }
    }

    if (Object.keys(errors).length) {
      throw validation('Dữ liệu ngày ngoại lệ chưa hợp lệ.', errors);
    }

    const upcomingCount = await models.schedule.countUpcomingDaysOff(actor.providerId, today);
    if (upcomingCount + dates.length > LIMITS.daysOffMax) {
      throw conflict(
        `Đã đạt giới hạn tối đa ${LIMITS.daysOffMax} ngày ngoại lệ sắp tới.`,
        { date: 'Đã đạt giới hạn ngày ngoại lệ.' },
        'limit_reached'
      );
    }

    const rowsToInsert = dates.map((d) => ({ date: d, mode, slots, reason }));
    const created = await models.transaction(async (tx) => {
      const context = await prepareChange(actor.providerId, tx);
      const existing = await models.schedule.listDaysOff(actor.providerId, from, tx);
      const existingSet = new Set(existing.filter((e) => e.date <= to).map((e) => e.date));
      const dupDates = dates.filter((d) => existingSet.has(d));
      if (dupDates.length) {
        throw conflict(
          'Một hoặc nhiều ngày trong khoảng đã có ngoại lệ.',
          { date: dupDates },
          'day_off_exists'
        );
      }
      await assertNoNewOverlaps(actor.providerId, context, withOverrides(context.old, rowsToInsert.map((r) => [r.date, r])), tx, dates);
      const inserted = await models.schedule.addDaysOff(actor.providerId, rowsToInsert, tx);
      await models.audit.log({
        actorUserId: actor.id,
        action: 'day_off_added',
        targetType: 'ProviderDayOff',
        targetId: String(inserted[0].id),
        detail: JSON.stringify({ from, to, mode, days: inserted.length })
      }, tx);
      return inserted;
    });

    const bookingTimes = await models.schedule.listActiveBookingTimes(actor.providerId, from, to);
    const { affectedBookings, affectedByDate } = countAffected(bookingTimes, created);
    return { created, dayOff: created[0], affectedBookings, affectedByDate };
  }

  async function updateDayOff(actor, idParam, body) {
    await assertFacilityActive(actor.providerId);
    const dayOffId = parsePositiveId(idParam);
    if (!dayOffId) {
      throw notFound('Không tìm thấy ngày ngoại lệ.');
    }
    const { errors, mode, slots, reason } = validateOverridePayload(body, { requireMode: true });
    if (Object.keys(errors).length) {
      throw validation('Dữ liệu ngày ngoại lệ chưa hợp lệ.', errors);
    }

    const today = todayInTz(clock(), config.timezone);
    const dayOff = await models.transaction(async (tx) => {
      const context = await prepareChange(actor.providerId, tx);
      const existing = await models.schedule.getDayOffById(actor.providerId, dayOffId, tx);
      if (!existing) {
        throw notFound('Không tìm thấy ngày ngoại lệ.');
      }
      if (existing.date < today) {
        throw conflict(
          'Không thể sửa ngày ngoại lệ đã qua.',
          { date: 'Ngày ngoại lệ đã qua.' },
          'day_off_past'
        );
      }
      await assertNoNewOverlaps(actor.providerId, context, withOverrides(context.old, [[existing.date, { date: existing.date, mode, slots, reason }]]), tx, [existing.date]);
      const updated = await models.schedule.updateDayOff(actor.providerId, dayOffId, { mode, slots, reason }, tx);
      await models.audit.log({
        actorUserId: actor.id,
        action: 'day_off_updated',
        targetType: 'ProviderDayOff',
        targetId: String(dayOffId),
        detail: JSON.stringify({ date: updated.date, mode: updated.mode })
      }, tx);
      return updated;
    });

    const bookingTimes = await models.schedule.listActiveBookingTimes(actor.providerId, dayOff.date, dayOff.date);
    const { affectedBookings } = countAffected(bookingTimes, [dayOff]);
    return { dayOff, affectedBookings };
  }

  async function removeDayOff(actor, idParam) {
    await assertFacilityActive(actor.providerId);
    const dayOffId = parsePositiveId(idParam);
    if (!dayOffId) {
      throw notFound('Không tìm thấy ngày nghỉ.');
    }

    await models.transaction(async (tx) => {
      const context = await prepareChange(actor.providerId, tx);
      const existing = await models.schedule.getDayOffById(actor.providerId, dayOffId, tx);
      if (!existing) throw notFound('Không tìm thấy ngày nghỉ.');
      if (existing.date >= todayInTz(clock(), config.timezone)) {
        await assertNoNewOverlaps(actor.providerId, context, withOverrides(context.old, [[existing.date, null]]), tx, [existing.date]);
      }
      const removed = await models.schedule.removeDayOff(actor.providerId, dayOffId, tx);
      if (!removed) {
        throw notFound('Không tìm thấy ngày nghỉ.');
      }
      await models.audit.log({
        actorUserId: actor.id,
        action: 'day_off_removed',
        targetType: 'ProviderDayOff',
        targetId: String(dayOffId),
        detail: null
      }, tx);
    });

    return { id: dayOffId };
  }

  return { getSchedule, updateSchedule, addDayOff, updateDayOff, removeDayOff };
}

module.exports = { createProviderScheduleService, LIMITS, formatWeeklyDto, validateScheduleInput };
