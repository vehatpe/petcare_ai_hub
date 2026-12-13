'use strict';
const crypto = require('node:crypto');
const { validation, notFound, conflict, AppError } = require('../utils/errors');
const { validateBooking, validateHealthDeclaration, isUuid } = require('../utils/validators');
const { TIME_SLOTS } = require('../utils/time-slots');
const { evaluateVaccinations } = require('../utils/health');
const { nowInTz, isValidYmd } = require('../utils/time');
const { isWithinReviewWindow } = require('../utils/reviews');
const { isSlotOpen, toScheduleCheck } = require('../utils/schedule');
const { isVetSlotOpen, isNonVetCategory } = require('../utils/vet-availability');
const { isExpiredAt } = require('../utils/vet-license');
const { parsePagination, buildMeta } = require('../utils/pagination');
const { assertTransition, minutesUntil, isAwaitingClose, TERMINAL_STATUSES, VALID_BOOKING_STATUSES } = require('../utils/booking-state');
const { policyFromConfig, expiryReason, expiresAt, candidateWindow } = require('../utils/booking-expiry');
const reminderRules = require('../utils/booking-reminder');
const { formatWhen, NOTIFICATION_TYPES: NT } = require('../utils/notification-types');
const { createSafeMail } = require('../utils/safe-mail');
const emailTemplates = require('../utils/email-templates');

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

