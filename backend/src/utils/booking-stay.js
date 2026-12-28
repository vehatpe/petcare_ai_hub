'use strict';
const { isValidYmd, addDays } = require('./time');
const { validation } = require('./errors');

const STAY_HOURS_MIN = 1;
const STAY_HOURS_MAX = 12;
const HOURLY_UNIT_RE = /(?:^|[\s/(-])(?:giờ|gio|hour|hr|h)(?:$|[\s/)-])/i;
const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;

function isHourlyHotel(category, unit) {
  if (category !== 'hotel') return false;
  return HOURLY_UNIT_RE.test(String(unit || '').trim());
}

function toMinutes(hhmm) {
  const m = HHMM_RE.exec(String(hhmm || '').trim());
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

function hourlyEndTime(time, stayHours) {
  const start = toMinutes(time);
  const h = Number(stayHours);
  if (start === null || !Number.isInteger(h) || h < STAY_HOURS_MIN || h > STAY_HOURS_MAX) return null;
  const end = start + h * 60;
  if (end >= 24 * 60) return null;
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`;
}

function parseStayHours(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  if (typeof raw === 'boolean') return null;
  const s = typeof raw === 'string' ? raw.trim() : String(raw);
  if (!/^\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isInteger(n) && n >= STAY_HOURS_MIN && n <= STAY_HOURS_MAX ? n : null;
}

function nightsBetween(start, end) {
  if (!isValidYmd(start) || !isValidYmd(end)) return null;
  const n = (Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86400000;
  return Number.isInteger(n) && n >= 1 && n <= 30 ? n : null;
}

function validateStay(category, date, checkoutDate, required, unit = null) {
  const hasCheckout = checkoutDate !== undefined && checkoutDate !== null && checkoutDate !== '';
  if (category !== 'hotel') {
    if (hasCheckout) throw validation('Ngày trả chỉ dùng cho dịch vụ lưu trú.', { checkoutDate: 'Không áp dụng.' });
    return null;
  }
  if (isHourlyHotel(category, unit)) {
    if (hasCheckout) throw validation('Dịch vụ lưu trú theo giờ trả trong cùng ngày, không chọn ngày trả.', { checkoutDate: 'Không áp dụng cho lưu trú theo giờ.' });
    return null;
  }
  if (!required && !hasCheckout) return null;
  if (!nightsBetween(date, checkoutDate)) throw validation('Ngày trả phải sau ngày nhận từ 1 đến 30 đêm.', { checkoutDate: 'Chọn ngày trả hợp lệ (1–30 đêm).' });
  return checkoutDate;
}

function validateStayHours(category, unit, time, rawStayHours, required = true) {
  const hasHours = rawStayHours !== undefined && rawStayHours !== null && rawStayHours !== '';
  if (!isHourlyHotel(category, unit)) {
    if (hasHours) throw validation('Số giờ gửi chỉ áp dụng cho dịch vụ lưu trú theo giờ.', { stayHours: 'Không áp dụng.' });
    return null;
  }
  if (!hasHours) {
    if (required) throw validation('Vui lòng chọn số giờ gửi trong ngày (1–12 giờ).', { stayHours: 'Chọn số giờ gửi từ 1–12 giờ.' });
    return null;
  }
  const h = parseStayHours(rawStayHours);
  if (!h) throw validation('Số giờ gửi phải là số nguyên từ 1 đến 12 giờ.', { stayHours: 'Chọn số giờ gửi từ 1–12 giờ.' });
  if (time && !hourlyEndTime(time, h)) {
    throw validation('Giờ đón dự kiến vượt quá cuối ngày (23:59). Hãy chọn giờ đến sớm hơn hoặc giảm số giờ gửi.', {
      stayHours: 'Vượt quá cuối ngày, hãy giảm số giờ hoặc chọn khung giờ đến sớm hơn.'
    });
  }
  return h;
}

/** Capacity is per night, not per arrival slot. Legacy hotel booking = one night. */
function stayFits(rows, date, checkoutDate, capacity) {
  const n = nightsBetween(date, checkoutDate);
  if (!n || !Number.isInteger(capacity) || capacity <= 0) return false;
  for (let i = 0; i < n; i++) {
    const day = addDays(date, i);
    const count = rows.filter((r) => r.date <= day && (r.checkoutDate || addDays(r.date, 1)) > day).length;
    if (count >= capacity) return false;
  }
  return true;
}

/** Capacity for hourly day-stay: max concurrent bookings overlapping [start, start + hours*60) must be < capacity. */
function hourlyStayFits(rows, time, stayHours, capacity) {
  const start = toMinutes(time);
  const h = parseStayHours(stayHours);
  if (start === null || !h || !Number.isInteger(capacity) || capacity <= 0) return false;
  const end = start + h * 60;
  if (end >= 24 * 60) return false;
  const intervals = [];
  for (const r of rows || []) {
    const rStart = r.stayHours ? toMinutes(r.time) : 0;
    const rEnd = r.stayHours ? (rStart !== null ? rStart + Number(r.stayHours) * 60 : null) : 24 * 60;
    if (rStart === null || rEnd === null) continue;
    if (rStart < end && start < rEnd) intervals.push([rStart, rEnd]);
  }
  const points = [start, ...intervals.map(([a]) => Math.max(a, start))];
  for (const p of points) {
    const concurrent = intervals.filter(([a, b]) => a <= p && p < b).length;
    if (concurrent >= capacity) return false;
  }
  return true;
}

/** Checks if a pet's bookings on the same date conflict with candidate (time, stayHours). */
function hasHourlyPetOverlap(sameDayRows, time, stayHours = null) {
  const start = toMinutes(time);
  if (start === null) return false;
  const end = stayHours ? start + Number(stayHours) * 60 : start + 1;
  return (sameDayRows || []).some((r) => {
    const rStart = toMinutes(r.time);
    if (rStart === null) return false;
    const rEnd = r.stayHours ? rStart + Number(r.stayHours) * 60 : rStart + 1;
    return rStart < end && start < rEnd;
  });
}

module.exports = {
  STAY_HOURS_MIN,
  STAY_HOURS_MAX,
  isHourlyHotel,
  toMinutes,
  hourlyEndTime,
  parseStayHours,
  nightsBetween,
  validateStay,
  validateStayHours,
  stayFits,
  hourlyStayFits,
  hasHourlyPetOverlap
};
