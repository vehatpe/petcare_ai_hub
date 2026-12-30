'use strict';
const { assertCheckedIn, isBeforeVisit, recordGate } = require('../utils/visit-guards');
const crypto = require('node:crypto');
const { validation, notFound, conflict } = require('../utils/errors');
const { validateWeight, validateVitals, validateVaccination, validateMedicalRecord, checkNextVisitRange, isUuid } = require('../utils/validators');
const { todayInTz, nowInTz, isValidYmd } = require('../utils/time');
const { evaluateVaccinations } = require('../utils/health');
const { parsePagination, buildMeta } = require('../utils/pagination');
const {NOTIFICATION_TYPES,formatDate} = require('../utils/notification-types');
const { VALID_BOOKING_STATUSES, minutesUntil, isAwaitingClose } = require('../utils/booking-state');

function createHealthService({ models, config, clock = () => new Date(), notificationService }) {
  const today = () => todayInTz(clock(), config.timezone);
  const addDaysYmd = (ymd, deltaDays) => {
    const [y, m, d] = ymd.split('-').map(Number);
    return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
  };
  const fail = (errors) => { throw validation('Vui lòng kiểm tra lại các trường được đánh dấu.', errors); };
  const ownedPet = async (ownerId, petId) => {
    const pet = await models.pets.getByOwner(petId, ownerId);
    if (!pet) throw notFound('Không tìm thấy hồ sơ thú cưng này.');
    return pet;
  };

  async function withAddenda(records) {
    const all = await models.health.listAddenda(records.map((r) => r.id));
    return records.map((r) => ({ ...r, addenda: all.filter((a) => a.recordId === r.id).map(({ recordId, ...a }) => a) }));
  }

  /** Chỉ số và mũi tiêm chỉ ghi được tới 7 ngày sau ngày khám đã hoàn tất (cùng mốc với đơn thuốc). */
  function assertStillOpen(b) {
    if (b.status === 'completed' && (b.checkoutDate || b.date) < addDaysYmd(today(), -7)) {
      throw conflict('Đã quá 7 ngày sau khám nên hồ sơ đã khóa.', {}, 'record_locked');
    }
  }

  return {
    async aggregate(ownerId, petId) {
      if (!isUuid(petId)) fail({ petId: 'Vui lòng chọn thú cưng.' });
      const pet = await ownedPet(ownerId, petId.toLowerCase());
      const [weights, temperatures, vacc, medicalRes] = await Promise.all([
        models.health.listWeights(pet.id),
        models.health.listTemperatures ? models.health.listTemperatures(pet.id) : [],
        models.health.listVaccinations(pet.id),
        models.health.listMedicalRecordsPaginated(pet.id, { offset: 0, limit: 10 })
      ]);
      const ev = evaluateVaccinations(vacc, today());
      return {
        pet: { id: pet.id, name: pet.name },
        weights,
        temperatures,
        weightChart: { count: weights.length, canRender: weights.length >= 2 },
        vaccinations: ev.list,
        vaccineSummary: ev.summary,
        medicalRecords: await withAddenda(medicalRes.rows),
        medicalRecordsMeta: { limit: 10, total: medicalRes.total }
      };
    },

    async listMedicalRecords(ownerId, petId, query = {}) {
      const pet = await ownedPet(ownerId, petId);
      const { page, limit, offset } = parsePagination(query);
      const { rows, total } = await models.health.listMedicalRecordsPaginated(pet.id, { offset, limit });
      return { items: await withAddenda(rows), meta: buildMeta({ page, limit, total }) };
    },

    async addWeight(ownerId, petId, input) {
      const pet = await ownedPet(ownerId, petId);
      const { errors, value } = validateWeight(input || {}, today());
      if (Object.keys(errors).length) fail(errors);
      return models.health.addWeight({ id: crypto.randomUUID(), petId: pet.id, ...value });
    },

    async deleteWeight(ownerId, petId, metricId) {
      const pet = await ownedPet(ownerId, petId);
      const w = await models.health.getWeight(pet.id, metricId);
      if (!w) throw notFound('Không tìm thấy số đo này.');
      if (w.source !== 'owner') throw conflict('Số đo cân nặng do cơ sở y tế ghi nhận không thể xóa tại đây. Vui lòng liên hệ cơ sở đó.');
      await models.health.deleteWeight(pet.id, metricId);
      return { deleted: true };
    },

    async addVaccination(ownerId, petId, input) {
      const pet = await ownedPet(ownerId, petId);
      const { errors, value } = validateVaccination(input || {}, today());
      if (Object.keys(errors).length) fail(errors);
      const row = await models.health.addVaccination({
        id: crypto.randomUUID(), petId: pet.id, ...value, source: 'owner', createdAt: clock().toISOString()
      });
      // status is evaluated against the pet's other doses of the same vaccine
      const all = evaluateVaccinations(await models.health.listVaccinations(pet.id), today());
      return all.list.find((v) => v.id === row.id);
    },

    async deleteVaccination(ownerId, petId, vaccinationId) {
      const pet = await ownedPet(ownerId, petId);
      const v = await models.health.getVaccination(pet.id, vaccinationId);
      if (!v) throw notFound('Không tìm thấy bản ghi tiêm chủng này.');
      if (v.source !== 'owner') throw conflict('Bản ghi do cơ sở y tế xác nhận không thể xóa tại đây. Vui lòng liên hệ cơ sở đó.');
      await models.health.deleteVaccination(pet.id, vaccinationId);
      return { deleted: true };
    },

    async getVetOverview(vet) {
      const { date: t, time: nowTime } = nowInTz(clock(), config.timezone);
      const weekEnd = addDaysYmd(t, 6);
      const thirtyDaysAgo = addDaysYmd(t, -29);
      const overview = await models.bookings.getVetOverview(vet.id, { today: t, nowTime, weekEnd, thirtyDaysAgo });
      // `facility` (cơ sở chính, có thể null) giữ nguyên cho hợp đồng cũ; `facilities` là nơi bác sĩ thật sự làm việc.
      const [active, pendingLinkCount] = await Promise.all([
        models.vetFacilities.listActiveByVet(vet.id),
        models.vetFacilities.countPendingByVet(vet.id)
      ]);
      const facilities = active.map((f) => ({ providerId: f.providerId, name: f.name, isActive: f.isActive }));
      return { today: t, ...overview, facilities, pendingLinkCount };
    },

    async listVetBookings(vet, query = {}) {
      const filters = {};
      const errors = {};
      if (query.status !== undefined && query.status !== '') {
        if (!VALID_BOOKING_STATUSES.has(query.status)) errors.status = 'Trạng thái không hợp lệ.';
        else filters.status = query.status;
      }
      if (query.date !== undefined && query.date !== '') {
        if (!isValidYmd(query.date)) errors.date = 'Ngày không hợp lệ (YYYY-MM-DD).';
        else filters.date = query.date;
      }
      if (query.from !== undefined && query.from !== '') {
        if (!isValidYmd(query.from)) errors.from = 'Từ ngày không hợp lệ (YYYY-MM-DD).';
        else filters.from = query.from;
      }
      if (query.to !== undefined && query.to !== '') {
        if (!isValidYmd(query.to)) errors.to = 'Đến ngày không hợp lệ (YYYY-MM-DD).';
        else filters.to = query.to;
      }
      if (filters.from && filters.to) {
        const diffDays = Math.round((new Date(filters.to) - new Date(filters.from)) / 86400000);
        if (diffDays < 0) errors.from = 'Khoảng ngày không hợp lệ.';
        else if (diffDays > 92) errors.to = 'Khoảng ngày tối đa 92 ngày.';
      }
      if (query.q !== undefined && query.q !== '') {
        const q = String(query.q).trim();
        if (q.length > 60) errors.q = 'Từ khóa tìm kiếm tối đa 60 ký tự.';
        else if (q.length > 0) filters.q = q;
      }
      if (query.record !== undefined && query.record !== '') {
        if (query.record !== 'none' && query.record !== 'done' && query.record !== 'needed') {
          errors.record = 'Giá trị lọc bệnh án không hợp lệ (none, done hoặc needed).';
        } else {
          filters.record = query.record;
          // `needed` do server tự áp điều kiện ngày (hôm nay theo config.timezone).
          if (query.record === 'needed') filters.today = today();
        }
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
      if (Object.keys(errors).length) fail(errors);
      const { page, limit, offset } = parsePagination(query);
      const { rows, total } = await models.bookings.listForVet(vet.id, filters, { offset, limit });
      const items = rows.map((r) => ({
        ...r,
        awaitingClose: isAwaitingClose({ status: r.status, date: r.date, time: r.time }, clock, config.timezone)
      }));
      return { items, meta: buildMeta({ page, limit, total }) };
    },

    async getVetBookingDetail(vet, bookingId) {
      const b = await models.bookings.getForVet(bookingId, vet.id);
      if (!b) throw notFound('Không tìm thấy lịch hẹn này.');
      const bookingWithFlag = {
        ...b,
        awaitingClose: isAwaitingClose({ status: b.status, date: b.date, time: b.time }, clock, config.timezone),
        recordGate: await recordGate(models, config, clock, b),
        canComplete: b.status === 'confirmed' && !(await isBeforeVisit(models, config, clock, b))
      };
      const pet = b.petId ? await models.pets.getById(b.petId) : null;
      await models.audit.log({
        actorUserId: vet.id,
        action: 'health_record_viewed',
        targetType: b.petId ? 'pet' : 'booking',
        targetId: b.petId || b.id,
        detail: null
      });
      if (!pet) {
        return {
          booking: bookingWithFlag,
          pet: null,
          petDeleted: true,
          weights: [],
          temperatures: [],
          vaccinations: [],
          medicalRecords: [],
          bookingMedicalRecord: null
        };
      }
      // Bác sĩ chỉ xem toàn bộ lịch sử khi lịch còn hiệu lực hoặc vừa hoàn tất; sau đó chỉ còn bệnh án của chính lịch này.
      const historyDays = config.vetHistoryDays || 90;
      const historyOpen = b.status === 'pending' || b.status === 'confirmed'
        || (b.status === 'completed' && (b.checkoutDate || b.date) >= addDaysYmd(today(), -historyDays));
      if (!historyOpen) {
        const own = await models.health.getMedicalRecordByBooking(b.id);
        const { photo: _restrictedPhoto, ...restrictedPet } = pet;
        return {
          booking: bookingWithFlag,
          pet: restrictedPet,
          petDeleted: false,
          historyRestricted: true,
          weights: [],
          temperatures: [],
          vaccinations: [],
          medicalRecords: [],
          bookingMedicalRecord: own ? (await withAddenda([own]))[0] : null
        };
      }
      const [weights, temperatures, vacc, records, bookingMedicalRecord] = await Promise.all([
        models.health.listWeights(pet.id),
        models.health.listTemperatures ? models.health.listTemperatures(pet.id) : [],
        models.health.listVaccinations(pet.id),
        models.health.listMedicalRecords(pet.id),
        models.health.getMedicalRecordByBooking(b.id)
      ]);
      const ev = evaluateVaccinations(vacc, today());
      const { photo: _omitPhoto, ...petBasic } = pet;
      return {
        booking: bookingWithFlag,
        pet: petBasic,
        petDeleted: false,
        weights,
        temperatures,
        vaccinations: ev.list,
        medicalRecords: await withAddenda(records),
        bookingMedicalRecord: bookingMedicalRecord ? (await withAddenda([bookingMedicalRecord]))[0] : null
      };
    },

    async addMedicalRecordForBooking(vet, bookingId, input) {
      const cleanInput = { ...(input || {}), visitDate: today() };
      delete cleanInput.bookingId;
      const { errors, value } = validateMedicalRecord(cleanInput, today());
      if (Object.keys(errors).length) fail(errors);

      return models.admin.transaction(async (tx) => {
        if (!(await models.schedule.acquireIntegrityLock(tx))) throw conflict('Hệ thống đang bận, vui lòng thử lại.',{},'busy_retry');
        const b = await models.bookings.getForVet(bookingId, vet.id, tx);
        if (b) await assertCheckedIn(models, config, bookingId, tx);
        if (!b) throw notFound('Không tìm thấy lịch hẹn này.');
        if (b.status !== 'confirmed' && b.status !== 'completed') {
          throw conflict('Chỉ ghi bệnh án khi lịch đã xác nhận hoặc hoàn tất.', {}, 'invalid_transition');
        }
        if (await isBeforeVisit(models, config, clock, b, tx)) {
          throw conflict('Chưa đến giờ hẹn, chưa thể ghi bệnh án.', {}, 'too_early');
        }
        const pet = b.petId ? await models.pets.getById(b.petId, tx) : null;
        if (!pet) {
          throw conflict('Hồ sơ thú cưng đã bị xóa, không thể ghi bệnh án.', {}, 'pet_deleted');
        }
        // Ngày tái khám so với NGÀY KHÁM của lịch (b.date): lỗi ném TRƯỚC mọi thao tác ghi.
        const nextErr = checkNextVisitRange(value.nextVisitDate, b.date);
        if (nextErr) fail({ nextVisitDate: nextErr });
        const existing = await models.health.getMedicalRecordByBooking(b.id, tx);
        if (existing) {
          throw conflict('Lịch hẹn này đã có bệnh án.', {}, 'already_recorded');
        }
        const created = await models.health.addMedicalRecord({
          id: crypto.randomUUID(),
          petId: b.petId,
          vetId: vet.id,
          bookingId: b.id,
          visitDate: b.date,
          subjective: value.subjective,
          objective: value.objective,
          assessment: value.assessment,
          plan: value.plan,
          nextVisitDate: value.nextVisitDate
        }, tx);
        await models.audit.log({
          actorUserId: vet.id,
          action: 'medical_record_created',
          targetType: 'booking',
          targetId: b.id,
          detail: null
        }, tx);
        return created;
      });
    },

    /** Đính chính: bản gốc không bao giờ bị sửa; mỗi lần bổ sung là một dòng mới có lý do. */
    async addAddendumForBooking(vet, bookingId, input) {
      const reason = String(input?.reason ?? '').trim();
      const content = String(input?.content ?? '').trim();
      const errors = {};
      if (!reason || reason.length > 300) errors.reason = 'Nhập lý do đính chính (tối đa 300 ký tự).';
      if (!content || content.length > 2000) errors.content = 'Nhập nội dung đính chính (tối đa 2000 ký tự).';
      if (Object.keys(errors).length) fail(errors);
      return models.admin.transaction(async (tx) => {
        const b = await models.bookings.getForVet(bookingId, vet.id, tx);
        if (b) await assertCheckedIn(models, config, bookingId, tx);
        if (!b) throw notFound('Không tìm thấy lịch hẹn này.');
        const record = await models.health.getMedicalRecordByBooking(b.id, tx);
        if (!record) throw conflict('Lịch hẹn chưa có bệnh án để đính chính.', {}, 'no_record');
        await models.health.addAddendum({ id: crypto.randomUUID(), recordId: record.id, vetId: vet.id, reason, content }, tx);
        await models.audit.log({ actorUserId: vet.id, action: 'medical_record_amended', targetType: 'booking', targetId: b.id, detail: null }, tx);
        return { added: true };
      });
    },

    async addVitalsForBooking(vet, bookingId, input) {
      const { errors, value } = validateVitals(input || {}, today());
      if (Object.keys(errors).length) fail(errors);

      return models.transaction(async (tx) => {
        if (!(await models.schedule.acquireIntegrityLock(tx))) throw conflict('Hệ thống đang bận, vui lòng thử lại.', {}, 'busy_retry');
        const b = await models.bookings.getForVet(bookingId, vet.id, tx);
        if (b) await assertCheckedIn(models, config, bookingId, tx);
        if (!b) throw notFound('Không tìm thấy lịch hẹn này.');
        if (!['confirmed', 'completed'].includes(b.status)) {
          throw conflict('Chỉ ghi chỉ số sức khỏe khi lịch đã xác nhận hoặc hoàn tất.', {}, 'invalid_transition');
        }
        if (await isBeforeVisit(models, config, clock, b, tx)) {
          throw conflict('Chưa đến giờ dự kiến, chưa thể ghi chỉ số sức khỏe.', {}, 'too_early');
        }
        assertStillOpen(b);
        const pet = b.petId ? await models.pets.getById(b.petId, tx) : null;
        if (!pet) {
          throw conflict('Hồ sơ thú cưng đã bị xóa, không thể ghi chỉ số sức khỏe.', {}, 'pet_deleted');
        }
        let weight = null;
        let temperature = null;
        if (value.weightKg !== null) {
          weight = await models.health.addWeight({
            id: crypto.randomUUID(),
            petId: b.petId,
            weightKg: value.weightKg,
            measuredOn: value.measuredOn,
            bookingId: b.id,
            source: 'clinic'
          }, tx);
        }
        if (value.temperatureC !== null) {
          temperature = await models.health.addTemperature({
            id: crypto.randomUUID(),
            petId: b.petId,
            temperatureC: value.temperatureC,
            measuredOn: value.measuredOn,
            bookingId: b.id,
            source: 'clinic'
          }, tx);
        }
        await models.audit.log({
          actorUserId: vet.id,
          action: 'vitals_recorded',
          targetType: 'booking',
          targetId: b.id,
          detail: null
        }, tx);
        return { weight, temperature };
      });
    },

    async addVaccinationForBooking(vet, bookingId, input) {
      const { errors, value } = validateVaccination(input || {}, today());
      if (Object.keys(errors).length) fail(errors);

      const {row, petId} = await models.transaction(async tx => {
        if (!(await models.schedule.acquireIntegrityLock(tx))) throw conflict('Hệ thống đang bận, vui lòng thử lại.',{},'busy_retry');
        const b = await models.bookings.getForVet(bookingId, vet.id, tx);
        if (b) await assertCheckedIn(models, config, bookingId, tx);
        if (!b) throw notFound('Không tìm thấy lịch hẹn này.');
        if (!['confirmed','completed'].includes(b.status)) throw conflict('Chỉ ghi tiêm chủng khi lịch đã xác nhận hoặc hoàn tất.',{},'invalid_transition');
        if (await isBeforeVisit(models, config, clock, b, tx)) throw conflict('Chưa đến giờ dự kiến, chưa thể ghi tiêm chủng.',{},'too_early');
        assertStillOpen(b);
        const pet = b.petId ? await models.pets.getById(b.petId,tx) : null;
        if (!pet) throw conflict('Hồ sơ thú cưng đã bị xóa, không thể ghi tiêm chủng.',{},'pet_deleted');
        // Mũi tiêm được cơ sở xác nhận không thể có trước ngày khám của lịch (ngày tương lai đã bị chặn ở bước kiểm dữ liệu).
        if (value.administeredOn < b.date) fail({ administeredOn: 'Ngày tiêm không thể trước ngày khám của lịch hẹn. Mũi tiêm cũ do chủ nuôi tự khai.' });
        const name = value.vaccineName.toLowerCase();
        if ((await models.health.listVaccinations(b.petId)).some((v) => v.source === 'clinic' && v.administeredOn === value.administeredOn && v.vaccineName.toLowerCase() === name)) {
          throw conflict('Mũi tiêm này đã được ghi cho thú cưng trong ngày.',{},'already_recorded');
        }
        const row=await models.health.addVaccination({
          id:crypto.randomUUID(),petId:b.petId,bookingId:b.id,...value,
          providerName:b.providerName||'',source:'clinic',createdAt:clock().toISOString()
        },tx);
        await models.audit.log({actorUserId:vet.id,action:'vaccination_created',targetType:'booking',targetId:b.id,detail:null},tx);
        return {row,petId:b.petId};
      });
      const all = evaluateVaccinations(await models.health.listVaccinations(petId), today());
      const found=all.list.find(v=>v.id===row.id);
      if (!found) return null;
      const {bookingId:_internal,...dto}=found;
      return dto;
    },

    async sendHealthReminders({limit=200}={}) {
      if (!notificationService) return {checked:0,created:0};
      const max=Number.isInteger(limit)?Math.min(1000,Math.max(1,limit)):200;
      const t=today(), rows=await models.health.listDueHealthReminders({today:t,through:addDaysYmd(t,7),limit:max});
      let created=0;
      for (const row of rows) {
        const recipients=await models.notifications.filterActiveUserIds([row.ownerId]);
        const result=await notificationService.notify(recipients,{
          type:row.kind==='vaccine'?NOTIFICATION_TYPES.HEALTH_VACCINE_DUE:NOTIFICATION_TYPES.HEALTH_FOLLOWUP_DUE,
          params:{petId:row.petId,petName:row.petName,whenText:formatDate(row.date)},
          dedupeKey:`health:${row.kind}:${row.id}:${row.date}`
        });
        created+=result.created;
      }
      return {checked:rows.length,created};
    }
  };
}

module.exports = { createHealthService };
