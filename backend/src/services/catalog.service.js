'use strict';
const { notFound, validation } = require('../utils/errors');
const { TIME_SLOTS } = require('../utils/validators');
const { isValidYmd, nowInTz } = require('../utils/time');
const { isSlotOpen, toScheduleCheck } = require('../utils/schedule');
const { isVetSlotOpen, isNonVetCategory } = require('../utils/vet-availability');

const CATEGORIES = ['medical', 'grooming', 'hotel', 'emergency'];

const publicService = ({ slotCapacity, ...rest }) => rest; // eslint-disable-line no-unused-vars

function createCatalogService({ models, config, clock = () => new Date() }) {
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

    async slots(serviceId, date) {
      const s = await models.catalog.getService(String(serviceId));
      if (!s) throw notFound('Không tìm thấy dịch vụ này.');
      const now = nowInTz(clock(), config.timezone);
      if (!isValidYmd(date)) throw validation('Vui lòng chọn ngày hợp lệ (YYYY-MM-DD).', { date: 'Ngày chưa hợp lệ.' });
      if (date < now.date) throw validation('Không thể xem khung giờ của ngày đã qua.', { date: 'Ngày đã qua.' });
      const [counts, rawSchedule] = await Promise.all([
        models.bookings.countBySlot(s.id, date),
        models.schedule.getForProvider(s.providerId, date)
      ]);
      const sched = toScheduleCheck(rawSchedule);
      const isDayOff = sched.daysOffSet.has(date);
      const note = sched.overridesMap.get(date)?.reason ?? null;
      return TIME_SLOTS.map((time) => {
        const isPast = date === now.date && time <= now.time;
        const isFull = (counts[time] || 0) >= s.slotCapacity;
        const open = isSlotOpen(sched, date, time);
        let reason = null;
        if (isDayOff) reason = 'day_off';
        else if (!open) reason = 'closed';
        else if (isPast) reason = 'past';
        else if (isFull) reason = 'full';
        return { time, available: reason === null, reason, note };
      });
    },

    async vets(serviceId, date) {
      const s = await models.catalog.getService(String(serviceId));
      if (!s) throw notFound('Không tìm thấy dịch vụ này.');
      const now = nowInTz(clock(), config.timezone);
      if (!isValidYmd(date)) throw validation('Vui lòng chọn ngày hợp lệ (YYYY-MM-DD).', { date: 'Ngày chưa hợp lệ.' });
      if (date < now.date) throw validation('Không thể xem lịch bác sĩ của ngày đã qua.', { date: 'Ngày đã qua.' });
      if (s.providerIsSample) return { vets: [] };
      // F-6: tắm/spa và lưu trú không có bác sĩ để chọn (không lỗi, trả danh sách rỗng).
      if (isNonVetCategory(s.category)) return { vets: [] };

      const [counts, rawSchedule, activeVets] = await Promise.all([
        models.bookings.countBySlot(s.id, date),
        models.schedule.getForProvider(s.providerId, date),
        models.vetSchedule.listActiveVetsForProvider(s.providerId, date)
      ]);
      const sched = toScheduleCheck(rawSchedule);
      const isDayOff = sched.daysOffSet.has(date);

      const vets = activeVets.map((v) => {
        const slots = TIME_SLOTS.map((time) => {
          const isPast = date === now.date && time <= now.time;
          const isFull = (counts[time] || 0) >= s.slotCapacity;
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
          else if (v.busySlots.has(time)) reason = 'vet_busy';
          return { time, available: reason === null, reason };
        });
        return {
          vetId: v.vetId,
          fullName: v.fullName,
          specialty: v.specialty ?? null,
          experienceYears: v.experienceYears ?? null,
          bio: v.bio ?? null,
          avatarUrl: v.avatarUrl ?? null,
          slots
        };
      });
      return { vets };
    }
  };
}

module.exports = { createCatalogService };
