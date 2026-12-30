'use strict';
const { T, lc, iso, isUniqueViolation, acquireVetLock } = require('./db');
const { CHARGES_SQL, PAID_SQL, PENDING_SQL } = require('./money-sql');
const { createCareModel } = require('./care.model');
const { HELD_VET_EQ_SQL, ETA_APPLY_SQL, ETA_COLUMNS_SQL, AWAITING_VET_SQL, NEEDS_REASSIGN_SQL, NEEDS_REASSIGN_REASON_SQL, REASSIGN_NOTE, REASSIGN_NOTES } = require('../utils/vet-availability');
const { decideBooking, etaFromAhead, fits } = require('../utils/slot-budget');
const { stayFits, hourlyStayFits, hasHourlyPetOverlap, nightsBetween } = require('../utils/booking-stay');
const { laneUsed, chooseVet, vetUsageByTime } = require('../utils/booking-allocation');

// Bản ghi chuyển MỚI NHẤT + số lần chuyển của lịch (alias bảng: bt / tcnt / lt / fp để tránh cột mơ hồ).
const TRANSFER_APPLY = `
  OUTER APPLY (SELECT COUNT(*) AS TransferCount FROM dbo.Booking_Transfers bt WHERE bt.BookingId = b.BookingId) tcnt
  OUTER APPLY (
    SELECT TOP (1) t2.FromProviderId AS FromProviderId, fp.Name AS FromProviderName,
           t2.ToProviderId AS ToProviderId, t2.CreatedAt AS TransferredAt
    FROM dbo.Booking_Transfers t2
    JOIN dbo.Providers fp ON fp.ProviderId = t2.FromProviderId
    WHERE t2.BookingId = b.BookingId
    ORDER BY t2.CreatedAt DESC, t2.TransferId DESC
  ) lt`;

// Chỉ báo "chuyển đến" khi bản ghi mới nhất trỏ tới cơ sở hiện tại của lịch.
const mapTransferredFrom = (r) => (r.TransferFromProviderId && r.TransferToProviderId === r.ProviderId
  ? { providerId: r.TransferFromProviderId, providerName: r.TransferFromProviderName || null, at: iso(r.TransferredAt), ...(r.TransferFromProviderId === r.ProviderId ? {sameFacility:true} : {}) }
  : null);

const SELECT = `
  SELECT b.BookingId, b.BookingCode, b.UserId, b.PetId, b.ServiceId, b.ProviderId, b.VetId, b.PreferredVetId,
         b.PetName, b.ServiceName, b.ProviderLabel, b.PriceVnd,
         CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime, b.Notes, b.Status, CONVERT(CHAR(10), b.StayCheckoutDate, 23) AS StayCheckoutDate, b.StayHours,
         b.ConfirmedAt, b.CompletedAt, b.NoShowAt, b.CancelledAt, b.CancelledBy, b.CancelReason,
         b.CreatedAt, p.IsSample AS ProviderIsSample, p.IsActive AS ProviderIsActive, p.Phone AS ProviderPhone,
         b.HealthDeclaration, b.HealthNotes, b.DurationMinutes,${ETA_COLUMNS_SQL},
         CASE WHEN ${AWAITING_VET_SQL('b')} THEN 1 ELSE 0 END AS AwaitingVet,
         pv.FullName AS PreferredVetName,
         rv.ReviewId, rv.Rating AS ReviewRating, rv.Comment AS ReviewComment, rv.CreatedAt AS ReviewCreatedAt,
         tcnt.TransferCount AS TransferCount,
         lt.FromProviderId AS TransferFromProviderId, lt.FromProviderName AS TransferFromProviderName,
         lt.ToProviderId AS TransferToProviderId, lt.TransferredAt AS TransferredAt
  FROM dbo.Bookings b
  LEFT JOIN dbo.Providers p ON b.ProviderId = p.ProviderId
  LEFT JOIN dbo.Users pv ON pv.UserId = b.PreferredVetId
  LEFT JOIN dbo.Reviews rv ON rv.BookingId = b.BookingId
  ${TRANSFER_APPLY}
  ${ETA_APPLY_SQL}`;

// Điều kiện dùng chung (alias `b`, tham số `@today`): thẻ "Cần ghi bệnh án" của /vet/overview và `record=needed`.
const NO_RECORD_SQL = 'NOT EXISTS (SELECT 1 FROM dbo.Medical_Records mr WHERE mr.BookingId = b.BookingId)';
const NEEDS_RECORD_SQL = `b.Status IN ('confirmed','completed') AND b.BookingDate <= CAST(@today AS DATE) AND ${NO_RECORD_SQL}`;
const AWAITING_CLOSE_SQL = (alias = 'b') =>
  `(${alias}.Status = 'confirmed' AND ((${alias}.StayCheckoutDate IS NOT NULL AND ${alias}.StayCheckoutDate <= CAST(@today AS DATE)) OR (${alias}.StayCheckoutDate IS NULL AND (${alias}.BookingDate < CAST(@today AS DATE) OR (${alias}.BookingDate = CAST(@today AS DATE) AND ${alias}.BookingTime <= @nowTime)))))`;

const mapCustomer = (r) => r && ({
  id: lc(r.BookingId),
  code: r.BookingCode,
  petId: lc(r.PetId) || null,
  petName: r.PetName,
  serviceId: r.ServiceId,
  serviceName: r.ServiceName,
  providerId: r.ProviderId,
  providerName: r.ProviderLabel,
  providerIsSample: Boolean(r.ProviderIsSample),
  // R4: CHỈ số điện thoại công khai của cơ sở (Providers.Phone; null nếu trống) để khách gọi khi lịch sát giờ.
  // Không bao giờ là số cá nhân của bác sĩ/chủ cơ sở (các số đó không có trong truy vấn này).
  provider: { phone: r.ProviderPhone ? String(r.ProviderPhone).trim() || null : null },
  priceVnd: r.PriceVnd,
  date: r.BookingDate,
  time: r.BookingTime,
  ...(r.StayCheckoutDate ? {checkoutDate:r.StayCheckoutDate} : {}),
  ...(r.StayHours ? { stayHours: Number(r.StayHours) } : {}),
  // SLOT-B: thời lượng đã chụp lúc đặt + thứ tự trong làn + giờ dự kiến có mặt (ước tính, tính khi đọc, không lưu).
  durationMinutes: Number(r.DurationMinutes) || null,
  ...etaFromAhead(r.BookingTime, r.QueueAhead, r.QueueMinutes),
  notes: r.Notes,
  // F-6: khách chủ lịch (mọi truy vấn dùng mapCustomer đều lọc theo chủ sở hữu) được xem lại ghi chú của chính mình.
  healthDeclaration: Boolean(r.HealthDeclaration),
  healthNotes: r.HealthNotes || null,
  status: r.Status,
  confirmedAt: iso(r.ConfirmedAt),
  completedAt: iso(r.CompletedAt),
  cancelledAt: iso(r.CancelledAt),
  cancelledBy: r.CancelledBy || null,
  cancelReason: r.CancelReason || null,
  createdAt: iso(r.CreatedAt),
  preferredVet: r.PreferredVetId ? { id: lc(r.PreferredVetId), fullName: r.PreferredVetName || null } : null,
  // R1: đã xác nhận + dịch vụ y tế + cơ sở chưa gắn bác sĩ (tính động, không có cột). Khách KHÔNG thấy VetId.
  awaitingVet: Boolean(r.AwaitingVet),
  // R1: cơ sở đang bị khóa -> khách được hủy lịch bất kể cửa sổ hủy (server vẫn là nơi quyết định).
  facilitySuspended: r.ProviderIsActive === false || r.ProviderIsActive === 0,
  transferCount: Number(r.TransferCount) || 0,
  transferredFrom: mapTransferredFrom(r),
  review: r.ReviewId ? {
    id: lc(r.ReviewId),
    rating: Number(r.ReviewRating),
    comment: r.ReviewComment ?? null,
    createdAt: iso(r.ReviewCreatedAt)
  } : null
});

// R5 Việc 3: DTO CHỈ ĐỌC cho quản trị viên. Truy vấn (ADMIN_SELECT) KHÔNG lấy email/SĐT khách, Notes, HealthNotes hay
// CancelReason của khách/cơ sở; lý do hủy chỉ có khi lịch do HỆ THỐNG tự hủy (thông điệp cố định, không phải chữ người dùng gõ).
const mapAdminBooking = (r) => r && ({
  id: lc(r.BookingId),
  code: r.BookingCode,
  status: r.Status,
  date: r.BookingDate,
  time: r.BookingTime,
  ...(r.StayCheckoutDate ? {checkoutDate:r.StayCheckoutDate} : {}),
  ...(r.StayHours ? { stayHours: Number(r.StayHours) } : {}),
  serviceName: r.ServiceName,
  priceVnd: r.PriceVnd,
  petName: r.PetName,
  customerName: r.CustomerName || null,
  provider: {
    id: r.ProviderId,
    name: r.ProviderName || r.ProviderLabel || null,
    isActive: r.ProviderIsActive === null || r.ProviderIsActive === undefined ? null : Boolean(r.ProviderIsActive)
  },
  vet: r.VetId ? { id: lc(r.VetId), name: r.VetName || null } : null,
  cancelledBy: r.CancelledBy || null,
  cancelReason: r.CancelledBy === 'system' ? (r.SystemCancelReason || null) : null,
  transferCount: Number(r.TransferCount) || 0,
  createdAt: iso(r.CreatedAt),
  confirmedAt: iso(r.ConfirmedAt),
  completedAt: iso(r.CompletedAt),
  noShowAt: iso(r.NoShowAt),
  cancelledAt: iso(r.CancelledAt)
});

const ADMIN_SELECT = `
  SELECT b.BookingId, b.BookingCode, b.ProviderId, b.PetName, b.ServiceName, b.ProviderLabel, b.PriceVnd,
         CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime, b.Status, CONVERT(CHAR(10), b.StayCheckoutDate, 23) AS StayCheckoutDate, b.StayHours,
         b.ConfirmedAt, b.CompletedAt, b.NoShowAt, b.CancelledAt, b.CancelledBy, b.CreatedAt, b.VetId,
         CASE WHEN b.CancelledBy = 'system' THEN b.CancelReason ELSE NULL END AS SystemCancelReason,
         p.Name AS ProviderName, p.IsActive AS ProviderIsActive,
         cu.FullName AS CustomerName, vu.FullName AS VetName,
         (SELECT COUNT(*) FROM dbo.Booking_Transfers bt WHERE bt.BookingId = b.BookingId) AS TransferCount
  FROM dbo.Bookings b
  LEFT JOIN dbo.Providers p ON p.ProviderId = b.ProviderId
  LEFT JOIN dbo.Users cu ON cu.UserId = b.UserId
  LEFT JOIN dbo.Users vu ON vu.UserId = b.VetId`;

const upcomingExpr = (a = '') => {
  const p = a ? `${a}.` : '';
  return `CASE WHEN ${p}Status IN ('pending','confirmed') AND (${p}StayCheckoutDate >= CAST(@today AS DATE) OR ${p}BookingDate > CAST(@today AS DATE) OR (${p}BookingDate = CAST(@today AS DATE) AND ${p}BookingTime >= @time)) THEN 1 ELSE 0 END`;
};

