'use strict';
const { moneyTotals, offsetMinutes } = require('../utils/payments');
const crypto = require('node:crypto');
const { validation, notFound, conflict, AppError } = require('../utils/errors');
const { validateBooking, validateHealthDeclaration, isUuid } = require('../utils/validators');
const { TIME_SLOTS } = require('../utils/time-slots');
const { hourlyEndTime, validateStay, validateStayHours, nightsBetween } = require('../utils/booking-stay');
const { chooseVet } = require('../utils/booking-allocation');
const { evaluateVaccinations } = require('../utils/health');
const { addDays, nowInTz, isValidYmd } = require('../utils/time');
const { isWithinReviewWindow } = require('../utils/reviews');
const { isSlotOpen, toScheduleCheck } = require('../utils/schedule');
const { assertCheckedIn, assertNotCheckedIn, isBeforeVisit } = require('../utils/visit-guards');
const { isVetSlotOpen, isNonVetCategory } = require('../utils/vet-availability');
const { isExpiredAt } = require('../utils/vet-license');
const { parsePagination, buildMeta } = require('../utils/pagination');
const { assertTransition, minutesUntil, isAwaitingClose, TERMINAL_STATUSES, VALID_BOOKING_STATUSES } = require('../utils/booking-state');
const { policyFromConfig, expiryReason, expiresAt, candidateWindow } = require('../utils/booking-expiry');
const reminderRules = require('../utils/booking-reminder');
const { formatWhen, NOTIFICATION_TYPES: NT } = require('../utils/notification-types');
const { createSafeMail } = require('../utils/safe-mail');
const emailTemplates = require('../utils/email-templates');
const { FREE_CANCEL_MINUTES } = require('../utils/payments');

const MAX_TRANSFERS = 2;
const VET_NOT_APPLICABLE_MSG = 'Dịch vụ này không cần bác sĩ thú y.';
const vetNotApplicable = (field) => new AppError(422, 'vet_not_applicable', VET_NOT_APPLICABLE_MSG, { [field]: VET_NOT_APPLICABLE_MSG });
const VACCINATION_LIMIT = 10;
// R1: lý do hệ thống khi khách hủy lịch tại cơ sở đang bị khóa mà không tự nhập lý do.
const FACILITY_SUSPENDED_REASON = 'Cơ sở tạm ngừng hoạt động';
// R3: lý do ghi trên lịch `pending` bị hệ thống tự hủy (CancelledBy = 'system'). Chỉ là câu cố định, không có dữ liệu người dùng.
const PENDING_EXPIRED_REASON = 'Quá hạn xác nhận';
const EXPIRE_DEFAULT_LIMIT = 200;
const EXPIRE_MAX_LIMIT = 1000;
// R4: số lịch tối đa xử lý trong MỘT lần quét nhắc lịch (phần còn lại để lần quét kế tiếp).
const REMINDER_DEFAULT_LIMIT = 200;
const REMINDER_MAX_LIMIT = 1000;
// R1: khóa bác sĩ hết hạn -> 409, thông điệp cố định (không lộ chi tiết khóa/bác sĩ).
const BUSY_RETRY_MSG = 'Hệ thống đang bận, vui lòng thử lại.';
// SLOT-B: làn bác sĩ hết phút trong khung (mã lỗi `vet_slot_taken` giữ nguyên để frontend cũ không vỡ).
const VET_SLOT_FULL_MSG = 'Bác sĩ đã kín khung giờ này, vui lòng chọn khung khác hoặc bác sĩ khác.';
const busyRetry = () => conflict(BUSY_RETRY_MSG, undefined, 'busy_retry');
/** Mã lỗi an toàn để ghi log (chỉ mã, không bao giờ ghi message/tham số — quy tắc 14b). */
function safeErrorCode(e) {
  const raw = e && (e.code || e.number || (e.originalError && e.originalError.number) || e.name);
  return String(raw || 'unknown').slice(0, 40);
}
const isDeadlockError = (e) => Boolean(e && (e.number === 1205 || (e.originalError && e.originalError.number === 1205)));
const SERVICE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$/;

