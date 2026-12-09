'use strict';

const { isSlotOpen } = require('./schedule');

/**
 * SQL fragment: the vet currently holding a booking slot.
 * Assigned VetId takes precedence over PreferredVetId (assigning a different vet releases PreferredVetId).
 */
function HELD_VET_SQL(alias) {
  const p = alias ? `${alias}.` : '';
  return `COALESCE(${p}VetId, ${p}PreferredVetId)`;
}

/**
 * SQL fragment: booking statuses that actively hold a vet slot.
 */
function ACTIVE_HOLD_SQL(alias) {
  const p = alias ? `${alias}.` : '';
  return `(${p}Status <> 'cancelled' AND ${p}Status <> 'no_show')`;
}

/**
 * Pure JS check matching HELD_VET_SQL + ACTIVE_HOLD_SQL.
 */
function isBookingHoldingVet(booking, vetId) {
  if (!booking || !vetId) return false;
  if (booking.status === 'cancelled' || booking.status === 'no_show') return false;
  const held = booking.vetId || booking.preferredVetId || null;
  return held === vetId;
}

/**
 * Check if a vet is absent on a given YYYY-MM-DD date and HH:MM slot.
 * For Vet_Absences: mode='closed' covers the whole day; mode='custom' covers only the listed absent slots.
 */
function isVetAbsentAt(vetAbsences, date, time) {
  if (!Array.isArray(vetAbsences) || vetAbsences.length === 0) return false;
  for (const a of vetAbsences) {
    if (!a || a.from > date || a.to < date) continue;
    if (a.mode === 'closed') return true;
    if (a.mode === 'custom') {
      const hasSlot = a.slots instanceof Set
        ? a.slots.has(time)
        : Array.isArray(a.slots) && a.slots.includes(time);
      if (hasSlot) return true;
    }
  }
  return false;
}

/** Nhóm dịch vụ có bác sĩ thú y phụ trách (F-6). Tắm/spa (grooming) và lưu trú (hotel) không cần bác sĩ. */
const VET_CATEGORIES = ['medical', 'emergency'];
const isVetCategory = (category) => VET_CATEGORIES.includes(category);
/**
 * Nhóm dịch vụ ĐÃ BIẾT và không cần bác sĩ. Category luôn có trong DB thật (FK + CHECK), nên với dữ liệu thật
 * đây tương đương `!isVetCategory`; nhóm không xác định (fixture thiếu dịch vụ) không bị chặn.
 */
const isNonVetCategory = (category) => Boolean(category) && !isVetCategory(category);

/**
 * R1 Việc 4 — SQL fragment (alias bảng lịch): lịch ĐÃ XÁC NHẬN, dịch vụ y tế (Services.Category thuộc VET_CATEGORIES,
 * cột thật có FK + CHECK, không suy từ tên) và CHƯA gắn bác sĩ (VetId NULL; PreferredVetId chỉ là đề nghị của khách).
 * Tự chứa (EXISTS) nên dùng được ở mọi truy vấn có bảng Bookings, không cần JOIN Services.
 */
function AWAITING_VET_SQL(alias = 'b') {
  const p = alias ? `${alias}.` : '';
  const cats = VET_CATEGORIES.map((c) => `'${c}'`).join(', ');
  return `(${p}Status = 'confirmed' AND ${p}VetId IS NULL
    AND EXISTS (SELECT 1 FROM dbo.Services avs WHERE avs.ServiceId = ${p}ServiceId AND avs.Category IN (${cats})))`;
}

/** Cùng ngữ nghĩa AWAITING_VET_SQL cho JS thuần (status + nhóm dịch vụ + bác sĩ đã gắn). */
const isAwaitingVet = ({ status, category, vetId }) => status === 'confirmed' && isVetCategory(category) && !vetId;

/** Thông điệp cố định (không trả lý do tự gõ của bác sĩ vì có thể mang thông tin cá nhân). */
const REASSIGN_NOTE = 'Bác sĩ đã báo vắng vào thời gian này';
const REASSIGN_NOTES = {
  absence: REASSIGN_NOTE,
  license_expired: 'Chứng chỉ hành nghề của bác sĩ đã hết hạn vào thời điểm này'
};