const mapProvider = (r) => r && ({
  paidVnd: Number(r.PaidVnd) || 0,
  totalVnd: r.TotalVnd == null ? r.PriceVnd : Number(r.TotalVnd),
  pendingClaim: Boolean(r.PendingClaim),
  pendingRefund: Boolean(r.PendingRefund),
  invoiceIssued: Boolean(r.InvoiceIssuedAt),
  id: lc(r.BookingId),
  code: r.BookingCode,
  date: r.BookingDate,
  time: r.BookingTime,
  ...(r.StayCheckoutDate ? {checkoutDate:r.StayCheckoutDate} : {}),
  ...(r.StayHours ? { stayHours: Number(r.StayHours) } : {}),
  durationMinutes: Number(r.DurationMinutes) || null,
  ...etaFromAhead(r.BookingTime, r.QueueAhead, r.QueueMinutes),
  status: r.Status,
  serviceName: r.ServiceName,
  priceVnd: r.PriceVnd,
  petName: r.PetName,
  petSpecies: r.PetSpecies || null,
  customerName: r.CustomerName,
  customerPhone: r.CustomerPhone || null,
  vet: r.VetId ? { id: lc(r.VetId), name: r.VetName } : null,
  preferredVet: r.PreferredVetId ? { id: lc(r.PreferredVetId), fullName: r.PreferredVetName || null } : null,
  notes: r.Notes,
  serviceCategory: r.ServiceCategory || null,
  // F-6: cơ sở sở hữu lịch xem được khai báo + ghi chú; KHÔNG có ở DTO bác sĩ (mapVet) và API công khai.
  healthDeclaration: Boolean(r.HealthDeclaration),
  healthNotes: r.HealthNotes || null,
  // Tính động (không có cột): bác sĩ giữ chỗ đã báo vắng đúng giờ. Chỉ trả thông điệp cố định, không trả lý do tự gõ.
  awaitingVet: Boolean(r.AwaitingVet),
  needsReassign: Boolean(r.NeedsReassign),
  reassignReason: r.ReassignReason || null,
  reassignNote: r.ReassignReason ? (REASSIGN_NOTES[r.ReassignReason] || REASSIGN_NOTE) : (r.NeedsReassign ? REASSIGN_NOTE : null),
  cancelledBy: r.CancelledBy || null,
  cancelReason: r.CancelReason || null,
  createdAt: iso(r.CreatedAt),
  confirmedAt: iso(r.ConfirmedAt),
  completedAt: iso(r.CompletedAt),
  noShowAt: iso(r.NoShowAt),
  transferredFrom: mapTransferredFrom(r)
});

const mapVet = (r) => r && ({
  id: lc(r.BookingId),
  code: r.BookingCode,
  date: r.BookingDate,
  time: r.BookingTime,
  ...(r.StayCheckoutDate ? {checkoutDate:r.StayCheckoutDate} : {}),
  ...(r.StayHours ? { stayHours: Number(r.StayHours) } : {}),
  durationMinutes: Number(r.DurationMinutes) || null,
  ...etaFromAhead(r.BookingTime, r.QueueAhead, r.QueueMinutes),
  status: r.Status,
  serviceName: r.ServiceName,
  petId: lc(r.PetId) || null,
  petName: r.PetName,
  petSpecies: r.PetSpecies || null,
  customerName: r.CustomerName || null,
  notes: r.Notes,
  hasMedicalRecord: Boolean(r.HasMedicalRecord)
});

/** Lịch cần xử lý tiền: hoàn tất còn thiếu, chờ đối chiếu chuyển khoản, hoặc chờ hoàn tiền. */
const UNPAID_SQL = (alias = 'b') => `((${alias}.Status = 'completed' AND ${alias}.PriceVnd + ${CHARGES_SQL(alias)} > ${PAID_SQL(alias)})
  OR ${PENDING_SQL(alias)} OR ${PENDING_SQL(alias, true)})`;

const PROVIDER_SELECT = `
  SELECT b.BookingId, b.BookingCode, b.ProviderId, b.VetId, b.PreferredVetId,
         b.PetName, b.ServiceName, b.PriceVnd, b.InvoiceIssuedAt, ${PAID_SQL('b')} AS PaidVnd, b.PriceVnd + ${CHARGES_SQL('b')} AS TotalVnd,
         CASE WHEN ${PENDING_SQL('b')} THEN 1 ELSE 0 END AS PendingClaim,
         CASE WHEN ${PENDING_SQL('b', true)} THEN 1 ELSE 0 END AS PendingRefund,
         CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime, b.Notes, b.Status, CONVERT(CHAR(10), b.StayCheckoutDate, 23) AS StayCheckoutDate, b.StayHours,
         b.ConfirmedAt, b.CompletedAt, b.NoShowAt, b.CancelledBy, b.CancelReason, b.CreatedAt,
         pt.Species AS PetSpecies, sv.Category AS ServiceCategory,
         b.HealthDeclaration, b.HealthNotes, b.DurationMinutes,${ETA_COLUMNS_SQL},
         CASE WHEN ${AWAITING_VET_SQL('b')} THEN 1 ELSE 0 END AS AwaitingVet,
         CASE WHEN ${NEEDS_REASSIGN_SQL('b')} THEN 1 ELSE 0 END AS NeedsReassign,
         ${NEEDS_REASSIGN_REASON_SQL('b')} AS ReassignReason,
         u.FullName AS CustomerName, u.Phone AS CustomerPhone,
         v.FullName AS VetName,
         pv.FullName AS PreferredVetName,
         lt.FromProviderId AS TransferFromProviderId, lt.FromProviderName AS TransferFromProviderName,
         lt.ToProviderId AS TransferToProviderId, lt.TransferredAt AS TransferredAt
  FROM dbo.Bookings b
  LEFT JOIN dbo.Pets pt ON b.PetId = pt.PetId
  LEFT JOIN dbo.Services sv ON sv.ServiceId = b.ServiceId
  INNER JOIN dbo.Users u ON b.UserId = u.UserId
  LEFT JOIN dbo.Users v ON b.VetId = v.UserId
  LEFT JOIN dbo.Users pv ON pv.UserId = b.PreferredVetId
  ${TRANSFER_APPLY}
  ${ETA_APPLY_SQL}`;

// ---------- SLOT-B: truy vấn cộng dồn phút theo khung (mọi tham số có kiểu; UPDLOCK, HOLDLOCK để khóa dải khi nằm trong transaction) ----------
const ACTIVE_STATUS_SQL = (a = '') => `${a ? `${a}.` : ''}Status IN ('pending','confirmed','completed')`;
const LOCK_HINT = 'WITH (UPDLOCK, HOLDLOCK)';
const lcId = (v) => String(v).toLowerCase();

/** Tổng phút các lịch còn hiệu lực của DỊCH VỤ trong khung (kể cả lịch giờ cũ: cộng dồn theo đúng giờ của nó). */
async function readServiceUsed(q, { serviceId, providerId, date, time, excludeId = null }) {
  const [row] = await q.query(
    `SELECT COALESCE(SUM(DurationMinutes), 0) AS Used FROM dbo.Bookings ${LOCK_HINT}
     WHERE ProviderId = @prov AND ServiceId = @svc AND BookingDate = CAST(@d AS DATE) AND BookingTime = @t
       AND ${ACTIVE_STATUS_SQL()}${excludeId ? ' AND BookingId <> @self' : ''}`,
    { prov: [T.vstr(50), providerId], svc: [T.vstr(50), serviceId], d: [T.ymd, date], t: [T.vstr(5), time], ...(excludeId ? { self: [T.guid, excludeId] } : {}) }
  );
  return Number(row?.Used) || 0;
}

/** Hotel: cách đếm CŨ (số lịch không hủy, không cộng phút). */
async function readServiceCount(q, { serviceId, date, time, excludeId = null }) {
  const [row] = await q.query(
    `SELECT COUNT(*) AS N FROM dbo.Bookings ${LOCK_HINT}
     WHERE ServiceId = @svc AND BookingDate = CAST(@d AS DATE) AND BookingTime = @t AND Status NOT IN ('cancelled','no_show')${excludeId ? ' AND BookingId <> @self' : ''}`,
    { svc: [T.vstr(50), serviceId], d: [T.ymd, date], t: [T.vstr(5), time], ...(excludeId ? { self: [T.guid, excludeId] } : {}) }
  );
  return Number(row?.N) || 0;
}

/** Tổng phút các lịch còn hiệu lực mà bác sĩ đang GIỮ (VetId, nếu chưa gán thì PreferredVetId) trong khung — TOÀN hệ thống. */
async function readVetDayRows(q, { vetIds, date, excludeId = null, lock = true }) {
  const ids = [...new Set(vetIds.map(lcId))];
  if (!ids.length) return [];
  const params = { d: [T.ymd, date], ...(excludeId ? { self: [T.guid, excludeId] } : {}) };
  const names = ids.map((id, i) => { params[`v${i}`] = [T.guid, id]; return `@v${i}`; });
  const rows = await q.query(
    `SELECT COALESCE(VetId, PreferredVetId) AS HeldVet, ProviderId, BookingTime, SUM(DurationMinutes) AS Minutes
     FROM dbo.Bookings ${lock ? LOCK_HINT : ''}
     WHERE BookingDate = CAST(@d AS DATE) AND ${ACTIVE_STATUS_SQL()}${excludeId ? ' AND BookingId <> @self' : ''}
       AND COALESCE(VetId, PreferredVetId) IN (${names.join(', ')})
     GROUP BY COALESCE(VetId, PreferredVetId), ProviderId, BookingTime`, params);
  return rows.map(r => ({ vetId: lcId(r.HeldVet), providerId: r.ProviderId, time: r.BookingTime, minutes: Number(r.Minutes) }));
}
async function readVetUsed(q, { vetId, providerId, date, time, excludeId = null, slotMinutes = 90, travelMinutes = 0 }) {
  const rows = await readVetDayRows(q, { vetIds: [vetId], date, excludeId });
  return laneUsed(rows, providerId, time, slotMinutes, travelMinutes);
}
/** Legacy unassigned bookings are whole jobs; reserve a real lane for all new auto-assigned bookings. */
async function readPool(q, { providerId, date, time, eligibleVetIds, excludeId = null, slotMinutes = 90, travelMinutes = 0, lock = true }) {
  const ids = [...new Set((eligibleVetIds || []).map(lcId))].slice(0, 500);
  const rows = await readVetDayRows(q, { vetIds: ids, date, excludeId, lock });
  const un = await q.query(
    `SELECT b.DurationMinutes FROM dbo.Bookings b ${lock ? LOCK_HINT : ''}
     JOIN dbo.Services sv ON sv.ServiceId = b.ServiceId AND sv.Category = 'medical'
     WHERE b.ProviderId = @prov AND b.BookingDate = CAST(@d AS DATE) AND b.BookingTime = @t AND ${ACTIVE_STATUS_SQL('b')}
       AND b.VetId IS NULL AND b.PreferredVetId IS NULL${excludeId ? ' AND b.BookingId <> @self' : ''}`,
    { prov: [T.vstr(50), providerId], d: [T.ymd, date], t: [T.vstr(5), time], ...(excludeId ? { self: [T.guid, excludeId] } : {}) }
  );
  const unassignedDurations = un.map(r => Number(r.DurationMinutes));
  return { eligible: ids.map(id => ({ vetId: id, usedMinutes: laneUsed(rows.filter(r => r.vetId === id), providerId, time, slotMinutes, travelMinutes) })),
    unassignedDurations, unassignedMinutes: unassignedDurations.reduce((a,b) => a+b, 0) };
}

/** Inventory per service, not per slot, for half-open stay [date, checkout). */
async function readStayRows(q, {serviceId, date, checkoutDate, excludeId = null, lock = true}) {
  const rows = await q.query(
    `SELECT CONVERT(CHAR(10), BookingDate, 23) AS StartDate, CONVERT(CHAR(10), StayCheckoutDate, 23) AS EndDate
     FROM dbo.Bookings ${lock ? LOCK_HINT : ''}
     WHERE ServiceId = @svc AND ${ACTIVE_STATUS_SQL()}
       AND BookingDate < CAST(@end AS DATE) AND COALESCE(StayCheckoutDate, DATEADD(day,1,BookingDate)) > CAST(@start AS DATE)
       ${excludeId ? 'AND BookingId <> @self' : ''}`,
    {svc:[T.vstr(50),serviceId], start:[T.ymd,date], end:[T.ymd,checkoutDate], ...(excludeId?{self:[T.guid,excludeId]}:{})});
  return rows.map(r=>({date:r.StartDate, checkoutDate:r.EndDate}));
}
async function readHourlyStayRows(q, { serviceId, date, excludeId = null, lock = true }) {
  const rows = await q.query(
    `SELECT BookingTime, StayHours
     FROM dbo.Bookings ${lock ? LOCK_HINT : ''}
     WHERE ServiceId = @svc AND ${ACTIVE_STATUS_SQL()}
       AND BookingDate = CAST(@d AS DATE)
       ${excludeId ? 'AND BookingId <> @self' : ''}`,
    { svc: [T.vstr(50), serviceId], d: [T.ymd, date], ...(excludeId ? { self: [T.guid, excludeId] } : {}) }
  );
  return rows.map((r) => ({ time: r.BookingTime, stayHours: r.StayHours ? Number(r.StayHours) : null }));
}
async function hasHourlyPetClash(q, { petId, date, time, stayHours = null, excludeId = null, providerId, category }) {
  if (!petId) return false;
  const rows = await q.query(
    `SELECT b.BookingTime, b.StayHours
     FROM dbo.Bookings b ${LOCK_HINT}
     JOIN dbo.Services sv ON sv.ServiceId = b.ServiceId
     WHERE b.PetId = @pet AND b.BookingDate = CAST(@d AS DATE) AND ${ACTIVE_STATUS_SQL('b')}${excludeId ? ' AND b.BookingId <> @self' : ''}
       AND NOT (b.ProviderId = @prov AND ((@stay = 1 AND sv.Category <> 'hotel') OR (@stay = 0 AND sv.Category = 'hotel')))`,
    { prov: [T.vstr(50), providerId], stay: [T.int, category === 'hotel' ? 1 : 0], pet: [T.guid, petId], d: [T.ymd, date], ...(excludeId ? { self: [T.guid, excludeId] } : {}) }
  );
  return hasHourlyPetOverlap(
    rows.map((r) => ({ time: r.BookingTime, stayHours: r.StayHours ? Number(r.StayHours) : null })),
    time,
    stayHours
  );
}
/** A pet cannot have concurrent appointments during a booked stay.
 * Legacy stays are treated as single-night for new bookings. */
