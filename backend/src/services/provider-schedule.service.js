'use strict';

const { AppError, notFound, validation, conflict } = require('../utils/errors');
const { TIME_SLOTS } = require('../utils/validators');
const { todayInTz, isValidYmd, addDays } = require('../utils/time');
const { WEEKDAY_LABELS } = require('../utils/schedule');

const LIMITS = {
  reasonMax: 200,
  daysOffMax: 200,
  horizonDays: 365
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
  if (!body || typeof body.custom !== 'boolean') {
    errors.custom = 'Trạng thái tùy chỉnh lịch phải là kiểu boolean.';
    return { errors, value: null };
  }
  if (!body.custom) {
    return { errors, value: { custom: false, weekly: [] } };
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
  return { errors, value: { custom: true, weekly: normalized } };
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

  async function addDayOff(actor, body) {
    await assertFacilityActive(actor.providerId);
    const today = todayInTz(clock(), config.timezone);
    const maxDate = addDays(today, LIMITS.horizonDays);
    const errors = {};
    const date = typeof body?.date === 'string' ? body.date.trim() : '';
    if (!isValidYmd(date)) {
      errors.date = 'Ngày nghỉ phải có định dạng YYYY-MM-DD hợp lệ.';
    } else if (date < today) {
      errors.date = 'Không thể thêm ngày nghỉ trong quá khứ.';
    } else if (date > maxDate) {
      errors.date = `Chỉ có thể thiết lập ngày nghỉ trong vòng ${LIMITS.horizonDays} ngày tới.`;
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

    if (Object.keys(errors).length) {
      throw validation('Dữ liệu ngày nghỉ chưa hợp lệ.', errors);
    }

    const upcomingCount = await models.schedule.countUpcomingDaysOff(actor.providerId, today);
    if (upcomingCount >= LIMITS.daysOffMax) {
      throw conflict(
        `Đã đạt giới hạn tối đa ${LIMITS.daysOffMax} ngày nghỉ sắp tới.`,
        { date: 'Đã đạt giới hạn ngày nghỉ.' },
        'limit_reached'
      );
    }

    const dayOff = await models.transaction(async (tx) => {
      const created = await models.schedule.addDayOff(actor.providerId, { date, reason }, tx);
      await models.audit.log({
        actorUserId: actor.id,
        action: 'day_off_added',
        targetType: 'ProviderDayOff',
        targetId: String(created.id),
        detail: JSON.stringify({ date })
      }, tx);
      return created;
    });

    const affectedBookings = await models.schedule.countActiveBookingsOn(actor.providerId, date);
    return { dayOff, affectedBookings };
  }

  async function removeDayOff(actor, idParam) {
    await assertFacilityActive(actor.providerId);
    const raw = String(idParam || '');
    if (!/^\d+$/.test(raw)) {
      throw notFound('Không tìm thấy ngày nghỉ.');
    }
    const dayOffId = Number(raw);
    if (!Number.isSafeInteger(dayOffId) || dayOffId <= 0) {
      throw notFound('Không tìm thấy ngày nghỉ.');
    }

    await models.transaction(async (tx) => {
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

  return { getSchedule, updateSchedule, addDayOff, removeDayOff };
}

module.exports = { createProviderScheduleService, LIMITS };