function ABSENCE_EXISTS_SQL(alias = 'b') {
  const p = alias ? `${alias}.` : '';
  return `EXISTS (
      SELECT 1 FROM dbo.Vet_Absences va
      WHERE va.VetId = ${HELD_VET_SQL(alias)}
        AND ${p}BookingDate BETWEEN va.FromDate AND va.ToDate
        AND (va.Mode = 'closed'
             OR (va.Mode = 'custom' AND EXISTS (
                  SELECT 1 FROM dbo.Vet_AbsenceSlots vs WHERE vs.AbsenceId = va.AbsenceId AND vs.SlotTime = ${p}BookingTime)))
    )`;
}

function LICENSE_EXPIRED_EXISTS_SQL(alias = 'b') {
  const p = alias ? `${alias}.` : '';
  return `EXISTS (
      SELECT 1 FROM dbo.Users vu
      WHERE vu.UserId = ${HELD_VET_SQL(alias)}
        AND vu.OrgLicenseExpiresOn IS NOT NULL
        AND vu.OrgLicenseExpiresOn < ${p}BookingDate
    )`;
}

/**
 * SQL fragment (alias bảng lịch, tham số `@today`): lịch còn hiệu lực mà bác sĩ giữ chỗ đã báo vắng đúng ngày/giờ
 * HOẶC có CCHN hết hạn trước ngày hẹn. Tính động trong MỘT câu truy vấn (EXISTS), không N+1. `@today` NULL => luôn false.
 */
function NEEDS_REASSIGN_SQL(alias = 'b') {
  const p = alias ? `${alias}.` : '';
  return `(${p}Status IN ('pending','confirmed')
    AND ${p}BookingDate >= CAST(@today AS DATE)
    AND ${HELD_VET_SQL(alias)} IS NOT NULL
    AND (${LICENSE_EXPIRED_EXISTS_SQL(alias)} OR ${ABSENCE_EXISTS_SQL(alias)}))`;
}

function NEEDS_REASSIGN_REASON_SQL(alias = 'b') {
  const p = alias ? `${alias}.` : '';
  return `CASE
    WHEN ${p}Status IN ('pending','confirmed') AND ${p}BookingDate >= CAST(@today AS DATE) AND ${HELD_VET_SQL(alias)} IS NOT NULL THEN
      CASE
        WHEN ${LICENSE_EXPIRED_EXISTS_SQL(alias)} THEN 'license_expired'
        WHEN ${ABSENCE_EXISTS_SQL(alias)} THEN 'absence'
        ELSE NULL
      END
    ELSE NULL
  END`;
}

/**
 * Pure check whether a vet is available at a facility on a given date and time:
 * 1) Facility must be open (isSlotOpen)
 * 2) If vetCustom=true, vetWeekSlots (Set of 'HH:MM' for date's weekday) must include time
 * 3) Vet must not be absent (vetAbsences) at (date, time)
 */
function isVetSlotOpen({ facilitySchedule, vetCustom, vetWeekSlots, vetAbsences }, date, time) {
  if (!isSlotOpen(facilitySchedule, date, time)) return false;
  if (vetCustom && !(vetWeekSlots && vetWeekSlots.has(time))) return false;
  if (isVetAbsentAt(vetAbsences, date, time)) return false;
  return true;
}

module.exports = {
  HELD_VET_SQL,
  ACTIVE_HOLD_SQL,
  isBookingHoldingVet,
  isVetAbsentAt,
  isVetSlotOpen,
  VET_CATEGORIES,
  isVetCategory,
  isNonVetCategory,
  AWAITING_VET_SQL,
  isAwaitingVet,
  REASSIGN_NOTE,
  REASSIGN_NOTES,
  NEEDS_REASSIGN_SQL,
  NEEDS_REASSIGN_REASON_SQL
};