async function hasStayPetClash(q, {petId,date,checkoutDate=null,excludeId=null,providerId,category}) {
  if (!petId) return false;
  const rows=await q.query(
    `SELECT TOP(1) b.BookingId FROM dbo.Bookings b ${LOCK_HINT}
     JOIN dbo.Services sv ON sv.ServiceId=b.ServiceId
     WHERE b.PetId=@pet AND ${ACTIVE_STATUS_SQL('b')}${excludeId?' AND b.BookingId<>@self':''}
       -- same facility, exactly one side is a stay: allowed (grooming / vet visit while boarding)
       AND NOT (b.ProviderId=@prov AND ((@stay=1 AND sv.Category<>'hotel') OR (@stay=0 AND sv.Category='hotel')))
       AND (
         (@end IS NOT NULL AND b.BookingDate < CAST(@end AS DATE) AND
           (CASE WHEN sv.Category='hotel' THEN COALESCE(b.StayCheckoutDate,DATEADD(day,1,b.BookingDate)) ELSE DATEADD(day,1,b.BookingDate) END)>CAST(@start AS DATE))
         OR (sv.Category='hotel' AND b.StayCheckoutDate IS NOT NULL AND b.BookingDate<=CAST(@start AS DATE) AND b.StayCheckoutDate>CAST(@start AS DATE))
       )`,
    {prov:[T.vstr(50),providerId],stay:[T.int,category==='hotel'?1:0],pet:[T.guid,petId],start:[T.ymd,date],end:[T.ymd,checkoutDate],...(excludeId?{self:[T.guid,excludeId]}:{})});
  return rows.length>0;
}

/** Khóa ứng dụng theo tài nguyên (giữ tới hết transaction). false khi hết hạn/bị hủy. */
async function applock(tx, resource, timeoutMs = 3000) {
  const rows = await tx.query(
    `DECLARE @res INT;
     EXEC @res = sp_getapplock @Resource = @resource, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = ${Number(timeoutMs)};
     SELECT @res AS LockResult;`,
    { resource: [T.str(255), resource] }
  );
  return Number(rows[0]?.LockResult ?? -1) >= 0;
}
const vetSlotResource = (vetId, date, time) => `vet:${lcId(vetId)}:${date}:${time}`;
const medSlotResource = (providerId, date, time) => `medslot:${lcId(providerId)}:${date}:${time}`;
const svcSlotResource = (providerId, serviceId, date, time) => `svcslot:${lcId(providerId)}:${lcId(serviceId)}:${date}:${time}`;