function createBookingService({ models, config, clock = () => new Date(), notificationService, logger = null, mailer = null }) {
  // F6-B: thông báo là ghi nhận phụ. Thiếu service (test cũ không truyền) -> no-op, không làm vỡ gì.
  const notifier = notificationService && typeof notificationService.notify === 'function' ? notificationService : null;
  const safeMail = createSafeMail({ mailer, logger });
  // SLOT-B: ngân sách phút của một làn trong một khung (mặc định 90 khi cấu hình thiếu, như loadConfig).
  const slotMinutes = Number.isInteger(config?.booking?.slotMinutes) ? config.booking.slotMinutes : 90;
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
        items: rows.map((b) => ({
          ...b,
          expiresAt: expiresAt(b, expiryPolicy),
          cancelWindowHours,
          canReview: b.status === 'completed'
            && !b.review
            && !b.providerIsSample
            && Boolean(b.providerId)
            && isWithinReviewWindow(b.date, now.date)
        })),
        meta: buildMeta({ page, limit, total })
      };
    },

    async create(ownerId, input) {
      const now = nowInTz(clock(), config.timezone);
      const { errors, value } = validateBooking(input || {}, now);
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
        if (!isVetSlotOpen({ facilitySchedule: sched, ...vetAvail }, value.date, value.time)) {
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
        serviceName: service.name,
        providerName: `${service.providerName} (${service.providerArea})`,
        priceVnd: service.priceVnd,
        date: value.date,
        time: value.time,
        notes: value.notes,
        healthDeclaration: health.value.healthDeclaration,
        healthNotes: health.value.healthNotes,
        healthDeclaredAt: health.value.healthDeclaration ? clock().toISOString() : null,
        status: 'pending',
        createdAt: clock().toISOString()
      };
      // SLOT-B: lịch khám KHÔNG chọn bác sĩ ("cơ sở tự sắp xếp") được kiểm theo quỹ phút chung của các bác sĩ đủ điều kiện.
      const eligibleVetIds = service.category === 'medical' && !preferredVetId && !service.providerIsSample
        ? await this._eligibleVetIds(service.providerId, value.date, value.time, sched)
        : [];
      const res = await models.bookings.create(booking, { vetGuard, eligibleVetIds, slotMinutes });
      if (!res.ok) {
        if (res.reason === 'busy') throw busyRetry();
        if (res.reason === 'vet_slot_taken') {
          throw conflict(VET_SLOT_FULL_MSG, { preferredVetId: 'Bác sĩ đã bận.' }, 'vet_slot_taken');
        }
        if (res.reason === 'pet_clash') {
          const msg = `${pet.name} đã có lịch hẹn vào khung giờ này. Vui lòng chọn giờ khác.`;
          throw conflict(msg, { time: msg });
        }
        const msg = 'Khung giờ này đã đủ chỗ. Vui lòng chọn khung giờ khác.';
        throw conflict(msg, { time: msg });
      }
      await this._emit(NT.BOOKING_CREATED, res.booking.id, async (ctx) => [
        { audience: 'provider', userIds: await this._providerUsers(ctx.providerId) },
        ...(ctx.vetId ? [{ audience: 'vet', userIds: [ctx.vetId] }] : [])
      ], { actorUserId: ownerId, dedupeKey: `booking:${res.booking.id}:created` });
      return this._withExpiry(res.booking);
    },

    async cancel(actor, id, input = {}) {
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
            cancelledBy: 'customer',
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
        return row;
      });

      await this._emit(NT.BOOKING_CANCELLED_BY_CUSTOMER, id, async (ctx) => [
        { audience: 'provider', userIds: await this._providerUsers(ctx.providerId) },
        ...(ctx.vetId ? [{ audience: 'vet', userIds: [ctx.vetId] }] : [])
      ], { actorUserId: ownerId, dedupeKey: `booking:${id}:cancelled_by_customer` });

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

    async transferBranch(ownerId, id, input) {
      const body = input && typeof input === 'object' ? input : {};
      const now = nowInTz(clock(), config.timezone);
      const errors = {};
      const serviceId = typeof body.serviceId === 'string' ? body.serviceId.trim() : '';
      if (!SERVICE_ID_RE.test(serviceId)) errors.serviceId = 'Vui lòng chọn dịch vụ tại chi nhánh mới.';
      const date = typeof body.date === 'string' ? body.date : '';
      if (!isValidYmd(date)) errors.date = 'Vui lòng chọn ngày hẹn hợp lệ.';
      else if (date < now.date) errors.date = 'Không thể chuyển lịch sang ngày đã qua.';
      const time = typeof body.time === 'string' ? body.time : '';
      if (!TIME_SLOTS.includes(time)) errors.time = 'Vui lòng chọn một khung giờ có sẵn.';
      else if (!errors.date && date === now.date && time <= now.time) errors.time = 'Khung giờ này đã qua. Vui lòng chọn giờ khác.';
      let preferredVetId = null;
      if (body.preferredVetId !== undefined && body.preferredVetId !== null && body.preferredVetId !== '') {
        if (typeof body.preferredVetId !== 'string' || !isUuid(body.preferredVetId)) errors.preferredVetId = 'Mã bác sĩ không hợp lệ.';
        else preferredVetId = body.preferredVetId.trim().toLowerCase();
      }
      if (Object.keys(errors).length) throw validation('Vui lòng kiểm tra lại các trường được đánh dấu.', errors);

      // Mọi kiểm tra nghiệp vụ chạy trong transaction (sau khi khóa hàng lịch); ném AppError TRƯỚC khi ghi.
      const guard = async ({ ctx, target, tx }) => {
        const reason = this._transferReason(ctx);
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
        if (target.providerId === ctx.providerId) {
          throw validation('Không thể chuyển sang chính cơ sở hiện tại.', { serviceId: 'Không thể chuyển sang chính cơ sở hiện tại.' });
        }
        if (target.rootId !== ctx.rootId) {
          throw validation('Chi nhánh không cùng chuỗi.', { serviceId: 'Chi nhánh không cùng chuỗi.' });
        }
        if (target.category !== ctx.category) {
          throw validation('Dịch vụ không tương đương.', { serviceId: 'Dịch vụ không tương đương.' });
        }
        const rawSchedule = await models.schedule.getForProvider(target.providerId, date);
        const sched = toScheduleCheck(rawSchedule);
        if (!isSlotOpen(sched, date, time)) {
          const msg = sched.daysOffSet.has(date)
            ? 'Cơ sở nghỉ vào ngày này. Vui lòng chọn ngày khác.'
            : 'Cơ sở không nhận lịch vào ngày/khung giờ này. Vui lòng chọn khung giờ khác.';
          throw conflict(msg, { time: 'Cơ sở không nhận lịch vào ngày/khung giờ này. Vui lòng chọn khung giờ khác.' }, 'slot_closed');
        }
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
        time,
        preferredVetId,
        guard,
        // Chỉ mã cơ sở (≤ 50 ký tự mỗi mã) — không ghi ghi chú, tên thú cưng hay giá.
        auditDetail: ({ ctx, target }) => JSON.stringify({ from: ctx.providerId, to: target.providerId }),
        // SLOT-B: kiểm phút theo thời lượng dịch vụ ĐÍCH; khi không chọn bác sĩ thì theo quỹ chung bác sĩ của cơ sở đích.
        slotMinutes,
        eligibleVetIdsFor: async ({ target }) => {
          if (target.providerIsSample) return [];
          const raw = await models.schedule.getForProvider(target.providerId, date);
          return this._eligibleVetIds(target.providerId, date, time, toScheduleCheck(raw));
        }
      });
      if (!res.ok) {
        if (res.reason === 'busy') throw busyRetry();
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
      const fromProviderId = res.booking.transferredFrom && res.booking.transferredFrom.providerId;
      await this._emit(NT.BOOKING_TRANSFERRED, id, async (ctx) => [
        { audience: 'provider', userIds: await this._providerUsers(ctx.providerId) },
        ...(fromProviderId && fromProviderId !== ctx.providerId ? [{ audience: 'provider', userIds: await this._providerUsers(fromProviderId) }] : [])
      ], {
        actorUserId: ownerId,
        dedupeKey: `booking:${id}:transferred:${res.booking.transferCount}`,
        params: { fromProviderName: res.fromProviderName, toProviderName: res.toProviderName }
      });
      return {
        ...this._withExpiry(res.booking),
        cancelWindowHours,
        canReview: false,
        transfer: { fromProviderName: res.fromProviderName, toProviderName: res.toProviderName }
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
      return { items: items.map((item) => this._withAwaitingClose(item)), summary, meta: buildMeta({ page, limit, total }) };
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
    async _emit(type, bookingId, resolve, { actorUserId = null, dedupeKey, params = {}, email = null, onlyIfStatus = null } = {}) {
      const canNotify = Boolean(notifier && models.notifications);
      const canMail = Boolean(email && safeMail.enabled);
      if (!canNotify && !canMail) return;
      try {
        const ctx = await models.bookings.getNotificationContext(bookingId);
        if (!ctx) return;
        // R4: nhắc lịch chỉ phát khi lịch VẪN ở trạng thái mong đợi (khách/cơ sở có thể vừa hủy sau lúc chiếm cờ nhắc).
        if (onlyIfStatus && ctx.status !== onlyIfStatus) return;
        // R2A: email cho KHÁCH dùng chung ngữ cảnh đã đọc ở trên (không thêm truy vấn). Gửi sau commit, không chờ SMTP.
        if (canMail) this._emailCustomer(email, ctx, actorUserId);
        if (!canNotify) return;
        const groups = await resolve(ctx);
        const base = {
          bookingId: ctx.id,
          serviceName: ctx.serviceName,
          providerName: ctx.providerName || '',
          whenText: formatWhen(ctx.date, ctx.time),
          ...(ctx.petName ? { petName: ctx.petName } : {}),
          ...params
        };
        for (const group of groups || []) {
          const ids = await models.notifications.filterActiveUserIds(group.userIds || []);
          if (!ids.length) continue;
          await notifier.notify(ids, {
            type,
            params: { ...base, ...(group.params || {}), audience: group.audience },
            // R4: khóa chống trùng có thể phụ thuộc ngữ cảnh lịch (vd. số lần chuyển chi nhánh).
            dedupeKey: typeof dedupeKey === 'function' ? dedupeKey(ctx) : dedupeKey
          }, { excludeUserId: actorUserId });
        }
      } catch (_) {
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
    async _eligibleVetIds(providerId, date, time, sched) {
      const vets = await models.vetSchedule.listActiveVetsForProvider(providerId, date);
      return vets
        .filter((v) => isVetSlotOpen({ facilitySchedule: sched, vetCustom: v.vetCustom, vetWeekSlots: v.vetWeekSlots, vetAbsences: v.vetAbsences }, date, time))
        .map((v) => v.vetId);
    },

    _providerUsers(providerId) {
      return providerId && models.notifications ? models.notifications.listUserIdsByProvider(providerId, ['provider']) : [];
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
    async _transitionProvider({ providerId, actorUserId, id, to, checkTiming, buildFields, action, lockVetOf }) {
      await this._requireActiveFacility(providerId);
      const b = await models.bookings.getByIdForProvider(id, providerId, this._today());
      if (!b) throw notFound('Không tìm thấy lịch hẹn này.');

      assertTransition(b.status, to);
      if (checkTiming) checkTiming(b);

      const vetLockId = lockVetOf ? lockVetOf(b) : null;
      let updated;
      if (vetLockId) {
        updated = await models.transaction(async (tx) => {
          const locked = await models.bookings.acquireVetLock(tx, vetLockId);
          const fields = await buildFields(b, { tx, locked });
          const row = await models.bookings.transition(tx, id, { from: b.status, to, fields });
          if (row && models.audit && typeof models.audit.log === 'function') {
            await models.audit.log({ actorUserId, action, targetType: 'booking', targetId: id, detail: null }, tx);
          }
          return row;
        });
      } else {
        const fields = buildFields ? await buildFields(b, {}) : {};
        updated = await models.bookings.transition(null, id, { from: b.status, to, fields });
        if (updated && models.audit && typeof models.audit.log === 'function') {
          await models.audit.log({ actorUserId, action, targetType: 'booking', targetId: id, detail: null });
        }
      }
      if (!updated) {
        throw conflict('Trạng thái lịch hẹn đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');
      }

      await this._emitProviderTransition(to, id, actorUserId);

      return this._withAwaitingClose(await models.bookings.getByIdForProvider(id, providerId, this._today()));
    },

    /** confirmed -> khách (+ bác sĩ gắn); completed -> khách; cancelled -> khách (+ bác sĩ gắn); no_show -> không phát. */
    async _emitProviderTransition(to, id, actorUserId) {
      const withVet = (ctx) => [
        { audience: 'customer', userIds: [ctx.ownerId] },
        ...(ctx.vetId ? [{ audience: 'vet', userIds: [ctx.vetId] }] : [])
      ];
      if (to === 'confirmed') {
        await this._emit(NT.BOOKING_CONFIRMED, id, withVet, { actorUserId, dedupeKey: `booking:${id}:confirmed`, email: 'bookingConfirmed' });
      } else if (to === 'completed') {
        await this._emit(NT.BOOKING_COMPLETED, id, (ctx) => [{ audience: 'customer', userIds: [ctx.ownerId] }], { actorUserId, dedupeKey: `booking:${id}:completed` });
      } else if (to === 'cancelled') {
        await this._emit(NT.BOOKING_CANCELLED_BY_PROVIDER, id, withVet, { actorUserId, dedupeKey: `booking:${id}:cancelled_by_provider`, email: 'bookingCancelled' });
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
        action: 'booking_confirm',
        checkTiming: (b) => {
          if (minutesUntil(b.date, b.time, clock, config.timezone) <= 0) {
            throw conflict('Khung giờ hẹn đã qua, không thể xác nhận.', undefined, 'slot_passed');
          }
        },
        lockVetOf: requestedVetId,
        buildFields: async (b, { tx, locked } = {}) => {
          const fields = { confirmedAt: clock().toISOString() };
          const prefId = requestedVetId(b);
          vetAutoAssign = 'not_requested';
          if (!prefId) return fields;
          if (!locked) { vetAutoAssign = 'unavailable'; return fields; }
          vetAutoAssign = 'unavailable';
          try {
            // Tuần tự (không Promise.all): các truy vấn dùng chung một transaction/kết nối.
            // SLOT-B: khóa khung (bác sĩ → quỹ chung → làn dịch vụ) rồi kiểm làn bác sĩ THEO PHÚT, loại chính lịch này khỏi tổng.
            // Không vừa (hoặc khóa khung hết hạn) → 'unavailable': xác nhận vẫn thành công như R1.
            const lane = await models.bookings.ensureVetLane(tx, { bookingId: id, vetId: prefId, slotMinutes });
            const rawSchedule = await models.schedule.getForProvider(providerId, b.date);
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
      return this._transitionProvider({
        providerId,
        actorUserId,
        id,
        to: 'completed',
        action: 'booking_complete',
        checkTiming: (b) => {
          if (minutesUntil(b.date, b.time, clock, config.timezone) > 0) {
            throw conflict('Chưa đến giờ hẹn, chưa thể hoàn tất.', undefined, 'too_early');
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
        awaitingClose: isAwaitingClose({ status: item.status, date: item.date, time: item.time }, clock, config.timezone),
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
            decide: (row) => expiryReason(row, now, expiryPolicy)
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
      for (const id of expiredIds) {
        await this._emit(NT.BOOKING_EXPIRED, id, async (ctx) => [
          { audience: 'customer', userIds: [ctx.ownerId] },
          { audience: 'provider', userIds: await this._providerUsers(ctx.providerId) }
        ], { dedupeKey: `booking:${id}:expired` });
      }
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
            decide: (row) => reminderRules.isReminderDue(row, now, reminderPolicy)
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
      for (const id of claimed) {
        await this._emit(NT.BOOKING_REMINDER, id, async (ctx) => [
          { audience: 'customer', userIds: [ctx.ownerId], params: { ...(ctx.providerPhone ? { providerPhone: ctx.providerPhone } : {}), ...(ctx.etaTime ? { etaTime: ctx.etaTime } : {}) } },
          ...(ctx.vetId ? [{ audience: 'vet', userIds: [ctx.vetId] }] : [])
        ], {
          // Lịch chuyển chi nhánh rồi xác nhận lại là một lần nhắc MỚI: khóa theo số lần chuyển để không bị coi là trùng.
          dedupeKey: (ctx) => `booking:${id}:reminder:${ctx.transferCount || 0}`,
          email: 'bookingReminder',
          onlyIfStatus: 'confirmed'
        });
      }
      return result;
    },

    async completeByVet(vetUser, id) {
      const b = await models.bookings.getForVet(id, vetUser.id);
      if (!b) throw notFound('Không tìm thấy lịch hẹn này.');
      await this._requireActiveFacility(b.providerId);
      if (b.status === 'pending') {
        throw conflict('Lịch chưa được cơ sở xác nhận.', undefined, 'invalid_transition');
      }
      assertTransition(b.status, 'completed');
      if (minutesUntil(b.date, b.time, clock, config.timezone) > 0) {
        throw conflict('Chưa đến giờ hẹn, chưa thể hoàn tất.', undefined, 'too_early');
      }
      const completedAt = clock().toISOString();
      await models.transaction(async (tx) => {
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
      });
      await this._emit(NT.BOOKING_COMPLETED, id, (ctx) => [{ audience: 'customer', userIds: [ctx.ownerId] }], {
        actorUserId: vetUser.id, dedupeKey: `booking:${id}:completed`
      });
      const updated = await models.bookings.getForVet(id, vetUser.id);
      return this._withAwaitingClose(updated);
    },

    async noShowByProvider(providerId, actorUserId, id) {
      return this._transitionProvider({
        providerId,
        actorUserId,
        id,
        to: 'no_show',
        action: 'booking_no_show',
        checkTiming: (b) => {
          if (minutesUntil(b.date, b.time, clock, config.timezone) > 0) {
            throw conflict('Chưa đến giờ hẹn, chưa thể ghi nhận vắng mặt.', undefined, 'too_early');
          }
        },
        buildFields: () => ({ noShowAt: clock().toISOString() })
      });
    },

    async cancelByProvider(providerId, actorUserId, id, input = {}) {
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
      const used = await models.bookings.vetUsedBySlot(vets.map((v) => v.vetId), b.date);
      const duration = Number(b.durationMinutes) || 0;
      const heldId = String((b.vet && b.vet.id) || (b.preferredVet && b.preferredVet.id) || '').toLowerCase();
      return vets
        .map((v) => {
          const key = String(v.vetId).toLowerCase();
          const others = ((used.get(key) || {})[b.time] || 0) - (heldId === key ? duration : 0);
          const remainingMinutes = Math.max(0, slotMinutes - Math.max(0, others));
          return { vetId: v.vetId, fullName: v.fullName, remainingMinutes, canAssign: remainingMinutes >= duration };
        })
        .sort((a, c) => Number(c.canAssign) - Number(a.canAssign) || c.remainingMinutes - a.remainingMinutes || String(a.fullName).localeCompare(String(c.fullName)) || String(a.vetId).localeCompare(String(c.vetId)));
    },

    async assignVet(providerId, actorUserId, id, input = {}) {
      await this._requireActiveFacility(providerId);
      const b = await models.bookings.getByIdForProvider(id, providerId, this._today());
      if (!b) throw notFound('Không tìm thấy lịch hẹn này.');

      if (!['pending', 'confirmed'].includes(b.status)) {
        throw conflict('Chỉ có thể gán bác sĩ cho lịch hẹn đang chờ hoặc đã xác nhận.', undefined, 'invalid_transition');
      }

      const vetId = input && input.vetId !== undefined ? input.vetId : undefined;
      if (vetId !== null && (typeof vetId !== 'string' || !isUuid(vetId))) {
        throw validation('Bác sĩ không hợp lệ.', { vetId: 'Bác sĩ không hợp lệ.' });
      }

      // F-6: chỉ chặn việc GÁN bác sĩ; gỡ bác sĩ (vetId: null) luôn được phép.
      if (vetId !== null && isNonVetCategory(b.serviceCategory)) throw vetNotApplicable('vetId');

      // R1: gán bác sĩ chạy trong MỘT transaction — khóa bác sĩ TRƯỚC, đọc lại lịch bác sĩ SAU khi có khóa, rồi mới
      // UPDLOCK hàng lịch (trong `transition`). Gỡ bác sĩ không cần khóa (không chiếm thêm khung giờ nào).
      const updated = await models.transaction(async (tx) => {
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
          const rawSchedule = await models.schedule.getForProvider(providerId, b.date);
          const sched = toScheduleCheck(rawSchedule);
          if (!isVetSlotOpen({ facilitySchedule: sched, ...vetAvail }, b.date, b.time)) {
            throw conflict('Bác sĩ không làm việc vào khung giờ này.', { vetId: 'Bác sĩ không khả dụng.' }, 'vet_unavailable');
          }
          // SLOT-B: làn bác sĩ theo phút (loại chính lịch này → gán lại đúng bác sĩ hiện tại là idempotent).
          const lane = await models.bookings.ensureVetLane(tx, { bookingId: id, vetId, slotMinutes });
          if (!lane.ok) {
            if (lane.reason === 'busy') throw busyRetry();
            throw conflict(VET_SLOT_FULL_MSG, { vetId: 'Bác sĩ đã kín khung giờ này.' }, 'vet_slot_taken');
          }
        }

        if (b.vet && b.vet.id !== vetId) {
          const hasMr = await models.bookings.hasMedicalRecordForBooking(id, b.vet.id);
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
        return row;
      });
      if (!updated) throw conflict('Trạng thái lịch hẹn đã thay đổi, vui lòng tải lại.', undefined, 'invalid_transition');

      // Chỉ phát khi bác sĩ thật sự ĐỔI (gán lại đúng bác sĩ hiện tại không phát).
      const prevVetId = b.vet ? String(b.vet.id).toLowerCase() : null;
      const nextVetId = vetId ? vetId.toLowerCase() : null;
      if (prevVetId !== nextVetId) {
        const stamp = this._stamp();
        if (nextVetId) {
          await this._emit(NT.BOOKING_VET_ASSIGNED, id, () => [{ audience: 'vet', userIds: [nextVetId] }], {
            actorUserId, dedupeKey: `booking:${id}:vet_assigned:${stamp}`
          });
        }
        if (prevVetId) {
          await this._emit(NT.BOOKING_VET_UNASSIGNED, id, () => [{ audience: 'vet', userIds: [prevVetId] }], {
            actorUserId, dedupeKey: `booking:${id}:vet_unassigned:${stamp}`
          });
        }
      }

      return this._withAwaitingClose(await models.bookings.getByIdForProvider(id, providerId, this._today()));
    }
  };
}

module.exports = { createBookingService };
