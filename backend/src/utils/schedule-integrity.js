'use strict';
const { TIME_SLOTS } = require('./time-slots');
const { toScheduleCheck, isSlotOpen } = require('./schedule');
const { weekdayOf } = require('./time');

const rowsFor = (weekly) => (weekly || []).flatMap((d) => d.slots.map((time) => ({ Weekday: d.weekday, SlotTime: time })));
const vetOpen = (vet, weekday, time) => !vet.custom || vet.weeklyRows.some((r) =>
  Number(r.Weekday) === weekday && r.SlotTime === time);
const weeklyOpen = (facility, weekday, time) => !facility.custom || facility.weeklyRows.some((r) =>
  Number(r.Weekday) === weekday && r.SlotTime === time);

// So sánh cả mẫu tuần và những ngày ngoại lệ làm thay đổi giờ mở cửa.
// Không dùng ngày bác sĩ báo vắng để hợp thức hóa hai ca làm việc tại hai địa điểm.
function findOverlaps(facA, vetA, facB, vetB, datesOnly = null) {
  const out = [];
  if (!datesOnly) {
    for (let weekday = 1; weekday <= 7; weekday++) {
      for (const time of TIME_SLOTS) {
        if (weeklyOpen(facA, weekday, time) && vetOpen(vetA, weekday, time) &&
            weeklyOpen(facB, weekday, time) && vetOpen(vetB, weekday, time)) out.push({ weekday, time });
      }
    }
  }
  const dates = datesOnly || [...new Set([...(facA.daysOff || []), ...(facB.daysOff || [])].map((d) => d.date))];
  const a = toScheduleCheck(facA), b = toScheduleCheck(facB);
  for (const date of dates) {
    const weekday = weekdayOf(date);
    for (const time of TIME_SLOTS) {
      if (isSlotOpen(a, date, time) && vetOpen(vetA, weekday, time) &&
          isSlotOpen(b, date, time) && vetOpen(vetB, weekday, time)) out.push({ date, weekday, time });
    }
  }
  return out;
}
const overlapKey = (x) => `${x.date || x.weekday}:${x.time}`;

module.exports = { rowsFor, findOverlaps, overlapKey };