module.exports = (db) => {
  /** Lịch đổi giờ, chuyển chi nhánh hoặc kết thúc thì đề xuất đổi giờ đang chờ không còn hiệu lực. */
  const closeProposals = (tx, bookingId, keepId = null) => tx.exec(
    `UPDATE dbo.Reschedule_Proposals SET Status = 'cancelled', DecidedAt = SYSUTCDATETIME()
     WHERE BookingId = @bid AND Status = 'pending'${keepId ? ' AND ProposalId <> @keep' : ''}`,
    { bid: [T.guid, bookingId], ...(keepId ? { keep: [T.guid, keepId] } : {}) });
  const care = createCareModel(db);
  const audit = require('./audit.model')(db);
  const getByOwner = async (id, ownerId, tx = db) =>
    mapCustomer((await tx.query(`${SELECT} WHERE b.BookingId = @id AND b.UserId = @owner`, { id: [T.guid, id], owner: [T.guid, ownerId] }))[0]);

  return {
    async listByOwner(ownerId, { scope = 'all', petId = null, today, time, offset = 0, limit = 20 } = {}) {
      const scopeFilter = scope === 'upcoming' ? 'AND u.IsUpcoming = 1' : scope === 'history' ? 'AND u.IsUpcoming = 0' : '';
      const orderBy = scope === 'upcoming'
        ? 'b.BookingDate ASC, b.BookingTime ASC, b.BookingId ASC'
        : scope === 'history'
          ? 'b.BookingDate DESC, b.BookingTime DESC, b.BookingId DESC'
          : `u.IsUpcoming DESC,
             CASE WHEN u.IsUpcoming = 1 THEN CONVERT(CHAR(10), b.BookingDate, 23) + ' ' + b.BookingTime END ASC,
             CASE WHEN u.IsUpcoming = 0 THEN CONVERT(CHAR(10), b.BookingDate, 23) + ' ' + b.BookingTime END DESC,
             b.BookingId ASC`;
      const params = {
        owner: [T.guid, ownerId],
        petId: [T.guid, petId],
        today: [T.ymd, today],
        time: [T.vstr(5), time],
        offset: [T.int, offset],
        limit: [T.int, limit]
      };
      const [countRow] = await db.query(
        `SELECT COUNT(*) AS total
         FROM dbo.Bookings
         CROSS APPLY (SELECT ${upcomingExpr()} AS IsUpcoming) u
         WHERE UserId = @owner AND (@petId IS NULL OR PetId = @petId) ${scopeFilter}`,
        params
      );
      const rows = await db.query(
        `${SELECT}
         CROSS APPLY (SELECT ${upcomingExpr('b')} AS IsUpcoming) u
         WHERE b.UserId = @owner AND (@petId IS NULL OR b.PetId = @petId) ${scopeFilter}
         ORDER BY ${orderBy}
         OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
        params
      );
      return { rows: rows.map(mapCustomer), total: Number(countRow?.total) || 0 };
    },
    async countsByOwner(ownerId, { today, time }) {
      const [row] = await db.query(
        `SELECT COUNT(*) AS total,
                SUM(${upcomingExpr()}) AS upcomingCount
         FROM dbo.Bookings
         WHERE UserId = @owner`,
        { owner: [T.guid, ownerId], today: [T.ymd, today], time: [T.vstr(5), time] }
      );
      return {
        total: Number(row?.total) || 0,
        upcomingCount: Number(row?.upcomingCount) || 0
      };
    },
    async nextUpcomingByOwner(ownerId, { today, time }) {
      const rows = await db.query(
        `${SELECT.replace('SELECT ', 'SELECT TOP (1) ')}
         WHERE b.UserId = @owner
           AND b.Status IN ('pending','confirmed')
           AND (b.StayCheckoutDate >= CAST(@today AS DATE) OR b.BookingDate > CAST(@today AS DATE) OR (b.BookingDate = CAST(@today AS DATE) AND b.BookingTime >= @time))
         ORDER BY b.BookingDate ASC, b.BookingTime ASC, b.BookingId ASC`,
        { owner: [T.guid, ownerId], today: [T.ymd, today], time: [T.vstr(5), time] }
      );
      return mapCustomer(rows[0]) || null;
    },
    getByOwner,
    async getById(id) {
      return mapCustomer((await db.query(`${SELECT} WHERE b.BookingId = @id`, { id: [T.guid, id] }))[0]);
    },
    /**
     * SLOT-B: số phút đã dùng (lịch còn hiệu lực) và số lịch không hủy của một dịch vụ, gom theo khung — MỘT truy vấn.
     * Trả { [time]: { minutes, count } }. `count` chỉ dùng cho hotel (đếm theo SlotCapacity).
     */
    async stayAvailable({serviceId,date,checkoutDate,capacity,excludeId=null}) {
      return stayFits(await readStayRows(db,{serviceId,date,checkoutDate,excludeId,lock:false}),date,checkoutDate,capacity);
    },
    async hourlyStayRows({ serviceId, date, excludeId = null }) {
      return readHourlyStayRows(db, { serviceId, date, excludeId, lock: false });
    },
    async usedBySlot(serviceId, date, excludeId = null) {
      const rows = await db.query(
        `SELECT BookingTime,
                COALESCE(SUM(CASE WHEN ${ACTIVE_STATUS_SQL()} THEN DurationMinutes ELSE 0 END), 0) AS Minutes,
                SUM(CASE WHEN Status NOT IN ('cancelled','no_show') THEN 1 ELSE 0 END) AS N
         FROM dbo.Bookings
         WHERE ServiceId = @svc AND BookingDate = CAST(@d AS DATE)${excludeId?' AND BookingId<>@self':''}
         GROUP BY BookingTime`,
        { svc: [T.vstr(50), serviceId], d: [T.ymd, date], ...(excludeId?{self:[T.guid,excludeId]}:{}) });
      return Object.fromEntries(rows.map((r) => [r.BookingTime, { minutes: Number(r.Minutes) || 0, count: Number(r.N) || 0 }]));
    },
    /**
     * SLOT-B: phút bác sĩ đang giữ theo khung trong một ngày (toàn hệ thống), cho nhiều bác sĩ — MỘT truy vấn.
     * Trả Map<vetId(lowercase), { [time]: minutes }>.
     */
    async vetUsedBySlot(vetIds, date, providerId = null, {slotMinutes = 90, travelMinutes = 0, excludeId = null, tx = db} = {}) {
      const ids = [...new Set((vetIds || []).map(lcId))].slice(0, 500);
      const rows = await readVetDayRows(tx, { vetIds: ids, date, excludeId, lock: tx !== db });
      return new Map(ids.map(id => [id, vetUsageByTime(rows.filter(r => r.vetId === id), providerId, slotMinutes, travelMinutes)]));
    },
    async allocationPool({providerId, date, time, eligibleVetIds, excludeId, slotMinutes, travelMinutes, tx = db}) {
      return readPool(tx, {providerId, date, time, eligibleVetIds, excludeId, slotMinutes, travelMinutes, lock: tx !== db});
    },
    async acquireVetSlotLock(tx, vetId, date, time) {
      return applock(tx, vetSlotResource(vetId, date, time));
    },
    /**
     * SLOT-B: khóa khung theo ĐÚNG thứ tự cố định: (1) khóa bác sĩ [do người gọi lấy trước], (2) khung bác sĩ,
     * (3) quỹ chung y tế của cơ sở trong khung (chỉ `medical`), (4) làn dịch vụ. Trả false khi một khóa hết hạn.
     */
    async acquireSlotLocks(tx, { vetId = null, providerId, serviceId, category, date, time }) {
      if (vetId && !(await applock(tx, vetSlotResource(vetId, date, time)))) return false;
      if (category === 'medical' && !(await applock(tx, medSlotResource(providerId, date, time)))) return false;
      return applock(tx, svcSlotResource(providerId, serviceId, date, time));
    },
    /**
     * SLOT-B (xác nhận / gán bác sĩ): lịch `bookingId` có còn VỪA làn của `vetId` không (loại chính lịch này khỏi tổng).
     * Chạy trong transaction ĐÃ giữ khóa bác sĩ. Lấy khóa khung theo thứ tự cố định rồi mới đọc.
     * Trả { ok:true } | { ok:false, reason:'busy'|'not_found'|'vet_slot_taken' }.
     */
    async ensureVetLane(tx, { bookingId, vetId, slotMinutes, travelMinutes = 0 }) {
      const [f] = await tx.query(
        `SELECT b.ProviderId, b.ServiceId, CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime, b.DurationMinutes
         FROM dbo.Bookings b WHERE b.BookingId = @id`, { id: [T.guid, bookingId] });
      if (!f) return { ok: false, reason: 'not_found' };
      const locked = await this.acquireSlotLocks(tx, {
        vetId, providerId: f.ProviderId, serviceId: f.ServiceId, category: 'medical', date: f.BookingDate, time: f.BookingTime
      });
      if (!locked) return { ok: false, reason: 'busy' };
      const used = await readVetUsed(tx, { vetId, providerId: f.ProviderId, date: f.BookingDate, time: f.BookingTime, excludeId: bookingId, slotMinutes, travelMinutes });
      return fits({ usedMinutes: used, durationMinutes: Number(f.DurationMinutes), budgetMinutes: slotMinutes })
        ? { ok: true }
        : { ok: false, reason: 'vet_slot_taken' };
    },
    /** R1: khóa bác sĩ dùng chung (db.js) — gọi ở ĐẦU transaction, trước mọi UPDLOCK trên Bookings. */
    acquireVetLock: (tx, vetId) => acquireVetLock(tx, vetId),
    /** Capacity check + insert in one transaction; UPDLOCK+HOLDLOCK range-locks the slot so two users cannot overbook. */
    /**
     * Ngữ cảnh NỘI BỘ để dựng thông báo (không trả ra API): chủ lịch, cơ sở, bác sĩ đang giữ chỗ và các trường hiển thị.
     * KHÔNG có ghi chú, lý do hủy, SĐT/email. `vetId` là bác sĩ ĐÃ GẮN (không phải PreferredVetId).
     */
    async getNotificationContext(id, runner = db) {
      const [r] = await runner.query(
        `SELECT b.BookingId, b.UserId, b.ProviderId, b.VetId, b.ServiceName, b.PetName,
                CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime, b.Status, p.Name AS ProviderName,
                p.Phone AS ProviderPhone,
                (SELECT COUNT(*) FROM dbo.Booking_Transfers bt WHERE bt.BookingId = b.BookingId) AS TransferCount,
                o.Email AS OwnerEmail, o.Status AS OwnerStatus,${ETA_COLUMNS_SQL}
         FROM dbo.Bookings b
         LEFT JOIN dbo.Providers p ON p.ProviderId = b.ProviderId
         LEFT JOIN dbo.Users o ON o.UserId = b.UserId
         ${ETA_APPLY_SQL}
         WHERE b.BookingId = @id`,
        { id: [T.guid, id] }
      );
      if (!r) return null;
      return {
        id: lc(r.BookingId),
        ownerId: lc(r.UserId),
        providerId: r.ProviderId,
        providerName: r.ProviderName || null,
        vetId: r.VetId ? lc(r.VetId) : null,
        serviceName: r.ServiceName,
        petName: r.PetName || null,
        date: r.BookingDate,
        time: r.BookingTime,
  ...(r.StayCheckoutDate ? {checkoutDate:r.StayCheckoutDate} : {}),
  ...(r.StayHours ? { stayHours: Number(r.StayHours) } : {}),
        status: r.Status,
        // R4: số điện thoại CÔNG KHAI của cơ sở (chỉ loại thông báo/email nhắc lịch gửi khách mới đưa vào nội dung) và
        // số lần chuyển chi nhánh (khóa chống trùng nhắc lịch sau khi lịch được chuyển rồi xác nhận lại).
        providerPhone: r.ProviderPhone ? String(r.ProviderPhone).trim() || null : null,
        transferCount: Number(r.TransferCount) || 0,
        // R2A: chỉ dùng để gửi email cho khách (cùng một truy vấn với thông báo trong ứng dụng).
        ownerEmail: r.OwnerEmail || null,
        ownerStatus: r.OwnerStatus || null,
        // SLOT-B: giờ dự kiến có mặt (ước tính; null khi lịch không còn hiệu lực hoặc là lưu trú) — chỉ nhắc lịch dùng.
        etaTime: etaFromAhead(r.BookingTime, r.QueueAhead, r.QueueMinutes).etaTime
      };
    },
    /**
     * SLOT-B — tạo lịch theo NGÂN SÁCH PHÚT, trong MỘT transaction, thứ tự khóa cố định (tránh deadlock):
     *  (1) khóa bác sĩ [chỉ khi có bác sĩ đề nghị] → `vetGuard(tx)` đọc lại lịch bác sĩ; (2) khóa khung bác sĩ;
     *  (3) khóa quỹ chung y tế của cơ sở (medical) rồi khóa làn dịch vụ; (4) kiểm trùng thú cưng;
     *  (5) làn bác sĩ / quỹ chung; (6) làn dịch vụ (hotel: đếm cũ theo SlotCapacity); (7) INSERT kèm DurationMinutes.
     * Thời lượng, nhóm và SlotCapacity của dịch vụ được đọc LẠI trong transaction (thời lượng tại thời điểm đặt).
     * `eligibleVetIds`: bác sĩ đủ điều kiện của khung (service tính; chỉ dùng cho lịch khám KHÔNG chọn bác sĩ).
     * Callback có thể chạy lại khi deadlock (1205): không ghi trạng thái ngoài `tx`.
     */
    async countPendingByOwner(ownerId, runner = db) {
      const [r] = await runner.query(
        "SELECT COUNT(*) AS n FROM dbo.Bookings WHERE UserId = @owner AND Status = 'pending'",
        { owner: [T.guid, ownerId] });
      return Number(r && r.n) || 0;
    },

    async create(b, { vetGuard = null, scheduleGuard = null, eligibleVetIds = [], slotMinutes = 90, autoAllocate = false, travelMinutes = 0, afterWrite = null } = {}) {
      try {
        return await db.transaction(async (tx) => {
          if (!(await acquireVetLock(tx, 'schedule-integrity'))) return { ok: false, reason: 'busy' };
          if (scheduleGuard) eligibleVetIds = (await scheduleGuard(tx)) || eligibleVetIds;
          const [ownedPet] = await tx.query('SELECT PetId FROM dbo.Pets WITH (UPDLOCK,HOLDLOCK) WHERE PetId=@pet AND OwnerId=@owner',{pet:[T.guid,b.petId],owner:[T.guid,b.ownerId]});
          if (!ownedPet) return {ok:false,reason:'pet_not_found'};
          const p = { svc: [T.vstr(50), b.serviceId], pet: [T.guid, b.petId], d: [T.ymd, b.date], t: [T.vstr(5), b.time] };
          if (b.preferredVetId) {
            if (!(await this.acquireVetLock(tx, b.preferredVetId))) return { ok: false, reason: 'busy' };
            if (vetGuard) await vetGuard(tx);
            if (!(await this.acquireVetSlotLock(tx, b.preferredVetId, b.date, b.time))) return { ok: false, reason: 'vet_slot_taken' };
          }
          const [svc] = await tx.query(
            `SELECT sv.Category, sv.SlotCapacity, sv.DurationMinutes, sv.PriceVnd FROM dbo.Services sv WITH (UPDLOCK, HOLDLOCK)
             JOIN dbo.Providers pr WITH (HOLDLOCK) ON pr.ProviderId = sv.ProviderId
             WHERE sv.ServiceId = @svc AND sv.ProviderId = @providerId AND sv.IsActive = 1 AND pr.IsActive = 1`, { svc: p.svc, providerId: [T.vstr(50), b.providerId] });
          if (!svc) return { ok: false, reason: 'full' };
          const category = svc.Category;
          const locked = await this.acquireSlotLocks(tx, { providerId: b.providerId, serviceId: b.serviceId, category, date: b.date, time: b.time });
          if (!locked) return { ok: false, reason: 'busy' };
          const [clash] = await tx.query(
            `SELECT COUNT(*) AS n FROM dbo.Bookings WITH (UPDLOCK, HOLDLOCK)
             WHERE PetId = @pet AND BookingDate = CAST(@d AS DATE) AND BookingTime = @t AND Status NOT IN ('cancelled','no_show')`, p);
          if (clash.n > 0 || await hasStayPetClash(tx,{petId:b.petId,date:b.date,checkoutDate:b.checkoutDate,providerId:b.providerId,category}) || await hasHourlyPetClash(tx,{petId:b.petId,date:b.date,time:b.time,stayHours:b.stayHours||null,providerId:b.providerId,category})) return { ok: false, reason: 'pet_clash' };

          const durationMinutes = Number(svc.DurationMinutes);
          const stayMultiplier = b.checkoutDate ? nightsBetween(b.date, b.checkoutDate) : (b.stayHours || 1);
          if ((b.checkoutDate || b.stayHours) && Number(svc.PriceVnd) * stayMultiplier > 2147483647) return { ok: false, reason: 'invalid_stay_price' };
          const slot = { date: b.date, time: b.time, slotMinutes, travelMinutes };
          let assignedVetId = null;
          const input = { category, durationMinutes, slotMinutes, capacity: Number(svc.SlotCapacity) };
          if (category === 'hotel') {
            if (b.checkoutDate) {
              if (!stayFits(await readStayRows(tx,{serviceId:b.serviceId,date:b.date,checkoutDate:b.checkoutDate}),b.date,b.checkoutDate,input.capacity)) return {ok:false,reason:'full'};
            } else if (b.stayHours) {
              if (!hourlyStayFits(await readHourlyStayRows(tx,{serviceId:b.serviceId,date:b.date}),b.time,b.stayHours,input.capacity)) return {ok:false,reason:'full'};
            } else input.serviceCount = await readServiceCount(tx, { serviceId: b.serviceId, ...slot }) + (await care.held({ serviceId: b.serviceId, date: b.date, time: b.time }, tx)).count;
          } else {
            input.serviceUsedMinutes = await readServiceUsed(tx, { serviceId: b.serviceId, providerId: b.providerId, ...slot });
            input.serviceUsedMinutes += (await care.held({ serviceId: b.serviceId, date: b.date, time: b.time }, tx)).minutes;
            if (category === 'medical' && b.preferredVetId) {
              input.preferredVet = { usedMinutes: await readVetUsed(tx, { vetId: b.preferredVetId, providerId: b.providerId, ...slot }) };
            } else if (category === 'medical' && eligibleVetIds.length) {
              input.pool = await readPool(tx, { providerId: b.providerId, eligibleVetIds, ...slot });
            }
          }
          const verdict = decideBooking(input);
          if (!verdict.ok) return verdict;
          if (autoAllocate && category === 'medical' && !b.providerIsSample) {
            const pool = await readPool(tx, { providerId: b.providerId, eligibleVetIds, ...slot });
            const chosen = chooseVet(pool, durationMinutes, slotMinutes, b.preferredVetId);
            if (!chosen) return { ok: false, reason: 'no_vet_capacity' };
            if (!b.preferredVetId) assignedVetId = chosen;
          }

          await tx.query(
            `INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, VetId, PreferredVetId, PetName, ServiceName, ProviderLabel,
                                       PriceVnd, BookingDate, BookingTime, StayCheckoutDate, StayHours, Notes, Status, DurationMinutes,
                                       HealthDeclaration, HealthNotes, HealthDeclaredAt, DepositVnd)
             VALUES (@id, @code, @owner, @pet, @svc, @providerId, @assignedVetId, @preferredVetId, @petName, @svcName, @provider, @price, CAST(@d AS DATE), @t, CAST(@checkout AS DATE), @stayHours, @notes, 'pending', @dur,
                     @healthDecl, @healthNotes, @healthAt, ISNULL((SELECT CAST(ROUND(@price * sd.DepositPercent / 100.0, 0) AS INT) FROM dbo.Services sd WHERE sd.ServiceId = @svc AND sd.IsSample = 0), 0))`,
            {
              ...p, id: [T.guid, b.id], code: [T.vstr(11), b.code], owner: [T.guid, b.ownerId],
              providerId: [T.vstr(50), b.providerId],
              preferredVetId: [T.guid, b.preferredVetId || null], assignedVetId: [T.guid, assignedVetId],
              petName: [T.str(40), b.petName],
              svcName: [T.str(200), b.serviceName], provider: [T.str(260), b.providerName], price: [T.int, Number(svc.PriceVnd) * stayMultiplier],
              notes: [T.str(500), b.notes], checkout: [T.ymd, b.checkoutDate || null], stayHours: [T.int, b.stayHours || null],
              dur: [T.int, durationMinutes],
              healthDecl: [T.bit, b.healthDeclaration ? 1 : 0],
              healthNotes: [T.str(500), b.healthDeclaration ? (b.healthNotes || null) : null],
              healthAt: [T.dt, b.healthDeclaration && b.healthDeclaredAt ? new Date(b.healthDeclaredAt) : null]
            });
          const row = (await tx.query(`${SELECT} WHERE b.BookingId = @id`, { id: [T.guid, b.id] }))[0];
          const result = { ok: true, booking: mapCustomer(row) };
          if (afterWrite) await afterWrite(result, tx);
          return result;
        });
      } catch (e) {
        // The filtered unique index is the last line of defence against a same-pet race.
        if (isUniqueViolation(e) && /UX_Bookings_Pet_Slot/.test(e.message)) return { ok: false, reason: 'pet_clash' };
        throw e;
      }
    },
    /**
     * State transition with row lock & Status check.
     * UPDATE ... WHERE Id = @id AND Status = @from
     * Returns null if rowsAffected === 0 (lost race or mismatched status).
     */
    async transition(executor, id, { from, to, fields = {} }) {
      const client = executor || db;

      const runInTx = async (tx) => {
        // Read row with UPDLOCK, HOLDLOCK
        const [existing] = await tx.query(
          `SELECT BookingId, Status FROM dbo.Bookings WITH (UPDLOCK, HOLDLOCK) WHERE BookingId = @id`,
          { id: [T.guid, id] }
        );
        if (!existing || existing.Status !== from) {
          return null;
        }

        const setClauses = ['Status = @to', 'UpdatedAt = SYSUTCDATETIME()'];
        const params = {
          id: [T.guid, id],
          from: [T.vstr(15), from],
          to: [T.vstr(15), to]
        };

        if (fields.cancelledAt !== undefined) {
          setClauses.push('CancelledAt = @cancelledAt');
          params.cancelledAt = [T.dt, fields.cancelledAt ? new Date(fields.cancelledAt) : null];
        }
        if (fields.cancelledBy !== undefined) {
          setClauses.push('CancelledBy = @cancelledBy');
          params.cancelledBy = [T.vstr(10), fields.cancelledBy];
        }
        if (fields.cancelReason !== undefined) {
          setClauses.push('CancelReason = @cancelReason');
          params.cancelReason = [T.str(300), fields.cancelReason];
        }
        if (fields.confirmedAt !== undefined) {
          setClauses.push('ConfirmedAt = @confirmedAt');
          params.confirmedAt = [T.dt, fields.confirmedAt ? new Date(fields.confirmedAt) : null];
        }
        if (fields.completedAt !== undefined) {
          setClauses.push('CompletedAt = @completedAt');
          params.completedAt = [T.dt, fields.completedAt ? new Date(fields.completedAt) : null];
        }
        if (fields.noShowAt !== undefined) {
          setClauses.push('NoShowAt = @noShowAt');
          params.noShowAt = [T.dt, fields.noShowAt ? new Date(fields.noShowAt) : null];
        }
        if (fields.vetId !== undefined) {
          setClauses.push('VetId = @vetId');
          params.vetId = [T.guid, fields.vetId];
        }

        const query = `
          UPDATE dbo.Bookings
          SET ${setClauses.join(', ')}
          WHERE BookingId = @id AND Status = @from
        `;
        // SLOT-B: không còn chỉ mục duy nhất bác sĩ-khung (029); chống vượt phút do `ensureVetLane` dưới khóa bác sĩ + khung.
        const r = await tx.exec(query, params);
        if (!r.rowsAffected || r.rowsAffected[0] === 0) {
          return null;
        }

        if (['cancelled', 'completed', 'no_show'].includes(to)) await closeProposals(tx, id);
        const [updatedRow] = await tx.query(`${SELECT} WHERE b.BookingId = @id`, { id: [T.guid, id] });
        return mapCustomer(updatedRow);
      };

      if (executor && typeof executor.query === 'function' && typeof executor.exec === 'function') {
        return runInTx(executor);
      }
      return db.transaction(runInTx);
    },
    /**
     * R3: vòng lọc THÔ lịch `pending` ứng viên hết hạn (tối đa `limit`, cũ nhất trước) bằng MỘT truy vấn.
     * Mốc bắt đầu chờ = muộn hơn giữa CreatedAt và lần chuyển chi nhánh gần nhất (chuyển đưa lịch về `pending`).
     * Chỉ trả id; điều kiện chốt do `expiryReason` (hàm thuần) quyết định lại trong transaction từng lịch.
     * Ngưỡng tính ở tầng ứng dụng (`candidateWindow`) nên SQL không phụ thuộc múi giờ máy chủ DB.
     */
    async listPendingExpiryCandidates({ staleBefore, graceBefore, closeDate, closeTime, limit }) {
      const rows = await db.query(
        `SELECT TOP (@limit) b.BookingId
         FROM dbo.Bookings b
         OUTER APPLY (
           SELECT CASE WHEN x.LastTransferAt > b.CreatedAt THEN x.LastTransferAt ELSE b.CreatedAt END AS Since
           FROM (SELECT MAX(t.CreatedAt) AS LastTransferAt FROM dbo.Booking_Transfers t WHERE t.BookingId = b.BookingId) x
         ) ps
         WHERE b.Status = 'pending'
           AND (
             ps.Since < @staleBefore
             OR (ps.Since < @graceBefore
                 AND (b.BookingDate < CAST(@closeDate AS DATE)
                      OR (b.BookingDate = CAST(@closeDate AS DATE) AND b.BookingTime < @closeTime)))
           )
         ORDER BY b.CreatedAt, b.BookingId`,
        {
          limit: [T.int, limit],
          staleBefore: [T.dt, staleBefore],
          graceBefore: [T.dt, graceBefore],
          closeDate: [T.ymd, closeDate],
          closeTime: [T.vstr(5), closeTime]
        }
      );
      return rows.map((r) => lc(r.BookingId));
    },
    /**
     * R3: hủy MỘT lịch `pending` quá hạn trong transaction riêng.
     * Khóa dòng `UPDLOCK, READPAST` (đang bị bên khác giữ khóa -> bỏ qua, lần quét sau xử lý), đọc lại trạng thái,
     * `decide(row)` (hàm thuần, chạy lại trên dữ liệu MỚI đọc) quyết định có hủy không, rồi UPDATE kèm `AND Status = 'pending'`
     * và kiểm số dòng (chống chạy đua với cơ sở/khách vừa xác nhận hoặc hủy: bên commit trước thắng).
     * Giải phóng chỗ giống `cancel`: các truy vấn sức chứa và unique index chỉ tính lịch `Status <> 'cancelled'`.
     * Trả { ok:true, reason } | { ok:false, skipped:'not_pending'|'not_expired'|'lost_race' }.
     */
    async expirePendingOne(id, { cancelledAt, cancelReason, decide, afterWrite = null }) {
      return db.transaction(async (tx) => {
        const [row] = await tx.query(
          `SELECT b.BookingId, b.Status, CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime, b.CreatedAt,
                  (SELECT MAX(t.CreatedAt) FROM dbo.Booking_Transfers t WHERE t.BookingId = b.BookingId) AS LastTransferAt
           FROM dbo.Bookings b WITH (UPDLOCK, READPAST, ROWLOCK)
           WHERE b.BookingId = @id AND b.Status = 'pending'`,
          { id: [T.guid, id] }
        );
        if (!row) return { ok: false, skipped: 'not_pending' };
        const reason = decide({
          status: row.Status,
          date: row.BookingDate,
          time: row.BookingTime,
          createdAt: iso(row.CreatedAt),
          transferredAt: row.LastTransferAt ? iso(row.LastTransferAt) : null
        });
        if (!reason) return { ok: false, skipped: 'not_expired' };
        const r = await tx.exec(
          `UPDATE dbo.Bookings
           SET Status = 'cancelled', CancelledBy = 'system', CancelledAt = @cancelledAt, CancelReason = @cancelReason,
               UpdatedAt = SYSUTCDATETIME()
           WHERE BookingId = @id AND Status = 'pending'`,
          {
            id: [T.guid, id],
            cancelledAt: [T.dt, new Date(cancelledAt)],
            cancelReason: [T.str(300), cancelReason]
          }
        );
        if (!r.rowsAffected || r.rowsAffected[0] === 0) return { ok: false, skipped: 'lost_race' };
        await closeProposals(tx, id);
        if (afterWrite) await afterWrite(tx);
        return { ok: true, reason };
      });
    },
    /**
     * R4: vòng lọc THÔ lịch `confirmed` chưa nhắc có (ngày, giờ) hẹn trong [from, to] (giờ dự án, hai đầu ĐÓNG), sớm nhất trước.
     * Một truy vấn, khớp chỉ mục lọc IX_Bookings_Reminder_Due (điều kiện `Status = 'confirmed' AND ReminderSentAt IS NULL` viết
     * nguyên văn, không tham số hóa). Chỉ trả id; điều kiện chốt do `isReminderDue` (hàm thuần) quyết định lại từng lịch.
     */
    async listReminderCandidates({ fromDate, fromTime, toDate, toTime, limit }) {
      const rows = await db.query(
        `SELECT TOP (@limit) b.BookingId
         FROM dbo.Bookings b
         WHERE b.Status = 'confirmed' AND b.ReminderSentAt IS NULL
           AND (b.BookingDate > CAST(@fromDate AS DATE) OR (b.BookingDate = CAST(@fromDate AS DATE) AND b.BookingTime >= @fromTime))
           AND (b.BookingDate < CAST(@toDate AS DATE) OR (b.BookingDate = CAST(@toDate AS DATE) AND b.BookingTime <= @toTime))
         ORDER BY b.BookingDate, b.BookingTime, b.BookingId`,
        {
          limit: [T.int, limit],
          fromDate: [T.ymd, fromDate],
          fromTime: [T.vstr(5), fromTime],
          toDate: [T.ymd, toDate],
          toTime: [T.vstr(5), toTime]
        }
      );
      return rows.map((r) => lc(r.BookingId));
    },
    /**
     * R4: CHIẾM quyền nhắc MỘT lịch trong transaction riêng (chống nhắc hai lần khi nhiều tiến trình/chạy song song).
     * Khóa dòng `UPDLOCK, READPAST, ROWLOCK` (đang bị bên khác giữ khóa -> bỏ qua, bên kia đang xử lý), đọc lại trạng thái,
     * `decide(row)` (hàm thuần, chạy lại trên dữ liệu MỚI đọc) quyết định còn cần nhắc không, rồi UPDATE kèm
     * `AND Status = 'confirmed' AND ReminderSentAt IS NULL` và kiểm số dòng: chỉ MỘT bên thắng.
     * Trả { ok:true } | { ok:false, skipped:'not_due'|'lost_race' }. Việc phát thông báo/email làm SAU khi hàm này commit.
     */
    async claimReminderOne(id, { sentAt, decide, afterWrite = null }) {
      return db.transaction(async (tx) => {
        const [row] = await tx.query(
          `SELECT b.BookingId, b.Status, CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime
           FROM dbo.Bookings b WITH (UPDLOCK, READPAST, ROWLOCK)
           WHERE b.BookingId = @id AND b.Status = 'confirmed' AND b.ReminderSentAt IS NULL`,
          { id: [T.guid, id] }
        );
        if (!row) return { ok: false, skipped: 'not_due' };
        if (!decide({ status: row.Status, date: row.BookingDate, time: row.BookingTime, reminderSentAt: null })) {
          return { ok: false, skipped: 'not_due' };
        }
        const r = await tx.exec(
          `UPDATE dbo.Bookings
           SET ReminderSentAt = @sentAt, UpdatedAt = SYSUTCDATETIME()
           WHERE BookingId = @id AND Status = 'confirmed' AND ReminderSentAt IS NULL`,
          { id: [T.guid, id], sentAt: [T.dt, new Date(sentAt)] }
        );
        if (!r.rowsAffected || r.rowsAffected[0] === 0) return { ok: false, skipped: 'lost_race' };
        if (afterWrite) await afterWrite(tx);
        return { ok: true };
      });
    },
    /** `today` (YYYY-MM-DD, giờ dự án) dùng tính `needsReassign`; bỏ trống => cờ luôn false. */
    async getByIdForProvider(id, providerId, today = null, tx = db) {
      const rows = await tx.query(
        `${PROVIDER_SELECT} WHERE b.BookingId = @id AND b.ProviderId = @providerId`,
        { id: [T.guid, id], providerId: [T.vstr(50), providerId], today: [T.ymd, today] }
      );
      return mapProvider(rows[0]);
    },
    /**
     * R5 Việc 3 — admin xem lịch toàn hệ thống (chỉ đọc). Một truy vấn đếm + một truy vấn dữ liệu (JOIN, không N+1).
     * Thứ tự (ngày giảm dần, giờ giảm dần, BookingId) là toàn phần nên OFFSET/FETCH không trùng/không sót dòng.
     * `q` chỉ khớp mã lịch / tên dịch vụ / tên cơ sở. Mọi tham số có kiểu (VARCHAR ↔ T.vstr, NVARCHAR ↔ T.str).
     */
    async listForAdmin(filters = {}, { offset = 0, limit = 20 } = {}) {
      const where = ['1 = 1'];
      const params = {};
      if (filters.status) {
        where.push('b.Status = @status');
        params.status = [T.vstr(15), filters.status];
      }
      if (filters.providerId) {
        where.push('b.ProviderId = @providerId');
        params.providerId = [T.vstr(50), filters.providerId];
      }
      if (filters.from) {
        where.push('b.BookingDate >= CAST(@from AS DATE)');
        params.from = [T.ymd, filters.from];
      }
      if (filters.to) {
        where.push('b.BookingDate <= CAST(@to AS DATE)');
        params.to = [T.ymd, filters.to];
      }
      if (filters.q) {
        const like = `%${String(filters.q).replace(/[\\%_[]/g, (ch) => `\\${ch}`)}%`;
        where.push(`(b.BookingCode LIKE @qCode ESCAPE '\\' OR b.ServiceName LIKE @qName ESCAPE '\\'
                     OR b.ProviderLabel LIKE @qName ESCAPE '\\' OR p.Name LIKE @qName ESCAPE '\\')`);
        params.qCode = [T.vstr(110), like];
        params.qName = [T.str(110), like];
      }
      const whereSql = where.join(' AND ');
      const [countRow] = await db.query(
        `SELECT COUNT(*) AS total
         FROM dbo.Bookings b
         LEFT JOIN dbo.Providers p ON p.ProviderId = b.ProviderId
         WHERE ${whereSql}`,
        params
      );
      const rows = await db.query(
        `${ADMIN_SELECT}
         WHERE ${whereSql}
         ORDER BY b.BookingDate DESC, b.BookingTime DESC, b.BookingId ASC
         OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
        { ...params, offset: [T.int, offset], limit: [T.int, limit] }
      );
      return { rows: rows.map(mapAdminBooking), total: countRow ? Number(countRow.total) || 0 : 0 };
    },

    /** R5 Việc 3 — chi tiết một lịch cho admin (cùng DTO an toàn); null nếu không có. */
    async getForAdmin(id) {
      const row = (await db.query(`${ADMIN_SELECT} WHERE b.BookingId = @id`, { id: [T.guid, id] }))[0];
      return mapAdminBooking(row) || null;
    },

    /** Doanh thu dịch vụ: chỉ lịch `completed`, theo ngày hẹn (cùng mốc với trang cơ sở). providerId null = mọi cơ sở thật. */
    async revenueRows({ providerId = null, from, to }) {
      const day = 'b.BookingDate';
      const rows = await db.query(
        `SELECT CONVERT(CHAR(10), ${day}, 23) AS Day, b.ProviderId, pr.Name AS ProviderName, b.ServiceName,
                COUNT(*) AS N, SUM(b.Total) AS Total
         FROM (SELECT bk.*, CAST(bk.PriceVnd + ${CHARGES_SQL('bk')} AS BIGINT) AS Total FROM dbo.Bookings bk) b
         JOIN dbo.Providers pr ON pr.ProviderId = b.ProviderId
         WHERE b.Status = 'completed' AND pr.IsSample = 0 AND ${day} BETWEEN CAST(@from AS DATE) AND CAST(@to AS DATE)
           ${providerId ? 'AND b.ProviderId = @providerId' : ''}
         GROUP BY ${day}, b.ProviderId, pr.Name, b.ServiceName`,
        { from: [T.ymd, from], to: [T.ymd, to], ...(providerId ? { providerId: [T.vstr(50), providerId] } : {}) });
      return rows.map((r) => ({ day: r.Day, providerId: r.ProviderId, providerName: r.ProviderName, serviceName: r.ServiceName, count: Number(r.N), total: Number(r.Total) }));
    },
    async listByProvider(providerId, filters = {}, { offset = 0, limit = 20 } = {}) {
      const dateWhere = ['b.ProviderId = @providerId'];
      const params = { providerId: [T.vstr(50), providerId] };

      if (filters.date) {
        dateWhere.push('b.BookingDate = CAST(@date AS DATE)');
        params.date = [T.ymd, filters.date];
      } else {
        if (filters.from) {
          dateWhere.push('b.BookingDate >= CAST(@from AS DATE)');
          params.from = [T.ymd, filters.from];
        }
        if (filters.to) {
          dateWhere.push('b.BookingDate <= CAST(@to AS DATE)');
          params.to = [T.ymd, filters.to];
        }
      }

      params.today = [T.ymd, filters.today || null];
      const itemWhere = [...dateWhere];
      if (filters.unpaid) itemWhere.push(UNPAID_SQL('b'));
      if (filters.needsReassign) {
        itemWhere.push(NEEDS_REASSIGN_SQL('b'));
      }
      if (filters.awaitingVet) {
        itemWhere.push(AWAITING_VET_SQL('b'));
      }
      if (filters.status) {
        itemWhere.push('b.Status = @status');
        params.status = [T.vstr(15), filters.status];
      }
      if (filters.vetId) {
        itemWhere.push('b.VetId = @vetId');
        params.vetId = [T.guid, filters.vetId];
      }
      if (filters.awaitingClose) {
        itemWhere.push(AWAITING_CLOSE_SQL('b'));
        params.nowTime = [T.vstr(5), filters.nowTime];
      }
      if (filters.q) {
        const escapedQ = filters.q.replace(/[\\%_[]/g, (ch) => `\\${ch}`);
        itemWhere.push("(b.BookingCode LIKE @q ESCAPE '\\' OR b.PetName LIKE @q ESCAPE '\\')");
        params.q = [T.str(200), `%${escapedQ}%`];
      }

      const [countRow] = await db.query(
        `SELECT COUNT(*) AS total
         FROM dbo.Bookings b
         WHERE ${itemWhere.join(' AND ')}`,
        params
      );
      const rows = await db.query(
        `${PROVIDER_SELECT}
         WHERE ${itemWhere.join(' AND ')}
         ORDER BY b.BookingDate ASC, b.BookingTime ASC, b.BookingId ASC
         OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
        { ...params, offset: [T.int, offset], limit: [T.int, limit] }
      );

      const summaryRows = await db.query(
        `SELECT b.Status, COUNT(*) AS n
         FROM dbo.Bookings b
         WHERE ${dateWhere.join(' AND ')}
         GROUP BY b.Status`,
        params
      );
      const summary = { pending: 0, confirmed: 0, completed: 0, cancelled: 0, no_show: 0 };
      for (const r of summaryRows) {
        if (Object.prototype.hasOwnProperty.call(summary, r.Status)) {
          summary[r.Status] = r.n;
        }
      }
      // Số lịch cần điều phối: TOÀN BỘ lịch còn hiệu lực của cơ sở (không theo bộ lọc/trang hiện tại).
      // R1: cùng câu truy vấn đếm thêm số lịch "đã xác nhận nhưng chưa có bác sĩ" (nguồn: Bookings + Services.Category).
      const [reassignRow] = await db.query(
        `SELECT COALESCE(SUM(x.nr), 0) AS n, COALESCE(SUM(x.aw), 0) AS awaiting, COALESCE(SUM(x.up), 0) AS unpaid
         FROM (SELECT CASE WHEN ${NEEDS_REASSIGN_SQL('b')} THEN 1 ELSE 0 END AS nr,
                      CASE WHEN ${AWAITING_VET_SQL('b')} THEN 1 ELSE 0 END AS aw,
                      CASE WHEN ${UNPAID_SQL('b')} THEN 1 ELSE 0 END AS up
               FROM dbo.Bookings b WHERE b.ProviderId = @providerId) x`,
        { providerId: params.providerId, today: params.today }
      );
      summary.needsReassign = Number(reassignRow?.n) || 0;
      summary.awaitingVet = Number(reassignRow?.awaiting) || 0;
      summary.unpaid = Number(reassignRow?.unpaid) || 0;

      return { items: rows.map(mapProvider), summary, total: Number(countRow?.total) || 0 };
    },
    // ---------- B3c: chuyển lịch sang chi nhánh khác trong cùng chuỗi ----------
    /**
     * Ngữ cảnh chuyển của lịch (chỉ của chủ lịch). lock=true: khóa hàng lịch (UPDLOCK, HOLDLOCK) trong transaction.
     */
    async getTransferContext(id, ownerId, runner = db, lock = false) {
      const rows = await runner.query(
        `SELECT b.BookingId AS BookingId, b.BookingCode AS BookingCode, b.UserId AS UserId, b.PetId AS PetId,
                b.PetName AS PetName, b.ServiceId AS ServiceId, b.ProviderId AS ProviderId, b.VetId AS VetId,
                b.PreferredVetId AS PreferredVetId, b.PriceVnd AS PriceVnd,
                CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime AS BookingTime, b.Status AS Status, CONVERT(CHAR(10), b.StayCheckoutDate, 23) AS StayCheckoutDate, b.StayHours AS StayHours,
                s.Category AS Category, cp.Name AS ProviderName, cp.IsActive AS ProviderIsActive, cp.Phone AS ProviderPhone,
                COALESCE(cp.ParentProviderId, cp.ProviderId) AS RootId,
                (SELECT COUNT(*) FROM dbo.Booking_Transfers bt WHERE bt.BookingId = b.BookingId) AS TransferCount,
                CASE WHEN EXISTS (SELECT 1 FROM dbo.Medical_Records mr WHERE mr.BookingId = b.BookingId) OR EXISTS(SELECT 1 FROM dbo.Vaccinations vc WHERE vc.BookingId=b.BookingId) OR EXISTS(SELECT 1 FROM dbo.Health_Metrics hm WHERE hm.BookingId=b.BookingId) THEN 1 ELSE 0 END AS HasMedicalRecord
         FROM dbo.Bookings b ${lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''}
         JOIN dbo.Services s ON s.ServiceId = b.ServiceId
         JOIN dbo.Providers cp ON cp.ProviderId = b.ProviderId
         WHERE b.BookingId = @id AND b.UserId = @owner`,
        { id: [T.guid, id], owner: [T.guid, ownerId] }
      );
      const r = rows[0];
      if (!r) return null;
      return {
        id: lc(r.BookingId), code: r.BookingCode, ownerId: lc(r.UserId), petId: lc(r.PetId) || null, petName: r.PetName,
        serviceId: r.ServiceId, providerId: r.ProviderId, vetId: lc(r.VetId) || null, preferredVetId: lc(r.PreferredVetId) || null,
        priceVnd: r.PriceVnd, date: r.BookingDate, time: r.BookingTime, status: r.Status, category: r.Category,
        checkoutDate: r.StayCheckoutDate || null, stayHours: r.StayHours ? Number(r.StayHours) : null, providerName: r.ProviderName, providerIsActive: Boolean(r.ProviderIsActive), rootId: r.RootId,
        providerPhone: r.ProviderPhone ? String(r.ProviderPhone).trim() || null : null,
        transferCount: Number(r.TransferCount) || 0, hasMedicalRecord: Boolean(r.HasMedicalRecord)
      };
    },
    /** Chi nhánh khác cùng chuỗi (đang hoạt động, không phải cơ sở mẫu) có dịch vụ đang hoạt động cùng Category. */
    async listTransferBranches({ rootId, excludeProviderId, category }, runner = db) {
      const rows = await runner.query(
        `SELECT tp.ProviderId AS ProviderId, tp.Name AS ProviderName, tp.Area AS ProviderArea,
                ts.ServiceId AS ServiceId, ts.Name AS ServiceName, ts.Category AS Category,
                ts.PriceVnd AS PriceVnd, ts.Unit AS Unit, ts.DurationMinutes AS DurationMinutes
         FROM dbo.Providers tp
         JOIN dbo.Services ts ON ts.ProviderId = tp.ProviderId
         WHERE COALESCE(tp.ParentProviderId, tp.ProviderId) = @rootId
           AND tp.ProviderId <> @excludeId
           AND tp.IsActive = 1 AND tp.IsSample = 0
           AND ts.IsActive = 1 AND ts.IsSample = 0 AND ts.Category = @category
         ORDER BY tp.Name ASC, tp.ProviderId ASC, ts.Name ASC, ts.ServiceId ASC`,
        { rootId: [T.vstr(50), rootId], excludeId: [T.vstr(50), excludeProviderId], category: [T.vstr(10), category] }
      );
      const byProvider = new Map();
      for (const r of rows) {
        if (!byProvider.has(r.ProviderId)) {
          byProvider.set(r.ProviderId, { providerId: r.ProviderId, name: r.ProviderName, area: r.ProviderArea || null, isCurrent: false, services: [] });
        }
        byProvider.get(r.ProviderId).services.push({ id: r.ServiceId, name: r.ServiceName, category: r.Category, priceVnd: r.PriceVnd, unit: r.Unit, durationMinutes: Number(r.DurationMinutes) });
      }
      return [...byProvider.values()];
    },
    /** Dịch vụ đích kèm cơ sở đích (không lọc IsActive — service tự quyết 404). */
    async getTransferTarget(serviceId, runner = db) {
      const r = (await runner.query(
        `SELECT ts.ServiceId AS ServiceId, ts.Name AS ServiceName, ts.Category AS Category, ts.PriceVnd AS PriceVnd, ts.Unit AS Unit,
                ts.SlotCapacity AS SlotCapacity, ts.DurationMinutes AS DurationMinutes, ts.IsActive AS ServiceIsActive, ts.IsSample AS ServiceIsSample,
                tp.ProviderId AS ProviderId, tp.Name AS ProviderName, tp.Area AS ProviderArea,
                tp.IsActive AS ProviderIsActive, tp.IsSample AS ProviderIsSample,
                COALESCE(tp.ParentProviderId, tp.ProviderId) AS RootId
         FROM dbo.Services ts
         JOIN dbo.Providers tp ON tp.ProviderId = ts.ProviderId
         WHERE ts.ServiceId = @serviceId`,
        { serviceId: [T.vstr(50), serviceId] }
      ))[0];
      if (!r) return null;
      return {
        serviceId: r.ServiceId, serviceName: r.ServiceName, category: r.Category, priceVnd: r.PriceVnd, unit:r.Unit,
        slotCapacity: r.SlotCapacity, durationMinutes: Number(r.DurationMinutes), serviceIsActive: Boolean(r.ServiceIsActive), serviceIsSample: Boolean(r.ServiceIsSample),
        providerId: r.ProviderId, providerName: r.ProviderName, providerArea: r.ProviderArea || '',
        providerIsActive: Boolean(r.ProviderIsActive), providerIsSample: Boolean(r.ProviderIsSample), rootId: r.RootId
      };
    },
    /**
     * Chuyển lịch trong MỘT transaction. `guard({ctx, target})` do service cung cấp, ném AppError cho mọi lỗi nghiệp vụ
     * TRƯỚC khi ghi. Trả { ok:false, reason } cho: busy | not_found | target_not_found | pet_clash | full | vet_slot_taken.
     * SLOT-B: thứ tự khóa = bác sĩ → khung bác sĩ → quỹ chung/làn dịch vụ ĐÍCH → hàng lịch (khóa ứng dụng luôn TRƯỚC khóa hàng,
     * cùng thứ tự với xác nhận/gán bác sĩ). Kiểm phút theo thời lượng dịch vụ ĐÍCH (loại chính lịch này); cập nhật
     * `DurationMinutes` theo dịch vụ đích. `eligibleVetIdsFor({target, tx})`: bác sĩ đủ điều kiện của cơ sở đích (khi không chọn bác sĩ).
     */
    async transferBranch({ bookingId, ownerId, toServiceId, date, time, checkoutDate = null, stayHours = null, preferredVetId, guard, lockDeposit = () => false, auditDetail, eligibleVetIdsFor = null, slotMinutes = 90, autoAllocate = false, travelMinutes = 0, afterWrite = null, keepProposalId = null }) {
      try {
        return await db.transaction(async (tx) => {
          if (!(await acquireVetLock(tx, 'schedule-integrity'))) return { ok: false, reason: 'busy' };
          if (preferredVetId && !(await this.acquireVetLock(tx, preferredVetId))) return { ok: false, reason: 'busy' };
          const target = await this.getTransferTarget(toServiceId, tx);
          if (target) {
            if (preferredVetId && !(await this.acquireVetSlotLock(tx, preferredVetId, date, time))) return { ok: false, reason: 'vet_slot_taken' };
            const locked = await this.acquireSlotLocks(tx, { providerId: target.providerId, serviceId: target.serviceId, category: target.category, date, time });
            if (!locked) return { ok: false, reason: 'busy' };
          }
          const ctx = await this.getTransferContext(bookingId, ownerId, tx, true);
          if (!ctx) return { ok: false, reason: 'not_found' };
          await guard({ ctx, target, tx });
          if (!target) return { ok: false, reason: 'target_not_found' };

          const p = {
            svc: [T.vstr(50), target.serviceId], pet: [T.guid, ctx.petId], d: [T.ymd, date], t: [T.vstr(5), time],
            self: [T.guid, bookingId]
          };
          if (ctx.petId) {
            const [clash] = await tx.query(
              `SELECT COUNT(*) AS n FROM dbo.Bookings WITH (UPDLOCK, HOLDLOCK)
               WHERE PetId = @pet AND BookingDate = CAST(@d AS DATE) AND BookingTime = @t AND Status NOT IN ('cancelled','no_show') AND BookingId <> @self`, p);
            if (clash.n > 0 || await hasStayPetClash(tx,{petId:ctx.petId,date,checkoutDate,excludeId:bookingId,providerId:target.providerId,category:target.category}) || await hasHourlyPetClash(tx,{petId:ctx.petId,date,time,stayHours,excludeId:bookingId,providerId:target.providerId,category:target.category})) return { ok: false, reason: 'pet_clash' };
          }
          const slot = { date, time, excludeId: bookingId, slotMinutes, travelMinutes };
          let assignedVetId = null;
          const input = { category: target.category, durationMinutes: target.durationMinutes, slotMinutes, capacity: target.slotCapacity };
          if (target.category === 'hotel') {
            if (checkoutDate) {
              if (!stayFits(await readStayRows(tx,{serviceId:target.serviceId,date,checkoutDate,excludeId:bookingId}),date,checkoutDate,input.capacity)) return {ok:false,reason:'full'};
            } else if (stayHours) {
              if (!hourlyStayFits(await readHourlyStayRows(tx,{serviceId:target.serviceId,date,excludeId:bookingId}),time,stayHours,input.capacity)) return {ok:false,reason:'full'};
            } else input.serviceCount = await readServiceCount(tx, { serviceId: target.serviceId, ...slot });
          } else {
            input.serviceUsedMinutes = await readServiceUsed(tx, { serviceId: target.serviceId, providerId: target.providerId, ...slot });
            input.serviceUsedMinutes += (await care.held({ serviceId: target.serviceId, date, time, excludeId: bookingId }, tx)).minutes;
            if (target.category === 'medical' && preferredVetId) {
              input.preferredVet = { usedMinutes: await readVetUsed(tx, { vetId: preferredVetId, providerId: target.providerId, ...slot }) };
            } else if (target.category === 'medical' && eligibleVetIdsFor) {
              const eligibleVetIds = await eligibleVetIdsFor({ target, tx });
              if (eligibleVetIds.length) input.pool = await readPool(tx, { providerId: target.providerId, eligibleVetIds, ...slot });
            }
          }
          const verdict = decideBooking(input);
          if (!verdict.ok) return verdict;
          if (autoAllocate && target.category === 'medical' && !target.providerIsSample) {
            const eligibleVetIds = await eligibleVetIdsFor({target, tx});
            const pool = await readPool(tx, {providerId: target.providerId, eligibleVetIds, ...slot});
            const chosen = chooseVet(pool, target.durationMinutes, slotMinutes, preferredVetId);
            if (!chosen) return {ok:false, reason:'no_vet_capacity'};
            if (!preferredVetId) assignedVetId = chosen;
          }
          // Same service = reschedule: keep the booked unit price (night/hour). Another branch: its price.
          const unitPrice = target.serviceId === ctx.serviceId
            ? Math.round(ctx.priceVnd / (ctx.checkoutDate ? nightsBetween(ctx.date, ctx.checkoutDate) : (ctx.stayHours || 1)))
            : target.priceVnd;
          const transferPrice = unitPrice * (checkoutDate ? nightsBetween(date, checkoutDate) : (stayHours || 1));
          await tx.exec(
            `UPDATE dbo.Bookings
             SET ProviderId = @toProvider, ServiceId = @svc, ServiceName = @svcName, ProviderLabel = @label, PriceVnd = @price,
                 DurationMinutes = @dur,
                 BookingDate = CAST(@d AS DATE), BookingTime = @t, StayCheckoutDate=CAST(@checkout AS DATE), StayHours=@stayHours, Status = 'pending', VetId = @assignedVet, PreferredVetId = @pref,
                 DepositVnd = CASE WHEN (@lockDeposit = 1 OR DepositForfeitLocked = 1)
                   THEN CASE WHEN DepositVnd > @price THEN @price ELSE DepositVnd END
                   ELSE ISNULL((SELECT CAST(ROUND(@price * sd.DepositPercent / 100.0, 0) AS INT) FROM dbo.Services sd WHERE sd.ServiceId = @svc AND sd.IsSample = 0), 0) END,
                 DepositForfeitLocked = CASE WHEN @lockDeposit = 1 THEN 1 ELSE DepositForfeitLocked END,
                 ConfirmedAt = NULL, ReminderSentAt = NULL, QueueEnteredAt=SYSUTCDATETIME(), UpdatedAt = SYSUTCDATETIME()
             WHERE BookingId = @self`,
            {
              ...p, toProvider: [T.vstr(50), target.providerId], svcName: [T.str(200), target.serviceName],
              label: [T.str(260), `${target.providerName} (${target.providerArea})`], price: [T.int, transferPrice], checkout: [T.ymd, checkoutDate], stayHours: [T.int, stayHours || null],
              dur: [T.int, target.durationMinutes],
              pref: [T.guid, preferredVetId || null], assignedVet: [T.guid, assignedVetId], lockDeposit: [T.int, lockDeposit() ? 1 : 0]
            }
          );
          await closeProposals(tx, bookingId, keepProposalId);
          await tx.exec(
            `INSERT INTO dbo.Booking_Transfers (BookingId, FromProviderId, ToProviderId, FromServiceId, ToServiceId,
                                                FromDate, FromTime, ToDate, ToTime, FromPriceVnd, ToPriceVnd, ActorUserId)
             VALUES (@self, @fromProvider, @toProvider, @fromSvc, @svc, CAST(@fromD AS DATE), @fromT, CAST(@d AS DATE), @t, @fromPrice, @price, @actor)`,
            {
              ...p, fromProvider: [T.vstr(50), ctx.providerId], toProvider: [T.vstr(50), target.providerId],
              fromSvc: [T.vstr(50), ctx.serviceId], fromD: [T.ymd, ctx.date], fromT: [T.vstr(5), ctx.time],
              fromPrice: [T.int, ctx.priceVnd], price: [T.int, transferPrice], actor: [T.guid, ownerId]
            }
          );
          await audit.log({
            actorUserId: ownerId, action: 'booking_transfer', targetType: 'booking', targetId: bookingId,
            detail: auditDetail({ ctx, target })
          }, tx);
          const row = (await tx.query(`${SELECT} WHERE b.BookingId = @id`, { id: [T.guid, bookingId] }))[0];
          const result = { ok: true, booking: mapCustomer(row), fromProviderName: ctx.providerName, toProviderName: target.providerName, previousVetId: ctx.vetId || null, assignedVetId };
          if (afterWrite) await afterWrite(result, tx);
          return result;
        });
      } catch (e) {
        if (isUniqueViolation(e) && /UX_Bookings_Pet_Slot/.test(e.message)) return { ok: false, reason: 'pet_clash' };
        throw e;
      }
    },
    /**
     * Ngữ cảnh thẩm định sức khỏe của lịch (CHỈ cơ sở sở hữu lịch). Không trả SĐT/email chủ, cân nặng hay bệnh án.
     * Lịch của cơ sở khác => null (service trả 404).
     */
    async getHealthScreeningContext(id, providerId) {
      const r = (await db.query(
        `SELECT b.BookingId, b.Status, b.PetId, b.PetName, b.HealthDeclaration, b.HealthNotes, b.HealthDeclaredAt,
                sv.Category AS ServiceCategory, pt.Species AS PetSpecies
         FROM dbo.Bookings b
         LEFT JOIN dbo.Services sv ON sv.ServiceId = b.ServiceId
         LEFT JOIN dbo.Pets pt ON pt.PetId = b.PetId
         WHERE b.BookingId = @id AND b.ProviderId = @providerId`,
        { id: [T.guid, id], providerId: [T.vstr(50), providerId] }
      ))[0];
      if (!r) return null;
      return {
        bookingId: lc(r.BookingId),
        status: r.Status,
        category: r.ServiceCategory || null,
        petId: lc(r.PetId) || null,
        petName: r.PetName,
        petSpecies: r.PetSpecies || null,
        healthDeclaration: Boolean(r.HealthDeclaration),
        healthDeclaredAt: iso(r.HealthDeclaredAt),
        healthNotes: r.HealthNotes || null
      };
    },
    async countNeedsReassign(providerId, today, runner = db) {
      const [row] = await runner.query(
        `SELECT COUNT(*) AS n FROM dbo.Bookings b WHERE b.ProviderId = @providerId AND ${NEEDS_REASSIGN_SQL('b')}`,
        { providerId: [T.vstr(50), providerId], today: [T.ymd, today] }
      );
      return Number(row?.n) || 0;
    },
    async hasMedicalRecordForBooking(bookingId, vetId, tx = db) {
      const rows = await tx.query(
        `SELECT TOP 1 RecordId FROM dbo.Medical_Records WHERE BookingId = @bookingId AND VetId = @vetId`,
        { bookingId: [T.guid, bookingId], vetId: [T.guid, vetId] }
      );
      return rows.length > 0;
    },
    async isActiveVetOfProvider(vetId, providerId) {
      const rows = await db.query(
        `SELECT TOP 1 UserId FROM dbo.Users WHERE UserId = @vetId AND Role = 'vet' AND Status = 'active' AND ProviderId = @providerId`,
        { vetId: [T.guid, vetId], providerId: [T.vstr(50), providerId] }
      );
      return rows.length > 0;
    },
    /**
     * `lock=true` (chỉ trong transaction): đọc kèm HOLDLOCK nên admin khóa/mở cơ sở không chen vào giữa đọc và ghi.
     */
    async isFacilityActive(providerId, runner = db, { lock = false } = {}) {
      const rows = await runner.query(
        `SELECT TOP 1 IsActive FROM dbo.Providers ${lock ? 'WITH (HOLDLOCK)' : ''} WHERE ProviderId = @providerId`,
        { providerId: [T.vstr(50), providerId] }
      );
      return rows.length > 0 && Boolean(rows[0].IsActive);
    },
    /**
     * R1: MỘT truy vấn lấy mọi lịch pending/confirmed từ `today` trở đi của cơ sở (kèm tên cơ sở) để gom thông báo
     * theo khách. Không lấy ghi chú, tên thú cưng, SĐT/email.
     */
    async listUpcomingCustomersByProvider(providerId, today, runner = db) {
      const rows = await runner.query(
        `SELECT b.BookingId, b.UserId, p.Name AS ProviderName,
                CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime
         FROM dbo.Bookings b
         LEFT JOIN dbo.Providers p ON p.ProviderId = b.ProviderId
         WHERE b.ProviderId = @providerId
           AND b.Status IN ('pending','confirmed')
           AND b.BookingDate >= CAST(@today AS DATE)
         ORDER BY b.BookingDate ASC, b.BookingTime ASC, b.BookingId ASC`,
        { providerId: [T.vstr(50), providerId], today: [T.ymd, today] }
      );
      return rows.map((r) => ({
        bookingId: lc(r.BookingId), ownerId: lc(r.UserId), providerName: r.ProviderName || null, date: r.BookingDate, time: r.BookingTime
      }));
    },
    async listForVet(vetId, filters = {}, { offset = 0, limit = 20 } = {}) {
      const where = ['b.VetId = @vetId'];
      const params = { vetId: [T.guid, vetId] };
      if (filters.status) { where.push('b.Status = @status'); params.status = [T.vstr(20), filters.status]; }
      if (filters.date) { where.push('b.BookingDate = CAST(@date AS DATE)'); params.date = [T.ymd, filters.date]; }
      if (filters.from) { where.push('b.BookingDate >= CAST(@from AS DATE)'); params.from = [T.ymd, filters.from]; }
      if (filters.to) { where.push('b.BookingDate <= CAST(@to AS DATE)'); params.to = [T.ymd, filters.to]; }
      if (filters.record === 'none') {
        where.push(NO_RECORD_SQL);
      } else if (filters.record === 'needed') {
        where.push(NEEDS_RECORD_SQL);
        params.today = [T.ymd, filters.today];
      } else if (filters.record === 'done') {
        where.push('EXISTS (SELECT 1 FROM dbo.Medical_Records mr WHERE mr.BookingId = b.BookingId)');
      }
      if (filters.awaitingClose) {
        where.push(AWAITING_CLOSE_SQL('b'));
        params.today = [T.ymd, filters.today];
        params.nowTime = [T.vstr(5), filters.nowTime];
      }
      if (filters.q) {
        where.push('(b.BookingCode LIKE @q OR b.PetName LIKE @q OR u.FullName LIKE @q OR b.ServiceName LIKE @q)');
        params.q = [T.str(100), `%${filters.q}%`];
      }
      const [countRow] = await db.query(
        `SELECT COUNT(*) AS total
         FROM dbo.Bookings b
         LEFT JOIN dbo.Pets p ON p.PetId = b.PetId
         LEFT JOIN dbo.Users u ON u.UserId = b.UserId
         WHERE ${where.join(' AND ')}`,
        params
      );
      const rows = await db.query(
        `SELECT b.BookingId, b.BookingCode, b.PetId, b.PetName, p.Species AS PetSpecies,
                b.ServiceName, CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime,
                b.Status, u.FullName AS CustomerName, b.Notes, b.DurationMinutes,${ETA_COLUMNS_SQL},
                CASE WHEN EXISTS (SELECT 1 FROM dbo.Medical_Records mr WHERE mr.BookingId = b.BookingId) THEN 1 ELSE 0 END AS HasMedicalRecord
         FROM dbo.Bookings b
         LEFT JOIN dbo.Pets p ON p.PetId = b.PetId
         LEFT JOIN dbo.Users u ON u.UserId = b.UserId
         ${ETA_APPLY_SQL}
         WHERE ${where.join(' AND ')}
         ORDER BY b.BookingDate ASC, b.BookingTime ASC, b.BookingId ASC
         OFFSET @offset ROWS FETCH NEXT @limit ROWS ONLY`,
        { ...params, offset: [T.int, offset], limit: [T.int, limit] }
      );
      return { rows: rows.map(mapVet), total: Number(countRow?.total) || 0 };
    },
    async getForVet(id, vetId, executor = db) {
      const lock = executor !== db ? 'WITH (UPDLOCK, HOLDLOCK)' : '';
      const r = (await executor.query(
        `SELECT b.BookingId, b.BookingCode, b.ProviderId, b.PetId, b.PetName, p.Species AS PetSpecies,
                b.ServiceName, CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime,
                b.Status, u.FullName AS CustomerName, b.Notes, pr.Name AS ProviderName, b.DurationMinutes,${ETA_COLUMNS_SQL},
                (SELECT sv.Category FROM dbo.Services sv WHERE sv.ServiceId = b.ServiceId) AS ServiceCategory,
                CASE WHEN EXISTS (SELECT 1 FROM dbo.Medical_Records mr WHERE mr.BookingId = b.BookingId) THEN 1 ELSE 0 END AS HasMedicalRecord
         FROM dbo.Bookings b ${lock}
         LEFT JOIN dbo.Pets p ON p.PetId = b.PetId
         LEFT JOIN dbo.Users u ON u.UserId = b.UserId
         LEFT JOIN dbo.Providers pr ON pr.ProviderId = b.ProviderId
         ${ETA_APPLY_SQL}
         WHERE b.BookingId = @id AND b.VetId = @vetId`,
        { id: [T.guid, id], vetId: [T.guid, vetId] }
      ))[0];
      if (!r) return null;
      return {
        serviceCategory: r.ServiceCategory || null, ...mapVet(r), providerId: r.ProviderId, providerName: r.ProviderName || null };
    },
    async getVetOverview(vetId, { today, nowTime, weekEnd, thirtyDaysAgo }, runner = db) {
      const p = {
        vetId: [T.guid, vetId],
        today: [T.ymd, today],
        nowTime: [T.vstr(5), nowTime],
        weekEnd: [T.ymd, weekEnd],
        thirtyDaysAgo: [T.ymd, thirtyDaysAgo]
      };
      const [b] = await runner.query(
        `SELECT
           COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'pending' THEN 1 ELSE 0 END), 0) AS TPending,
           COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'confirmed' THEN 1 ELSE 0 END), 0) AS TConfirmed,
           COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'completed' THEN 1 ELSE 0 END), 0) AS TCompleted,
           COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'cancelled' THEN 1 ELSE 0 END), 0) AS TCancelled,
           COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) AND Status = 'no_show' THEN 1 ELSE 0 END), 0) AS TNoShow,
           COALESCE(SUM(CASE WHEN BookingDate = CAST(@today AS DATE) THEN 1 ELSE 0 END), 0) AS TTotal,
           COALESCE(SUM(CASE WHEN Status IN ('pending','confirmed') AND BookingDate >= CAST(@today AS DATE) AND BookingDate <= CAST(@weekEnd AS DATE) THEN 1 ELSE 0 END), 0) AS Upcoming,
           COALESCE(SUM(CASE WHEN ${AWAITING_CLOSE_SQL('b')} THEN 1 ELSE 0 END), 0) AS AwaitingClose
         FROM dbo.Bookings b WHERE b.VetId = @vetId`,
        p
      );
      const [nr] = await runner.query(
        `SELECT COUNT(*) AS NeedsRecord
         FROM dbo.Bookings b
         WHERE b.VetId = @vetId AND ${NEEDS_RECORD_SQL}`,
        { vetId: p.vetId, today: p.today }
      );
      const [mr] = await runner.query(
        `SELECT
           COUNT(*) AS Total,
           COALESCE(SUM(CASE WHEN VisitDate >= CAST(@thirtyDaysAgo AS DATE) THEN 1 ELSE 0 END), 0) AS Last30Days
         FROM dbo.Medical_Records WHERE VetId = @vetId`,
        { vetId: p.vetId, thirtyDaysAgo: p.thirtyDaysAgo }
      );
      const upcomingRows = await runner.query(
        `SELECT TOP 5 b.BookingId, b.BookingCode, b.PetName, p.Species AS PetSpecies,
                b.ServiceName, CONVERT(CHAR(10), b.BookingDate, 23) AS BookingDate, b.BookingTime,
                b.Status,
                CASE WHEN EXISTS (SELECT 1 FROM dbo.Medical_Records mr WHERE mr.BookingId = b.BookingId) THEN 1 ELSE 0 END AS HasMedicalRecord
         FROM dbo.Bookings b
         LEFT JOIN dbo.Pets p ON p.PetId = b.PetId
         WHERE b.VetId = @vetId AND b.BookingDate >= CAST(@today AS DATE) AND b.Status IN ('pending','confirmed')
         ORDER BY b.BookingDate ASC, b.BookingTime ASC, b.BookingId ASC`,
        { vetId: p.vetId, today: p.today }
      );
      const [uRow] = await runner.query(
        `SELECT u.FullName AS VetName, pr.ProviderId, pr.Name AS FacilityName, pr.IsActive AS FacilityIsActive
         FROM dbo.Users u
         LEFT JOIN dbo.Providers pr ON pr.ProviderId = u.ProviderId
         WHERE u.UserId = @vetId`,
        { vetId: p.vetId }
      );
      const n = (x) => Number(x || 0);
      return {
        vet: { name: uRow?.VetName || '' },
        awaitingClose: n(b?.AwaitingClose),
        facility: uRow?.ProviderId
          ? { id: uRow.ProviderId, name: uRow.FacilityName || '', isActive: Boolean(uRow.FacilityIsActive) }
          : null,
        bookings: {
          today: {
            pending: n(b?.TPending),
            confirmed: n(b?.TConfirmed),
            completed: n(b?.TCompleted),
            cancelled: n(b?.TCancelled),
            no_show: n(b?.TNoShow),
            total: n(b?.TTotal)
          },
          upcoming7Days: n(b?.Upcoming),
          needsRecord: n(nr?.NeedsRecord)
        },
        records: {
          total: n(mr?.Total),
          last30Days: n(mr?.Last30Days)
        },
        upcoming: upcomingRows.map((r) => ({
          id: lc(r.BookingId),
          code: r.BookingCode,
          date: r.BookingDate,
          time: r.BookingTime,
  ...(r.StayCheckoutDate ? {checkoutDate:r.StayCheckoutDate} : {}),
  ...(r.StayHours ? { stayHours: Number(r.StayHours) } : {}),
          status: r.Status,
          serviceName: r.ServiceName,
          petName: r.PetName,
          petSpecies: r.PetSpecies || null,
          hasMedicalRecord: Boolean(r.HasMedicalRecord)
        }))
      };
    }
  };
};
module.exports.AWAITING_CLOSE_SQL = AWAITING_CLOSE_SQL;
