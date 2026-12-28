'use strict';
const { notFound, validation } = require('../utils/errors');
const { TIME_SLOTS } = require('../utils/time-slots');
const { isValidYmd, nowInTz } = require('../utils/time');
const { isSlotOpen, toScheduleCheck } = require('../utils/schedule');
const { isVetSlotOpen, isNonVetCategory } = require('../utils/vet-availability');
const { validateStay, validateStayHours, isHourlyHotel, hourlyEndTime, hourlyStayFits } = require('../utils/booking-stay');
const { chooseVet } = require('../utils/booking-allocation');
const { slotBudget, remaining, fits } = require('../utils/slot-budget');

const CATEGORIES = ['medical', 'grooming', 'hotel'];

const publicService = ({ slotCapacity, ...rest }) => rest; // eslint-disable-line no-unused-vars

function createCatalogService({ models, config, clock = () => new Date() }) {
  // SLOT-B: ngân sách phút của một làn trong một khung (mặc định 90).
  const slotMinutes = Number.isInteger(config?.booking?.slotMinutes) ? config.booking.slotMinutes : 90;
  const autoAllocate = config?.booking?.autoAllocate === true;
  const travelMinutes = Number(config?.booking?.travelMinutes) || 0;
  const eligible = (vets, sched, date, time) => vets.filter(v => isVetSlotOpen({facilitySchedule:sched, ...v}, date, time)).map(v => v.vetId);
  return {
    listProviders: () => models.catalog.listProviders(),

    async listServices(query = {}) {
      const category = typeof query.category === 'string' ? query.category : '';
      if (category && !CATEGORIES.includes(category)) throw validation('Danh mục không hợp lệ.', { category: 'Danh mục không hợp lệ.' });
      const rows = await models.catalog.listServices({
        category: category || null,
        providerId: typeof query.providerId === 'string' && query.providerId ? query.providerId : null,
        q: typeof query.q === 'string' && query.q.trim() ? query.q.trim().slice(0, 100) : null
      });
      return rows.map(publicService);
    },

    async getService(id) {
      const s = await models.catalog.getService(String(id));
      if (!s) throw notFound('Không tìm thấy dịch vụ này.');
      return publicService(s);
    },

    async slots(serviceId, date, checkoutDate = null, excludeId = null, stayHoursRaw = null) {
      const s = await models.catalog.getService(String(serviceId));
      if (!s) throw notFound('Không tìm thấy dịch vụ này.');
      const now = nowInTz(clock(), config.timezone);
      if (!isValidYmd(date)) throw validation('Vui lòng chọn ngày hợp lệ (YYYY-MM-DD).', { date: 'Ngày chưa hợp lệ.' });
      if (date < now.date) throw validation('Không thể xem khung giờ của ngày đã qua.', { date: 'Ngày đã qua.' });
      const [used, rawSchedule] = await Promise.all([
        models.bookings.usedBySlot(s.id, date, excludeId),
        models.schedule.getForProvider(s.providerId, date)
      ]);
      const sched = toScheduleCheck(rawSchedule);
      const isDayOff = sched.daysOffSet.has(date);
      const note = sched.overridesMap.get(date)?.reason ?? null;
      const isHotel = s.category === 'hotel';
      const hourlyHotel = isHourlyHotel(s.category, s.unit);
      const checkout = validateStay(s.category, date, checkoutDate, config?.booking?.requireStayDates === true, s.unit);
      const requestedHours = hourlyHotel
        ? (validateStayHours(s.category, s.unit, null, stayHoursRaw, false) || 1)
        : validateStayHours(s.category, s.unit, null, stayHoursRaw, false);
      let stayAvailable = true;
      let hourlyRows = [];
      if (hourlyHotel) {
        hourlyRows = await models.bookings.hourlyStayRows({ serviceId: s.id, date, excludeId });
      } else if (checkout) {
        const outSchedule = toScheduleCheck(await models.schedule.getForProvider(s.providerId, checkout));
        stayAvailable = TIME_SLOTS.some((t) => isSlotOpen(outSchedule, checkout, t)) && await models.bookings.stayAvailable({ serviceId: s.id, date, checkoutDate: checkout, capacity: s.slotCapacity, excludeId });
      }
      const budget = slotBudget({ slotMinutes, capacity: s.slotCapacity });
      const strict = autoAllocate && s.category === 'medical' && !s.providerIsSample;
      const activeVets = strict ? await models.vetSchedule.listActiveVetsForProvider(s.providerId, date) : [];
      return Promise.all(TIME_SLOTS.map(async (time) => {
        const isPast = date === now.date && time <= now.time;
        const u = used[time] || { minutes: 0, count: 0 };
        // SLOT-B: còn bao nhiêu phút trong làn dịch vụ (hotel không tính phút: đếm theo SlotCapacity, remainingMinutes = null).
        const remainingMinutes = isHotel ? null : remaining({ usedMinutes: u.minutes, budgetMinutes: budget });
        const hourlyOverflow = hourlyHotel && !hourlyEndTime(time, requestedHours);
        const isFull = hourlyHotel
          ? (!hourlyOverflow && !hourlyStayFits(hourlyRows, time, requestedHours, s.slotCapacity))
          : (isHotel ? (checkout ? !stayAvailable : u.count >= s.slotCapacity) : !fits({ usedMinutes: u.minutes, durationMinutes: s.durationMinutes, budgetMinutes: budget }));
        const open = isSlotOpen(sched, date, time);
        let reason = null;
        if (isDayOff) reason = 'day_off';
        else if (!open) reason = 'closed';
        else if (isPast) reason = 'past';
        else if (hourlyOverflow) reason = 'stay_overflow';
        else if (isFull) reason = 'full';
        else if (strict) {
          const pool = await models.bookings.allocationPool({ providerId: s.providerId, date, time, eligibleVetIds: eligible(activeVets, sched, date, time), slotMinutes, travelMinutes, excludeId });
          if (!chooseVet(pool, s.durationMinutes, slotMinutes)) reason = 'full';
        }
        return { time, available: reason === null, reason, note, remainingMinutes };
      }));
    },

    async vets(serviceId, date, excludeId = null) {
      const s = await models.catalog.getService(String(serviceId));
      if (!s) throw notFound('Không tìm thấy dịch vụ này.');
      const now = nowInTz(clock(), config.timezone);
      if (!isValidYmd(date)) throw validation('Vui lòng chọn ngày hợp lệ (YYYY-MM-DD).', { date: 'Ngày chưa hợp lệ.' });
      if (date < now.date) throw validation('Không thể xem lịch bác sĩ của ngày đã qua.', { date: 'Ngày đã qua.' });
      if (s.providerIsSample) return { vets: [] };
      // F-6: tắm/spa và lưu trú không có bác sĩ để chọn (không lỗi, trả danh sách rỗng).
      if (isNonVetCategory(s.category)) return { vets: [] };

      const [used, rawSchedule, activeVets] = await Promise.all([
        models.bookings.usedBySlot(s.id, date, excludeId),
        models.schedule.getForProvider(s.providerId, date),
        models.vetSchedule.listActiveVetsForProvider(s.providerId, date)
      ]);
      // SLOT-B: phút mỗi bác sĩ đang giữ theo khung (TOÀN hệ thống, kể cả cơ sở khác) — một truy vấn gom.
      const vetUsed = await models.bookings.vetUsedBySlot(activeVets.map((v) => v.vetId), date, s.providerId, {slotMinutes, travelMinutes, excludeId});
      const sched = toScheduleCheck(rawSchedule);
      const isDayOff = sched.daysOffSet.has(date);
      const budget = slotBudget({ slotMinutes, capacity: s.slotCapacity });

      const pools = autoAllocate ? new Map(await Promise.all(TIME_SLOTS.map(async time => [time, await models.bookings.allocationPool({providerId:s.providerId,date,time,eligibleVetIds:eligible(activeVets,sched,date,time),slotMinutes,travelMinutes,excludeId})]))) : null;
      const vets = activeVets.map((v) => {
        const slots = TIME_SLOTS.map((time) => {
          const isPast = date === now.date && time <= now.time;
          const isFull = !fits({ usedMinutes: (used[time] || { minutes: 0 }).minutes, durationMinutes: s.durationMinutes, budgetMinutes: budget });
          const open = isSlotOpen(sched, date, time);
          let reason = null;
          if (isDayOff) reason = 'day_off';
          else if (!open) reason = 'closed';
          else if (isPast) reason = 'past';
          else if (isFull) reason = 'full';
          else if (!isVetSlotOpen({
            facilitySchedule: sched,
            vetCustom: v.vetCustom,
            vetWeekSlots: v.vetWeekSlots,
            vetAbsences: v.vetAbsences
          }, date, time)) reason = 'vet_off';
          else if (!fits({ usedMinutes: (vetUsed.get(String(v.vetId).toLowerCase()) || {})[time] || 0, durationMinutes: s.durationMinutes, budgetMinutes: slotMinutes })) reason = 'vet_busy';
          else if (pools && !chooseVet(pools.get(time),s.durationMinutes,slotMinutes,v.vetId)) reason = 'vet_busy';
          return { time, available: reason === null, reason };
        });
        return {
          vetId: v.vetId,
          fullName: v.fullName,
          specialty: v.specialty ?? null,
          experienceYears: v.experienceYears ?? null,
          bio: v.bio ?? null,
          qualifications: v.qualifications ?? null,
          avatarUrl: v.avatarUrl ?? null,
          // V2-FE: tín hiệu khách quan cho modal "Xem hồ sơ" ở bước chọn bác sĩ.
          facilities: v.facilities || [],
          completedCount: v.completedCount || 0,
          slots
        };
      });
      return { vets };
    }
  };
}

module.exports = { createCatalogService };
