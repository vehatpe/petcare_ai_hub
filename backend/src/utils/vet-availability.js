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
const VET_CATEGORIES = ['medical'];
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
  vet_disabled: 'Tài khoản bác sĩ đã bị khóa',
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
/** Bác sĩ đang giữ chỗ đã bị khóa tài khoản. */
function VET_DISABLED_EXISTS_SQL(alias = 'b') {
  return `EXISTS (
      SELECT 1 FROM dbo.Users vd
      WHERE vd.UserId = ${HELD_VET_SQL(alias)}
        AND vd.Status = 'disabled'
    )`;
}

function NEEDS_REASSIGN_SQL(alias = 'b') {
  const p = alias ? `${alias}.` : '';
  return `(${p}Status IN ('pending','confirmed')
    AND ${p}BookingDate >= CAST(@today AS DATE)
    AND ${HELD_VET_SQL(alias)} IS NOT NULL
    AND (${VET_DISABLED_EXISTS_SQL(alias)} OR ${LICENSE_EXPIRED_EXISTS_SQL(alias)} OR ${ABSENCE_EXISTS_SQL(alias)}))`;
}

function NEEDS_REASSIGN_REASON_SQL(alias = 'b') {
  const p = alias ? `${alias}.` : '';
  return `CASE
    WHEN ${p}Status IN ('pending','confirmed') AND ${p}BookingDate >= CAST(@today AS DATE) AND ${HELD_VET_SQL(alias)} IS NOT NULL THEN
      CASE
        WHEN ${VET_DISABLED_EXISTS_SQL(alias)} THEN 'vet_disabled'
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

/**
 * SLOT-B — điều kiện "bác sĩ đang giữ chỗ = @param" viết dạng SARGABLE (tương đương COALESCE(VetId, PreferredVetId) = @param),
 * để truy vấn dùng được IX_Bookings_Slot_Vet và IX_Bookings_Slot_PreferredVet (migration 028/029).
 */
function HELD_VET_EQ_SQL(alias, param) {
  const p = alias ? `${alias}.` : '';
  return `(${p}VetId = ${param} OR (${p}VetId IS NULL AND ${p}PreferredVetId = ${param}))`;
}

/**
 * SLOT-B — OUTER APPLY tính số lịch còn hiệu lực đứng TRƯỚC lịch `b` trong cùng làn + khung và tổng phút của chúng
 * (alias kết quả `eta`: Ahead, Minutes). Làn = bác sĩ giữ chỗ (VetId, nếu không thì PreferredVetId); lịch chưa thuộc bác sĩ nào
 * thì làn = dịch vụ + cơ sở. Thứ tự = (CreatedAt, BookingId). Một truy vấn cho cả danh sách, không N+1.
 */
const ETA_APPLY_SQL = `
  OUTER APPLY (
    SELECT COUNT(*) AS Ahead, COALESCE(SUM(o.DurationMinutes), 0) AS Minutes
    FROM dbo.Bookings o
    WHERE o.BookingDate = b.BookingDate AND o.BookingTime = b.BookingTime
      AND o.Status IN ('pending','confirmed','completed') AND o.BookingId <> b.BookingId
      AND (COALESCE(o.QueueEnteredAt,o.CreatedAt) < COALESCE(b.QueueEnteredAt,b.CreatedAt) OR (COALESCE(o.QueueEnteredAt,o.CreatedAt) = COALESCE(b.QueueEnteredAt,b.CreatedAt) AND o.BookingId < b.BookingId))
      AND (
        (COALESCE(b.VetId, b.PreferredVetId) IS NOT NULL AND COALESCE(o.VetId, o.PreferredVetId) = COALESCE(b.VetId, b.PreferredVetId) AND o.ProviderId=b.ProviderId)
        OR (COALESCE(b.VetId, b.PreferredVetId) IS NULL AND o.VetId IS NULL AND o.PreferredVetId IS NULL
            AND o.ProviderId = b.ProviderId AND o.ServiceId = b.ServiceId)
      )
  ) eta`;
/** Cột ETA trong SELECT: null khi lịch không còn hiệu lực hoặc là lưu trú (hotel không tính phút). */
const ETA_COLUMNS_SQL = `
  CASE WHEN b.Status IN ('pending','confirmed','completed')
        AND (COALESCE(b.VetId,b.PreferredVetId) IS NOT NULL OR EXISTS(SELECT 1 FROM dbo.Services es WHERE es.ServiceId=b.ServiceId AND es.Category<>'hotel' AND es.SlotCapacity=1))
       THEN eta.Ahead ELSE NULL END AS QueueAhead,
  CASE WHEN b.Status IN ('pending','confirmed','completed')
        AND (COALESCE(b.VetId,b.PreferredVetId) IS NOT NULL OR EXISTS(SELECT 1 FROM dbo.Services es WHERE es.ServiceId=b.ServiceId AND es.Category<>'hotel' AND es.SlotCapacity=1))
       THEN eta.Minutes ELSE NULL END AS QueueMinutes`;

module.exports = {
  HELD_VET_EQ_SQL,
  ETA_APPLY_SQL,
  ETA_COLUMNS_SQL,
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