const VALID_SCOPES = new Set(['all', 'upcoming', 'history']);
function isYmd(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00.000Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function newCode() {
  const bytes = crypto.randomBytes(8);
  let s = 'BK-';
  for (const b of bytes) s += CODE_CHARS[b % CODE_CHARS.length];
  return s;
}

function createBookingService({ paymentService = null, models, config, clock = () => new Date(), notificationService, logger = null, mailer = null }) {
  // F6-B: thông báo là ghi nhận phụ. Thiếu service (test cũ không truyền) -> no-op, không làm vỡ gì.
  const notifier = notificationService && typeof notificationService.notify === 'function' ? notificationService : null;
  const safeMail = createSafeMail({ mailer, logger });
  // SLOT-B: ngân sách phút của một làn trong một khung (mặc định 90 khi cấu hình thiếu, như loadConfig).
  const slotMinutes = Number.isInteger(config?.booking?.slotMinutes) ? config.booking.slotMinutes : 90;
  const durableNotifications = config?.booking?.durableNotifications === true;
  const autoAllocate = config?.booking?.autoAllocate === true;
  const requireStayDates = config?.booking?.requireStayDates === true;
  const travelMinutes = Number(config?.booking?.travelMinutes) || 0;
  const cancelWindowHours = Number.isInteger(config?.bookingCancelWindowHours)
    ? config.bookingCancelWindowHours
    : 2;
  // R3: quy tắc hết hạn xác nhận lịch `pending` (hạn 24h / sát giờ hẹn < 2h / ân hạn 30 phút) lấy từ config.
  const expiryPolicy = policyFromConfig(config);
  // R4: quy tắc nhắc lịch (còn <= reminderLeadHours giờ và > reminderMinMinutes phút; theo config.timezone).
  const reminderPolicy = reminderRules.policyFromConfig(config);

  return {
    async list(ownerId, query = {}) {
      const { page, limit, offset } = parsePagination(query);
      const scope = typeof query.scope === 'string' && query.scope.trim() ? query.scope.trim() : 'all';
      if (!VALID_SCOPES.has(scope)) {
        throw validation('Phạm vi lọc lịch hẹn không hợp lệ.', { scope: 'Phạm vi lọc phải là all, upcoming hoặc history.' });
      }
      let petId = null;
      if (query.petId !== undefined && query.petId !== '') {
        if (!isUuid(query.petId)) {
          throw validation('Mã thú cưng không hợp lệ.', { petId: 'Mã thú cưng không hợp lệ.' });
        }
        petId = String(query.petId).toLowerCase();
      }
      const now = nowInTz(clock(), config.timezone);
      const { rows, total } = await models.bookings.listByOwner(ownerId, {
        scope, petId, today: now.date, time: now.time, offset, limit
      });
      return {
        items: await this._decorate(rows.map((b) => ({
          ...b,
          expiresAt: expiresAt(b, expiryPolicy),
          cancelWindowHours,
          canReview: b.status === 'completed'
            && !b.review
            && !b.providerIsSample
            && Boolean(b.providerId)
            && isWithinReviewWindow(b.checkoutDate || b.date, now.date)
        }))),
        meta: buildMeta({ page, limit, total })
      };
    },

    /** Gắn trạng thái tiếp đón, nguồn đặt và đề xuất đổi giờ đang chờ. */
    async _decorate(items) {
      if (!models.care) return items;
      return Promise.all(items.map(async (item) => {
        const s = await models.care.state(item.id);
        const p = (await models.care.listProposals(item.id)).find((x) => x.status === 'pending');
        return { ...item, checkedInAt: s?.checkedInAt || null, source: s?.source || 'online', proposal: p ? { id: p.id, date: p.date, time: p.time, reason: p.reason } : null };
      }));
    },

    /** Khách đồng ý giờ cơ sở đề xuất: đổi giờ, giữ nguyên xác nhận, không mất cọc. */
    async applyProposal({ booking: b, date, time, proposalId }) {
      const fresh = toScheduleCheck(await models.schedule.getForProvider(b.providerId, date));
      if (!isSlotOpen(fresh, date, time)) throw conflict('Cơ sở không còn nhận khung giờ này.', undefined, 'slot_closed');
      const service = await models.catalog.getService(b.serviceId);
      const medical = service?.category === 'medical';
      // Bác sĩ đang gắn với lịch: đã gán, hoặc khách chọn khi lịch còn chờ.
      const oldVet = b.vetId || b.preferredVetId || null;
      let candidates = [];
      if (medical && oldVet) {
        const eligible = (await this._eligibleVetIds(b.providerId, date, time, fresh)).map((v) => String(v).toLowerCase());
        candidates = [...eligible.filter((v) => v === oldVet), ...eligible.filter((v) => v !== oldVet)];
      }
      let chosen = null;
      const attempt = (vet, { withoutVet = false } = {}) => models.bookings.transferBranch({
        bookingId: b.id, ownerId: b.ownerId, toServiceId: b.serviceId, date, time, changedAt: clock().toISOString(),
        preferredVetId: vet, guard: async () => {}, auditDetail: () => JSON.stringify({ proposalId }),
        slotMinutes, autoAllocate: withoutVet ? false : autoAllocate, travelMinutes, keepProposalId: proposalId,
        eligibleVetIdsFor: async ({ tx }) => (withoutVet ? [] : this._eligibleVetIds(b.providerId, date, time, fresh, tx)),
        afterWrite: async (result, tx) => {
          // Đổi giờ của cơ sở không đổi trạng thái xác nhận, tiền cọc; bác sĩ được ghi lại rõ ràng.
          await models.care.restoreConfirmation({
            bookingId: b.id, status: b.status, confirmedAt: b.confirmedAt, depositVnd: b.depositVnd,
            vetId: b.vetId ? vet : (oldVet ? null : result.assignedVetId || null),
            preferredVetId: vet && vet === (b.preferredVetId || (b.vetId ? null : oldVet)) ? vet : null
          }, tx);
          await models.care.closeProposal({ id: proposalId, status: 'accepted', at: clock().toISOString() }, tx);
        }
      });
      let res = { ok: false };
      for (const vet of candidates) {
        res = await attempt(vet);
        if (res.ok) { chosen = vet; break; }
      }
      // Không còn bác sĩ nào: vẫn đổi giờ (nếu dịch vụ còn chỗ) và báo cơ sở gán sau.
      if (!res.ok) res = await attempt(null, { withoutVet: Boolean(medical && oldVet) });
      if (!res.ok) throw conflict('Khung giờ đề xuất không còn chỗ. Bạn có thể từ chối để được hoàn đủ.', undefined, 'full');
      return { needsVet: Boolean(medical && oldVet && !chosen) };
    },

    async create(ownerId, input, { counter = false } = {}) {
      const now = nowInTz(clock(), config.timezone);
      // Khách đứng tại quầy được chọn khung đang diễn ra.
      if (counter && input?.date === now.date && typeof input.time === 'string') {
        const minutes = (v) => Number(v.slice(0, 2)) * 60 + Number(v.slice(3, 5));
        if (minutes(input.time) <= minutes(now.time) && minutes(now.time) < minutes(input.time) + slotMinutes) now.time = '00:00';
      }
      const { errors, value } = validateBooking(input || {}, now, config.booking?.maxAdvanceDays || 90);
      let preferredVetId = null;
      if (input && input.preferredVetId !== undefined && input.preferredVetId !== null && input.preferredVetId !== '') {
        if (typeof input.preferredVetId !== 'string' || !isUuid(input.preferredVetId)) {
          errors.preferredVetId = 'Mã bác sĩ không hợp lệ.';
        } else {
          preferredVetId = input.preferredVetId.trim();
        }
      }
      if (Object.keys(errors).length) throw validation('Vui lòng kiểm tra lại các trường được đánh dấu.', errors);

      const pet = await models.pets.getByOwner(value.petId, ownerId);
      if (!pet) throw notFound('Không tìm thấy hồ sơ thú cưng đã chọn.');
      const service = await models.catalog.getService(value.serviceId);
      if (!service) throw notFound('Dịch vụ đã chọn không còn khả dụng.');

      const checkoutDate = validateStay(service.category, value.date, input?.checkoutDate, requireStayDates, service.unit);
      const stayHours = validateStayHours(service.category, service.unit, value.time, input?.stayHours, true);
      if (checkoutDate && service.priceVnd * nightsBetween(value.date, checkoutDate) > 2147483647) throw validation('Tổng giá vượt giới hạn hệ thống.', { checkoutDate: 'Chọn kỳ lưu trú ngắn hơn.' });
      if (stayHours && service.priceVnd * stayHours > 2147483647) throw validation('Tổng giá vượt giới hạn hệ thống.', { stayHours: 'Chọn số giờ ngắn hơn.' });
      // F-6: khai báo sức khỏe (bắt buộc cho grooming/hotel, bỏ qua cho medical).
      const health = validateHealthDeclaration(input || {}, service.category);
      if (Object.keys(health.errors).length) throw validation('Vui lòng kiểm tra lại các trường được đánh dấu.', health.errors);
      // F-6: dịch vụ không phải y tế không có bác sĩ để chọn.
      if (preferredVetId && isNonVetCategory(service.category)) throw vetNotApplicable('preferredVetId');

      const rawSchedule = await models.schedule.getForProvider(service.providerId, value.date);
      const sched = toScheduleCheck(rawSchedule);
      if (!isSlotOpen(sched, value.date, value.time)) {
        const msg = sched.daysOffSet.has(value.date)
          ? 'Cơ sở nghỉ vào ngày này. Vui lòng chọn ngày khác.'
          : 'Cơ sở không nhận lịch vào ngày/khung giờ này. Vui lòng chọn khung giờ khác.';
        throw conflict(msg, { time: 'Cơ sở không nhận lịch vào ngày/khung giờ này. Vui lòng chọn khung giờ khác.' }, 'slot_closed');
      }

      // R1: kiểm tra bác sĩ chạy TRONG transaction tạo lịch, SAU khi đã có khóa bác sĩ (đọc lại lịch bác sĩ bằng `tx`),
      // để một lần lưu lịch bác sĩ đồng thời không thể để lọt lịch vào khung vừa bị đóng. Trùng giờ bác sĩ do model kiểm sau khóa.
      const vetGuard = preferredVetId ? async (tx) => {
        const prefVet = await models.users.findById(preferredVetId);
        if (prefVet && isExpiredAt(prefVet.orgLicenseExpiresOn, value.date)) {
          throw new AppError(422, 'license_expired', 'Chứng chỉ hành nghề của bác sĩ đã hết hạn vào ngày hẹn.', { preferredVetId: 'Chứng chỉ hành nghề đã hết hạn.' });
        }
        const vetAvail = await models.vetSchedule.getVetAvailabilityData(preferredVetId, service.providerId, value.date, tx);
        if (!vetAvail) {
          throw validation('Bác sĩ được chọn không thuộc cơ sở này hoặc không còn hoạt động.', { preferredVetId: 'Bác sĩ không hợp lệ cho cơ sở này.' });
        }
        const freshSchedule = toScheduleCheck(await models.schedule.getForProvider(service.providerId, value.date, tx));
        if (!isVetSlotOpen({ facilitySchedule: freshSchedule, ...vetAvail }, value.date, value.time)) {
          throw conflict('Bác sĩ không làm việc vào khung giờ này. Vui lòng chọn bác sĩ hoặc khung giờ khác.', { preferredVetId: 'Bác sĩ không khả dụng.' }, 'vet_unavailable');
        }
      } : null;

      const booking = {
        id: crypto.randomUUID(),
        code: newCode(),
        ownerId,
        petId: pet.id,
        petName: pet.name,
        serviceId: service.id,
        providerId: service.providerId,
        preferredVetId,
        providerIsSample: service.providerIsSample,
        serviceName: service.name,
        providerName: `${service.providerName} (${service.providerArea})`,
        priceVnd: service.priceVnd,
        date: value.date,
        ...(checkoutDate ? { checkoutDate } : {}),
        ...(stayHours ? { stayHours } : {}),
        time: value.time,
        notes: value.notes,
        healthDeclaration: health.value.healthDeclaration,
        healthNotes: health.value.healthNotes,
        healthDeclaredAt: health.value.healthDeclaration ? clock().toISOString() : null,
        status: 'pending',
        createdAt: clock().toISOString()
      };
      // SLOT-B: lịch khám KHÔNG chọn bác sĩ ("cơ sở tự sắp xếp") được kiểm theo quỹ phút chung của các bác sĩ đủ điều kiện.
      const scheduleGuard = async (tx) => {
        const maxPending = config.booking?.maxPendingPerCustomer || 10;
        if (!counter && await models.bookings.countPendingByOwner(ownerId, tx) >= maxPending) {
          throw conflict(`Bạn đang có ${maxPending} lịch chờ xác nhận. Vui lòng chờ cơ sở xác nhận hoặc hủy bớt trước khi đặt thêm.`, undefined, 'pending_limit');
        }
        const fresh = toScheduleCheck(await models.schedule.getForProvider(service.providerId, value.date, tx));
        if (!isSlotOpen(fresh, value.date, value.time)) throw conflict('Cơ sở không còn mở cửa vào khung giờ này.', { time: 'Khung giờ đã đóng.' }, 'slot_closed');
        if (checkoutDate) {
          const checkout = toScheduleCheck(await models.schedule.getForProvider(service.providerId, checkoutDate, tx));
          if (!TIME_SLOTS.some(t=>isSlotOpen(checkout,checkoutDate,t))) throw conflict('Cơ sở không mở cửa ngày trả thú cưng.', {checkoutDate:'Chọn ngày trả khác.'}, 'slot_closed');
        }
        return service.category === 'medical' && (autoAllocate || !preferredVetId) && !service.providerIsSample
          ? this._eligibleVetIds(service.providerId, value.date, value.time, fresh, tx)
          : [];
      };
      const res = await models.bookings.create(booking, { vetGuard, scheduleGuard, slotMinutes, autoAllocate, travelMinutes, afterWrite: counter || durableNotifications ? async (result, tx) => {
        if (counter) {
          // Lịch tại quầy vào thẳng "đã xác nhận", không bắt cọc.
          await models.care.markCounter(result.booking.id, tx);
          await models.bookings.transition(tx, result.booking.id, { from: 'pending', to: 'confirmed', fields: { confirmedAt: clock().toISOString() } });
        }
        if (durableNotifications) await this._emitCreated(result.booking.id, ownerId, tx);
      } : null });
      if (!res.ok) {
        if (res.reason === 'busy') throw busyRetry();
        if (res.reason === 'pet_not_found') throw notFound('Không tìm thấy hồ sơ thú cưng đã chọn.');
        if (res.reason === 'invalid_stay_price') throw validation('Tổng tiền vượt giới hạn hệ thống.', {checkoutDate:'Chọn kỳ lưu trú ngắn hơn.'});
        if (res.reason === 'no_vet_capacity') throw conflict('Cơ sở không có bác sĩ nhận lịch khám vào khung giờ này.', {time: 'Vui lòng chọn khung giờ, ngày hoặc cơ sở khác.'}, 'no_vet_capacity');
        if (res.reason === 'vet_slot_taken') {
          throw conflict(VET_SLOT_FULL_MSG, { preferredVetId: 'Bác sĩ đã bận.' }, 'vet_slot_taken');
        }
        if (res.reason === 'pet_clash') {
          const msg = await this._petClashMessage(ownerId, pet, value.date, value.time);
          throw conflict(msg, { time: msg });
        }
        const msg = 'Khung giờ này đã đủ chỗ. Vui lòng chọn khung giờ khác.';
        throw conflict(msg, { time: msg });
      }
      if (!durableNotifications) await this._emitCreated(res.booking.id, ownerId);
      return this._withExpiry(res.booking);
    },

    /** Chỉ ra lịch đang chiếm chỗ của thú cưng để khách biết cần xem hoặc hủy lịch nào. */
    async _petClashMessage(ownerId, pet, date, time) {
      const fallback = `${pet.name} đã có lịch hẹn vào khung giờ này. Vui lòng chọn giờ khác.`;
      const now = nowInTz(clock(), config.timezone);
      const { rows } = await models.bookings.listByOwner(ownerId, { petId: pet.id, today: now.date, time: now.time, offset: 0, limit: 100 });
      const live = rows.filter((b) => b.status !== 'cancelled' && b.status !== 'no_show');
      const blocker = live.find((b) => b.date === date && b.time === time)
        || live.find((b) => b.checkoutDate && b.date <= date && b.checkoutDate > date);
      if (!blocker) return fallback;
      const status = { pending: 'chờ xác nhận', confirmed: 'đã xác nhận', completed: 'đã hoàn tất', no_show: 'vắng mặt' }[blocker.status] || blocker.status;
      const [y, m, d] = blocker.date.split('-');
      return `${pet.name} đã có lịch hẹn ${blocker.code || ''} (${blocker.serviceName}, ${blocker.time} ngày ${d}/${m}/${y}, ${status}). Xem lịch này trong trang Tổng quan hoặc chọn giờ khác.`;
    },

    async cancel(actor, id, input = {}) {
      const result = await this._cancel(actor, id, input);
      await paymentService?.settleQuietly(id);
      return result;
    },

    async _cancel(actor, id, input = {}) {
      if (actor && typeof actor === 'object' && actor.role === 'provider') {
        return this.cancelByProvider(actor.providerId, actor.id, id, input);
      }
      const ownerId = typeof actor === 'string' ? actor : actor.id;
      const b = await models.bookings.getByOwner(id, ownerId);
      if (!b) throw notFound('Không tìm thấy lịch hẹn này.');

      // 2. Trạng thái kết thúc -> 409 (thông báo nói rõ lịch đã hủy/hoàn tất/vắng mặt)
      if (TERMINAL_STATUSES.has(b.status)) {
        let msg = 'Lịch hẹn đã kết thúc nên không thể hủy.';
        if (b.status === 'cancelled') msg = 'Lịch hẹn này đã được hủy trước đó.';
        else if (b.status === 'completed') msg = 'Lịch hẹn đã hoàn tất nên không thể hủy.';
        else if (b.status === 'no_show') msg = 'Lịch hẹn đã được ghi nhận vắng mặt nên không thể hủy.';
        throw conflict(msg, undefined, 'invalid_transition');
      }

      // Assert transition is valid in state machine
      assertTransition(b.status, 'cancelled');

      // 4. Validate reason (optional, <= 300, trim)
      let reason = null;
      if (input && input.reason !== undefined && input.reason !== null) {
        if (typeof input.reason !== 'string') {
          throw validation('Lý do hủy không hợp lệ.', { reason: 'Lý do hủy không hợp lệ.' });
        }
        const trimmed = input.reason.trim();
        if (trimmed.length > 300) {
          throw validation('Lý do hủy tối đa 300 ký tự.', { reason: 'Lý do hủy tối đa 300 ký tự.' });
        }
        reason = trimmed.length > 0 ? trimmed : null;
      }

      // 3. R1: trạng thái cơ sở được đọc TRONG transaction hủy (kèm HOLDLOCK), không dùng giá trị đọc trước đó.
      //    Cơ sở đang khóa -> bỏ qua cửa sổ hủy (pending/confirmed đều hủy được) để lịch sát giờ không bị kẹt.
      //    Cơ sở hoạt động: pending hủy được; confirmed -> minutesUntil < cancelWindowHours * 60 thì 409 cancel_window.
      const updated = await models.transaction(async (tx) => {
        if (!(await models.schedule.acquireIntegrityLock(tx))) throw busyRetry();
        const current = await models.bookings.getByOwner(id, ownerId, tx);
        if (!current || current.status !== b.status || current.providerId !== b.providerId || current.date !== b.date || current.time !== b.time) throw conflict('Lịch hẹn đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
        if (await models.health.hasClinicalRecord(id,tx)) throw conflict('Lịch đã có bệnh án, không thể hủy.', undefined, 'already_recorded');
        await assertNotCheckedIn(models, id, 'Thú cưng đã được tiếp nhận nên không thể hủy.', tx);
        const facilityActive = b.providerId ? await models.bookings.isFacilityActive(b.providerId, tx, { lock: true }) : true;
        if (b.status === 'confirmed' && facilityActive) {
          const remainingMinutes = minutesUntil(b.date, b.time, clock, config.timezone);
          if (remainingMinutes < cancelWindowHours * 60) {
            // R4: kèm số điện thoại CÔNG KHAI của cơ sở (null nếu trống) để giao diện hiện nút gọi.
            throw conflict('Lịch sát giờ hẹn, vui lòng liên hệ cơ sở.', undefined, 'cancel_window', { providerPhone: (b.provider && b.provider.phone) || null });
          }
        }
        const row = await models.bookings.transition(tx, id, {
          from: b.status,
          to: 'cancelled',
          fields: {
            cancelledAt: clock().toISOString(),
            // Cơ sở bị khóa thì không phải lỗi của khách: ghi là hệ thống hủy để được hoàn đủ.
            cancelledBy: facilityActive ? 'customer' : 'system',
            cancelReason: reason || (facilityActive ? null : FACILITY_SUSPENDED_REASON)
          }
        });
        if (!row) {
          throw conflict('Lịch hẹn này không còn ở trạng thái có thể hủy.', undefined, 'invalid_transition');
        }
        // 5. Ghi AuditLog trong cùng transaction (không đưa lý do vào log)
        if (models.audit && typeof models.audit.log === 'function') {
          await models.audit.log({
            actorUserId: ownerId,
            action: 'booking_cancel',
            targetType: 'booking',
            targetId: id,
            detail: null
          }, tx);
        }
        if (durableNotifications) await this._emitCustomerCancel(id, ownerId, tx);
        return row;
      });

      if (!durableNotifications) await this._emitCustomerCancel(id, ownerId);

      return this._withExpiry(updated);
    },

    // ---------- B3c: chuyển lịch sang chi nhánh khác trong cùng chuỗi (khách là người khởi xướng) ----------
    /** Lý do không chuyển được (null = chuyển được về mặt trạng thái/thời gian/số lần). Cùng luật `cancel`. */
    _transferReason(ctx) {
      if (!['pending', 'confirmed'].includes(ctx.status) || ctx.hasMedicalRecord) return 'status';
      const remaining = minutesUntil(ctx.date, ctx.time, clock, config.timezone);
      if (remaining <= 0) return 'too_late';
      if (ctx.status === 'confirmed' && remaining < cancelWindowHours * 60) return 'too_late';
      if (ctx.transferCount >= MAX_TRANSFERS) return 'limit';
      return null;
    },

    async transferOptions(ownerId, id) {
      const ctx = await models.bookings.getTransferContext(id, ownerId);
      if (!ctx) throw notFound('Không tìm thấy lịch hẹn này.');
      let reason = this._transferReason(ctx);
      let branches = [];
      if (!reason) {
        branches = await models.bookings.listTransferBranches({
          rootId: ctx.rootId, excludeProviderId: ctx.providerId, category: ctx.category
        });
        if (!branches.length) reason = 'no_branches';
      }
      return {
        transferable: reason === null,
        reason,
        transferCount: ctx.transferCount,
        maxTransfers: MAX_TRANSFERS,
        branches,
        // R4: lịch sát giờ thì kèm số điện thoại công khai của cơ sở hiện tại để khách gọi.
        ...(reason === 'too_late' ? { providerPhone: ctx.providerPhone || null } : {})
      };
    },

    async rescheduleOptions(ownerId, id) {
      const ctx = await models.bookings.getTransferContext(id, ownerId);
      if (!ctx) throw notFound('Không tìm thấy lịch hẹn này.');
      let reason = this._transferReason(ctx);
      const target = await models.bookings.getTransferTarget(ctx.serviceId);
      if (!reason && (!target || !target.serviceIsActive || !target.providerIsActive || target.providerIsSample || target.serviceIsSample)) reason = 'status';
      return {transferable: reason === null, reason, transferCount:ctx.transferCount, maxTransfers:MAX_TRANSFERS,
        branches:reason ? [] : [{providerId:target.providerId,name:target.providerName,area:target.providerArea,isCurrent:true,
          services:[{id:target.serviceId,name:target.serviceName,category:target.category,priceVnd:target.priceVnd,unit:target.unit || 'lượt',durationMinutes:target.durationMinutes}]}],
        ...(reason==='too_late'?{providerPhone:ctx.providerPhone||null}:{})};
    },

    async reschedule(ownerId, id, input) {
      return this.transferBranch(ownerId, id, input, true);
    },

    async transferBranch(ownerId, id, input, sameFacility = false) {
      const body = input && typeof input === 'object' ? input : {};
      const now = nowInTz(clock(), config.timezone);
      const errors = {};
      const serviceId = typeof body.serviceId === 'string' ? body.serviceId.trim() : '';
      if (!SERVICE_ID_RE.test(serviceId)) errors.serviceId = 'Vui lòng chọn dịch vụ tại chi nhánh mới.';
      const date = typeof body.date === 'string' ? body.date : '';
      if (!isValidYmd(date)) errors.date = 'Vui lòng chọn ngày hẹn hợp lệ.';
      else if (date < now.date) errors.date = 'Không thể chuyển lịch sang ngày đã qua.';
      else if (date > addDays(now.date, config.booking?.maxAdvanceDays || 90)) errors.date = `Chỉ được đặt lịch trước tối đa ${config.booking?.maxAdvanceDays || 90} ngày.`;
      const time = typeof body.time === 'string' ? body.time : '';
      const checkoutDate = body.checkoutDate || null;
      const stayHoursRaw = body.stayHours;
      if (!TIME_SLOTS.includes(time)) errors.time = 'Vui lòng chọn một khung giờ có sẵn.';
      else if (!errors.date && date === now.date && time <= now.time) errors.time = 'Khung giờ này đã qua. Vui lòng chọn giờ khác.';
      let preferredVetId = null;
      if (body.preferredVetId !== undefined && body.preferredVetId !== null && body.preferredVetId !== '') {
        if (typeof body.preferredVetId !== 'string' || !isUuid(body.preferredVetId)) errors.preferredVetId = 'Mã bác sĩ không hợp lệ.';
        else preferredVetId = body.preferredVetId.trim().toLowerCase();
      }
      if (Object.keys(errors).length) throw validation('Vui lòng kiểm tra lại các trường được đánh dấu.', errors);

      // Mọi kiểm tra nghiệp vụ chạy trong transaction (sau khi khóa hàng lịch); ném AppError TRƯỚC khi ghi.
      // Đổi/chuyển một lịch đã xác nhận trong vòng 24 giờ: điều kiện mất cọc đi theo lịch mới.
      let lockDeposit = false;
      const guard = async ({ ctx, target, tx }) => {
        lockDeposit = ctx.status === 'confirmed' && minutesUntil(ctx.date, ctx.time, clock, config.timezone) < FREE_CANCEL_MINUTES;
        await assertNotCheckedIn(models, id, 'Thú cưng đã được tiếp nhận nên không thể đổi lịch.', tx);
        // Lần đổi giờ do cơ sở đề xuất không tính vào giới hạn đổi của khách.
        const byClinic = models.care ? (await models.care.listProposals(id, tx)).filter((p) => p.status === 'accepted').length : 0;
        const reason = this._transferReason({ ...ctx, transferCount: ctx.transferCount - byClinic });
        if (reason === 'status') {
          const msg = ctx.hasMedicalRecord && ['pending', 'confirmed'].includes(ctx.status)
            ? 'Lịch đã có bệnh án, không thể chuyển.'
            : 'Chỉ lịch đang chờ hoặc đã xác nhận mới có thể chuyển sang chi nhánh khác.';
          throw conflict(msg, undefined, 'not_transferable');
        }
        if (reason === 'too_late') {
          throw conflict('Lịch sát giờ hẹn hoặc đã qua giờ, không thể chuyển sang chi nhánh khác.', undefined, 'transfer_too_late', { providerPhone: ctx.providerPhone || null });
        }
        if (reason === 'limit') {
          throw conflict(`Mỗi lịch hẹn chỉ được chuyển tối đa ${MAX_TRANSFERS} lần.`, undefined, 'transfer_limit');
        }
        if (!target || !target.serviceIsActive || target.serviceIsSample || !target.providerIsActive || target.providerIsSample) {
          throw notFound('Dịch vụ đã chọn không còn khả dụng.');
        }
        if (sameFacility) {
          if (target.providerId !== ctx.providerId || target.serviceId !== ctx.serviceId) throw validation('Đổi lịch phải giữ nguyên cơ sở và dịch vụ.', {serviceId:'Dịch vụ không hợp lệ.'});
          if (date === ctx.date && time === ctx.time) throw validation('Ngày và giờ mới phải khác lịch cũ.', {time:'Chọn giờ hoặc ngày khác.'});
        } else if (target.providerId === ctx.providerId) {
          throw validation('Không thể chuyển sang chính cơ sở hiện tại.', { serviceId: 'Không thể chuyển sang chính cơ sở hiện tại.' });
        }
        if (target.rootId !== ctx.rootId) {
          throw validation('Chi nhánh không cùng chuỗi.', { serviceId: 'Chi nhánh không cùng chuỗi.' });
        }
        if (target.category !== ctx.category) {
          throw validation('Dịch vụ không tương đương.', { serviceId: 'Dịch vụ không tương đương.' });
        }
        validateStay(target.category, date, checkoutDate, requireStayDates, target.unit);
        const stayHours = validateStayHours(target.category, target.unit, time, stayHoursRaw, true);
        if (checkoutDate && target.priceVnd * nightsBetween(date, checkoutDate) > 2147483647) throw validation('Tổng giá vượt giới hạn hệ thống.', { checkoutDate: 'Chọn kỳ lưu trú ngắn hơn.' });
        if (stayHours && target.priceVnd * stayHours > 2147483647) throw validation('Tổng giá vượt giới hạn hệ thống.', { stayHours: 'Chọn số giờ ngắn hơn.' });
        if (checkoutDate) {
          const checkout = toScheduleCheck(await models.schedule.getForProvider(target.providerId, checkoutDate, tx));
          if (!TIME_SLOTS.some(t=>isSlotOpen(checkout,checkoutDate,t))) throw conflict('Cơ sở không mở cửa ngày trả thú cưng.', {checkoutDate:'Chọn ngày trả khác.'}, 'slot_closed');
        }
        const rawSchedule = await models.schedule.getForProvider(target.providerId, date, tx);
        const sched = toScheduleCheck(rawSchedule);
        if (!isSlotOpen(sched, date, time)) {
          const msg = sched.daysOffSet.has(date)
            ? 'Cơ sở nghỉ vào ngày này. Vui lòng chọn ngày khác.'
            : 'Cơ sở không nhận lịch vào ngày/khung giờ này. Vui lòng chọn khung giờ khác.';
          throw conflict(msg, { time: 'Cơ sở không nhận lịch vào ngày/khung giờ này. Vui lòng chọn khung giờ khác.' }, 'slot_closed');
        }
        if (preferredVetId && isNonVetCategory(target.category)) throw vetNotApplicable('preferredVetId');
        if (preferredVetId) {
          const prefVet = await models.users.findById(preferredVetId);
          if (prefVet && isExpiredAt(prefVet.orgLicenseExpiresOn, date)) {
            throw new AppError(422, 'license_expired', 'Chứng chỉ hành nghề của bác sĩ đã hết hạn vào ngày hẹn.', { preferredVetId: 'Chứng chỉ hành nghề đã hết hạn.' });
          }
          const vetAvail = await models.vetSchedule.getVetAvailabilityData(preferredVetId, target.providerId, date, tx);
          if (!vetAvail) {
            throw validation('Bác sĩ được chọn không thuộc cơ sở này hoặc không còn hoạt động.', { preferredVetId: 'Bác sĩ không hợp lệ cho cơ sở này.' });
          }
          if (!isVetSlotOpen({ facilitySchedule: sched, ...vetAvail }, date, time)) {
            throw conflict('Bác sĩ không làm việc vào khung giờ này. Vui lòng chọn bác sĩ hoặc khung giờ khác.', { preferredVetId: 'Bác sĩ không khả dụng.' }, 'vet_unavailable');
          }
        }
      };

      const res = await models.bookings.transferBranch({
        bookingId: id,
        ownerId,
        toServiceId: serviceId,
        date,
        time, checkoutDate, stayHours: stayHoursRaw !== undefined && stayHoursRaw !== null && stayHoursRaw !== '' ? Number(stayHoursRaw) : null, changedAt:clock().toISOString(),
        preferredVetId,
        guard,
        lockDeposit: () => lockDeposit,
        // Chỉ mã cơ sở (≤ 50 ký tự mỗi mã) — không ghi ghi chú, tên thú cưng hay giá.
        auditDetail: ({ ctx, target }) => JSON.stringify({ from: ctx.providerId, to: target.providerId }),
        // SLOT-B: kiểm phút theo thời lượng dịch vụ ĐÍCH; khi không chọn bác sĩ thì theo quỹ chung bác sĩ của cơ sở đích.
        slotMinutes, autoAllocate, travelMinutes,
        afterWrite: durableNotifications ? (result, tx) => this._emitChanged(result, id, ownerId, sameFacility, tx) : null,
        eligibleVetIdsFor: async ({ target, tx }) => {
          if (target.providerIsSample) return [];
          const raw = await models.schedule.getForProvider(target.providerId, date, tx);
          return this._eligibleVetIds(target.providerId, date, time, toScheduleCheck(raw), tx);
        }
      });
      if (!res.ok) {
        if (res.reason === 'busy') throw busyRetry();
        if (res.reason === 'invalid_stay_price') throw validation('Tổng tiền vượt giới hạn hệ thống.', {checkoutDate:'Chọn kỳ lưu trú ngắn hơn.'});
        if (res.reason === 'no_vet_capacity') throw conflict('Cơ sở không có bác sĩ nhận lịch khám vào khung giờ này.', {time: 'Vui lòng chọn khung giờ, ngày hoặc cơ sở khác.'}, 'no_vet_capacity');
        if (res.reason === 'not_found' || res.reason === 'target_not_found') throw notFound('Không tìm thấy lịch hẹn này.');
        if (res.reason === 'vet_slot_taken') {
          throw conflict(VET_SLOT_FULL_MSG, { preferredVetId: 'Bác sĩ đã bận.' }, 'vet_slot_taken');
        }
        if (res.reason === 'pet_clash') {
          const msg = 'Thú cưng đã có lịch hẹn vào khung giờ này. Vui lòng chọn giờ khác.';
          throw conflict(msg, { time: msg });
        }
        const msg = 'Khung giờ này đã đủ chỗ. Vui lòng chọn khung giờ khác.';
        throw conflict(msg, { time: msg });
      }
      // Khách luôn là người khởi xướng nên không tự nhận thông báo (nguyên tắc 3); báo cho cơ sở cũ và cơ sở mới.
      if (!durableNotifications) await this._emitChanged(res, id, ownerId, sameFacility);
      return {
        ...this._withExpiry(res.booking),
        cancelWindowHours,
        canReview: false,
        transfer: { fromProviderName: res.fromProviderName, toProviderName: res.toProviderName }
      };
    },

    /** Thống kê doanh thu (giá đã chốt của lịch hoàn tất; chưa phải tiền thực thu vì chưa có thanh toán). */
    async revenue(providerId, query = {}) {
      const today = this._today();
      // Kỳ thống kê: day = từng ngày trong một tháng; month/quarter = cả năm.
      const period = query.period || null;
      let range = null;
      if (period) {
        const year = Number(query.year || today.slice(0, 4));
        const month = Number(query.month || today.slice(5, 7));
        if (!['day', 'month', 'quarter'].includes(period) || !Number.isInteger(year) || year < 2020 || year > 2100
          || !Number.isInteger(month) || month < 1 || month > 12) {
          throw validation('Tham số lọc doanh thu không hợp lệ.', { period: 'Chọn lại kỳ thống kê.' });
        }
        const mm = String(month).padStart(2, '0');
        const days = new Date(Date.UTC(year, month, 0)).getUTCDate();
        range = period === 'day'
          ? { year, month, from: `${year}-${mm}-01`, to: `${year}-${mm}-${days}` }
          : { year, month, from: `${year}-01-01`, to: `${year}-12-31` };
      }
      const to = range ? range.to : (query.to || today);
      const from = range ? range.from : (query.from || `${to.slice(0, 8)}01`);
      const valid = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().startsWith(d);
      if (!valid(from) || !valid(to) || from > to || Date.parse(to) - Date.parse(from) > 366 * 86400000) {
        throw validation('Khoảng ngày không hợp lệ (tối đa 1 năm).', { from: 'Chọn lại khoảng ngày.' });
      }
      const rows = await models.bookings.revenueRows({ providerId, from, to });
      const group = (key, label) => {
        const map = new Map();
        for (const r of rows) {
          const g = map.get(r[key]) || { name: r[label], count: 0, total: 0 };
          g.count += r.count; g.total += r.total;
          map.set(r[key], g);
        }
        return [...map.values()];
      };
      let buckets = [];
      if (range) {
        const size = period === 'day' ? Number(to.slice(8)) : period === 'month' ? 12 : 4;
        buckets = Array.from({ length: size }, (_, i) => ({
          label: period === 'day' ? String(i + 1) : period === 'month' ? `T${i + 1}` : `Quý ${i + 1}`, total: 0, count: 0
        }));
        for (const r of rows) {
          const i = period === 'day' ? Number(r.day.slice(8)) - 1
            : period === 'month' ? Number(r.day.slice(5, 7)) - 1 : Math.floor((Number(r.day.slice(5, 7)) - 1) / 3);
          buckets[i].total += r.total;
          buckets[i].count += r.count;
        }
      }
      const money = models.payments
        ? moneyTotals(await models.payments.money({ providerId, offsetMinutes: offsetMinutes(config.timezone, clock()) }), from, to)
        : {};
      return {
        ...money,
        period, ...(range ? { year: range.year, month: range.month } : {}), buckets,
        from, to,
        total: rows.reduce((n, r) => n + r.total, 0),
        count: rows.reduce((n, r) => n + r.count, 0),
        byDay: group('day', 'day').sort((a, b) => a.name.localeCompare(b.name)),
        byService: group('serviceName', 'serviceName').sort((a, b) => b.total - a.total),
        byProvider: providerId ? [] : group('providerId', 'providerName').sort((a, b) => b.total - a.total)
      };
    },

    async listForProvider(providerId, query = {}) {
      if (!providerId) throw notFound('Không tìm thấy cơ sở.');
      const filters = {};
      const errors = {};

      if (query.status !== undefined && query.status !== '') {
        if (!VALID_BOOKING_STATUSES.has(query.status)) {
          errors.status = 'Trạng thái không hợp lệ.';
        } else {
          filters.status = query.status;
        }
      }

      if (query.date !== undefined && query.date !== '') {
        if (!isYmd(query.date)) errors.date = 'Ngày không hợp lệ (YYYY-MM-DD).';
        else filters.date = query.date;
      }

      if (query.from !== undefined && query.from !== '') {
        if (!isYmd(query.from)) errors.from = 'Từ ngày không hợp lệ (YYYY-MM-DD).';
        else filters.from = query.from;
      }

      if (query.to !== undefined && query.to !== '') {
        if (!isYmd(query.to)) errors.to = 'Đến ngày không hợp lệ (YYYY-MM-DD).';
        else filters.to = query.to;
      }

      if (filters.from && filters.to) {
        const diffDays = Math.round((new Date(filters.to) - new Date(filters.from)) / 86400000);
        if (diffDays < 0) errors.from = 'Khoảng ngày không hợp lệ.';
        else if (diffDays > 92) errors.to = 'Khoảng ngày tối đa 92 ngày.';
      }

      if (query.vetId !== undefined && query.vetId !== '') {
        if (!isUuid(query.vetId)) errors.vetId = 'Mã bác sĩ không hợp lệ.';
        else filters.vetId = query.vetId;
      }

      if (query.q !== undefined && query.q !== '') {
        const q = String(query.q).trim();
        if (q.length > 60) errors.q = 'Từ khóa tìm kiếm tối đa 60 ký tự.';
        else if (q.length > 0) filters.q = q;
      }

      if (query.awaitingClose !== undefined && query.awaitingClose !== '') {
        if (String(query.awaitingClose) !== '1') {
          errors.awaitingClose = 'Giá trị lọc chờ hoàn tất không hợp lệ (chỉ nhận 1).';
        } else {
          filters.awaitingClose = true;
          const now = nowInTz(clock(), config.timezone);
          filters.today = now.date;
          filters.nowTime = now.time;
        }
      }

      if (query.needsReassign !== undefined && query.needsReassign !== '') {
        if (String(query.needsReassign) !== '1') {
          errors.needsReassign = 'Giá trị lọc cần điều phối không hợp lệ (chỉ nhận 1).';
        } else {
          filters.needsReassign = true;
        }
      }

      if (query.unpaid !== undefined && query.unpaid !== '') {
        if (String(query.unpaid) !== '1') {
          errors.unpaid = 'Giá trị lọc chưa thu đủ không hợp lệ (chỉ nhận 1).';
        } else {
          filters.unpaid = true;
        }
      }

      if (query.awaitingVet !== undefined && query.awaitingVet !== '') {
        if (String(query.awaitingVet) !== '1') {
          errors.awaitingVet = 'Giá trị lọc chờ bác sĩ không hợp lệ (chỉ nhận 1).';
        } else {
          filters.awaitingVet = true;
        }
      }

      if (Object.keys(errors).length > 0) {
        throw validation('Tham số lọc không hợp lệ.', errors);
      }

      // `today` (giờ dự án) luôn được truyền để tính cờ needsReassign cho từng dòng và cho summary.
      filters.today = nowInTz(clock(), config.timezone).date;
      const { page, limit, offset } = parsePagination(query);
      const { items, summary, total } = await models.bookings.listByProvider(providerId, filters, { offset, limit });
      return { items: await this._decorate(items.map((item) => this._withAwaitingClose(item))), summary, meta: buildMeta({ page, limit, total }) };
    },

    // ---------- F6-B: phát thông báo SAU KHI nghiệp vụ đã commit (best-effort, dùng `await`, không bao giờ ném) ----------
    /**
     * @param {string} type loại thông báo (utils/notification-types)
     * @param {string} bookingId
     * @param {(ctx:object)=>Promise<Array<{audience:'customer'|'provider'|'vet', userIds:string[], params?:object}>>|Array} resolve
     *   trả các nhóm người nhận từ ngữ cảnh lịch hẹn hiện tại (đã commit)
     * @param {{actorUserId?:string, dedupeKey:string, params?:object}} opts
     * Nội dung chỉ gồm tên dịch vụ, tên cơ sở, tên thú cưng đã có trong lịch và giờ hẹn `dd/MM/yyyy HH:mm`.
     * Người nhận phải còn `active`; người thực hiện bị loại (`excludeUserId`). `notify` tự bắt lỗi; ngoài ra mọi bước
     * tra cứu ở đây cũng nằm trong try/catch nên lỗi thông báo KHÔNG làm đổi kết quả nghiệp vụ gốc.
     */
    async _emit(type, bookingId, resolve, { actorUserId = null, dedupeKey, params = {}, email = null, onlyIfStatus = null, tx = null, mailOnly = false } = {}) {
      const canNotify = Boolean(notifier && models.notifications && !mailOnly);
      const canMail = Boolean(email && safeMail.enabled && !tx);
      if (!canNotify && !canMail) return;
      try {
        const ctx = await models.bookings.getNotificationContext(bookingId, tx || undefined);
        if (!ctx) { if (tx) throw new Error('notification_context_missing'); return; }
        // R4: nhắc lịch chỉ phát khi lịch VẪN ở trạng thái mong đợi (khách/cơ sở có thể vừa hủy sau lúc chiếm cờ nhắc).
        if (onlyIfStatus && ctx.status !== onlyIfStatus) return;
        // R2A: email cho KHÁCH dùng chung ngữ cảnh đã đọc ở trên (không thêm truy vấn). Gửi sau commit, không chờ SMTP.
        if (canMail) this._emailCustomer(email, ctx, actorUserId);
        if (!canNotify) return;
        const groups = await resolve(ctx, tx || undefined);
        const base = {
          bookingId: ctx.id,
          serviceName: ctx.serviceName,
          providerName: ctx.providerName || '',
          whenText: formatWhen(ctx.date, ctx.time),
          ...(ctx.petName ? { petName: ctx.petName } : {}),
          ...params
        };
        for (const group of groups || []) {
          const ids = await models.notifications.filterActiveUserIds(group.userIds || [], tx || undefined);
          if (!ids.length) continue;
          await notifier.notify(ids, {
            type,
            params: { ...base, ...(group.params || {}), audience: group.audience },
            // R4: khóa chống trùng có thể phụ thuộc ngữ cảnh lịch (vd. số lần chuyển chi nhánh).
            dedupeKey: typeof dedupeKey === 'function' ? dedupeKey(ctx) : dedupeKey
          }, { excludeUserId: actorUserId, tx: tx || undefined, strict: Boolean(tx) });
        }
      } catch (e) {
        if (tx) throw e;
        // best-effort: không ghi nội dung/tham số vào log (quy tắc 14b)
      }
    },

    /**
     * R2A: email tới CHỦ LỊCH khi cơ sở xác nhận (`bookingConfirmed`) hoặc hủy (`bookingCancelled`). Không gửi khi chính khách
     * là người thao tác, khi thiếu email, hoặc khi tài khoản khách không còn `active` (đã bị khóa). Nội dung chỉ gồm tên dịch vụ,
     * tên cơ sở và giờ hẹn (dữ liệu hệ thống); KHÔNG có lý do hủy hay ghi chú do người dùng gõ.
     */
    _emailCustomer(kind, ctx, actorUserId) {
      if (!ctx.ownerEmail || ctx.ownerStatus !== 'active') return;
      if (actorUserId && ctx.ownerId === actorUserId) return;
      safeMail.dispatch(kind, () => ({
        to: ctx.ownerEmail,
        ...emailTemplates[kind]({
          appBaseUrl: config.mail?.appBaseUrl,
          serviceName: ctx.serviceName,
          providerName: ctx.providerName || '',
          whenText: formatWhen(ctx.date, ctx.time),
          providerPhone: ctx.providerPhone || null, // chỉ mẫu nhắc lịch dùng; các mẫu khác bỏ qua
          etaTime: ctx.etaTime || null // SLOT-B: chỉ mẫu nhắc lịch dùng
        })
      }));
    },

    /**
     * SLOT-B: bác sĩ ĐỦ ĐIỀU KIỆN nhận khung (providerId, date, time): liên kết `active` với cơ sở, tài khoản `active`,
     * CCHN còn hạn vào ngày hẹn (đã lọc trong truy vấn), lịch làm việc mở khung (lịch tuần + chưa vắng/khóa khung).
     * Rỗng = cơ sở không có bác sĩ nào nhận khung này (khi đó lịch y tế vẫn được nhận như hành vi cũ, chỉ bị trần làn dịch vụ).
     */
    async _eligibleVetIds(providerId, date, time, sched, tx) {
      const vets = await models.vetSchedule.listActiveVetsForProvider(providerId, date, tx);
      return vets
        .filter((v) => isVetSlotOpen({ facilitySchedule: sched, vetCustom: v.vetCustom, vetWeekSlots: v.vetWeekSlots, vetAbsences: v.vetAbsences }, date, time))
        .map((v) => v.vetId);
    },

    // Thông báo in-app cùng giao dịch với booking. SMTP chỉ thực hiện sau commit.
    async _emitCreated(id, ownerId, tx = null) {
      await this._emit(NT.BOOKING_CREATED, id, async ctx => [
        {audience:'provider', userIds:await this._providerUsers(ctx.providerId, tx)},
        ...(ctx.vetId ? [{audience:'vet',userIds:[ctx.vetId]}] : [])
      ], {actorUserId:ownerId, dedupeKey:`booking:${id}:created`, tx});
    },
    async _emitCustomerCancel(id, ownerId, tx = null) {
      await this._emit(NT.BOOKING_CANCELLED_BY_CUSTOMER, id, async ctx => [
        {audience:'provider',userIds:await this._providerUsers(ctx.providerId,tx)},
        ...(ctx.vetId ? [{audience:'vet',userIds:[ctx.vetId]}] : [])
      ], {actorUserId:ownerId,dedupeKey:`booking:${id}:cancelled_by_customer`,tx});
    },
    async _emitChanged(res, id, ownerId, sameFacility, tx = null) {
      const from = res.booking.transferredFrom?.providerId;
      const count = res.booking.transferCount;
      const oldVet = res.previousVetId;
      const newVet = res.assignedVetId;
      await this._emit(sameFacility ? NT.BOOKING_RESCHEDULED : NT.BOOKING_TRANSFERRED, id, async ctx => [
        {audience:'provider',userIds:await this._providerUsers(ctx.providerId,tx)},
        ...(from && from !== ctx.providerId ? [{audience:'provider',userIds:await this._providerUsers(from,tx)}] : []),
        ...(oldVet && oldVet === newVet ? [{audience:'vet',userIds:[oldVet]}] : [])
      ], {actorUserId:ownerId, dedupeKey:`booking:${id}:transferred:${count}`,tx,
        params:sameFacility ? {} : {fromProviderName:res.fromProviderName,toProviderName:res.toProviderName}});
      if (oldVet && oldVet !== newVet) {
        await this._emit(NT.BOOKING_VET_UNASSIGNED,id,()=>[{audience:'vet',userIds:[oldVet]}],
          {actorUserId:ownerId,dedupeKey:`booking:${id}:released:${count}`,tx});
      }
      if (newVet && oldVet !== newVet) {
        await this._emit(NT.BOOKING_VET_ASSIGNED,id,()=>[{audience:'vet',userIds:[newVet]}],
          {actorUserId:ownerId,dedupeKey:`booking:${id}:assigned_after_change:${count}`,tx});
      }
    },
    async _emitExpired(id,tx=null) {
      await this._emit(NT.BOOKING_EXPIRED,id, async ctx => [
        {audience:'customer',userIds:[ctx.ownerId]},
        {audience:'provider',userIds:await this._providerUsers(ctx.providerId,tx)},
        ...(ctx.vetId ? [{audience:'vet',userIds:[ctx.vetId]}] : [])
      ], {dedupeKey:`booking:${id}:expired`,tx});
    },
    async _emitReminder(id,tx=null,mailOnly=false) {
      await this._emit(NT.BOOKING_REMINDER,id,ctx=>[
        {audience:'customer',userIds:[ctx.ownerId],params:{...(ctx.providerPhone?{providerPhone:ctx.providerPhone}:{}),...(ctx.etaTime?{etaTime:ctx.etaTime}:{})}},
        ...(ctx.vetId ? [{audience:'vet',userIds:[ctx.vetId]}] : [])
      ], {dedupeKey:ctx=>`booking:${id}:reminder:${ctx.transferCount||0}`,email:'bookingReminder',onlyIfStatus:'confirmed',tx,mailOnly});
    },
    async _emitVetChange(id,actorUserId,previous,next,tx=null) {
      const prev = previous ? previous.toLowerCase() : null, current = next ? next.toLowerCase() : null;
      if (prev === current) return;
      const stamp=crypto.randomUUID();
      if(current) await this._emit(NT.BOOKING_VET_ASSIGNED,id,()=>[{audience:'vet',userIds:[current]}],
        {actorUserId,dedupeKey:`booking:${id}:vet_assigned:${stamp}`,tx});
      if(prev) await this._emit(NT.BOOKING_VET_UNASSIGNED,id,()=>[{audience:'vet',userIds:[prev]}],
        {actorUserId,dedupeKey:`booking:${id}:vet_unassigned:${stamp}`,tx});
    },

    _providerUsers(providerId, tx) {
      return providerId && models.notifications ? models.notifications.listUserIdsByProvider(providerId, ['provider'], tx) : [];
    },

    /** Mốc giây dùng cho dedupeKey của sự kiện lặp được (gán/gỡ bác sĩ). */
    _stamp() {
      return Math.floor(clock().getTime() / 1000);
    },

    _today() {
      return nowInTz(clock(), config.timezone).date;
    },

    async _requireActiveFacility(providerId) {
      if (!providerId) throw notFound('Không tìm thấy cơ sở.');
      const active = await models.bookings.isFacilityActive(providerId);
      if (!active) {
        throw conflict('Cơ sở đang tạm khóa, không thể thao tác lịch hẹn.', undefined, 'facility_inactive');
      }
    },

    /**
     * `lockVetOf(b)` (R1, tùy chọn): trả vetId cần khóa khi lần chuyển trạng thái này còn tự gán bác sĩ. Khi có, việc chuyển
     * chạy trong MỘT transaction: khóa bác sĩ TRƯỚC (rồi mới UPDLOCK hàng lịch trong `transition`), `buildFields(b, {tx, locked})`
     * đọc lại lịch bác sĩ bằng `tx`, ghi audit cùng transaction. Không có `lockVetOf`: đường cũ, không đổi.
     */
    async _transitionProvider({ providerId, actorUserId, id, to, checkTiming, checkRecord, buildFields, action, lockVetOf }) {
      await this._requireActiveFacility(providerId);
      const updated = await models.transaction(async (tx) => {
        if (!(await models.schedule.acquireIntegrityLock(tx))) throw busyRetry();
        if (!(await models.bookings.isFacilityActive(providerId, tx, {lock: true}))) throw conflict('Cơ sở đang tạm khóa.', undefined, 'facility_inactive');
        const current = await models.bookings.getByIdForProvider(id, providerId, this._today(), tx);
        if (!current) throw notFound('Không tìm thấy lịch hẹn này.');
        assertTransition(current.status, to);
        if (checkTiming) await checkTiming(current, tx);
        if (checkRecord) await checkRecord(current, tx);
        if (to === 'cancelled' && await models.health.hasClinicalRecord(id,tx)) throw conflict('Lịch đã có bệnh án, không thể hủy.', undefined, 'already_recorded');
        const vetLockId = lockVetOf ? lockVetOf(current) : null;
        const locked = vetLockId ? await models.bookings.acquireVetLock(tx, vetLockId) : false;
        const fields = buildFields ? await buildFields(current, { tx, locked }) : {};
        const row = await models.bookings.transition(tx, id, { from: current.status, to, fields });
        if (row && models.audit && typeof models.audit.log === 'function') {
          await models.audit.log({ actorUserId, action, targetType: 'booking', targetId: id, detail: null }, tx);
        }
        if (row && durableNotifications) await this._emitProviderTransition(to, id, actorUserId, tx);
        return row;
      });
      if (!updated) {
        throw conflict('Trạng thái lịch hẹn đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
      }

      await this._emitProviderTransition(to, id, actorUserId, null, durableNotifications);

      return this._withAwaitingClose(await models.bookings.getByIdForProvider(id, providerId, this._today()));
    },

    /** confirmed -> khách (+ bác sĩ gắn); completed -> khách; cancelled -> khách (+ bác sĩ gắn); no_show -> không phát. */
    async _emitProviderTransition(to, id, actorUserId, tx = null, mailOnly = false) {
      const withVet = (ctx) => [
        { audience: 'customer', userIds: [ctx.ownerId] },
        ...(ctx.vetId ? [{ audience: 'vet', userIds: [ctx.vetId] }] : [])
      ];
      if (to === 'confirmed') {
        await this._emit(NT.BOOKING_CONFIRMED, id, withVet, { actorUserId, tx, mailOnly, dedupeKey: (ctx) => ctx.transferCount ? `booking:${id}:confirmed:${ctx.transferCount}` : `booking:${id}:confirmed`, email: 'bookingConfirmed' });
      } else if (to === 'completed') {
        await this._emit(NT.BOOKING_COMPLETED, id, (ctx) => [{ audience: 'customer', userIds: [ctx.ownerId] }], { actorUserId, tx, mailOnly, dedupeKey: `booking:${id}:completed` });
      } else if (to === 'cancelled') {
        await this._emit(NT.BOOKING_CANCELLED_BY_PROVIDER, id, withVet, { actorUserId, tx, mailOnly, dedupeKey: `booking:${id}:cancelled_by_provider`, email: 'bookingCancelled' });
      }
    },

    /**
     * Xác nhận lịch. Kết quả có thêm `vetAutoAssign` (R1):
     *  - 'assigned'      : đã tự gán đúng bác sĩ khách đề nghị;
     *  - 'not_requested' : khách không đề nghị bác sĩ / lịch đã có bác sĩ / dịch vụ không cần bác sĩ;
     *  - 'unavailable'   : có đề nghị nhưng không gán được vì lý do nghiệp vụ (bác sĩ bận/vắng/hết CCHN/không khả dụng,
     *                      hoặc khóa bác sĩ đang bận) — xác nhận VẪN thành công;
     *  - 'failed'        : lỗi lạ khi tự gán — xác nhận VẪN thành công, chỉ ghi `logger.warn` kèm mã lỗi.
     */
    async confirmByProvider(providerId, actorUserId, id) {
      let vetAutoAssign = 'not_requested';
      const requestedVetId = (b) => {
        const prefId = b.preferredVet && b.preferredVet.id;
        // F-6: dữ liệu cũ có thể gắn PreferredVetId vào lịch grooming/hotel => không tự gán bác sĩ cho lịch đó.
        return prefId && !b.vet && !isNonVetCategory(b.serviceCategory) ? prefId : null;
      };
      const result = await this._transitionProvider({
        providerId,
        actorUserId,
        id,
        to: 'confirmed',
        checkRecord: async (_b, tx) => { await paymentService?.assertDepositPaid(id, tx); },
        action: 'booking_confirm',
        checkTiming: async (b, tx) => {
          if (expiryReason(b, clock(), expiryPolicy)) throw conflict('Lịch đã quá hạn xác nhận.', undefined, 'booking_expired');
          const facility = toScheduleCheck(await models.schedule.getForProvider(providerId, b.date, tx));
          if (b.checkoutDate) {const checkout=toScheduleCheck(await models.schedule.getForProvider(providerId,b.checkoutDate,tx));if (!TIME_SLOTS.some(t=>isSlotOpen(checkout,b.checkoutDate,t))) throw conflict('Cơ sở không mở cửa ngày trả.',undefined,'slot_closed');}
          if (!isSlotOpen(facility, b.date, b.time)) throw conflict('Cơ sở không mở cửa vào khung hẹn. Vui lòng điều phối lại.', null, 'slot_closed');
          if (minutesUntil(b.date, b.time, clock, config.timezone) <= 0) {
            throw conflict('Khung giờ hẹn đã qua, không thể xác nhận.', undefined, 'slot_passed');
          }
        },
        lockVetOf: requestedVetId,
        buildFields: async (b, { tx, locked } = {}) => {
          const fields = { confirmedAt: clock().toISOString() };
          const prefId = requestedVetId(b);
          vetAutoAssign = 'not_requested';
          if (autoAllocate && b.serviceCategory === 'medical') {
            const sched = toScheduleCheck(await models.schedule.getForProvider(providerId, b.date, tx));
            const eligibleVetIds = await this._eligibleVetIds(providerId, b.date, b.time, sched, tx);
            const pool = await models.bookings.allocationPool({providerId, date:b.date, time:b.time, eligibleVetIds, excludeId:id, slotMinutes, travelMinutes, tx});
            const held = b.vet?.id || prefId || null;
            const chosen = chooseVet(pool, Number(b.durationMinutes), slotMinutes, held);
            if (!chosen) throw conflict('Không có bác sĩ khả dụng. Hãy điều phối bác sĩ hoặc đổi lịch trước khi xác nhận.', undefined, 'no_vet_capacity');
            if (held === prefId && prefId && !locked) throw busyRetry();
            fields.vetId = chosen;
            vetAutoAssign = 'assigned';
            return fields;
          }
          if (!prefId) return fields;
          if (!locked) { vetAutoAssign = 'unavailable'; return fields; }
          vetAutoAssign = 'unavailable';
          try {
            // Tuần tự (không Promise.all): các truy vấn dùng chung một transaction/kết nối.
            // SLOT-B: khóa khung (bác sĩ → quỹ chung → làn dịch vụ) rồi kiểm làn bác sĩ THEO PHÚT, loại chính lịch này khỏi tổng.
            // Không vừa (hoặc khóa khung hết hạn) → 'unavailable': xác nhận vẫn thành công như R1.
            const lane = await models.bookings.ensureVetLane(tx, { bookingId: id, vetId: prefId, slotMinutes, travelMinutes });
            const rawSchedule = await models.schedule.getForProvider(providerId, b.date, tx);
            const vetAvail = await models.vetSchedule.getVetAvailabilityData(prefId, providerId, b.date, tx);
            const conflictSlot = !lane.ok;
            const prefVet = await models.users.findById(prefId);
            const sched = toScheduleCheck(rawSchedule);
            if (
              vetAvail && !conflictSlot &&
              !(prefVet && isExpiredAt(prefVet.orgLicenseExpiresOn, b.date)) &&
              isVetSlotOpen({ facilitySchedule: sched, ...vetAvail }, b.date, b.time)
            ) {
              fields.vetId = prefId;
              vetAutoAssign = 'assigned';
            }
          } catch (e) {
            // Deadlock (1205) phải nổi lên để db.transaction chạy lại; mọi lỗi khác KHÔNG được làm hỏng xác nhận.
            if (isDeadlockError(e)) throw e;
            delete fields.vetId;
            if (e instanceof AppError) {
              vetAutoAssign = 'unavailable';
            } else {
              vetAutoAssign = 'failed';
              // Chỉ mã lỗi — không tham số, không nội dung (quy tắc 14b).
              logger?.warn?.('[booking] auto_assign_failed', { code: safeErrorCode(e) });
            }
          }
          return fields;
        }
      });
      return { ...result, vetAutoAssign };
    },

    async completeByProvider(providerId, actorUserId, id) {
      if ((await models.care?.state(id))?.providerId === providerId) await assertCheckedIn(models, config, id);
      const result = await this._completeByProvider(providerId, actorUserId, id);
      await paymentService?.settleQuietly(id);
      await paymentService?.remindDue(id);
      return result;
    },

    async _completeByProvider(providerId, actorUserId, id) {
      return this._transitionProvider({
        providerId,
        actorUserId,
        id,
        to: 'completed',
        action: 'booking_complete',
        checkTiming: async (b, tx) => {
          if (b.checkoutDate && this._today() < b.checkoutDate) throw conflict('Chưa đến ngày trả thú cưng.', undefined, 'too_early');
          if (await isBeforeVisit(models, config, clock, b, tx)) {
            throw conflict('Chưa đến giờ hẹn, chưa thể hoàn tất.', undefined, 'too_early');
          }
          // Lưu trú theo giờ: chỉ hoàn tất khi đã tới giờ trả thú cưng.
          const endTime = b.stayHours ? hourlyEndTime(b.time, b.stayHours) : null;
          if (endTime && minutesUntil(b.date, endTime, clock, config.timezone) > 0) {
            throw conflict(`Chưa đến giờ trả thú cưng (${endTime}).`, undefined, 'too_early');
          }
        },
        // Lịch khám phải có bệnh án trước khi hoàn tất.
        checkRecord: async (b, tx) => {
          if (b.serviceCategory === 'medical' && !(await models.health.getMedicalRecordByBooking(b.id, tx))) {
            throw conflict('Lịch khám chưa có bệnh án. Bác sĩ cần ghi bệnh án trước khi hoàn tất.', undefined, 'record_required');
          }
        },
        buildFields: () => ({ completedAt: clock().toISOString() })
      });
    },

    // Trang cơ sở/bác sĩ: thêm cờ `awaitingClose` và (R3) `expiresAt` (null khi không còn `pending`).
    _withAwaitingClose(item) {
      if (!item) return item;
      return {
        ...item,
        awaitingClose: isAwaitingClose({ status: item.status, date: item.checkoutDate || item.date, time: item.checkoutDate ? '00:00' : item.time }, clock, config.timezone),
        expiresAt: expiresAt(item, expiryPolicy)
      };
    },

    /** R3: thêm `expiresAt` (ISO, hạn cơ sở phải xác nhận) vào DTO lịch của khách; null khi không phải `pending`. */
    _withExpiry(item) {
      if (!item) return item;
      return { ...item, expiresAt: expiresAt(item, expiryPolicy) };
    },

    /**
     * R3: tự hủy các lịch `pending` quá hạn xác nhận (job nền gọi định kỳ; nhiều instance chạy cùng lúc vẫn an toàn).
     * Vòng lọc thô bằng MỘT truy vấn có chỉ mục, rồi mỗi lịch một transaction riêng (khóa dòng + kiểm lại `pending` + `expiryReason`).
     * Lỗi của một lịch KHÔNG chặn các lịch khác (đếm vào `skipped`, log chỉ mã lỗi). Thông báo phát SAU commit, best-effort.
     * @returns {Promise<{checked:number, expired:number, skipped:number}>}
     */
    async expirePending({ limit = EXPIRE_DEFAULT_LIMIT } = {}) {
      const max = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, EXPIRE_MAX_LIMIT) : EXPIRE_DEFAULT_LIMIT;
      const now = clock();
      const ids = await models.bookings.listPendingExpiryCandidates({ ...candidateWindow(now, expiryPolicy), limit: max });
      const result = { checked: ids.length, expired: 0, skipped: 0 };
      const expiredIds = [];
      for (const id of ids) {
        try {
          const res = await models.bookings.expirePendingOne(id, {
            cancelledAt: now.toISOString(),
            cancelReason: PENDING_EXPIRED_REASON,
            decide: (row) => expiryReason(row, now, expiryPolicy),
            afterWrite: durableNotifications ? (tx) => this._emitExpired(id, tx) : null
          });
          if (res && res.ok) {
            result.expired += 1;
            expiredIds.push(id);
          } else {
            result.skipped += 1;
          }
        } catch (e) {
          result.skipped += 1;
          logger?.warn?.('[booking] expire_pending_failed', { code: safeErrorCode(e) });
        }
      }
      if (!durableNotifications) for (const id of expiredIds) await this._emitExpired(id);
      for (const id of expiredIds) await paymentService?.settleQuietly(id);
      return result;
    },

    /**
     * R4: nhắc lịch `confirmed` còn <= reminderLeadHours giờ và > reminderMinMinutes phút tới giờ hẹn, MỖI LỊCH MỘT LẦN
     * (job nền gọi định kỳ; nhiều instance/chạy song song vẫn an toàn nhờ cờ `ReminderSentAt` chiếm trong transaction).
     * Vòng lọc thô bằng MỘT truy vấn có chỉ mục, rồi mỗi lịch một transaction riêng (khóa dòng + kiểm lại `isReminderDue`).
     * Thông báo/email phát SAU commit, best-effort: lỗi phát KHÔNG làm mất dấu đã nhắc (chấp nhận mất một lần nhắc còn hơn
     * nhắc trùng). Lỗi của một lịch KHÔNG chặn các lịch khác (đếm vào `skipped`, log chỉ mã lỗi).
     * Người nhận: khách (kèm số điện thoại công khai của cơ sở nếu có) + bác sĩ được gắn; tài khoản đã bị khóa không nhận.
     * @returns {Promise<{checked:number, reminded:number, skipped:number}>}
     */
    async sendDueReminders({ limit = REMINDER_DEFAULT_LIMIT } = {}) {
      const max = Number.isInteger(limit) && limit >= 1 ? Math.min(limit, REMINDER_MAX_LIMIT) : REMINDER_DEFAULT_LIMIT;
      const now = clock();
      const ids = await models.bookings.listReminderCandidates({ ...reminderRules.candidateWindow(now, reminderPolicy), limit: max });
      const result = { checked: ids.length, reminded: 0, skipped: 0 };
      const claimed = [];
      for (const id of ids) {
        try {
          const res = await models.bookings.claimReminderOne(id, {
            sentAt: now.toISOString(),
            decide: (row) => reminderRules.isReminderDue(row, now, reminderPolicy),
            afterWrite: durableNotifications ? (tx) => this._emitReminder(id, tx) : null
          });
          if (res && res.ok) {
            result.reminded += 1;
            claimed.push(id);
          } else {
            result.skipped += 1;
          }
        } catch (e) {
          result.skipped += 1;
          logger?.warn?.('[booking] send_reminder_failed', { code: safeErrorCode(e) });
        }
      }
      for (const id of claimed) await this._emitReminder(id, null, durableNotifications);
      return result;
    },

    async completeByVet(vetUser, id) {
      const result = await this._completeByVet(vetUser, id);
      await paymentService?.settleQuietly(id);
      await paymentService?.remindDue(id);
      return result;
    },

    async _completeByVet(vetUser, id) {
      const completedAt = clock().toISOString();
      await models.transaction(async (tx) => {
        if (!(await models.schedule.acquireIntegrityLock(tx))) throw busyRetry();
        const b = await models.bookings.getForVet(id, vetUser.id, tx);
        if (!b) throw notFound('Không tìm thấy lịch hẹn này.');
        if (!(await models.bookings.isFacilityActive(b.providerId, tx, {lock:true}))) throw conflict('Cơ sở đang tạm khóa.', undefined, 'facility_inactive');
        await assertCheckedIn(models, config, id, tx);
        if (b.status === 'pending') throw conflict('Lịch chưa được cơ sở xác nhận.', undefined, 'invalid_transition');
        assertTransition(b.status, 'completed');
        if (await isBeforeVisit(models, config, clock, b, tx)) throw conflict('Chưa đến giờ dự kiến, chưa thể hoàn tất.', undefined, 'too_early');
        const recorded = b.serviceCategory === 'medical'
          ? await models.health.getMedicalRecordByBooking(id, tx)
          : await models.health.hasClinicalRecord(id, tx);
        if (!recorded) {
          throw conflict('Vui lòng ghi bệnh án trước khi hoàn tất lịch khám.', undefined, 'record_required');
        }
        const transitioned = await models.bookings.transition(tx, id, {
          from: 'confirmed',
          to: 'completed',
          fields: { completedAt }
        });
        if (!transitioned) {
          throw conflict('Trạng thái lịch hẹn đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
        }
        await models.audit.log({
          actorUserId: vetUser.id,
          action: 'booking_complete',
          targetType: 'booking',
          targetId: id,
          detail: JSON.stringify({ by: 'vet' })
        }, tx);
        if (durableNotifications) await this._emitProviderTransition('completed', id, vetUser.id, tx);
      });
      if (!durableNotifications) await this._emitProviderTransition('completed', id, vetUser.id);
      const updated = await models.bookings.getForVet(id, vetUser.id);
      return this._withAwaitingClose(updated);
    },

    async noShowByProvider(providerId, actorUserId, id) {
      if ((await models.care?.state(id))?.providerId === providerId) await assertNotCheckedIn(models, id, 'Khách đã đến nên không ghi vắng mặt được.');
      const result = await this._noShowByProvider(providerId, actorUserId, id);
      await paymentService?.settleQuietly(id);
      return result;
    },

    async _noShowByProvider(providerId, actorUserId, id) {
      return this._transitionProvider({
        providerId,
        actorUserId,
        id,
        to: 'no_show',
        action: 'booking_no_show',
        checkTiming: async (b, tx) => {
          if (await models.health.hasClinicalRecord(b.id, tx)) throw conflict('Lịch đã có bệnh án, không thể ghi nhận vắng mặt.', undefined, 'already_recorded');
          if (minutesUntil(b.date, b.etaTime || b.time, clock, config.timezone) > 0) {
            throw conflict('Chưa đến giờ hẹn, chưa thể ghi nhận vắng mặt.', undefined, 'too_early');
          }
        },
        buildFields: () => ({ noShowAt: clock().toISOString() })
      });
    },

    async cancelByProvider(providerId, actorUserId, id, input = {}) {
      const result = await this._cancelByProvider(providerId, actorUserId, id, input);
      await paymentService?.settleQuietly(id);
      return result;
    },

    async _cancelByProvider(providerId, actorUserId, id, input = {}) {
      if (!input || typeof input.reason !== 'string') {
        throw validation('Vui lòng nhập lý do hủy (3–300 ký tự).', { reason: 'Vui lòng nhập lý do hủy (3–300 ký tự).' });
      }
      const trimmed = input.reason.trim();
      if (trimmed.length < 3 || trimmed.length > 300) {
        throw validation('Lý do hủy phải từ 3 đến 300 ký tự.', { reason: 'Lý do hủy phải từ 3 đến 300 ký tự.' });
      }

      return this._transitionProvider({
        providerId,
        actorUserId,
        id,
        to: 'cancelled',
        action: 'booking_cancel_provider',
        buildFields: () => ({
          cancelledAt: clock().toISOString(),
          cancelledBy: 'provider',
          cancelReason: trimmed
        })
      });
    },

    /**
     * F-6: màn thẩm định sức khỏe trước tắm/spa & lưu trú — CHỈ cơ sở sở hữu lịch (lịch của cơ sở khác => 404).
     * Lịch không còn pending/confirmed hoặc không thuộc grooming/hotel => 409 `not_applicable`.
     * Không ghi audit (thao tác đọc). Chỉ trả đúng các trường được phép (không cân nặng, bệnh án, SĐT/email chủ).
     */
    async healthScreening(providerId, id) {
      if (!providerId) throw notFound('Không tìm thấy cơ sở.');
      if (!isUuid(id)) throw notFound('Không tìm thấy lịch hẹn này.');
      const ctx = await models.bookings.getHealthScreeningContext(id, providerId);
      if (!ctx) throw notFound('Không tìm thấy lịch hẹn này.');
      if (!['pending', 'confirmed'].includes(ctx.status) || !['grooming', 'hotel'].includes(ctx.category)) {
        throw conflict('Lịch hẹn này không cần thẩm định sức khỏe.', undefined, 'not_applicable');
      }
      let vaccinations = [];
      let hasOverdueVaccine = false;
      if (ctx.petId) {
        const rows = await models.health.listVaccinations(ctx.petId);
        // TÁI DÙNG luật hiện có (liều mới nhất của mỗi vaccine mới được đánh giá hạn).
        const ev = evaluateVaccinations(rows, this._today());
        hasOverdueVaccine = ev.summary.overdue > 0;
        vaccinations = ev.list.slice(0, VACCINATION_LIMIT).map((v) => ({
          vaccineName: v.vaccineName,
          administeredOn: v.administeredOn,
          nextDueOn: v.nextDueOn,
          status: v.status,
          source: v.source
        }));
      }
      return {
        bookingId: ctx.bookingId,
        healthDeclaration: ctx.healthDeclaration,
        healthDeclaredAt: ctx.healthDeclaredAt,
        healthNotes: ctx.healthNotes,
        pet: ctx.petId ? { id: ctx.petId, name: ctx.petName, species: ctx.petSpecies } : null,
        vaccinations,
        hasOverdueVaccine
      };
    },

    /**
     * SLOT-B Việc 3b — MỌI bác sĩ đủ điều kiện nhận khung của lịch (liên kết active, lịch làm việc mở khung, không vắng/khóa khung,
     * CCHN còn hạn vào ngày hẹn) kèm số phút còn lại thực tế trên TOÀN hệ thống. Lịch đang do chính bác sĩ đó giữ không bị trừ hai lần.
     * Chỉ lịch `medical` còn `pending`/`confirmed` (khác → 409 `not_applicable`). Một truy vấn gom theo lô cho tất cả bác sĩ.
     * Danh sách chỉ mang tính tham khảo: `PATCH /bookings/:id/vet` vẫn là cổng cuối (kiểm lại dưới khóa bác sĩ).
     */
    async assignableVets(providerId, id) {
      await this._requireActiveFacility(providerId);
      const b = await models.bookings.getByIdForProvider(id, providerId, this._today());
      if (!b) throw notFound('Không tìm thấy lịch hẹn này.');
      if (b.serviceCategory !== 'medical' || !['pending', 'confirmed'].includes(b.status)) {
        throw conflict('Chỉ lịch khám còn chờ hoặc đã xác nhận mới có danh sách bác sĩ để gán.', undefined, 'not_applicable');
      }
      const rawSchedule = await models.schedule.getForProvider(providerId, b.date);
      const sched = toScheduleCheck(rawSchedule);
      const vets = (await models.vetSchedule.listActiveVetsForProvider(providerId, b.date))
        .filter((v) => isVetSlotOpen({ facilitySchedule: sched, vetCustom: v.vetCustom, vetWeekSlots: v.vetWeekSlots, vetAbsences: v.vetAbsences }, b.date, b.time));
      const used = await models.bookings.vetUsedBySlot(vets.map((v) => v.vetId), b.date, providerId, {slotMinutes, travelMinutes, excludeId: id});
      const duration = Number(b.durationMinutes) || 0;
      return vets
        .map((v) => {
          const key = String(v.vetId).toLowerCase();
          const others = ((used.get(key) || {})[b.time] || 0);
          const remainingMinutes = Math.max(0, slotMinutes - Math.max(0, others));
          return { vetId: v.vetId, fullName: v.fullName, remainingMinutes, canAssign: remainingMinutes >= duration };
        })
        .sort((a, c) => Number(c.canAssign) - Number(a.canAssign) || c.remainingMinutes - a.remainingMinutes || String(a.fullName).localeCompare(String(c.fullName)) || String(a.vetId).localeCompare(String(c.vetId)));
    },

    async assignVet(providerId, actorUserId, id, input = {}) {
      await this._requireActiveFacility(providerId);
      let b = await models.bookings.getByIdForProvider(id, providerId, this._today());
      if (!b) throw notFound('Không tìm thấy lịch hẹn này.');

      if (!['pending', 'confirmed'].includes(b.status)) {
        throw conflict('Chỉ có thể gán bác sĩ cho lịch hẹn đang chờ hoặc đã xác nhận.', undefined, 'invalid_transition');
      }

      const vetId = typeof input?.vetId==='string' ? input.vetId.toLowerCase() : input?.vetId;
      if (vetId !== null && (typeof vetId !== 'string' || !isUuid(vetId))) {
        throw validation('Bác sĩ không hợp lệ.', { vetId: 'Bác sĩ không hợp lệ.' });
      }

      // F-6: chỉ chặn việc GÁN bác sĩ; gỡ bác sĩ (vetId: null) luôn được phép.
      if (vetId !== null && isNonVetCategory(b.serviceCategory)) throw vetNotApplicable('vetId');

      // R1: gán bác sĩ chạy trong MỘT transaction — khóa bác sĩ TRƯỚC, đọc lại lịch bác sĩ SAU khi có khóa, rồi mới
      // UPDLOCK hàng lịch (trong `transition`). Gỡ bác sĩ không cần khóa (không chiếm thêm khung giờ nào).
      const updated = await models.transaction(async (tx) => {
        if (!(await models.schedule.acquireIntegrityLock(tx))) throw busyRetry();
        if (!(await models.bookings.isFacilityActive(providerId, tx, {lock:true}))) throw conflict('Cơ sở đang tạm khóa.', undefined, 'facility_inactive');
        b = await models.bookings.getByIdForProvider(id, providerId, this._today(), tx);
        if (!b) throw notFound('Không tìm thấy lịch hẹn này.');
        if (!['pending','confirmed'].includes(b.status)) throw conflict('Trạng thái lịch hẹn đã thay đổi.', undefined, 'invalid_transition');
        if (vetId !== null && isNonVetCategory(b.serviceCategory)) throw vetNotApplicable('vetId');
        if (autoAllocate && b.serviceCategory==='medical' && vetId===null) throw conflict('Lịch khám phải có bác sĩ giữ chỗ. Hãy chọn bác sĩ khác hoặc đổi/hủy lịch.',undefined,'vet_required');
        if (vetId !== null) {
          // Khóa theo THỨ TỰ id đã sắp xếp khi đụng hai bác sĩ (bác sĩ mới + bác sĩ đang giữ chỗ), để hai thao tác chéo nhau không deadlock.
          const held = (b.vet && b.vet.id) || (b.preferredVet && b.preferredVet.id) || null;
          const lockIds = [...new Set([vetId, held].filter(Boolean).map((x) => String(x).toLowerCase()))].sort();
          for (const lockId of lockIds) {
            if (!(await models.bookings.acquireVetLock(tx, lockId))) throw busyRetry();
          }
          const vetUser = await models.users.findById(vetId);
          if (vetUser && isExpiredAt(vetUser.orgLicenseExpiresOn, b.date)) {
            throw new AppError(422, 'license_expired', 'Chứng chỉ hành nghề của bác sĩ đã hết hạn vào ngày hẹn.', { vetId: 'Chứng chỉ hành nghề đã hết hạn.' });
          }
          const vetAvail = await models.vetSchedule.getVetAvailabilityData(vetId, providerId, b.date, tx);
          if (!vetAvail) {
            throw validation('Bác sĩ không thuộc cơ sở hoặc chưa được kích hoạt.', { vetId: 'Bác sĩ không thuộc cơ sở hoặc chưa được kích hoạt.' });
          }
          const rawSchedule = await models.schedule.getForProvider(providerId, b.date, tx);
          const sched = toScheduleCheck(rawSchedule);
          if (!isVetSlotOpen({ facilitySchedule: sched, ...vetAvail }, b.date, b.time)) {
            throw conflict('Bác sĩ không làm việc vào khung giờ này.', { vetId: 'Bác sĩ không khả dụng.' }, 'vet_unavailable');
          }
          // SLOT-B: làn bác sĩ theo phút (loại chính lịch này → gán lại đúng bác sĩ hiện tại là idempotent).
          const lane = await models.bookings.ensureVetLane(tx, { bookingId: id, vetId, slotMinutes, travelMinutes });
          if (autoAllocate && b.serviceCategory === 'medical') {
            const eligibleVetIds = await this._eligibleVetIds(providerId, b.date, b.time, sched, tx);
            const pool = await models.bookings.allocationPool({providerId,date:b.date,time:b.time,eligibleVetIds,excludeId:id,slotMinutes,travelMinutes,tx});
            if (!chooseVet(pool, Number(b.durationMinutes), slotMinutes, vetId)) throw conflict(VET_SLOT_FULL_MSG, {vetId:'Bác sĩ đã bận.'}, 'vet_slot_taken');
          }
          if (!lane.ok) {
            if (lane.reason === 'busy') throw busyRetry();
            throw conflict(VET_SLOT_FULL_MSG, { vetId: 'Bác sĩ đã kín khung giờ này.' }, 'vet_slot_taken');
          }
        }

        if (b.vet && b.vet.id !== vetId) {
          const hasMr = await models.health.hasClinicalRecord(id, tx);
          if (hasMr) {
            throw conflict('Bác sĩ hiện tại đã ghi bệnh án cho lịch hẹn này, không thể đổi.', undefined, 'already_recorded');
          }
        }

        const row = await models.bookings.transition(tx, id, {
          from: b.status,
          to: b.status,
          fields: { vetId }
        });
        if (!row) {
          throw conflict('Trạng thái lịch hẹn đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
        }

        if (models.audit && typeof models.audit.log === 'function') {
          await models.audit.log({
            actorUserId,
            action: 'booking_assign_vet',
            targetType: 'booking',
            targetId: id,
            detail: null
          }, tx);
        }
        if (durableNotifications) await this._emitVetChange(id, actorUserId, b.vet?.id, vetId, tx);
        return row;
      });
      if (!updated) throw conflict('Trạng thái lịch hẹn đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');

      if (!durableNotifications) await this._emitVetChange(id, actorUserId, b.vet?.id, vetId);

      return this._withAwaitingClose(await models.bookings.getByIdForProvider(id, providerId, this._today()));
    }
  };
}

module.exports = { createBookingService };
