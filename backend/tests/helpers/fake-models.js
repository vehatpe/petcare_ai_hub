'use strict';
const { totalDue } = require('../../src/utils/payments');
/**
 * TEST DOUBLE - in-memory implementation of the SAME model interface the services use
 * (see src/models/*.model.js). Never import this from src/. It exists so tests run
 * without SQL Server. It mimics the DB rules the services rely on: unique email/phone,
 * pet limit, per-owner scoping, cascade on pet delete, booking capacity + pet-clash check.
 */
const { AppError, DuplicateError, LimitError, conflict } = require('../../src/utils/errors');
const { buildMeta } = require('../../src/utils/pagination');
const { isBookingHoldingVet, isVetAbsentAt, REASSIGN_NOTE, REASSIGN_NOTES } = require('../../src/utils/vet-availability');
const { weekdayOf } = require('../../src/utils/time');
const { isExpiredAt } = require('../../src/utils/vet-license');
const { DOC_TYPES } = require('../../src/utils/vet-documents');
const { isSafeLinkUrl } = require('../../src/utils/notification-types');

const { AsyncLocalStorage } = require('node:async_hooks');
const { isAwaitingVet } = require('../../src/utils/vet-availability');
const { decideBooking, etaFromAhead, fits } = require('../../src/utils/slot-budget');

const {laneUsed, chooseVet, vetUsageByTime} = require('../../src/utils/booking-allocation');
const { stayFits, hourlyStayFits, hasHourlyPetOverlap, nightsBetween } = require('../../src/utils/booking-stay');
const {addDays: stayAddDays} = require('../../src/utils/time');
const clone = (o) => (o === null || o === undefined ? o : JSON.parse(JSON.stringify(o)));

function createFakeModels() {
  const s = { users: [], providers: [], vetFacilities: [], vetSchedules: [], vetAbsences: [], services: [], pets: [], metrics: [], vaccs: [], records: [], payments: [], proposals: [], complaints: [], chainRequests: [], slips: [], charges: [], revisions: [], clinical: {}, attachments: [], bookings: [], transfers: [], reviews: [], providerSchedules: [], providerDaysOff: [], chunks: [], chatSessions: [], chatMessages: [], auditLogs: [], vetDocuments: [], notifications: [], passwordResets: [] };
  const vetLocks = new Map();
  async function withVetLock(key, fn) {
    const prev = vetLocks.get(key) || Promise.resolve();
    let release;
    const next = new Promise((r) => { release = r; });
    vetLocks.set(key, prev.then(() => next));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
  // ---- R1: giả lập sp_getapplock theo bác sĩ (giữ tới hết transaction giả; hết hạn -> trả false) ----
  const txStore = new AsyncLocalStorage();
  const vetAppLocks = new Map();
  const vetLockLog = [];
  const vetLockConfig = { timeoutMs: 5000 };
  async function fakeAcquireVetLock(_tx, vetId) {
    const key = String(vetId).toLowerCase();
    const store = txStore.getStore();
    vetLockLog.push(`acquire:${key}`);
    if (store && store.held.has(key)) return true; // cùng transaction: khóa tái nhập, như sp_getapplock
    const prev = vetAppLocks.get(key) || Promise.resolve();
    let release;
    const mine = new Promise((r) => { release = r; });
    vetAppLocks.set(key, prev.then(() => mine));
    let timer;
    const ok = await Promise.race([
      prev.then(() => true),
      new Promise((r) => { timer = setTimeout(() => r(false), vetLockConfig.timeoutMs); })
    ]);
    clearTimeout(timer);
    if (!ok || !store) { release(); return ok; }
    store.held.set(key, release);
    vetLockLog.push(`locked:${key}`);
    if (store.resnap) store.resnap(); // ảnh chụp để hoàn tác phải lấy SAU khi có khóa (tránh ghi đè thay đổi đã commit của bên kia)
    return true;
  }
  const releaseHeld = (store) => {
    for (const [key, release] of store.held) { vetLockLog.push(`release:${key}`); release(); }
    store.held.clear();
  };
  /** Chạy `fn` trong ngữ cảnh transaction giả (khóa bác sĩ được nhả khi xong); lồng nhau thì dùng chung. */
  async function inFakeTx(fn) {
    if (txStore.getStore()) return fn();
    const store = { held: new Map(), resnap: null };
    return txStore.run(store, async () => {
      try { return await fn(); } finally { releaseHeld(store); }
    });
  }
  let seq = 0;
  let nextDayOffId = 1;
  let profileWrites = 0;
  // Bộ đếm lời gọi model đọc lịch: test khẳng định số lời gọi KHÔNG tăng theo số cơ sở (overview).
  const callCounts = {};
  const countCall = (name) => { callCounts[name] = (callCounts[name] || 0) + 1; };
  const tick = () => new Date(Date.UTC(2026, 0, 1, 0, 0, ++seq)).toISOString();

  const latestWeight = (petId) => {
    const w = s.metrics.filter((m) => m.petId === petId).sort((a, b) => a.measuredOn.localeCompare(b.measuredOn) || a.createdAt.localeCompare(b.createdAt));
    return w.length ? w[w.length - 1].weightKg : null;
  };
  const petOut = (p) => {
    if (!p) return null;
    const { ownerId, photoUrl, photoPublicId, ...rest } = p; // eslint-disable-line no-unused-vars
    return { ...clone(rest), photo: photoUrl || null, weightKg: latestWeight(p.id) };
  };
  const providerRatingSummary = (providerId, isSample) => {
    if (isSample) return { avg: null, count: 0 };
    const list = s.reviews.filter((r) => r.providerId === providerId && !r.hiddenAt);
    if (list.length === 0) return { avg: null, count: 0 };
    const sum = list.reduce((acc, r) => acc + Number(r.rating), 0);
    return { avg: Math.round((sum / list.length) * 10) / 10, count: list.length };
  };
  /** Bản ghi chuyển mới nhất của lịch → { transferCount, transferredFrom } (chỉ khi trỏ tới cơ sở hiện tại của lịch). */
  const transferInfo = (b) => {
    const mine = s.transfers.filter((t) => t.bookingId === b.id);
    const last = mine[mine.length - 1];
    const from = last && last.toProviderId === b.providerId ? s.providers.find((p) => p.id === last.fromProviderId) : null;
    return {
      transferCount: mine.length,
      transferredFrom: last && last.toProviderId === b.providerId
        ? { providerId: last.fromProviderId, providerName: from ? from.name : null, at: last.createdAt, ...(last.fromProviderId===b.providerId?{sameFacility:true}:{}) }
        : null
    };
  };
  // R5 Việc 3: DTO admin — CHỈ các trường an toàn (không email/SĐT khách, không notes/healthNotes, lý do hủy chỉ khi hệ thống hủy).
  const adminBookingOut = (b) => {
    if (!b) return null;
    const prov = s.providers.find((p) => p.id === b.providerId);
    const owner = s.users.find((u) => u.id === b.ownerId);
    const vet = b.vetId ? s.users.find((u) => u.id === b.vetId) : null;
    return {
      id: b.id, code: b.code, status: b.status, date: b.date, time: b.time,
      serviceName: b.serviceName, priceVnd: b.priceVnd, petName: b.petName,
      customerName: owner ? owner.fullName : null,
      provider: {
        id: b.providerId,
        name: (prov && prov.name) || b.providerName || null,
        isActive: prov ? !(prov.isActive === false || prov.active === false) : null
      },
      vet: b.vetId ? { id: b.vetId, name: vet ? vet.fullName : null } : null,
      cancelledBy: b.cancelledBy || null,
      cancelReason: b.cancelledBy === 'system' ? (b.cancelReason || null) : null,
      transferCount: transferInfo(b).transferCount,
      createdAt: b.createdAt || null,
      confirmedAt: b.confirmedAt || null,
      completedAt: b.completedAt || null,
      noShowAt: b.noShowAt || null,
      cancelledAt: b.cancelledAt || null
    };
  };
  // ---- SLOT-B: phản chiếu truy vấn cộng dồn phút / ETA của booking.model (cùng quy tắc, cùng hàm quyết định) ----
  const ACTIVE = ['pending', 'confirmed', 'completed'];
  const heldVetOf = (b) => b.vetId || b.preferredVetId || null;
  const durationOf = (b) => Number(b.durationMinutes) || 30;
  const sumMinutes = (list) => list.reduce((acc, o) => acc + durationOf(o), 0);
  /** Số lịch còn hiệu lực đứng trước + tổng phút của chúng trong cùng làn + khung; thứ tự (createdAt, thứ tự chèn). null cho hotel/không hiệu lực. */
  const etaOf = (b) => {
    const svcRow = s.services.find((x) => x.id === b.serviceId);
    if (!ACTIVE.includes(b.status) || (svcRow && svcRow.category === 'hotel')) return { queueOrder: null, etaTime: null };
    const idx = (o) => s.bookings.indexOf(o);
    const me = s.bookings.find((x) => x.id === b.id) || b;
    const held = heldVetOf(me);
    if (!held && !(svcRow && svcRow.category!=='hotel' && svcRow.slotCapacity===1)) return {queueOrder:null,etaTime:null};
    const before = s.bookings.filter((o) => o.id !== me.id && o.date === me.date && o.time === me.time && ACTIVE.includes(o.status)
      && (held ? heldVetOf(o) === held && o.providerId===me.providerId : (!heldVetOf(o) && o.providerId === me.providerId && o.serviceId === me.serviceId))
      && (String(o.queueEnteredAt||o.createdAt) < String(me.queueEnteredAt||me.createdAt) || (String(o.queueEnteredAt||o.createdAt) === String(me.queueEnteredAt||me.createdAt) && idx(o) < idx(me))));
    return etaFromAhead(me.time, before.length, sumMinutes(before));
  };
  const vetDay = (id,date,excludeId) => {
    const groups = new Map();
    for (const o of s.bookings.filter(o => o.id !== excludeId && o.date === date && ACTIVE.includes(o.status) && heldVetOf(o) === id)) {
      const key = o.providerId+'|'+o.time;
      const row = groups.get(key) || {providerId:o.providerId,time:o.time,minutes:0};
      row.minutes += durationOf(o); groups.set(key,row);
    }
    return [...groups.values()];
  };
  const allocationPoolOf = ({providerId,date,time,eligibleVetIds,excludeId,slotMinutes=90,travelMinutes=0}) => {
    const backlog = s.bookings.filter(o => o.id !== excludeId && o.date===date && o.time===time && ACTIVE.includes(o.status) && !heldVetOf(o) && o.providerId===providerId && (s.services.find(x=>x.id===o.serviceId)||{}).category==='medical');
    return {eligible:eligibleVetIds.map(vetId=>({vetId,usedMinutes:laneUsed(vetDay(vetId,date,excludeId),providerId,time,slotMinutes,travelMinutes)})),unassignedDurations:backlog.map(durationOf),unassignedMinutes:sumMinutes(backlog)};
  };
  /** Đầu vào của `decideBooking` đọc từ bộ nhớ (excludeId: loại chính lịch đang chuyển). */
  const budgetInputOf = ({ svc, providerId, date, time, preferredVetId, eligibleVetIds = [], slotMinutes = 90, travelMinutes = 0, excludeId = null }) => {
    const act = (o) => o.id !== excludeId && o.date === date && o.time === time && ACTIVE.includes(o.status);
    const input = { category: svc.category, durationMinutes: svc.durationMinutes || 30, slotMinutes, capacity: svc.slotCapacity };
    const usedAtVenue = (id) => {
      return laneUsed(vetDay(id,date,excludeId),providerId,time,slotMinutes,travelMinutes);
    };
    if (svc.category === 'hotel') {
      input.serviceCount = s.bookings.filter((o) => o.id !== excludeId && o.serviceId === svc.id && o.date === date && o.time === time && !['cancelled', 'no_show'].includes(o.status)).length;
      return input;
    }
    input.serviceUsedMinutes = sumMinutes(s.bookings.filter((o) => act(o) && o.serviceId === svc.id && o.providerId === providerId));
    if (svc.category === 'medical' && preferredVetId) {
      input.preferredVet = { usedMinutes: usedAtVenue(preferredVetId) };
    } else if (svc.category === 'medical' && eligibleVetIds.length) {
      input.pool = {
        eligible: eligibleVetIds.map((id) => ({ vetId: id, usedMinutes: usedAtVenue(id) })),
        unassignedMinutes: sumMinutes(s.bookings.filter((o) => act(o) && !heldVetOf(o) && o.providerId === providerId
          && (s.services.find((x) => x.id === o.serviceId) || {}).category === 'medical'))
      };
    }
    return input;
  };
  const stayRows = (serviceId, excludeId) => s.bookings.filter((o) => o.serviceId === serviceId && o.id !== excludeId && ACTIVE.includes(o.status));
  const hourlyStayRowsFor = (serviceId, date, excludeId) => s.bookings
    .filter((o) => o.serviceId === serviceId && o.date === date && o.id !== excludeId && ACTIVE.includes(o.status))
    .map((o) => ({ time: o.time, stayHours: o.stayHours || null }));
  const hourlyPetClash = ({ petId, date, time, stayHours = null, excludeId = null, providerId, category }) => {
    if (!petId) return false;
    const sameDay = s.bookings
      .filter((o) => o.petId === petId && o.date === date && o.id !== excludeId && ACTIVE.includes(o.status))
      .filter((o) => !(o.providerId === providerId && (s.services.find((v) => v.id === o.serviceId)?.category === 'hotel') !== (category === 'hotel')))
      .map((o) => ({ time: o.time, stayHours: o.stayHours || null }));
    return hasHourlyPetOverlap(sameDay, time, stayHours);
  };
  const stayClash = ({petId,date,checkoutDate,excludeId,providerId,category}) => s.bookings.some(o=>{
    if (!petId || o.petId!==petId || o.id===excludeId || !ACTIVE.includes(o.status)) return false;
    const hotel=(s.services.find(v=>v.id===o.serviceId)||{}).category==='hotel';
    if (o.providerId===providerId && hotel!==(category==='hotel')) return false;
    const end=hotel?(o.checkoutDate||stayAddDays(o.date,1)):stayAddDays(o.date,1);
    return (checkoutDate && o.date<checkoutDate && end>date) || (hotel && o.checkoutDate && o.date<=date && o.checkoutDate>date);
  });
  const bookingOut = (b) => {
    if (!b) return null;
    const { ownerId, vetId, preferredVetId, healthDeclaredAt, reminderSentAt, queueEnteredAt, ...rest } = b; // eslint-disable-line no-unused-vars
    const prov = s.providers.find((p) => p.id === b.providerId);
    const prefU = preferredVetId ? s.users.find((u) => u.id === preferredVetId) : null;
    const rev = s.reviews.find((r) => r.bookingId === b.id);
    const svcRow = s.services.find((x) => x.id === b.serviceId);
    return {
      ...clone(rest),
      durationMinutes: durationOf(b),
      ...etaOf(b),
      awaitingVet: isAwaitingVet({ status: b.status, category: svcRow ? svcRow.category : null, vetId }),
      facilitySuspended: Boolean(prov && (prov.isActive === false || prov.active === false)),
      healthDeclaration: Boolean(b.healthDeclaration),
      healthNotes: b.healthNotes || null,
      providerIsSample: prov ? Boolean(prov.isSample) : false,
      // R4: số điện thoại CÔNG KHAI của cơ sở (Providers.Phone), null nếu trống; phản chiếu mapCustomer thật.
      provider: { phone: prov && prov.phone ? String(prov.phone).trim() || null : null },
      transferCount: transferInfo(b).transferCount,
      transferredFrom: transferInfo(b).transferredFrom,
      confirmedAt: b.confirmedAt || null,
      completedAt: b.completedAt || null,
      cancelledAt: b.cancelledAt || null,
      cancelledBy: b.cancelledBy || null,
      cancelReason: b.cancelReason || null,
      preferredVet: preferredVetId ? { id: preferredVetId, fullName: prefU ? prefU.fullName : null } : null,
      review: rev ? { id: rev.id, rating: rev.rating, comment: rev.comment ?? null, createdAt: rev.createdAt } : null
    };
  };
  /** Cùng ngữ nghĩa NEEDS_REASSIGN_SQL / NEEDS_REASSIGN_REASON_SQL. */
  const needsReassignReasonOf = (b, today) => {
    if (!today || !['pending', 'confirmed'].includes(b.status) || b.date < today) return null;
    const held = b.vetId || b.preferredVetId || null;
    if (!held) return null;
    const vet = s.users.find((u) => u.id === held);
    if (vet && vet.status === 'disabled') return 'vet_disabled';
    if (vet && isExpiredAt(vet.orgLicenseExpiresOn, b.date)) return 'license_expired';
    const absences = s.vetAbsences.filter((a) => a.vetId === held).map((a) => ({ from: a.from, to: a.to, mode: a.mode, slots: a.slots || [] }));
    return isVetAbsentAt(absences, b.date, b.time) ? 'absence' : null;
  };
  const needsReassignOf = (b, today) => Boolean(needsReassignReasonOf(b, today));
  const awaitingVetOf = (b) => {
    const sv = s.services.find((x) => x.id === b.serviceId);
    return isAwaitingVet({ status: b.status, category: sv ? sv.category : null, vetId: b.vetId });
  };
  const svcOut = (sv) => {
    const p = s.providers.find((x) => x.id === sv.providerId);
    const sum = providerRatingSummary(sv.providerId, Boolean(p?.isSample || sv.isSample));
    return {
      id: sv.id, category: sv.category, categoryLabel: sv.categoryLabel, providerId: sv.providerId,
      providerName: p.name, providerArea: p.area,
      providerAddress: p.address || null, providerPhone: p.phone || null, providerDescription: p.description || null,
      providerRatingAvg: sum.avg,
      providerRatingCount: sum.count,
      name: sv.name, description: sv.description || '', priceVnd: sv.priceVnd, unit: sv.unit,
      isSample: sv.isSample, slotCapacity: sv.slotCapacity, durationMinutes: sv.durationMinutes || 30
    };
  };

  /** Giống user.model thật: provider đã duyệt → tên/loại hình/khu vực cơ sở lấy từ Providers (COALESCE với Users.Org*). */
  const withFacility = (out) => {
    if (!out || out.role !== 'provider' || !out.providerId) return out;
    const prov = s.providers.find((p) => p.id === out.providerId);
    if (!prov) return out;
    return { ...out, orgName: prov.name || out.orgName, orgType: prov.type || out.orgType, orgArea: prov.area || out.orgArea };
  };

  const userOut = (u) => {
    if (!u) return null;
    return {
      id: u.id,
      role: u.role,
      status: u.status,
      fullName: u.fullName,
      email: u.email,
      phone: u.phone,
      passwordHash: u.passwordHash,
      orgName: u.orgName || null,
      orgType: u.orgType || null,
      createdAt: u.createdAt || null,
      providerId: u.providerId || null,
      orgArea: u.orgArea || null,
      approvedBy: u.approvedBy || null,
      approvedAt: u.approvedAt || null,
      mustChangePassword: Boolean(u.mustChangePassword),
      rejectReason: u.rejectReason || null,
      tokenVersion: u.tokenVersion !== undefined && u.tokenVersion !== null ? Number(u.tokenVersion) : 0,
      orgLicenseNo: u.orgLicenseNo || null,
      orgTaxCode: u.orgTaxCode || null,
      avatarUrl: u.avatarUrl || null,
      avatarPublicId: u.avatarPublicId || null,
      orgLicenseExpiresOn: u.orgLicenseExpiresOn || null,
      pendingLicenseExpiresOn: u.pendingLicenseExpiresOn || null,
      pendingLicenseRequestedAt: u.pendingLicenseRequestedAt || null,
      specialty: u.specialty || null,
      qualifications: u.qualifications || null,
      experienceYears: u.experienceYears === undefined || u.experienceYears === null ? null : Number(u.experienceYears),
      bio: u.bio || null
    };
  };

  // Mô phỏng CK_Users_ProviderLink (migration 018): role × status × ProviderId.
  // `lenientProvider`: nhiều fixture có từ trước B3d tạo provider active không ProviderId qua users.create;
  // chỉ nới nhánh đó ở INSERT, mọi nhánh khác và mọi UPDATE đều kiểm nghiêm.
  const assertProviderLink = (u, { lenientProvider = false } = {}) => {
    const hasP = Boolean(u.providerId);
    const ok = (u.role === 'provider' && (u.status !== 'active' || hasP || lenientProvider))
      || (u.role !== 'vet' && u.role !== 'provider' && !hasP)
      || u.role === 'vet';
    if (!ok) {
      const err = new Error('The UPDATE/INSERT statement conflicted with the CHECK constraint "CK_Users_ProviderLink".');
      err.number = 547;
      throw err;
    }
  };

  const paidOf = (b) => s.payments.filter((p) => p.bookingId === b.id && p.status === 'confirmed').reduce((n, p) => n + (p.kind === 'refund' ? -p.amountVnd : p.amountVnd), 0);
  const totalOf = (b) => totalDue(b.priceVnd, s.charges.filter((c) => c.bookingId === b.id));
  const hasPending = (b, refund) => s.payments.some((p) => p.bookingId === b.id && p.status === 'pending' && (p.kind === 'refund') === refund);
  const unpaidOf = (b) => (b.status === 'completed' && totalOf(b) > paidOf(b)) || hasPending(b, false) || hasPending(b, true);

  const withBooking = (c) => { const b = s.bookings.find((x) => x.id === c.bookingId) || {}; return { ...clone(c), code: b.code, serviceName: b.serviceName, providerId: b.providerId, ownerId: b.ownerId }; };
  const closeProposals = (bookingId, keepId = null) => {
    for (const p of s.proposals) if (p.bookingId === bookingId && p.status === 'pending' && p.id !== keepId) p.status = 'cancelled';
  };
  const namedRequest = (r) => ({ ...r, childName: s.providers.find((p) => p.id === r.childProviderId)?.name, parentName: s.providers.find((p) => p.id === r.parentProviderId)?.name });
  const named = (t) => {
    const b = s.bookings.find((x) => x.id === t.bookingId) || {};
    const name = (pid) => s.providers.find((p) => p.id === pid)?.name || null;
    return { ...t, code: b.code, serviceName: b.serviceName, fromName: name(t.fromProviderId), toName: name(t.toProviderId) };
  };
  const models = {
    users: {
      async create(u, runner) { // eslint-disable-line no-unused-vars
        if (s.users.some((x) => x.email === u.email)) throw new DuplicateError('email');
        if (s.users.some((x) => x.phone === u.phone)) throw new DuplicateError('phone');
        const userObj = {
          ...u,
          providerId: u.providerId || null,
          orgArea: u.orgArea || null,
          approvedBy: u.approvedBy || null,
          approvedAt: u.approvedAt || null,
          mustChangePassword: Boolean(u.mustChangePassword),
          rejectReason: u.rejectReason || null,
          tokenVersion: u.tokenVersion !== undefined && u.tokenVersion !== null ? Number(u.tokenVersion) : 0,
          orgLicenseNo: u.orgLicenseNo || null,
          orgTaxCode: u.orgTaxCode || null
        };
        assertProviderLink(userObj, { lenientProvider: true });
        s.users.push(clone(userObj));
        return userOut(userObj);
      },
      async findByEmail(e) { return withFacility(userOut(s.users.find((u) => u.email === e))); },
      async findByPhone(p) { return withFacility(userOut(s.users.find((u) => u.phone === p))); },
      async findById(id) { return withFacility(userOut(s.users.find((u) => u.id === id))); },
      async updatePassword(userId, passwordHash, mustChangePassword = false) {
        const u = s.users.find((x) => x.id === userId);
        if (u) {
          u.passwordHash = passwordHash;
          u.mustChangePassword = Boolean(mustChangePassword);
          u.tokenVersion = (u.tokenVersion || 0) + 1;
        }
      },
      async updateProfile(tx, userId, { fullName, phone, orgArea, specialty, qualifications, experienceYears, bio, pendingLicenseExpiresOn, pendingLicenseRequestedAt } = {}) { // eslint-disable-line no-unused-vars
        const u = s.users.find((x) => x.id === userId);
        if (!u) return null;
        const fields = [];
        let renewalRequested = false;
        if (fullName !== undefined && fullName !== u.fullName) fields.push('fullName');
        if (phone !== undefined && phone !== u.phone) {
          if (s.users.some((x) => x.id !== userId && x.phone === phone)) throw new DuplicateError('phone');
          fields.push('phone');
        }
        if (orgArea !== undefined && orgArea !== (u.orgArea || null)) fields.push('orgArea');
        if (specialty !== undefined && specialty !== (u.specialty || null)) fields.push('specialty');
        if (qualifications !== undefined && qualifications !== (u.qualifications || null)) fields.push('qualifications');
        const curExp = u.experienceYears !== undefined && u.experienceYears !== null ? Number(u.experienceYears) : null;
        if (experienceYears !== undefined && experienceYears !== curExp) fields.push('experienceYears');
        if (bio !== undefined && bio !== (u.bio || null)) fields.push('bio');
        if (pendingLicenseExpiresOn !== undefined) {
          fields.push('pendingLicenseExpiresOn');
          renewalRequested = true;
        }
        if (!fields.length) return { changed: false, fields: [], renewalRequested: false };
        profileWrites += 1; // đếm số lần UPDATE thật sự chạy
        if (fields.includes('fullName')) u.fullName = fullName;
        if (fields.includes('phone')) u.phone = phone;
        if (fields.includes('orgArea')) u.orgArea = orgArea;
        if (fields.includes('specialty')) u.specialty = specialty;
        if (fields.includes('qualifications')) u.qualifications = qualifications;
        if (fields.includes('experienceYears')) u.experienceYears = experienceYears;
        if (fields.includes('bio')) u.bio = bio;
        if (renewalRequested) {
          u.pendingLicenseExpiresOn = pendingLicenseExpiresOn;
          u.pendingLicenseRequestedAt = pendingLicenseRequestedAt || new Date().toISOString();
        }
        return { changed: true, fields, renewalRequested };
      },
      async setAvatar(tx, userId, { url, publicId }) {
        const u = s.users.find((x) => x.id === userId);
        if (!u) return null;
        const previousPublicId = u.avatarPublicId || null;
        u.avatarUrl = url;
        u.avatarPublicId = publicId;
        return { previousPublicId };
      },
      async clearAvatar(tx, userId) {
        const u = s.users.find((x) => x.id === userId);
        if (!u) return null;
        const previousPublicId = u.avatarPublicId || null;
        u.avatarUrl = null;
        u.avatarPublicId = null;
        return { previousPublicId };
      }
    },
    audit: {
      async log({ actorUserId, action, targetType, targetId, detail }) {
        if (detail !== undefined && detail !== null && typeof detail !== 'string') {
          throw new TypeError("Validation failed for parameter 'detail'. Invalid string.");
        }
        if (String(action || '').length > 40) throw new Error('Data type 0xA7 has an invalid data length (action > 40).');
        if (String(targetType || '').length > 20) throw new Error('Data type 0xA7 has an invalid data length (targetType > 20).');
        if (String(targetId || '').length > 50) throw new Error('Data type 0xA7 has an invalid data length (targetId > 50).');
        if (detail !== undefined && detail !== null && detail.length > 500) {
          throw new Error('Data type 0xA7 has an invalid data length (detail > 500).');
        }
        s.auditLogs.push({
          auditId: ++seq,
          actorUserId: actorUserId || null,
          action,
          targetType,
          targetId: String(targetId),
          detail: detail || null,
          createdAt: tick()
        });
      }
    },
    admin: {
      async listUsers({ status, role, q, licenseRenewal, page = 1, limit = 20 }) {
        const p = Math.max(1, Number(page) || 1);
        const lim = Math.max(1, Math.min(50, Number(limit) || 20));
        const off = (p - 1) * lim;
        const search = q ? String(q).trim().toLowerCase().slice(0, 100) : null;

        let filtered = s.users.slice();
        if (status) filtered = filtered.filter((u) => u.status === status);
        if (role) filtered = filtered.filter((u) => u.role === role);
        if (licenseRenewal === 'pending') filtered = filtered.filter((u) => Boolean(u.pendingLicenseExpiresOn));
        if (search) {
          filtered = filtered.filter((u) =>
            (u.fullName && u.fullName.toLowerCase().includes(search)) ||
            (u.email && u.email.toLowerCase().includes(search)) ||
            (u.phone && u.phone.includes(search))
          );
        }

        const total = filtered.length;
        // Sort by createdAt DESC, id ASC
        filtered.sort((a, b) => String(b.createdAt || '').localeCompare(String(a.createdAt || '')) || String(a.id || '').localeCompare(String(b.id || '')));
        const paged = filtered.slice(off, off + lim);

        return {
          users: paged.map((u) => {
            const out = userOut(u);
            delete out.passwordHash;
            delete out.tokenVersion;
            delete out.orgLicenseNo;
            delete out.orgTaxCode;
            if (u.role === 'vet') {
              out.licenseNo = u.orgLicenseNo || null; // khớp admin.model.mapUser
              out.licenseExpiresOn = u.orgLicenseExpiresOn || null;
              out.pendingLicenseExpiresOn = u.pendingLicenseExpiresOn || null;
              out.specialty = u.specialty || null;
              out.qualifications = u.qualifications || null;
              out.experienceYears = u.experienceYears !== undefined && u.experienceYears !== null ? Number(u.experienceYears) : null;
              out.bio = u.bio || null;
            }
            if (u.role === 'provider') {
              let licenseNo = null;
              let taxCode = null;
              let hasLicenseDocument = false;
              let licenseDocumentUpdatedAt = null;
              let prov = null;
              if (u.providerId) {
                prov = s.providers.find((p) => p.id === u.providerId) || null;
                if (prov) {
                  // Providers là nguồn sự thật của tên/khu vực/loại hình cơ sở đã duyệt
                  out.orgName = prov.name || out.orgName;
                  out.orgArea = prov.area || out.orgArea;
                  out.orgType = prov.type || out.orgType;
                }
                licenseNo = prov && prov.licenseNo ? prov.licenseNo : null;
                taxCode = prov && prov.taxCode ? prov.taxCode : null;
                hasLicenseDocument = Boolean(prov && prov.licenseDocKey);
                licenseDocumentUpdatedAt = prov && prov.licenseDocUpdatedAt ? prov.licenseDocUpdatedAt : null;
              } else {
                licenseNo = u.orgLicenseNo || null;
                taxCode = u.orgTaxCode || null;
              }
              out.licenseNo = licenseNo;
              out.taxCode = taxCode;
              out.hasLegalInfo = Boolean(licenseNo || taxCode);
              out.hasLicenseDocument = hasLicenseDocument;
              out.licenseDocumentUpdatedAt = licenseDocumentUpdatedAt;
              if (prov) {
                out.facility = {
                  address: prov.address || null,
                  phone: prov.phone || null,
                  description: prov.description || null,
                  licenseNo,
                  taxCode,
                  isActive: prov.active !== false && prov.isActive !== false,
                  updatedAt: prov.updatedAt || null
                };
              }
            }
            return out;
          }),
          meta: buildMeta({ page: p, limit: lim, total })
        };
      },

      async transaction(work) {
        // Sao chụp trạng thái trước transaction
        const takeSnapshot = () => ({
          users: clone(s.users),
          providers: clone(s.providers),
          services: clone(s.services),
          pets: clone(s.pets),
          metrics: clone(s.metrics),
          vaccs: clone(s.vaccs),
          records: clone(s.records),
          payments: clone(s.payments),
          charges: clone(s.charges),
          slips: clone(s.slips),
          chainRequests: clone(s.chainRequests),
          proposals: clone(s.proposals),
          complaints: clone(s.complaints),
          revisions: clone(s.revisions),
          clinical: clone(s.clinical),
          attachments: clone(s.attachments),
          bookings: clone(s.bookings),
          transfers: clone(s.transfers),
          reviews: clone(s.reviews),
          chunks: clone(s.chunks),
          chatSessions: clone(s.chatSessions),
          chatMessages: clone(s.chatMessages),
          auditLogs: clone(s.auditLogs),
          vetFacilities: clone(s.vetFacilities),
          vetSchedules: clone(s.vetSchedules),
          vetAbsences: clone(s.vetAbsences),
          vetDocuments: clone(s.vetDocuments),
          notifications: clone(s.notifications),
          passwordResets: clone(s.passwordResets),
          seq
        });
        const outer = txStore.getStore();
        if (outer) { // lồng trong transaction giả khác: dùng chung ngữ cảnh khóa
          return work(models.admin);
        }
        const store = { held: new Map(), resnap: null };
        let snapshot = takeSnapshot();
        store.resnap = () => { snapshot = takeSnapshot(); };
        return txStore.run(store, async () => {
        try {
          // fake tx object pass through
          const tx = models.admin;
          const result = await work(tx);
          return result;
        } catch (err) {
          // Khôi phục trạng thái khi callback ném lỗi
          s.users.length = 0; s.users.push(...snapshot.users);
          s.providers.length = 0; s.providers.push(...snapshot.providers);
          s.services.length = 0; s.services.push(...snapshot.services);
          s.pets.length = 0; s.pets.push(...snapshot.pets);
          s.metrics.length = 0; s.metrics.push(...snapshot.metrics);
          s.vaccs.length = 0; s.vaccs.push(...snapshot.vaccs);
          s.records.length = 0; s.records.push(...snapshot.records);
          s.bookings.length = 0; s.bookings.push(...snapshot.bookings);
          s.slips.length = 0; s.slips.push(...snapshot.slips);
          s.chainRequests.length = 0; s.chainRequests.push(...snapshot.chainRequests);
          s.proposals.length = 0; s.proposals.push(...snapshot.proposals);
          s.complaints.length = 0; s.complaints.push(...snapshot.complaints);
          s.reviews.length = 0; s.reviews.push(...snapshot.reviews);
          s.chunks.length = 0; s.chunks.push(...snapshot.chunks);
          s.chatSessions.length = 0; s.chatSessions.push(...snapshot.chatSessions);
          s.chatMessages.length = 0; s.chatMessages.push(...snapshot.chatMessages);
          s.auditLogs.length = 0; s.auditLogs.push(...snapshot.auditLogs);
          s.payments.length = 0; s.payments.push(...snapshot.payments);
          s.charges.length = 0; s.charges.push(...snapshot.charges);
          s.transfers.length = 0; s.transfers.push(...snapshot.transfers);
          s.revisions.length = 0; s.revisions.push(...snapshot.revisions);
          s.clinical = snapshot.clinical;
          s.attachments.length = 0; s.attachments.push(...snapshot.attachments);
          // Các model giả có thể gán lại mảng (vd. saveVetSchedule) nên khôi phục bằng phép gán.
          s.vetFacilities = snapshot.vetFacilities;
          s.vetSchedules = snapshot.vetSchedules;
          s.vetAbsences = snapshot.vetAbsences;
          s.vetDocuments = snapshot.vetDocuments;
          s.notifications = snapshot.notifications;
          s.passwordResets = snapshot.passwordResets;
          seq = snapshot.seq;
          throw err;
        } finally {
          releaseHeld(store);
        }
        });
      },

      async getUserForUpdate(tx, userId) {
        const u = s.users.find((x) => x.id === userId);
        return userOut(u);
      },

      async providerExists(tx, providerId) {
        return s.providers.some((p) => p.id === providerId);
      },
      async getProviderLicenseRef(providerId) {
        const p = s.providers.find((x) => x.id === providerId);
        if (!p) return null;
        return {
          key: p.licenseDocKey || null,
          mime: p.licenseDocMime || null,
          updatedAt: p.licenseDocUpdatedAt || null
        };
      },

      async isProviderActive(tx, providerId) {
        const p = s.providers.find((x) => x.id === providerId);
        return Boolean(p && p.active !== false && p.isActive !== false);
      },

      async countActiveAdmins(tx) {
        return s.users.filter((u) => u.role === 'admin' && u.status === 'active').length;
      },

      async insertProvider(tx, p) {
        if (s.providers.some((x) => x.id === p.providerId)) {
          const err = new Error(`Violation of PRIMARY KEY constraint. Cannot insert duplicate key in object 'dbo.Providers'. The duplicate key value is (${p.providerId}).`);
          err.number = 2627;
          throw err;
        }
        s.providers.push({
          id: p.providerId,
          name: p.name,
          area: p.area,
          type: p.type,
          isSample: Boolean(p.isSample),
          active: Boolean(p.isActive),
          address: p.address || null,
          phone: p.phone || null,
          description: p.description || null,
          licenseNo: p.licenseNo || null,
          taxCode: p.taxCode || null,
          updatedAt: p.updatedAt || null,
          createdAt: tick()
        });
      },

      async updateUserApproval(tx, { userId, providerId, approvedBy, approvedAt }) {
        const u = s.users.find((x) => x.id === userId);
        if (u) {
          assertProviderLink({ ...u, providerId, status: 'active' });
          if (u.role === 'vet' && u.orgLicenseNo) {
            if (s.users.some((x) => x.id !== userId && x.role === 'vet' && x.status === 'active' && x.orgLicenseNo === u.orgLicenseNo)) {
              throw new DuplicateError('licenseNo');
            }
          }
          u.providerId = providerId;
          u.status = 'active';
          u.approvedBy = approvedBy;
          u.approvedAt = approvedAt;
        }
      },

      async findActiveVetByLicenseNo(tx, licenseNo, excludeUserId) {
        if (!licenseNo) return null;
        const found = s.users.find((x) => x.id !== excludeUserId && x.role === 'vet' && x.status === 'active' && x.orgLicenseNo === licenseNo);
        return found ? found.id : null;
      },

      async approveLicenseRenewal(tx, userId, expiresOn) {
        const u = s.users.find((x) => x.id === userId && x.role === 'vet' && x.pendingLicenseExpiresOn === expiresOn);
        if (!u) return false;
        u.orgLicenseExpiresOn = u.pendingLicenseExpiresOn;
        u.pendingLicenseExpiresOn = null;
        u.pendingLicenseRequestedAt = null;
        return true;
      },

      async rejectLicenseRenewal(tx, userId) {
        const u = s.users.find((x) => x.id === userId && x.role === 'vet' && Boolean(x.pendingLicenseExpiresOn));
        if (!u) return false;
        u.pendingLicenseExpiresOn = null;
        u.pendingLicenseRequestedAt = null;
        return true;
      },

      async updateVetLicense(tx, userId, { licenseNo, licenseExpiresOn } = {}) {
        const u = s.users.find((x) => x.id === userId);
        if (!u) return;
        if (licenseNo !== undefined && u.status === 'active') {
          if (s.users.some((x) => x.id !== userId && x.role === 'vet' && x.status === 'active' && x.orgLicenseNo === licenseNo)) {
            throw new DuplicateError('licenseNo');
          }
        }
        if (licenseNo !== undefined) u.orgLicenseNo = licenseNo;
        if (licenseExpiresOn !== undefined) u.orgLicenseExpiresOn = licenseExpiresOn;
      },

      async updateUserRejection(tx, { userId, rejectReason }) {
        const u = s.users.find((x) => x.id === userId);
        if (u) {
          u.status = 'rejected';
          u.rejectReason = rejectReason;
        }
      },

      async updateUserStatus(tx, userId, status, incrementTokenVersion = false) {
        const u = s.users.find((x) => x.id === userId);
        if (u) {
          assertProviderLink({ ...u, status });
          u.status = status;
          if (incrementTokenVersion) {
            u.tokenVersion = (u.tokenVersion || 0) + 1;
          }
        }
      },

      async disableProviderAndVets(tx, providerId) {
        const p = s.providers.find((x) => x.id === providerId);
        if (p) p.active = false;
        for (const u of s.users) {
          if (u.providerId === providerId && u.role === 'vet') {
            u.status = 'disabled';
            u.tokenVersion = (u.tokenVersion || 0) + 1;
          }
        }
      },

      async enableProviderOnly(tx, providerId) {
        const p = s.providers.find((x) => x.id === providerId);
        if (p) p.active = true;
      },

      async logAudit(tx, logEntry) {
        await models.audit.log(logEntry);
      },

      async listProviders({ q, chain = 'all', page = 1, limit = 20 }) {
        const p = Math.max(1, Number(page) || 1);
        const lim = Math.max(1, Math.min(50, Number(limit) || 20));
        const off = (p - 1) * lim;
        const search = q ? String(q).trim().slice(0, 100).toLowerCase() : null;
        const count = (id) => s.providers.filter((x) => x.parentProviderId === id).length;
        let rows = s.providers.slice();
        if (chain === 'root') rows = rows.filter((x) => !x.parentProviderId);
        else if (chain === 'branch') rows = rows.filter((x) => x.parentProviderId);
        else if (chain === 'standalone') rows = rows.filter((x) => !x.parentProviderId && count(x.id) === 0);
        else if (chain === 'parent') rows = rows.filter((x) => count(x.id) > 0);
        // LIKE đã escape %/_/[ -> khớp theo chuỗi con nguyên văn
        if (search) {
          rows = rows.filter((x) => String(x.name || '').toLowerCase().includes(search) || String(x.id || '').toLowerCase().includes(search));
        }
        // Mô phỏng collation không phân biệt hoa thường của SQL Server
        const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
        rows.sort((a, b) => cmp(String(a.name || '').toLowerCase(), String(b.name || '').toLowerCase()) || cmp(String(a.id).toLowerCase(), String(b.id).toLowerCase()));
        const total = rows.length;
        const items = rows.slice(off, off + lim).map((x) => {
          const parent = x.parentProviderId ? s.providers.find((y) => y.id === x.parentProviderId) : null;
          return {
            providerId: x.id,
            name: x.name,
            area: x.area || null,
            isActive: x.isActive !== false && x.active !== false,
            isSample: Boolean(x.isSample),
            parentProviderId: x.parentProviderId || null,
            parentName: parent ? parent.name : null,
            branchCount: count(x.id)
          };
        });
        return { items, meta: buildMeta({ page: p, limit: lim, total }) };
      },
      async getProviderChainInfo(providerId) {
        const p = s.providers.find((x) => x.id === providerId);
        if (!p) return null;
        return {
          providerId: p.id,
          name: p.name,
          isSample: Boolean(p.isSample),
          isActive: p.isActive !== false && p.active !== false,
          parentProviderId: p.parentProviderId || null
        };
      },
      async listProviderBranches(providerId) {
        return s.providers
          .filter((x) => x.parentProviderId === providerId)
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((x) => ({ providerId: x.id, name: x.name, isActive: x.isActive !== false && x.active !== false }));
      },
      async setProviderParent(providerId, parentProviderId) {
        const p = s.providers.find((x) => x.id === providerId);
        if (p) p.parentProviderId = parentProviderId;
      },

      async overview() {
        // Đếm theo cùng định nghĩa SQL thật
        const provUsers = s.users.filter((u) => u.role === 'provider');
        const providers = {
          pending:  provUsers.filter((u) => u.status === 'pending').length,
          active:   provUsers.filter((u) => u.status === 'active').length,
          disabled: provUsers.filter((u) => u.status === 'disabled').length,
          rejected: provUsers.filter((u) => u.status === 'rejected').length
        };

        const facilitiesActive = s.providers.filter((p) => p.active !== false && !p.isSample).length;
        const vetsActive = s.users.filter((u) => u.role === 'vet' && u.status === 'active').length;
        const customersActive = s.users.filter((u) => u.role === 'customer' && u.status === 'active').length;

        const bookings = {
          pending:   s.bookings.filter((b) => b.status === 'pending').length,
          confirmed: s.bookings.filter((b) => b.status === 'confirmed').length,
          completed: s.bookings.filter((b) => b.status === 'completed').length,
          cancelled: s.bookings.filter((b) => b.status === 'cancelled').length,
          no_show:   s.bookings.filter((b) => b.status === 'no_show').length,
          total:     s.bookings.length
        };

        // Đếm docs theo trạng thái
        const docMap = {};
        for (const c of s.chunks) {
          if (!docMap[c.docSlug]) docMap[c.docSlug] = [];
          docMap[c.docSlug].push(c.reviewStatus || 'pending-veterinary-review');
        }
        let pendingDocs = 0, approvedDocs = 0, rejectedDocs = 0, mixedDocs = 0;
        for (const statuses of Object.values(docMap)) {
          const unique = [...new Set(statuses)];
          if (unique.length > 1) mixedDocs++;
          else if (unique[0] === 'approved') approvedDocs++;
          else if (unique[0] === 'rejected') rejectedDocs++;
          else pendingDocs++;
        }
        const knowledge = {
          docs: Object.keys(docMap).length,
          pendingDocs, approvedDocs, rejectedDocs, mixedDocs,
          chunks: s.chunks.length,
          approvedChunks: s.chunks.filter((c) => c.reviewStatus === 'approved').length
        };

        return { providers, facilitiesActive, vetsActive, customersActive, bookings, knowledge };
      }
    },
    providerMember: {
      async transaction(work) {
        return models.admin.transaction(work);
      },
      async listVets({ providerId, page = 1, limit = 20 }) {
        const p = Math.max(1, Number(page) || 1);
        const lim = Math.max(1, Math.min(50, Number(limit) || 20));
        const off = (p - 1) * lim;

        let filtered = s.users.filter((u) => u.role === 'vet' && u.providerId === providerId);
        const total = filtered.length;

        filtered.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || String(a.id || '').localeCompare(String(b.id || '')));
        const paged = filtered.slice(off, off + lim).map((u) => ({
          id: u.id,
          role: u.role,
          status: u.status,
          fullName: u.fullName,
          email: u.email,
          phone: u.phone,
          providerId: u.providerId,
          mustChangePassword: Boolean(u.mustChangePassword),
          createdAt: u.createdAt
        }));

        return {
          vets: clone(paged),
          meta: buildMeta({ page: p, limit: lim, total })
        };
      },
      async listVetOptions(providerId) {
        return s.users
          .filter((u) => {
            if (u.role !== 'vet' || u.status !== 'active') return false;
            const vf = s.vetFacilities.find((x) => x.vetId === u.id && x.providerId === providerId);
            if (vf) return vf.status === 'active';
            return u.providerId === providerId;
          })
          .sort((a, b) => (a.providerId === providerId ? 0 : 1) - (b.providerId === providerId ? 0 : 1)
            || String(a.fullName || '').localeCompare(String(b.fullName || ''))
            || String(a.id || '').localeCompare(String(b.id || '')))
          .slice(0, 200)
          .map((u) => ({ id: u.id, fullName: u.fullName, isPrimary: u.providerId === providerId }));
      },
      async getVetForUpdate(tx, vetId) {
        const u = s.users.find((x) => x.id === vetId && x.role === 'vet');
        if (!u) return null;
        return {
          id: u.id,
          role: u.role,
          status: u.status,
          fullName: u.fullName,
          email: u.email,
          phone: u.phone,
          providerId: u.providerId,
          mustChangePassword: Boolean(u.mustChangePassword),
          createdAt: u.createdAt
        };
      },
      async updateVetStatus(tx, vetId, status, incrementTokenVersion = false) {
        const u = s.users.find((x) => x.id === vetId);
        if (u) {
          u.status = status;
          if (incrementTokenVersion) {
            u.tokenVersion = (u.tokenVersion || 0) + 1;
          }
        }
      },
      async getOverview(providerId, { today, nowTime, weekEnd }) {
        const bs = s.bookings.filter((b) => b.providerId === providerId);
        const onToday = bs.filter((b) => b.date === today);
        const cnt = (st) => onToday.filter((b) => b.status === st).length;
        const vets = s.users.filter((u) => u.role === 'vet' && u.providerId === providerId);
        const svs = s.services.filter((x) => x.providerId === providerId);
        const awaitingClose = bs.filter((b) => b.status === 'confirmed' && (b.checkoutDate ? b.checkoutDate <= today : (b.date < today || (b.date === today && b.time <= nowTime)))).length;
        return {
          bookings: {
            today: { pending: cnt('pending'), confirmed: cnt('confirmed'), completed: cnt('completed'),
                     cancelled: cnt('cancelled'), no_show: cnt('no_show'), total: onToday.length },
            pendingFromToday: bs.filter((b) => b.status === 'pending' && b.date >= today).length,
            pendingBeforeToday: bs.filter((b) => b.status === 'pending' && b.date < today).length,
            upcoming7Days: bs.filter((b) => ['pending', 'confirmed'].includes(b.status) && b.date >= today && b.date <= weekEnd).length
          },
          vets: { active: vets.filter((u) => u.status === 'active').length, disabled: vets.filter((u) => u.status === 'disabled').length },
          services: { active: svs.filter((x) => x.active !== false).length, inactive: svs.filter((x) => x.active === false).length },
          awaitingClose,
          needsReassignCount: bs.filter((b) => needsReassignOf(b, today)).length
        };
      },
      async getRevenue(providerId, { fromDate, toDate }) {
        const completed = s.bookings.filter((b) => b.providerId === providerId && b.status === 'completed');
        const byDate = new Map();
        for (const b of completed) {
          if (b.date >= fromDate && b.date <= toDate) {
            const cur = byDate.get(b.date) || { date: b.date, completedCount: 0, revenueVnd: 0 };
            cur.completedCount += 1;
            cur.revenueVnd += totalOf(b);
            byDate.set(b.date, cur);
          }
        }
        return {
          daily: [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)),
          allTimeCompletedCount: completed.length,
          allTimeRevenueVnd: completed.reduce((acc, b) => acc + totalOf(b), 0)
        };
      },
      async listServiceCategories(providerId) {
        const map = new Map();
        for (const x of s.services.filter((v) => v.providerId === providerId && v.active !== false)) {
          const cur = map.get(x.category) || { category: x.category, categoryLabel: x.categoryLabel, count: 0 };
          cur.count += 1;
          map.set(x.category, cur);
        }
        return [...map.values()].sort((a, b) => (a.category < b.category ? -1 : 1));
      },
      async getProviderProfile(providerId) {
        const p = s.providers.find((x) => x.id === providerId);
        if (!p) return null;
        return {
          id: p.id,
          name: p.name,
          area: p.area,
          type: p.type,
          address: p.address || null,
          phone: p.phone || null,
          description: p.description || null,
          licenseNo: p.licenseNo || null,
          taxCode: p.taxCode || null,
          hasLicenseDocument: Boolean(p.licenseDocKey),
          licenseDocumentUpdatedAt: p.licenseDocUpdatedAt || null,
          isActive: p.active !== false && p.isActive !== false,
          isSample: Boolean(p.isSample),
          updatedAt: p.updatedAt || null
        };
      },
      async getProviderForUpdate(tx, providerId) {
        const p = s.providers.find((x) => x.id === providerId);
        if (!p) return null;
        return {
          id: p.id,
          name: p.name,
          area: p.area,
          type: p.type,
          address: p.address || null,
          phone: p.phone || null,
          description: p.description || null,
          licenseNo: p.licenseNo || null,
          taxCode: p.taxCode || null,
          hasLicenseDocument: Boolean(p.licenseDocKey),
          licenseDocumentUpdatedAt: p.licenseDocUpdatedAt || null,
          isActive: p.active !== false,
          isSample: Boolean(p.isSample),
          updatedAt: p.updatedAt || null
        };
      },
      async getLicenseDocRef(providerId) {
        const p = s.providers.find((x) => x.id === providerId);
        if (!p || !p.licenseDocKey) return null;
        return {
          key: p.licenseDocKey,
          mime: p.licenseDocMime || null,
          updatedAt: p.licenseDocUpdatedAt || null
        };
      },
      async setLicenseDoc(tx, providerId, { key, mime, at }) {
        const p = s.providers.find((x) => x.id === providerId);
        if (p) {
          p.licenseDocKey = key;
          p.licenseDocMime = mime;
          p.licenseDocUpdatedAt = at;
          p.updatedAt = at;
        }
      },
      async clearLicenseDoc(tx, providerId, updatedAt) {
        const p = s.providers.find((x) => x.id === providerId);
        if (p) {
          p.licenseDocKey = null;
          p.licenseDocMime = null;
          p.licenseDocUpdatedAt = null;
          p.updatedAt = updatedAt;
        }
      },
      async updateProviderProfile(tx, providerId, fields, updatedAt) {
        const p = s.providers.find((x) => x.id === providerId);
        if (p) {
          p.address = fields.address;
          p.phone = fields.phone;
          p.description = fields.description;
          p.licenseNo = fields.licenseNo;
          p.taxCode = fields.taxCode;
          p.updatedAt = updatedAt;
        }
      },
      async listServices({ providerId, page = 1, limit = 20 }) {
        const p = Math.max(1, Number(page) || 1);
        const lim = Math.max(1, Math.min(50, Number(limit) || 20));
        const off = (p - 1) * lim;

        let filtered = s.services.filter((x) => x.providerId === providerId);
        const total = filtered.length;

        filtered.sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || '') || String(a.id || '').localeCompare(String(b.id || '')));
        const paged = filtered.slice(off, off + lim).map((x) => ({
          id: x.id,
          providerId: x.providerId,
          category: x.category,
          categoryLabel: x.categoryLabel,
          name: x.name,
          description: x.description || '',
          priceVnd: x.priceVnd,
          unit: x.unit,
          slotCapacity: x.slotCapacity,
          durationMinutes: x.durationMinutes || 30,
          depositPercent: x.depositPercent || 0,
          isActive: x.active !== false,
          isSample: Boolean(x.isSample),
          createdAt: x.createdAt
        }));

        return {
          services: clone(paged),
          meta: buildMeta({ page: p, limit: lim, total })
        };
      },
      async countServices(tx, providerId) {
        return s.services.filter((x) => x.providerId === providerId).length;
      },
      async getServiceForUpdate(tx, serviceId) {
        const x = s.services.find((sv) => sv.id === serviceId);
        if (!x) return null;
        return {
          id: x.id,
          providerId: x.providerId,
          category: x.category,
          categoryLabel: x.categoryLabel,
          name: x.name,
          description: x.description || '',
          priceVnd: x.priceVnd,
          unit: x.unit,
          slotCapacity: x.slotCapacity,
          durationMinutes: x.durationMinutes || 30,
          depositPercent: x.depositPercent || 0,
          isActive: x.active !== false,
          isSample: Boolean(x.isSample),
          createdAt: x.createdAt
        };
      },
      async findServiceByName(tx, providerId, name, excludeServiceId = null) {
        const trimmed = (name || '').trim().toLowerCase();
        const found = s.services.find((x) =>
          x.providerId === providerId &&
          (x.name || '').trim().toLowerCase() === trimmed &&
          (!excludeServiceId || x.id !== excludeServiceId)
        );
        return found ? { ServiceId: found.id, Name: found.name } : null;
      },
      async serviceIdExists(tx, serviceId) {
        return s.services.some((x) => x.id === serviceId);
      },
      async createService(tx, service) {
        s.services.push({
          id: service.id,
          providerId: service.providerId,
          category: service.category,
          categoryLabel: service.categoryLabel,
          name: service.name,
          description: service.description || '',
          priceVnd: service.priceVnd,
          unit: service.unit,
          slotCapacity: service.slotCapacity,
          durationMinutes: service.durationMinutes || 30,
          depositPercent: service.depositPercent || 0,
          active: Boolean(service.isActive),
          isSample: Boolean(service.isSample),
          createdAt: service.createdAt instanceof Date ? service.createdAt.toISOString() : service.createdAt || tick()
        });
      },
      async updateService(tx, serviceId, fields) {
        const x = s.services.find((sv) => sv.id === serviceId);
        if (x) {
          x.name = fields.name;
          x.description = fields.description;
          x.category = fields.category;
          x.categoryLabel = fields.categoryLabel;
          x.priceVnd = fields.priceVnd;
          x.unit = fields.unit;
          x.slotCapacity = fields.slotCapacity;
          if (fields.durationMinutes !== undefined) x.durationMinutes = fields.durationMinutes;
          if (fields.depositPercent !== undefined) x.depositPercent = fields.depositPercent;
        }
      },
      async setServiceActive(tx, serviceId, isActive) {
        const x = s.services.find((sv) => sv.id === serviceId);
        if (x) {
          x.active = Boolean(isActive);
        }
      }
    },
    catalog: {
      async listProviders() {
        return s.providers.filter((p) => p.active !== false).map((p) => {
          const sum = providerRatingSummary(p.id, Boolean(p.isSample));
          return {
            id: p.id,
            name: p.name,
            area: p.area,
            type: p.type,
            address: p.address || null,
            phone: p.phone || null,
            description: p.description || null,
            isSample: Boolean(p.isSample),
            ratingAvg: sum.avg,
            ratingCount: sum.count
          };
        });
      },
      async listServices({ category, providerId, q }) {
        return s.services.filter((x) => x.active !== false)
          .filter((x) => {
            const p = s.providers.find((prov) => prov.id === x.providerId);
            return p && p.active !== false;
          })
          .filter((x) => (!category || x.category === category) && (!providerId || x.providerId === providerId))
          .filter((x) => !q || x.name.toLowerCase().includes(q.toLowerCase()))
          .map(svcOut);
      },
      async getService(id) {
        const x = s.services.find((v) => v.id === id && v.active !== false);
        if (!x) return null;
        const p = s.providers.find((prov) => prov.id === x.providerId);
        if (!p || p.active === false) return null;
        return svcOut(x);
      }
    },
    pets: {
      async listByOwner(o) { return s.pets.filter((p) => p.ownerId === o).map(petOut); },
      async getByOwner(id, o) { return petOut(s.pets.find((p) => p.id === id && p.ownerId === o)) || null; },
      async getById(id) { return petOut(s.pets.find((p) => p.id === id)) || null; },
      async create(pet, weight, max) {
        if (s.pets.filter((p) => p.ownerId === pet.ownerId).length >= max) throw new LimitError('limit');
        s.pets.push(clone(pet));
        if (weight) s.metrics.push({ id: weight.id, petId: pet.id, weightKg: weight.weightKg, measuredOn: weight.measuredOn, createdAt: tick() });
        return petOut(pet);
      },
      async update(id, o, ch, newWeight) {
        const p = s.pets.find((x) => x.id === id && x.ownerId === o);
        if (!p) return null;
        Object.assign(p, clone(ch));
        if (Object.prototype.hasOwnProperty.call(ch, 'photo')) {
          p.photoUrl = null;
          p.photoPublicId = null;
        }
        if (newWeight) s.metrics.push({ id: newWeight.id, petId: id, weightKg: newWeight.weightKg, measuredOn: newWeight.measuredOn, createdAt: tick() });
        return petOut(p);
      },
      async getPhotoPublicId(id, o) {
        const p = s.pets.find((x) => x.id === id && x.ownerId === o);
        return p ? (p.photoPublicId || null) : null;
      },
      async setPhoto(tx, petId, o, { url, publicId }) {
        const p = s.pets.find((x) => x.id === petId && x.ownerId === o);
        if (!p) return null;
        const previousPublicId = p.photoPublicId || null;
        p.photoUrl = url;
        p.photoPublicId = publicId;
        p.photo = null;
        return { previousPublicId };
      },
      async clearPhoto(tx, petId, o) {
        const p = s.pets.find((x) => x.id === petId && x.ownerId === o);
        if (!p) return null;
        const previousPublicId = p.photoPublicId || null;
        p.photoUrl = null;
        p.photoPublicId = null;
        p.photo = null;
        return { previousPublicId };
      },
      async remove(id, o, {protectActive=false}={}) {
        if (protectActive && s.bookings.some(b=>b.petId===id && b.ownerId===o && ['pending','confirmed'].includes(b.status))) return {active:true};
        const i = s.pets.findIndex((p) => p.id === id && p.ownerId === o);
        if (i < 0) return { deleted: false, photoPublicId: null };
        const photoPublicId = s.pets[i].photoPublicId || null;
        s.pets.splice(i, 1);
        s.metrics = s.metrics.filter((m) => m.petId !== id); s.vaccs = s.vaccs.filter((v) => v.petId !== id);
        s.records = s.records.filter((r) => r.petId !== id);
        s.bookings.forEach((b) => { if (b.petId === id) b.petId = null; }); // ON DELETE SET NULL
        s.chatSessions.forEach((cs) => { if (cs.petId === id) cs.petId = null; }); // ON DELETE SET NULL
        return { deleted: true, photoPublicId };
      }
    },
    health: {
      async listWeights(petId) {
        return s.metrics.filter((m) => m.petId === petId && (m.metricType || 'weight') === 'weight')
          .sort((a, b) => a.measuredOn.localeCompare(b.measuredOn) || a.createdAt.localeCompare(b.createdAt))
          .map((m) => ({ id: m.id, weightKg: m.weightKg, measuredOn: m.measuredOn, source: m.source || 'owner' }));
      },
      async addWeight(w) { s.metrics.push({ metricType: 'weight', source: 'owner', bookingId: null, ...w, createdAt: tick() }); return { id: w.id, weightKg: w.weightKg, measuredOn: w.measuredOn }; },
      async listTemperatures(petId) {
        return s.metrics.filter((m) => m.petId === petId && m.metricType === 'temperature')
          .sort((a, b) => a.measuredOn.localeCompare(b.measuredOn) || a.createdAt.localeCompare(b.createdAt))
          .map((m) => ({ id: m.id, temperatureC: m.temperatureC, measuredOn: m.measuredOn, source: m.source || 'clinic' }));
      },
      async addTemperature(t) { s.metrics.push({ metricType: 'temperature', source: 'clinic', bookingId: null, ...t, createdAt: tick() }); return { id: t.id, temperatureC: t.temperatureC, measuredOn: t.measuredOn }; },
      async getWeight(petId, id) {
        const m = s.metrics.find((x) => x.id === id && x.petId === petId && (x.metricType || 'weight') === 'weight');
        return m ? { id: m.id, weightKg: m.weightKg, measuredOn: m.measuredOn, source: m.source || 'owner', bookingId: m.bookingId || null } : null;
      },
      async deleteWeight(petId, id) { const n = s.metrics.length; s.metrics = s.metrics.filter((m) => !(m.id === id && m.petId === petId && (m.metricType || 'weight') === 'weight' && (m.source || 'owner') === 'owner')); return s.metrics.length < n; },
      async listVaccinations(petId) { return clone(s.vaccs.filter(v=>v.petId===petId).map(({bookingId,...v})=>v)); },
      async listVaccinationsForOwner(o) { const ids = new Set(s.pets.filter((p) => p.ownerId === o).map((p) => p.id)); return clone(s.vaccs.filter((v) => ids.has(v.petId))); },
      async getVaccination(petId, id) { return clone(s.vaccs.find((v) => v.id === id && v.petId === petId)) || null; },
      async addVaccination(v) { if (v.bookingId && s.vaccs.some(o=>o.bookingId===v.bookingId && o.vaccineName.toLowerCase()===v.vaccineName.toLowerCase() && o.administeredOn===v.administeredOn)) throw conflict('Mũi tiêm này đã được ghi cho lịch hẹn.',{},'already_recorded'); s.vaccs.push({ createdAt: tick(), ...clone(v) }); return v; },
      async deleteVaccination(petId, id) { const n = s.vaccs.length; s.vaccs = s.vaccs.filter((v) => !(v.id === id && v.petId === petId)); return s.vaccs.length < n; },
      async listMedicalRecords(petId) {
        return s.records.filter((r) => r.petId === petId).sort((a, b) => b.visitDate.localeCompare(a.visitDate) || b.id.localeCompare(a.id))
          .map((r) => { const vet = s.users.find((u) => u.id === r.vetId); return { id: r.id, visitDate: r.visitDate, vetName: vet ? vet.fullName : null, subjective: r.subjective, objective: r.objective, assessment: r.assessment, plan: r.plan, nextVisitDate: r.nextVisitDate || null, bookingId: r.bookingId || null }; });
      },
      async listMedicalRecordsPaginated(petId, { offset = 0, limit = 10 } = {}) {
        const all = await this.listMedicalRecords(petId);
        return { rows: all.slice(offset, offset + limit), total: all.length };
      },
      async getMedicalRecordByBooking(bookingId) {
        const r = s.records.find((x) => x.bookingId === bookingId);
        if (!r) return null;
        const vet = s.users.find((u) => u.id === r.vetId);
        return { id: r.id, visitDate: r.visitDate, vetName: vet ? vet.fullName : null, subjective: r.subjective, objective: r.objective, assessment: r.assessment, plan: r.plan, nextVisitDate: r.nextVisitDate || null };
      },
      async listAddenda(ids) {
        return (s.addenda || []).filter((a) => ids.includes(a.recordId)).map((a) => ({ recordId: a.recordId, reason: a.reason, content: a.content, createdAt: a.createdAt, vetName: (s.users.find((u) => u.id === a.vetId) || {}).fullName || null }));
      },
      async addAddendum(a) { (s.addenda ||= []).push({ ...a, createdAt: tick() }); },
      async addMedicalRecord(m) {
        if (m.bookingId && s.records.some((r) => r.bookingId === m.bookingId)) {
          throw conflict('Lịch hẹn này đã có bệnh án.', {}, 'already_recorded');
        }
        // Mô phỏng CK_MedicalRecords_NextVisit: ngày tái khám không sớm hơn ngày khám.
        if (m.nextVisitDate && m.nextVisitDate < m.visitDate) throw new Error('CHECK constraint CK_MedicalRecords_NextVisit violated');
        s.records.push(clone(m));
        const vet = s.users.find((u) => u.id === m.vetId);
        return { id: m.id, visitDate: m.visitDate, vetName: vet ? vet.fullName : null, subjective: m.subjective, objective: m.objective, assessment: m.assessment, plan: m.plan, nextVisitDate: m.nextVisitDate || null };
      },
      async hasClinicalRecord(id){return s.records.some(r=>r.bookingId===id)||(s.medicalRecords||[]).some(r=>r.bookingId===id)||s.vaccs.some(v=>v.bookingId===id)||s.metrics.some(m=>m.bookingId===id);},
      async listDueHealthReminders({today,through,limit}) {
        const latest=new Map();
        for(const v of s.vaccs.slice().sort((a,b)=>(a.source==='clinic'?0:1)-(b.source==='clinic'?0:1)||b.administeredOn.localeCompare(a.administeredOn)||String(b.createdAt).localeCompare(String(a.createdAt)))){
          const key=v.petId+'|'+v.vaccineName.trim().toLowerCase();
          if (!latest.has(key)) latest.set(key,{...v,kind:'vaccine',date:v.nextDueOn});
        }
        for(const r of s.records.slice().sort((a,b)=>b.visitDate.localeCompare(a.visitDate)||String(b.id).localeCompare(String(a.id)))){
          const key=r.petId+'|followup';
          if (!latest.has(key)) latest.set(key,{...r,kind:'followup',date:r.nextVisitDate});
        }
        return [...latest.values()].filter(r=>r.date>=today&&r.date<=through).map(r=>{
          const pet=s.pets.find(p=>p.id===r.petId);
          return pet&&{id:r.id,petId:r.petId,petName:pet.name,ownerId:pet.ownerId,date:r.date,kind:r.kind};
        }).filter(r=>r && s.users.some(u=>u.id===r.ownerId&&u.status==='active') && !s.notifications.some(n=>n.userId===r.ownerId&&n.dedupeKey===`health:${r.kind}:${r.id}:${r.date}`)).sort((a,b)=>a.date.localeCompare(b.date)).slice(0,limit);
      },
      async listNextVisitsByOwner(o, { today, limit = 5 }) {
        const petIds = new Map(s.pets.filter((p) => p.ownerId === o).map((p) => [p.id, p.name]));
        return s.records
          .filter((r) => petIds.has(r.petId) && r.nextVisitDate && r.nextVisitDate >= today)
          .sort((a, b) => a.nextVisitDate.localeCompare(b.nextVisitDate) || a.id.localeCompare(b.id))
          .slice(0, limit)
          .map((r) => ({ petId: r.petId, petName: petIds.get(r.petId), date: r.nextVisitDate, recordId: r.id }));
      }
    },
    reviews: {
      async create({ id, bookingId, userId, providerId, rating, comment }) {
        if (s.reviews.some((r) => r.bookingId === bookingId)) {
          const err = new Error('Violation of UNIQUE KEY constraint UX_Reviews_Booking');
          err.number = 2627;
          throw err;
        }
        const row = {
          id,
          bookingId,
          userId,
          providerId,
          rating: Number(rating),
          comment: comment ?? null,
          createdAt: tick()
        };
        s.reviews.push(row);
        return clone(row);
      },
      async getByBooking(bookingId) {
        return clone(s.reviews.find((r) => r.bookingId === bookingId) || null);
      },
      async findActiveProvider(providerId) {
        const p = s.providers.find((x) => x.id === providerId && x.active !== false);
        return p ? { id: p.id, isSample: Boolean(p.isSample) } : null;
      },
      async listByProvider(providerId, { offset = 0, limit = 20, includeBookingInfo = false } = {}) {
        const all = s.reviews
          .filter((r) => !r.hiddenAt && r.providerId === providerId)
          .slice()
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
        const total = all.length;
        const avg = total === 0
          ? null
          : Math.round((all.reduce((acc, r) => acc + Number(r.rating), 0) / total) * 10) / 10;
        const items = all.slice(offset, offset + limit).map((r) => {
          const u = s.users.find((x) => x.id === r.userId);
          const base = {
            id: r.id,
            rating: r.rating,
            comment: r.comment ?? null,
            reviewerFullName: u ? u.fullName : '',
            createdAt: r.createdAt
          };
          if (includeBookingInfo) {
            const b = s.bookings.find((x) => x.id === r.bookingId);
            base.bookingCode = b ? b.code : null;
            base.serviceName = b ? b.serviceName : null;
          }
          return base;
        });
        return { summary: { avg, count: total }, items, total };
      }
    },
    clinical: {
      async listPrescription(id) { return clone((s.clinical[id] || {}).prescription || []); },
      async listLabResults(id) { return clone((s.clinical[id] || {}).labResults || []); },
      async replacePrescription(_tx, id, _vetId, items) { (s.clinical[id] ||= {}).prescription = clone(items); },
      async replaceLabResults(_tx, id, _vetId, results) { (s.clinical[id] ||= {}).labResults = clone(results); },
      async listAttachments(id) { return clone(s.attachments.filter((a) => a.bookingId === id)); },
      async addRevision(_tx, r) { s.revisions.push(clone(r)); },
      async listRevisions(id) { return clone(s.revisions.filter((r) => r.bookingId === id)).map(({ kind, replacedAt, rows }) => ({ kind, replacedAt, rows })); },
      async getAttachment(id, aid) { return clone(s.attachments.find((a) => a.bookingId === id && a.id === aid) || null); },
      async addAttachment(_tx, a) { s.attachments.push(clone(a)); },
      async removeAttachment(_tx, aid) { const i = s.attachments.findIndex((a) => a.id === aid); if (i >= 0) s.attachments.splice(i, 1); }
    },
    drugs: {
      async list(pid) { return clone((s.drugs || []).filter((d) => d.providerId === pid && d.isActive)).map(({ id, name, unit, priceVnd }) => ({ id, name, unit, priceVnd })); },
      async insert(d) { const id = require('node:crypto').randomUUID(); (s.drugs ||= []).push({ ...clone(d), id, isActive: true }); return id; },
      async update(d) { Object.assign(s.drugs.find((x) => x.id === d.id && x.providerId === d.providerId), clone(d)); },
      async deactivate(pid, id) { const d = s.drugs.find((x) => x.id === id && x.providerId === pid); if (d) d.isActive = false; }
    },
    care: {
      async state(id) {
        const b = s.bookings.find((x) => x.id === String(id).toLowerCase());
        return b ? { id: b.id, code: b.code, ownerId: b.ownerId, providerId: b.providerId, serviceId: b.serviceId, serviceName: b.serviceName,
          petId: b.petId, petName: b.petName, vetId: b.vetId || null, preferredVetId: b.preferredVetId || null, status: b.status, date: b.date, time: b.time, checkoutDate: b.checkoutDate || null,
          stayHours: b.stayHours || null, confirmedAt: b.confirmedAt || null, checkedInAt: b.checkedInAt || null, checkinRequired: b.checkinRequired !== false,
          source: b.source || 'online', priceVnd: b.priceVnd, depositVnd: b.depositVnd || 0 } : null;
      },
      async setCheckIn({ bookingId, at }) { s.bookings.find((x) => x.id === bookingId).checkedInAt = at; },
      async listUnattended(today) { const out = []; for (const b of s.bookings) if (b.status === 'confirmed' && b.checkinRequired !== false && !b.checkedInAt && b.date <= today) out.push(await this.state(b.id)); return out; },
      async listInProgress() { const out = []; for (const b of s.bookings) if (b.status === 'confirmed' && b.checkedInAt) out.push(await this.state(b.id)); return out; },
      async markCounter(id) { Object.assign(s.bookings.find((x) => x.id === id), { source: 'counter', depositVnd: 0 }); },
      async restoreConfirmation({ bookingId, ...fields }) { Object.assign(s.bookings.find((x) => x.id === bookingId), fields); },
      async sourceReport(pid, from, to) {
        const out = {};
        for (const b of s.bookings) {
          if (b.providerId !== pid || b.status === 'cancelled' || b.date < from || b.date > to) continue;
          const row = out[b.source || 'online'] ||= { source: b.source || 'online', count: 0, revenueVnd: 0 };
          row.count += 1;
          if (b.status === 'completed') row.revenueVnd += totalDue(b.priceVnd, s.charges.filter((c) => c.bookingId === b.id));
        }
        return Object.values(out);
      },
      async insertProposal(p) { s.proposals.push({ ...p, id: require('node:crypto').randomUUID(), status: 'pending' }); },
      async getProposal(id) { return clone(s.proposals.find((p) => p.id === id) || null); },
      async listProposals(bookingId) { return clone(s.proposals.filter((p) => p.bookingId === bookingId)); },
      async listPendingProposals() { return clone(s.proposals.filter((p) => p.status === 'pending')); },
      async closeProposal({ id, status }) { const p = s.proposals.find((x) => x.id === id && x.status === 'pending'); if (p) p.status = status; },
      async insertComplaint(c) { s.complaints.push({ reply: null, offerVnd: null, repliedAt: null, resolution: null, refundVnd: null, adminNote: null, resolvedAt: null, ...c, id: require('node:crypto').randomUUID(), status: 'open' }); },
      async getComplaint(id) { const c = s.complaints.find((x) => x.id === id); return c ? withBooking(c) : null; },
      async listComplaints({ ownerId = null, providerId = null } = {}) { return s.complaints.map(withBooking).filter((c) => (!ownerId || c.ownerId === ownerId) && (!providerId || c.providerId === providerId)); },
      async updateComplaint(c) { const row = s.complaints.find((x) => x.id === c.id); for (const k of ['status', 'reply', 'offerVnd', 'repliedAt', 'resolution', 'refundVnd', 'adminNote', 'resolvedAt']) row[k] = c[k]; },
      async getReview(id) { const r = s.reviews.find((x) => x.id === id); return r ? clone(r) : null; },
      async listReviews(pid) { return clone(s.reviews.filter((r) => !pid || r.providerId === pid)); },
      async replyReview(id, reply, at) { Object.assign(s.reviews.find((x) => x.id === id), { reply, repliedAt: at }); },
      async hideReview(id, reason, at) { Object.assign(s.reviews.find((x) => x.id === id), { hiddenAt: at, hiddenReason: reason }); },
      async held({ serviceId, date, time, excludeId = null }) {
        const n = s.proposals.filter((p) => p.status === 'pending' && p.date === date && p.time === time && p.bookingId !== excludeId && s.bookings.find((b) => b.id === p.bookingId)?.serviceId === serviceId).length;
        return { count: n, minutes: 0 };
      }
    },

    chain: {
      async lockProvider() {},
      async listParentCandidates(except) {
        return s.providers.filter((p) => !p.isSample && p.isActive !== false && !p.parentProviderId && p.id !== except).map((p) => ({ providerId: p.id, name: p.name, area: p.area }));
      },
      async listRequests(pid) { return clone(s.chainRequests.filter((r) => r.childProviderId === pid || r.parentProviderId === pid)).map(namedRequest).reverse(); },
      async getRequest(id) { const r = s.chainRequests.find((x) => x.id === id); return r ? namedRequest(clone(r)) : null; },
      async insertRequest(r) { s.chainRequests.push({ kind: 'join', ...r, id: require('node:crypto').randomUUID(), status: 'pending', reason: null, decidedAt: null }); },
      async closeRequest({ id, status, reason = null, at }) { const r = s.chainRequests.find((x) => x.id === id && x.status === 'pending'); if (r) Object.assign(r, { status, reason, decidedAt: at }); },
      async listPendingLeaves() { return clone(s.chainRequests.filter((r) => r.kind === 'leave' && r.status === 'pending')).map(namedRequest); },
      async countActiveTransferred(pid) {
        return s.bookings.filter((b) => (b.status === 'pending' || b.status === 'confirmed')
          && s.transfers.some((t) => t.bookingId === b.id && t.fromProviderId !== t.toProviderId && (t.fromProviderId === pid || t.toProviderId === pid))).length;
      },
      async serviceRevenue(pid, from, to) {
        return s.bookings.filter((b) => b.providerId === pid && b.status === 'completed' && b.date >= from && b.date <= to)
          .reduce((n, b) => n + totalDue(b.priceVnd, s.charges.filter((c) => c.bookingId === b.id)), 0);
      }
    },

    settlements: {
      async listByBooking(bookingId) { return clone(s.slips.filter((t) => t.bookingId === bookingId)).map(named); },
      async listByProvider(pid) { return clone(s.slips.filter((t) => t.status !== 'cancelled' && (t.fromProviderId === pid || t.toProviderId === pid))).map(named).reverse(); },
      async listOpen() { return clone(s.slips.filter((t) => t.status === 'pending' || t.status === 'sent')).map(named); },
      async get(id) { const t = s.slips.find((x) => x.id === String(id).toLowerCase()); return t ? named(clone(t)) : null; },
      async insert(t) {
        if (s.slips.some((x) => x.status === 'pending' && x.bookingId === t.bookingId && x.fromProviderId === t.fromProviderId && x.toProviderId === t.toProviderId)) throw new Error('UX_Transfers_OnePending');
        const id = require('node:crypto').randomUUID();
        s.slips.push({ method: null, reference: null, rejectReason: null, sentAt: null, receivedAt: null, ...clone(t), id, status: 'pending' });
        return id;
      },
      async update(t) {
        const row = s.slips.find((x) => x.id === t.id);
        for (const k of ['amountVnd', 'status', 'method', 'reference', 'rejectReason', 'sentAt', 'receivedAt']) row[k] = t[k];
      },
      async syncCandidates(pid) {
        return [...new Set(s.payments.filter((p) => {
          const b = s.bookings.find((x) => x.id === p.bookingId);
          return b && b.status === 'completed' && p.providerId && p.providerId !== b.providerId && (p.providerId === pid || b.providerId === pid);
        }).map((p) => p.bookingId))];
      },
      async movedCollections(pid) {
        const out = new Map();
        for (const p of s.payments) {
          const b = s.bookings.find((x) => x.id === p.bookingId);
          if (!b || p.providerId !== pid || b.providerId === pid || p.status !== 'confirmed') continue;
          const row = out.get(b.id) || { bookingId: b.id, code: b.code, serviceName: b.serviceName, status: b.status, branchName: s.providers.find((x) => x.id === b.providerId)?.name, heldVnd: 0 };
          row.heldVnd += p.kind === 'refund' ? -p.amountVnd : p.amountVnd;
          out.set(b.id, row);
        }
        return [...out.values()];
      }
    },

    payments: {
      async markInvoiceIssued(id, at) { const b = s.bookings.find((x) => x.id === id); if (b && !b.invoiceIssuedAt) b.invoiceIssuedAt = at; },
      async money({ providerId = null, offsetMinutes }) {
        const mine = (pid) => (providerId ? pid === providerId : !s.providers.find((p) => p.id === pid)?.isSample);
        const collected = s.payments.filter((p) => p.status === 'confirmed' && s.bookings.some((b) => b.id === p.bookingId)
          && mine(p.providerId || s.bookings.find((b) => b.id === p.bookingId).providerId))
          .map((p) => ({ day: new Date(Date.parse(p.createdAt) + offsetMinutes * 60000).toISOString().slice(0, 10), total: p.kind === 'refund' ? -p.amountVnd : p.amountVnd }));
        const outstanding = s.bookings.filter((b) => b.status === 'completed' && mine(b.providerId))
          .map((b) => ({ day: b.date, total: totalOf(b) - paidOf(b) })).filter((r) => r.total > 0);
        return { collected, outstanding };
      },
      async listPending(providerId = null) {
        return clone(s.payments.filter((p) => p.status === 'pending').map((p) => {
          const b = s.bookings.find((x) => x.id === p.bookingId);
          return b && { paymentId: p.id, bookingId: p.bookingId, kind: p.kind, amountVnd: p.amountVnd, createdAt: p.createdAt,
            providerId: p.providerId || b.providerId, code: b.code, serviceName: b.serviceName, petName: b.petName,
            disputed: Boolean(p.statusReason) };
        }).filter((r) => r && (!providerId || r.providerId === providerId)));
      },
      async serviceQuote(id) { const x = s.services.find((v) => v.id === id && !v.isSample); return x ? { priceVnd: x.priceVnd, depositPercent: x.depositPercent || 0 } : null; },
      async listCharges(id) { return clone(s.charges.filter((c) => c.bookingId === String(id).toLowerCase())).map(({ bookingId: _b, actorUserId: _a, ...c }) => c); },
      async insertCharge(c) { s.charges.push({ ...clone(c), id: require('node:crypto').randomUUID(), bookingId: String(c.bookingId).toLowerCase(), voidedAt: null, voidReason: null }); },
      async voidCharge(id, reason, at) { const c = s.charges.find((x) => x.id === id); if (c) { c.voidedAt = at; c.voidReason = reason; } },
      async setStatus({ id, status, reason = null, method = null, reference = null, at }) {
        const i = s.payments.findIndex((x) => x.id === id);
        const p = s.payments[i];
        s.payments[i] = { ...p, status, statusReason: reason, method: method || p.method, reference: reference || p.reference, createdAt: status === 'confirmed' ? at : p.createdAt };
      },
      async context(bookingId) {
        const b = s.bookings.find((x) => x.id === String(bookingId).toLowerCase());
        if (!b) return null;
        const u = s.users.find((x) => x.id === b.ownerId);
        return {
          id: b.id, code: b.code, ownerId: b.ownerId, providerId: b.providerId, status: b.status,
          priceVnd: b.priceVnd, depositVnd: b.depositVnd || 0, date: b.date, time: b.time,
          cancelledBy: b.cancelledBy || null, cancelledAt: b.cancelledAt || null, confirmedAt: b.confirmedAt || null,
          serviceName: b.serviceName, providerName: b.providerName, petName: b.petName, customerName: u?.fullName || null, invoiceIssuedAt: b.invoiceIssuedAt || null, forfeitLocked: Boolean(b.forfeitLocked)
        };
      },
      async list(bookingId) {
        return clone(s.payments.filter((p) => p.bookingId === String(bookingId).toLowerCase())).map(({ bookingId: _b, ...p }) =>
          ({ ...p, branchName: s.providers.find((x) => x.id === p.providerId)?.name || null }));
      },
      async insert(p) {
        const bookingId = String(p.bookingId).toLowerCase();
        if ((p.status === 'pending') && p.kind !== 'refund' && s.payments.some((x) => x.bookingId === bookingId && x.status === 'pending' && x.kind !== 'refund')) throw new Error('UX_Payments_OnePendingClaim');
        s.payments.push({ id: require('node:crypto').randomUUID(), bookingId, kind: p.kind, method: p.method, amountVnd: p.amountVnd, createdAt: p.createdAt,
          status: p.status || 'confirmed', providerId: p.providerId || null, reference: p.reference || null, note: p.note || null, statusReason: null });
      }
    },

    bookings: {
      async listByOwner(o, { scope = 'all', petId = null, today = '0000-00-00', time = '00:00', offset = 0, limit = 20 } = {}) {
        const isUp = (b) => (b.status === 'pending' || b.status === 'confirmed') && ((b.checkoutDate && b.checkoutDate >= today) || b.date > today || (b.date === today && b.time >= time));
        let rows = s.bookings.filter((b) => b.ownerId === o && (!petId || b.petId === petId));
        if (scope === 'upcoming') rows = rows.filter(isUp);
        else if (scope === 'history') rows = rows.filter((b) => !isUp(b));
        rows = rows.slice().sort((a, b) => {
          const ua = isUp(a) ? 1 : 0;
          const ub = isUp(b) ? 1 : 0;
          if (scope === 'all' && ua !== ub) return ub - ua;
          if (ua === 1 || scope === 'upcoming') {
            return (a.date + a.time).localeCompare(b.date + b.time) || a.id.localeCompare(b.id);
          }
          return (b.date + b.time).localeCompare(a.date + a.time) || b.id.localeCompare(a.id);
        });
        return { rows: rows.slice(offset, offset + limit).map(bookingOut), total: rows.length };
      },
      async countsByOwner(o, { today, time }) {
        const isUp = (b) => (b.status === 'pending' || b.status === 'confirmed') && ((b.checkoutDate && b.checkoutDate >= today) || b.date > today || (b.date === today && b.time >= time));
        const mine = s.bookings.filter((b) => b.ownerId === o);
        return { total: mine.length, upcomingCount: mine.filter(isUp).length };
      },
      async nextUpcomingByOwner(o, { today, time }) {
        const isUp = (b) => (b.status === 'pending' || b.status === 'confirmed') && ((b.checkoutDate && b.checkoutDate >= today) || b.date > today || (b.date === today && b.time >= time));
        const up = s.bookings.filter((b) => b.ownerId === o && isUp(b))
          .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time) || a.id.localeCompare(b.id));
        return up[0] ? bookingOut(up[0]) : null;
      },
      async getByOwner(id, o) { return bookingOut(s.bookings.find((b) => b.id === id && b.ownerId === o)) || null; },
      async getById(id) { return bookingOut(s.bookings.find((b) => b.id === id)) || null; },
      async stayAvailable({serviceId,date,checkoutDate,capacity,excludeId}) {return stayFits(stayRows(serviceId,excludeId),date,checkoutDate,capacity);},
      async hourlyStayRows({ serviceId, date, excludeId = null }) { return hourlyStayRowsFor(serviceId, date, excludeId); },
      async usedBySlot(serviceId, date, excludeId = null) {
        const out = {};
        s.bookings.filter((b) => b.serviceId === serviceId && b.date === date && b.id !== excludeId).forEach((b) => {
          const u = out[b.time] || (out[b.time] = { minutes: 0, count: 0 });
          if (ACTIVE.includes(b.status)) u.minutes += durationOf(b);
          if (b.status !== 'cancelled') u.count += 1;
        });
        return out;
      },
      async vetUsedBySlot(vetIds,date,providerId=null,{slotMinutes=90,travelMinutes=0,excludeId=null}={}) {
        return new Map(vetIds.map(id=>[String(id).toLowerCase(),vetUsageByTime(vetDay(id,date,excludeId),providerId,slotMinutes,travelMinutes)]));
      },
      async allocationPool(opts) { return allocationPoolOf(opts); },
      async ensureVetLane(_tx, {bookingId,vetId,slotMinutes,travelMinutes=0}) {
        const b=s.bookings.find(x=>x.id===bookingId);
        if (!b) return {ok:false,reason:'not_found'};
        const used=laneUsed(vetDay(vetId,b.date,bookingId),b.providerId,b.time,slotMinutes,travelMinutes);
        return fits({usedMinutes:used,durationMinutes:durationOf(b),budgetMinutes:slotMinutes}) ? {ok:true} : {ok:false,reason:'vet_slot_taken'};
      },
      async getNotificationContext(id) {
        const b = s.bookings.find((x) => x.id === id);
        if (!b) return null;
        const prov = s.providers.find((p) => p.id === b.providerId);
        return {
          id: b.id, ownerId: b.ownerId, providerId: b.providerId, providerName: prov ? prov.name : null,
          vetId: b.vetId || null, serviceName: b.serviceName, petName: b.petName || null,
          date: b.date, time: b.time, status: b.status,
          providerPhone: prov && prov.phone ? String(prov.phone).trim() || null : null,
          transferCount: s.transfers.filter((t) => t.bookingId === b.id).length,
          ownerEmail: (s.users.find((u) => u.id === b.ownerId) || {}).email || null,
          ownerStatus: (s.users.find((u) => u.id === b.ownerId) || {}).status || null,
          etaTime: etaOf(b).etaTime
        };
      },
      async acquireVetLock(tx, vetId) { return fakeAcquireVetLock(tx, vetId); },
      async countPendingByOwner(ownerId) {
        return s.bookings.filter((b) => b.ownerId === ownerId && b.status === 'pending').length;
      },

      async create(b, { vetGuard = null, scheduleGuard = null, eligibleVetIds = [], slotMinutes = 90, autoAllocate = false, travelMinutes = 0, afterWrite = null } = {}) {
        // Mô phỏng CK_Bookings_HealthNotes: ghi chú chỉ tồn tại khi đã cam kết (và ≤ 500 ký tự như NVARCHAR(500)).
        if (b.healthNotes && !b.healthDeclaration) throw new Error('CHECK constraint CK_Bookings_HealthNotes violated');
        if (b.healthNotes && String(b.healthNotes).length > 500) throw new Error('String or binary data would be truncated (HealthNotes)');
        const work = async () => {
          const svc = s.services.find((x) => x.id === b.serviceId);
          if (!svc) return { ok: false, reason: 'full' };
          const live = s.bookings.filter((x) => x.date === b.date && x.time === b.time && !['cancelled', 'no_show'].includes(x.status));
          if (live.some((x) => x.petId === b.petId) || stayClash({...b,category:svc.category}) || hourlyPetClash({ ...b, category: svc.category })) return { ok: false, reason: 'pet_clash' };
          const verdict = b.checkoutDate && svc.category === 'hotel'
            ? (stayFits(stayRows(svc.id), b.date, b.checkoutDate, svc.slotCapacity) ? { ok: true } : { ok: false, reason: 'full' })
            : (b.stayHours && svc.category === 'hotel'
              ? (hourlyStayFits(hourlyStayRowsFor(svc.id, b.date), b.time, b.stayHours, svc.slotCapacity) ? { ok: true } : { ok: false, reason: 'full' })
              : decideBooking(budgetInputOf({
                svc, providerId: b.providerId, date: b.date, time: b.time, preferredVetId: b.preferredVetId, eligibleVetIds: eligibleVetIds.map((x) => String(x).toLowerCase()), slotMinutes, travelMinutes
              })));
          if (!verdict.ok) return verdict;
          let vetId = null;
          if (autoAllocate && svc.category === 'medical' && !b.providerIsSample) {
            const chosen = chooseVet(allocationPoolOf({providerId:b.providerId,date:b.date,time:b.time,eligibleVetIds,slotMinutes,travelMinutes}),svc.durationMinutes||30,slotMinutes,b.preferredVetId);
            if (!chosen) return {ok:false,reason:'no_vet_capacity'};
            if (!b.preferredVetId) vetId=chosen;
          }
          const stayMultiplier = b.checkoutDate ? nightsBetween(b.date, b.checkoutDate) : (b.stayHours || 1);
          s.bookings.push({ ...clone(b), ...(vetId ? { vetId } : {}), ...(b.checkoutDate || b.stayHours ? { priceVnd: svc.priceVnd * stayMultiplier } : {}), durationMinutes: svc.durationMinutes || 30 });
          const added = s.bookings[s.bookings.length - 1];
          added.depositVnd = svc.isSample ? 0 : Math.round((added.priceVnd || 0) * (svc.depositPercent || 0) / 100);
          const result = { ok: true, booking: bookingOut(s.bookings[s.bookings.length - 1]) };
          if (afterWrite) {
            try { await afterWrite(result, models.admin); }
            catch (e) { s.bookings = s.bookings.filter(x => x.id !== b.id); s.notifications = s.notifications.filter(n => n.entityId !== b.id); throw e; }
          }
          return result;
        };
        return inFakeTx(async () => {
          if (!(await models.schedule.acquireIntegrityLock(models.admin))) return { ok: false, reason: 'busy' };
          if (scheduleGuard) eligibleVetIds = (await scheduleGuard(models.admin)) || eligibleVetIds;
          if (b.preferredVetId) {
            if (!(await this.acquireVetLock(models.admin, b.preferredVetId))) return { ok: false, reason: 'busy' };
            if (vetGuard) await vetGuard(models.admin);
            return withVetLock(`vet:${String(b.preferredVetId).toLowerCase()}:${b.date}:${b.time}`, work);
          }
          return work();
        });
      },
      async revenueRows({ providerId = null, from, to }) {
        return s.bookings.filter((b) => b.status === 'completed' && (!providerId || b.providerId === providerId)).map((b) => {
          const pr = s.providers.find((p) => p.id === b.providerId) || {};
          const day = b.date;
          return { day, providerId: b.providerId, providerName: pr.name, serviceName: b.serviceName, count: 1, total: totalOf(b), sample: pr.isSample };
        }).filter((r) => !r.sample && r.day >= from && r.day <= to);
      },
      async transition(executor, id, { from, to, fields = {} }) {
        const b = s.bookings.find((x) => x.id === id);
        if (!b || b.status !== from) return null;
        b.status = to;
        if (fields.cancelledAt !== undefined) b.cancelledAt = fields.cancelledAt;
        if (fields.cancelledBy !== undefined) b.cancelledBy = fields.cancelledBy;
        if (fields.cancelReason !== undefined) b.cancelReason = fields.cancelReason;
        if (fields.confirmedAt !== undefined) b.confirmedAt = fields.confirmedAt;
        if (fields.completedAt !== undefined) b.completedAt = fields.completedAt;
        if (fields.noShowAt !== undefined) b.noShowAt = fields.noShowAt;
        if (fields.vetId !== undefined) b.vetId = fields.vetId;
        if (['cancelled', 'completed', 'no_show'].includes(to)) closeProposals(b.id);
        return bookingOut(b);
      },
      // R3: phản chiếu booking.model.listPendingExpiryCandidates / expirePendingOne (cùng điều kiện, cùng thứ tự, cùng kiểu trả về).
      async listPendingExpiryCandidates({ staleBefore, graceBefore, closeDate, closeTime, limit }) {
        const sinceMs = (b) => {
          const last = s.transfers.filter((t) => t.bookingId === b.id).map((t) => Date.parse(t.createdAt)).filter(Number.isFinite);
          const created = Date.parse(b.createdAt);
          return last.length ? Math.max(created, ...last) : created;
        };
        return s.bookings
          .filter((b) => b.status === 'pending' && (
            sinceMs(b) < staleBefore.getTime()
            || (sinceMs(b) < graceBefore.getTime() && (b.date < closeDate || (b.date === closeDate && b.time < closeTime)))
          ))
          .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || String(a.id).localeCompare(String(b.id)))
          .slice(0, limit)
          .map((b) => b.id);
      },
      async expirePendingOne(id, { cancelledAt, cancelReason, decide, afterWrite = null }) {
        const b = s.bookings.find((x) => x.id === id);
        if (!b || b.status !== 'pending') return { ok: false, skipped: 'not_pending' };
        const last = s.transfers.filter((t) => t.bookingId === id).map((t) => t.createdAt).sort().pop() || null;
        const reason = decide({ status: b.status, date: b.date, time: b.time, createdAt: b.createdAt, transferredAt: last });
        if (!reason) return { ok: false, skipped: 'not_expired' };
        const before = clone(b), notifications = clone(s.notifications);
        b.status = 'cancelled';
        b.cancelledBy = 'system';
        b.cancelledAt = cancelledAt;
        b.cancelReason = cancelReason;
        closeProposals(b.id);
        if (afterWrite) { try { await afterWrite(models.admin); } catch(e) { Object.assign(b,before); s.notifications=notifications; throw e; } }
        return { ok: true, reason };
      },
      // R4: phản chiếu booking.model.listReminderCandidates / claimReminderOne (cùng điều kiện, cùng thứ tự, cùng kiểu trả về).
      async listReminderCandidates({ fromDate, fromTime, toDate, toTime, limit }) {
        const after = (b) => b.date > fromDate || (b.date === fromDate && b.time >= fromTime);
        const before = (b) => b.date < toDate || (b.date === toDate && b.time <= toTime);
        return s.bookings
          .filter((b) => b.status === 'confirmed' && !b.reminderSentAt && after(b) && before(b))
          .sort((a, b) => (a.date + a.time + a.id).localeCompare(b.date + b.time + b.id))
          .slice(0, limit)
          .map((b) => b.id);
      },
      async claimReminderOne(id, { sentAt, decide, afterWrite = null }) {
        const b = s.bookings.find((x) => x.id === id);
        if (!b || b.status !== 'confirmed' || b.reminderSentAt) return { ok: false, skipped: 'not_due' };
        if (!decide({ status: b.status, date: b.date, time: b.time, reminderSentAt: null })) return { ok: false, skipped: 'not_due' };
        const notifications = clone(s.notifications);
        b.reminderSentAt = sentAt; // kiểm-và-đặt đồng bộ (không await) = nguyên tử như UPDATE ... WHERE ReminderSentAt IS NULL
        if (afterWrite) { try { await afterWrite(models.admin); } catch(e) { b.reminderSentAt=null; s.notifications=notifications; throw e; } }
        return { ok: true };
      },
      async getByIdForProvider(id, providerId, today = null) {
        const b = s.bookings.find((x) => x.id === id && x.providerId === providerId);
        if (!b) return null;
        const svc = s.services.find((x) => x.id === b.serviceId);
        const reason = needsReassignReasonOf(b, today);
        const reassign = Boolean(reason);
        const pet = s.pets.find((p) => p.id === b.petId);
        const owner = s.users.find((u) => u.id === b.ownerId);
        const vet = b.vetId ? s.users.find((u) => u.id === b.vetId) : null;
        const prefVet = b.preferredVetId ? s.users.find((u) => u.id === b.preferredVetId) : null;
        return {
          id: b.id,
          code: b.code,
          date: b.date,
          time: b.time,
          ...(b.checkoutDate?{checkoutDate:b.checkoutDate}:{}),
          durationMinutes: durationOf(b),
          ...etaOf(b),
          status: b.status,
          serviceName: b.serviceName,
          priceVnd: b.priceVnd,
          petName: b.petName,
          petSpecies: pet ? pet.species : null,
          customerName: owner ? owner.fullName : '',
          customerPhone: owner ? (owner.phone || null) : null,
          vet: vet ? { id: vet.id, name: vet.fullName } : null,
          preferredVet: prefVet ? { id: prefVet.id, fullName: prefVet.fullName } : null,
          notes: b.notes || null,
          serviceCategory: svc ? svc.category : null,
          healthDeclaration: Boolean(b.healthDeclaration),
          healthNotes: b.healthNotes || null,
          awaitingVet: isAwaitingVet({ status: b.status, category: svc ? svc.category : null, vetId: b.vetId }),
          needsReassign: reassign,
          reassignReason: reason,
          reassignNote: reason ? (REASSIGN_NOTES[reason] || REASSIGN_NOTE) : null,
          cancelledBy: b.cancelledBy || null,
          cancelReason: b.cancelReason || null,
          createdAt: b.createdAt,
          confirmedAt: b.confirmedAt || null,
          completedAt: b.completedAt || null,
          noShowAt: b.noShowAt || null,
          transferredFrom: transferInfo(b).transferredFrom
        };
      },
      async getHealthScreeningContext(id, providerId) {
        const b = s.bookings.find((x) => x.id === id && x.providerId === providerId);
        if (!b) return null;
        const svc = s.services.find((x) => x.id === b.serviceId);
        const pet = b.petId ? s.pets.find((p) => p.id === b.petId) : null;
        return {
          bookingId: b.id, status: b.status, category: svc ? svc.category : null,
          petId: b.petId || null, petName: b.petName, petSpecies: pet ? pet.species : null,
          healthDeclaration: Boolean(b.healthDeclaration), healthDeclaredAt: b.healthDeclaredAt || null, healthNotes: b.healthNotes || null
        };
      },
      async countNeedsReassign(providerId, today) {
        return s.bookings.filter((b) => b.providerId === providerId && needsReassignOf(b, today)).length;
      },
      // R5 Việc 3: phản chiếu booking.model.listForAdmin/getForAdmin (cùng bộ lọc, cùng thứ tự toàn phần, cùng DTO an toàn).
      async listForAdmin(filters = {}, { offset = 0, limit = 20 } = {}) {
        countCall('bookings.listForAdmin');
        const like = filters.q ? String(filters.q).toLowerCase() : null;
        const rows = s.bookings.filter((b) => {
          if (filters.status && b.status !== filters.status) return false;
          if (filters.providerId && b.providerId !== filters.providerId) return false;
          if (filters.from && b.date < filters.from) return false;
          if (filters.to && b.date > filters.to) return false;
          if (like) {
            const prov = s.providers.find((p) => p.id === b.providerId);
            const hay = [b.code, b.serviceName, b.providerName, prov ? prov.name : null].filter(Boolean).map((x) => String(x).toLowerCase());
            if (!hay.some((x) => x.includes(like))) return false;
          }
          return true;
        }).sort((a, b) => b.date.localeCompare(a.date) || b.time.localeCompare(a.time) || a.id.localeCompare(b.id));
        return { rows: rows.slice(offset, offset + limit).map(adminBookingOut), total: rows.length };
      },
      async getForAdmin(id) {
        countCall('bookings.getForAdmin');
        return adminBookingOut(s.bookings.find((b) => b.id === id));
      },
      async listByProvider(providerId, filters = {}, { offset = 0, limit = 20 } = {}) {
        const dateFiltered = s.bookings.filter((b) => {
          if (b.providerId !== providerId) return false;
          if (filters.date && b.date !== filters.date) return false;
          if (!filters.date) {
            if (filters.from && b.date < filters.from) return false;
            if (filters.to && b.date > filters.to) return false;
          }
          return true;
        });

        const summary = { pending: 0, confirmed: 0, completed: 0, cancelled: 0, no_show: 0 };
        for (const b of dateFiltered) {
          if (Object.prototype.hasOwnProperty.call(summary, b.status)) {
            summary[b.status] += 1;
          }
        }

        const filtered = dateFiltered.filter((b) => {
          if (filters.status && b.status !== filters.status) return false;
          if (filters.vetId && b.vetId !== filters.vetId) return false;
          if (filters.unpaid && !unpaidOf(b)) return false;
          if (filters.needsReassign && !needsReassignOf(b, filters.today)) return false;
          if (filters.awaitingVet && !awaitingVetOf(b)) return false;
          if (filters.awaitingClose && !(b.status === 'confirmed' && (b.checkoutDate ? b.checkoutDate <= filters.today : (b.date < filters.today || (b.date === filters.today && b.time <= filters.nowTime))))) return false;
          if (filters.q) {
            const qLower = filters.q.toLowerCase();
            if (!b.code.toLowerCase().includes(qLower) && !b.petName.toLowerCase().includes(qLower)) return false;
          }
          return true;
        });

        // Như SQL thật: tổng needsReassign tính trên TOÀN BỘ lịch của cơ sở (không theo bộ lọc/trang).
        summary.needsReassign = s.bookings.filter((b) => b.providerId === providerId && needsReassignOf(b, filters.today)).length;
        summary.awaitingVet = s.bookings.filter((b) => b.providerId === providerId && awaitingVetOf(b)).length;
        summary.unpaid = s.bookings.filter((b) => b.providerId === providerId && unpaidOf(b)).length;
        filtered.sort((a, b) => (a.date + a.time + a.id).localeCompare(b.date + b.time + b.id));
        const items = await Promise.all(filtered.slice(offset, offset + limit).map(async (b) => ({
          ...(await this.getByIdForProvider(b.id, providerId, filters.today)),
          paidVnd: paidOf(b), invoiceIssued: Boolean(b.invoiceIssuedAt), totalVnd: totalOf(b), pendingClaim: hasPending(b, false), pendingRefund: hasPending(b, true)
        })));
        return { items, summary, total: filtered.length };
      },
      // ---------- B3c: chuyển lịch sang chi nhánh khác trong cùng chuỗi ----------
      async getTransferContext(id, o) {
        const b = s.bookings.find((x) => x.id === id && x.ownerId === o);
        if (!b) return null;
        const sv = s.services.find((x) => x.id === b.serviceId);
        const pr = s.providers.find((x) => x.id === b.providerId);
        return {
          id: b.id, code: b.code, ownerId: b.ownerId, petId: b.petId || null, petName: b.petName,
          serviceId: b.serviceId, providerId: b.providerId, vetId: b.vetId || null, preferredVetId: b.preferredVetId || null,
          priceVnd: b.priceVnd, date: b.date, time: b.time, stayHours: b.stayHours || null, checkoutDate: b.checkoutDate || null, status: b.status, category: sv ? sv.category : null,
          providerName: pr ? pr.name : null, providerIsActive: Boolean(pr && pr.isActive !== false),
          providerPhone: pr && pr.phone ? String(pr.phone).trim() || null : null,
          rootId: pr ? (pr.parentProviderId || pr.id) : b.providerId,
          transferCount: s.transfers.filter((t) => t.bookingId === b.id).length,
          hasMedicalRecord: s.records.some((r) => r.bookingId === b.id) || s.vaccs.some(v=>v.bookingId===b.id)
        };
      },
      async listTransferBranches({ rootId, excludeProviderId, category }) {
        const out = [];
        const provs = s.providers
          .filter((p) => (p.parentProviderId || p.id) === rootId && p.id !== excludeProviderId && p.isActive !== false && !p.isSample)
          .sort((a, b) => String(a.name).toLowerCase().localeCompare(String(b.name).toLowerCase()) || a.id.localeCompare(b.id));
        for (const p of provs) {
          const services = s.services
            .filter((sv) => sv.providerId === p.id && sv.isActive !== false && !sv.isSample && sv.category === category)
            .sort((a, b) => String(a.name).localeCompare(String(b.name)) || a.id.localeCompare(b.id))
            .map((sv) => ({ id: sv.id, name: sv.name, category: sv.category, priceVnd: sv.priceVnd, unit: sv.unit, durationMinutes: sv.durationMinutes || 30 }));
          if (services.length) out.push({ providerId: p.id, name: p.name, area: p.area || null, isCurrent: false, services });
        }
        return out;
      },
      async getTransferTarget(serviceId) {
        const sv = s.services.find((x) => x.id === serviceId);
        if (!sv) return null;
        const p = s.providers.find((x) => x.id === sv.providerId);
        if (!p) return null;
        return {
          serviceId: sv.id, serviceName: sv.name, category: sv.category, priceVnd: sv.priceVnd, unit:sv.unit,
          slotCapacity: sv.slotCapacity, durationMinutes: sv.durationMinutes || 30, depositPercent: sv.depositPercent || 0, serviceIsActive: sv.isActive !== false, serviceIsSample: Boolean(sv.isSample),
          providerId: p.id, providerName: p.name, providerArea: p.area || '',
          providerIsActive: p.isActive !== false, providerIsSample: Boolean(p.isSample), rootId: p.parentProviderId || p.id
        };
      },
      /** Giả lập transaction + khóa hàng: mọi lần chuyển chạy tuần tự (tương đương UPDLOCK/HOLDLOCK). */
      async transferBranch({ bookingId, ownerId, toServiceId, date, time, checkoutDate = null, stayHours = null, changedAt = null, preferredVetId, guard, lockDeposit = () => false, auditDetail, eligibleVetIdsFor = null, slotMinutes = 90, autoAllocate = false, travelMinutes = 0, afterWrite = null, keepProposalId = null }) {
        return withVetLock('booking-transfer-global', () => inFakeTx(async () => {
          if (!(await models.schedule.acquireIntegrityLock(models.admin))) return { ok: false, reason: 'busy' };
          if (preferredVetId && !(await this.acquireVetLock(models.admin, preferredVetId))) return { ok: false, reason: 'busy' };
          const ctx = await this.getTransferContext(bookingId, ownerId);
          if (!ctx) return { ok: false, reason: 'not_found' };
          const target = await this.getTransferTarget(toServiceId);
          await guard({ ctx, target, tx: models.admin });
          if (!target) return { ok: false, reason: 'target_not_found' };
          const b = s.bookings.find((x) => x.id === bookingId);
          const live = s.bookings.filter((x) => x.id !== bookingId && x.date === date && x.time === time && !['cancelled', 'no_show'].includes(x.status));
          if (ctx.petId && (live.some((x) => x.petId === ctx.petId) || stayClash({ petId: ctx.petId, date, checkoutDate, excludeId: bookingId, providerId: target.providerId, category: target.category }) || hourlyPetClash({ petId: ctx.petId, date, time, stayHours, excludeId: bookingId, providerId: target.providerId, category: target.category }))) return { ok: false, reason: 'pet_clash' };
          const svcRow = s.services.find((x) => x.id === target.serviceId);
          const eligible = target.category === 'medical' && (!preferredVetId || autoAllocate) && eligibleVetIdsFor
            ? (await eligibleVetIdsFor({ target, tx: models.admin })).map((x) => String(x).toLowerCase()) : [];
          const verdict = checkoutDate && target.category === 'hotel'
            ? (stayFits(stayRows(target.serviceId, bookingId), date, checkoutDate, target.slotCapacity) ? { ok: true } : { ok: false, reason: 'full' })
            : (stayHours && target.category === 'hotel'
              ? (hourlyStayFits(hourlyStayRowsFor(target.serviceId, date, bookingId), time, stayHours, target.slotCapacity) ? { ok: true } : { ok: false, reason: 'full' })
              : decideBooking(budgetInputOf({
                svc: svcRow, providerId: target.providerId, date, time, preferredVetId, eligibleVetIds: eligible, slotMinutes, travelMinutes, excludeId: bookingId
              })));
          if (!verdict.ok) return verdict;
          let assignedVetId=null;
          if (autoAllocate && target.category==='medical' && !target.providerIsSample) {
            const chosen=chooseVet(allocationPoolOf({providerId:target.providerId,date,time,eligibleVetIds:eligible,excludeId:bookingId,slotMinutes,travelMinutes}),target.durationMinutes,slotMinutes,preferredVetId);
            if (!chosen) return {ok:false,reason:'no_vet_capacity'};
            if (!preferredVetId) assignedVetId=chosen;
          }
          const detail = auditDetail({ ctx, target });
          const before = clone(b);
          const auditLen = s.auditLogs.length;
          try {
            await models.audit.log({ actorUserId: ownerId, action: 'booking_transfer', targetType: 'booking', targetId: bookingId, detail });
          } catch (err) {
            s.auditLogs.length = auditLen;
            throw err;
          }
          const nextPrice = (target.serviceId === ctx.serviceId ? Math.round(ctx.priceVnd / (ctx.checkoutDate ? nightsBetween(ctx.date, ctx.checkoutDate) : (ctx.stayHours || 1))) : target.priceVnd) * (checkoutDate ? nightsBetween(date, checkoutDate) : (stayHours || 1));
          delete b.checkoutDate;
          delete b.stayHours;
          const freshDeposit = Math.round(nextPrice * ((s.services.find((x) => x.id === target.serviceId) || {}).depositPercent || 0) / 100);
          b.depositVnd = lockDeposit() || b.forfeitLocked ? Math.min(before.depositVnd || 0, nextPrice) : freshDeposit;
          if (lockDeposit()) b.forfeitLocked = true;
          Object.assign(b, {
            providerId: target.providerId, serviceId: target.serviceId, serviceName: target.serviceName,
            providerName: `${target.providerName} (${target.providerArea})`, priceVnd: nextPrice,
            date, time, ...(checkoutDate ? { checkoutDate } : {}), ...(stayHours ? { stayHours } : {}), status: 'pending', vetId: assignedVetId, preferredVetId: preferredVetId || null, confirmedAt: null,
            durationMinutes: target.durationMinutes || 30,
            queueEnteredAt:changedAt||tick(), reminderSentAt: null // R4: lịch chuyển chi nhánh được nhắc lại sau khi xác nhận
          });
          s.transfers.push({
            id: `tr-${s.transfers.length + 1}`, bookingId, fromProviderId: before.providerId, toProviderId: target.providerId,
            fromServiceId: before.serviceId, toServiceId: target.serviceId, fromDate: before.date, fromTime: before.time,
            toDate: date, toTime: time, fromPriceVnd: before.priceVnd, toPriceVnd: target.priceVnd, actorUserId: ownerId,
            createdAt: autoAllocate ? changedAt || tick() : tick()
          });
          const result = { ok: true, booking: bookingOut(b), fromProviderName: ctx.providerName, toProviderName: target.providerName, previousVetId: before.vetId || null, assignedVetId };
          closeProposals(bookingId, keepProposalId);
          if (afterWrite) {
            const notifications = clone(s.notifications);
            try { await afterWrite(result, models.admin); }
            catch (e) { Object.assign(b, before); s.transfers.pop(); s.auditLogs.length = auditLen; s.notifications = notifications; throw e; }
          }
          return result;
        }));
      },
      async hasMedicalRecordForBooking(bookingId, vetId) {
        return (s.medicalRecords || []).some((r) => r.bookingId === bookingId && r.vetId === vetId);
      },
      async isActiveVetOfProvider(vetId, providerId) {
        return s.users.some((u) => u.id === vetId && u.role === 'vet' && u.status === 'active' && u.providerId === providerId);
      },
      async isFacilityActive(providerId) {
        const p = s.providers.find((x) => x.id === providerId);
        return Boolean(p && p.isActive !== false && p.active !== false);
      },
      async listUpcomingCustomersByProvider(providerId, today) {
        const prov = s.providers.find((p) => p.id === providerId);
        return s.bookings
          .filter((b) => b.providerId === providerId && ['pending', 'confirmed'].includes(b.status) && b.date >= today)
          .sort((a, b) => (a.date + a.time + a.id).localeCompare(b.date + b.time + b.id))
          .map((b) => ({ bookingId: b.id, ownerId: b.ownerId, providerName: prov ? prov.name : null, date: b.date, time: b.time }));
      },
      async listForVet(vetId, filters = {}, { offset = 0, limit = 20 } = {}) {
        const toVetDto = (b) => {
          const pet = s.pets.find((p) => p.id === b.petId);
          const customer = s.users.find((u) => u.id === b.ownerId);
          return {
            id: b.id, code: b.code, date: b.date, time: b.time, durationMinutes: durationOf(b), ...etaOf(b), status: b.status,
            serviceName: b.serviceName, petId: b.petId || null, petName: b.petName,
            petSpecies: pet ? pet.species : null, customerName: customer ? customer.fullName : null,
            notes: b.notes, hasMedicalRecord: s.records.some((r) => r.bookingId === b.id)
          };
        };
        const filtered = s.bookings.filter((b) => {
          if (b.vetId !== vetId) return false;
          if (filters.status && b.status !== filters.status) return false;
          if (filters.date && b.date !== filters.date) return false;
          if (filters.from && b.date < filters.from) return false;
          if (filters.to && b.date > filters.to) return false;
          if (filters.record === 'none' && s.records.some((r) => r.bookingId === b.id)) return false;
          if (filters.record === 'done' && !s.records.some((r) => r.bookingId === b.id)) return false;
          if (filters.record === 'needed' && !(
            (b.status === 'confirmed' || b.status === 'completed') && b.date <= filters.today &&
            !s.records.some((r) => r.bookingId === b.id)
          )) return false;
          if (filters.awaitingClose && !(b.status === 'confirmed' && (b.checkoutDate ? b.checkoutDate <= filters.today : (b.date < filters.today || (b.date === filters.today && b.time <= filters.nowTime))))) return false;
          if (filters.q) {
            const qLower = filters.q.toLowerCase();
            const customer = s.users.find((u) => u.id === b.ownerId);
            const cName = customer ? customer.fullName.toLowerCase() : '';
            if (!b.code.toLowerCase().includes(qLower) && !b.petName.toLowerCase().includes(qLower) && !cName.includes(qLower) && !b.serviceName.toLowerCase().includes(qLower)) return false;
          }
          return true;
        }).sort((a, b) => (a.date + a.time + a.id).localeCompare(b.date + b.time + b.id));
        return { rows: filtered.slice(offset, offset + limit).map(toVetDto), total: filtered.length };
      },
      async getForVet(id, vetId) {
        const b = s.bookings.find((x) => x.id === id && x.vetId === vetId);
        if (!b) return null;
        const pet = s.pets.find((p) => p.id === b.petId);
        const customer = s.users.find((u) => u.id === b.ownerId);
        const provider = s.providers.find((p) => p.id === b.providerId);
        return {
          id: b.id, code: b.code, date: b.date, time: b.time, durationMinutes: durationOf(b), ...etaOf(b), status: b.status,
          serviceName: b.serviceName, petId: b.petId || null, petName: b.petName,
          petSpecies: pet ? pet.species : null, customerName: customer ? customer.fullName : null,
          notes: b.notes, hasMedicalRecord: s.records.some((r) => r.bookingId === b.id),
          providerId: b.providerId, providerName: provider ? provider.name : null
        };
      },
      async getVetOverview(vetId, { today, nowTime, weekEnd, thirtyDaysAgo }) {
        const myBookings = s.bookings.filter((b) => b.vetId === vetId);
        const todayBookings = myBookings.filter((b) => b.date === today);
        const countStatus = (st) => todayBookings.filter((b) => b.status === st).length;
        const hasMr = (bId) => s.records.some((r) => r.bookingId === bId);
        const upcomingRows = myBookings
          .filter((b) => b.date >= today && (b.status === 'pending' || b.status === 'confirmed'))
          .sort((a, b) => (a.date + a.time + a.id).localeCompare(b.date + b.time + b.id))
          .slice(0, 5)
          .map((b) => {
            const pet = s.pets.find((p) => p.id === b.petId);
            return {
              id: b.id,
              code: b.code,
              date: b.date,
              time: b.time,
              status: b.status,
              serviceName: b.serviceName,
              petName: b.petName,
              petSpecies: pet ? pet.species : null,
              hasMedicalRecord: hasMr(b.id)
            };
          });
        const myRecords = s.records.filter((r) => r.vetId === vetId);
        const u = s.users.find((x) => x.id === vetId);
        const pr = u && u.providerId ? s.providers.find((p) => p.id === u.providerId) : null;
        return {
          vet: { name: u ? u.fullName : '' },
          awaitingClose: myBookings.filter((b) => b.status === 'confirmed' && (b.checkoutDate ? b.checkoutDate <= today : (b.date < today || (b.date === today && b.time <= nowTime)))).length,
          facility: pr ? { id: pr.id, name: pr.name, isActive: pr.isActive !== false } : null,
          bookings: {
            today: {
              pending: countStatus('pending'),
              confirmed: countStatus('confirmed'),
              completed: countStatus('completed'),
              cancelled: countStatus('cancelled'),
              no_show: countStatus('no_show'),
              total: todayBookings.length
            },
            upcoming7Days: myBookings.filter(
              (b) => (b.status === 'pending' || b.status === 'confirmed') && b.date >= today && b.date <= weekEnd
            ).length,
            needsRecord: myBookings.filter(
              (b) => (b.status === 'confirmed' || b.status === 'completed') && b.date <= today && !hasMr(b.id)
            ).length
          },
          records: {
            total: myRecords.length,
            last30Days: myRecords.filter((r) => (r.visitDate || '') >= thirtyDaysAgo).length
          },
          upcoming: upcomingRows
        };
      }
    },
    schedule: {
      async acquireIntegrityLock(tx) { return fakeAcquireVetLock(tx, 'schedule-integrity'); },
      async getForProviders(providerIds, _todayYmd = null) {
        countCall('schedule.getForProviders');
        const out = new Map();
        for (const providerId of new Set(providerIds || [])) {
          const prov = s.providers.find((p) => p.id === providerId);
          if (!prov) continue;
          const custom = Boolean(prov.scheduleCustom);
          const weeklyRows = custom
            ? s.providerSchedules
                .filter((r) => r.providerId === providerId)
                .sort((a, b) => a.weekday - b.weekday || a.slotTime.localeCompare(b.slotTime))
                .map((r) => ({ Weekday: r.weekday, SlotTime: r.slotTime }))
            : [];
          out.set(providerId, { custom, weeklyRows });
        }
        return out;
      },
      async getForProvider(providerId, fromYmd = null) {
        countCall('schedule.getForProvider');
        const prov = s.providers.find((p) => p.id === providerId);
        const custom = Boolean(prov && prov.scheduleCustom);
        const weeklyRows = custom
          ? s.providerSchedules
              .filter((r) => r.providerId === providerId)
              .sort((a, b) => a.weekday - b.weekday || a.slotTime.localeCompare(b.slotTime))
              .map((r) => ({ Weekday: r.weekday, SlotTime: r.slotTime }))
          : [];
        const daysOff = await this.listDaysOff(providerId, fromYmd);
        return { custom, weeklyRows, daysOff };
      },
      async replaceWeekly(providerId, { custom, weekly }) {
        const prov = s.providers.find((p) => p.id === providerId);
        if (prov) prov.scheduleCustom = Boolean(custom);
        s.providerSchedules = s.providerSchedules.filter((r) => r.providerId !== providerId);
        if (!custom || !Array.isArray(weekly)) return;
        for (const day of weekly) {
          for (const slot of day.slots) {
            s.providerSchedules.push({ providerId, weekday: day.weekday, slotTime: slot });
          }
        }
      },
      async listDaysOff(providerId, fromYmd) {
        return s.providerDaysOff
          .filter((d) => d.providerId === providerId && (!fromYmd || d.date >= fromYmd))
          .sort((a, b) => a.date.localeCompare(b.date))
          .map((d) => ({
            id: d.id,
            date: d.date,
            mode: d.mode || 'closed',
            slots: (d.mode === 'custom' && Array.isArray(d.slots)) ? [...d.slots] : [],
            reason: d.reason || null
          }));
      },
      async addDaysOff(providerId, rows) {
        const dup = rows.filter((r) => s.providerDaysOff.some((d) => d.providerId === providerId && d.date === r.date));
        if (dup.length) {
          throw conflict('Ngày ngoại lệ đã được thiết lập.', { date: dup.map((d) => d.date) }, 'day_off_exists');
        }
        const created = [];
        for (const r of rows) {
          const mode = r.mode === 'custom' ? 'custom' : 'closed';
          const slots = mode === 'custom' && Array.isArray(r.slots) ? [...r.slots] : [];
          const item = { id: nextDayOffId++, providerId, date: r.date, mode, slots, reason: r.reason || null };
          s.providerDaysOff.push(item);
          created.push({ id: item.id, date: item.date, mode: item.mode, slots: [...item.slots], reason: item.reason });
        }
        return created;
      },
      async addDayOff(providerId, row) {
        const [item] = await this.addDaysOff(providerId, [row]);
        return item;
      },
      async getDayOffById(providerId, dayOffId) {
        const d = s.providerDaysOff.find((x) => x.id === dayOffId && x.providerId === providerId);
        if (!d) return null;
        return {
          id: d.id,
          date: d.date,
          mode: d.mode || 'closed',
          slots: (d.mode === 'custom' && Array.isArray(d.slots)) ? [...d.slots] : [],
          reason: d.reason || null
        };
      },
      async updateDayOff(providerId, dayOffId, { mode, slots = [], reason = null }) {
        const d = s.providerDaysOff.find((x) => x.id === dayOffId && x.providerId === providerId);
        if (!d) return null;
        d.mode = mode === 'custom' ? 'custom' : 'closed';
        d.slots = d.mode === 'custom' && Array.isArray(slots) ? [...slots] : [];
        d.reason = reason || null;
        return { id: d.id, date: d.date, mode: d.mode, slots: [...d.slots], reason: d.reason };
      },
      async removeDayOff(providerId, dayOffId) {
        const idx = s.providerDaysOff.findIndex((d) => d.id === dayOffId && d.providerId === providerId);
        if (idx < 0) return false;
        s.providerDaysOff.splice(idx, 1);
        return true;
      },
      async countActiveBookingsOn(providerId, date) {
        return s.bookings.filter(
          (b) => b.providerId === providerId && b.date === date && (b.status === 'pending' || b.status === 'confirmed')
        ).length;
      },
      async listActiveBookingTimes(providerId, fromYmd, toYmd) {
        return s.bookings
          .filter(
            (b) => b.providerId === providerId
              && b.date >= fromYmd && (!toYmd || b.date <= toYmd)
              && (b.status === 'pending' || b.status === 'confirmed')
          )
          .map((b) => ({ date: b.date, time: b.time }));
      },
      async countUpcomingDaysOff(providerId, fromYmd) {
        return s.providerDaysOff.filter((d) => d.providerId === providerId && d.date >= fromYmd).length;
      }
    },
    knowledge: {
      async listChunks() {
        return clone(s.chunks).map((c) => ({
          chunkId: c.chunkId, docSlug: c.docSlug, docTitle: c.docTitle,
          chunkIndex: c.chunkIndex, content: c.content,
          embedding: Array.isArray(c.embedding) ? c.embedding : [],
          reviewStatus: c.reviewStatus || 'pending-veterinary-review'
        }));
      },

      async listDocs({ page = 1, limit = 20, status } = {}) {
        const p = Math.max(1, Number(page) || 1);
        const lim = Math.max(1, Math.min(50, Number(limit) || 20));
        const off = (p - 1) * lim;

        // Gom theo DocSlug
        const docMap = {};
        for (const c of s.chunks) {
          if (!docMap[c.docSlug]) docMap[c.docSlug] = { slug: c.docSlug, title: c.docTitle, chunks: [] };
          docMap[c.docSlug].chunks.push(c);
        }

        const docReviewStatus = (chunks) => {
          const statuses = [...new Set(chunks.map((c) => c.reviewStatus || 'pending-veterinary-review'))];
          return statuses.length === 1 ? statuses[0] : 'mixed';
        };

        let docs = Object.values(docMap).map((d) => {
          const rs = docReviewStatus(d.chunks);
          const withReviewer = d.chunks.filter((c) => c.reviewedBy)
            .sort((a, b) => (b.reviewedAt || '').localeCompare(a.reviewedAt || ''));
          const rr = withReviewer[0] || null;
          return {
            slug: d.slug,
            title: d.title,
            chunkCount: d.chunks.length,
            charCount: d.chunks.reduce((n, c) => n + (c.content || '').length, 0),
            reviewStatus: rs,
            reviewedBy: rr ? { id: rr.reviewedBy, name: rr.reviewedByName || null } : null,
            reviewedAt: rr ? (rr.reviewedAt || null) : null
          };
        });

        if (status && ['pending-veterinary-review', 'approved', 'rejected'].includes(status)) {
          docs = docs.filter((d) => d.reviewStatus === status);
        } else if (status === 'mixed') {
          docs = docs.filter((d) => d.reviewStatus === 'mixed');
        }

        docs.sort((a, b) => (a.title || '').localeCompare(b.title || '') || a.slug.localeCompare(b.slug));
        const total = docs.length;
        return { docs: docs.slice(off, off + lim), meta: buildMeta({ page: p, limit: lim, total }) };
      },

      async getDoc(slug) {
        const { computeRevision } = require('../../src/utils/compute-revision');
        const docChunks = s.chunks.filter((c) => c.docSlug === slug).sort((a, b) => a.chunkIndex - b.chunkIndex);
        if (!docChunks.length) return null;
        const statuses = [...new Set(docChunks.map((c) => c.reviewStatus || 'pending-veterinary-review'))];
        const reviewStatus = statuses.length === 1 ? statuses[0] : 'mixed';
        const withReviewer = docChunks.filter((c) => c.reviewedBy)
          .sort((a, b) => (b.reviewedAt || '').localeCompare(a.reviewedAt || ''));
        const rr = withReviewer[0] || null;
        const chunks = docChunks.map((c) => ({ index: c.chunkIndex, content: c.content }));
        const revision = computeRevision(docChunks[0].docTitle, docChunks.map((c) => ({ chunkIndex: c.chunkIndex, content: c.content })));
        return {
          slug,
          title: docChunks[0].docTitle,
          reviewStatus,
          reviewedBy: rr ? { id: rr.reviewedBy, name: rr.reviewedByName || null } : null,
          reviewedAt: rr ? (rr.reviewedAt || null) : null,
          chunks,
          revision
        };
      },

      async findDoc(slug) {
        const docChunks = s.chunks.filter((c) => c.docSlug === slug).sort((a, b) => a.chunkIndex - b.chunkIndex);
        if (!docChunks.length) return null;
        const statuses = [...new Set(docChunks.map((c) => c.reviewStatus || 'pending-veterinary-review'))];
        return {
          docTitle: docChunks[0].docTitle,
          reviewStatus: statuses.length === 1 ? statuses[0] : 'mixed',
          chunks: docChunks.map((c) => ({ chunkIndex: c.chunkIndex, content: c.content }))
        };
      },

      async replaceDoc({ docSlug, docTitle, reviewStatus }, chunks) {
        const existing = s.chunks.filter((c) => c.docSlug === docSlug).sort((a, b) => a.chunkIndex - b.chunkIndex);
        const isNew = existing.length === 0;
        const sortedNew = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);

        let contentChanged = isNew || existing.length !== sortedNew.length;
        if (!contentChanged) {
          for (let i = 0; i < existing.length; i++) {
            if (existing[i].chunkIndex !== sortedNew[i].chunkIndex || existing[i].content !== sortedNew[i].content) {
              contentChanged = true; break;
            }
          }
        }

        if (!contentChanged) {
          // GIỮ trạng thái duyệt, chỉ cập nhật embedding/title
          for (const c of s.chunks.filter((c) => c.docSlug === docSlug)) {
            const newC = sortedNew.find((n) => n.chunkIndex === c.chunkIndex);
            if (newC) {
              c.embedding = newC.embedding;
              c.docTitle = docTitle;
            }
          }
          return { outcome: 'unchanged' };
        }

        // Nội dung đổi: xóa và chèn lại, ReviewedBy/At = null
        s.chunks = s.chunks.filter((c) => c.docSlug !== docSlug);
        sortedNew.forEach((c) => s.chunks.push({
          chunkId: ++seq, docSlug, docTitle,
          chunkIndex: c.chunkIndex, content: c.content,
          embedding: Array.isArray(c.embedding) ? c.embedding : [],
          reviewStatus, reviewedBy: null, reviewedAt: null, reviewedByName: null
        }));
        return { outcome: isNew ? 'inserted' : 'updated' };
      },

      async reviewDoc(tx, { slug, status, reviewerId, at, expectedRevision }) {
        const { computeRevision } = require('../../src/utils/compute-revision');
        const docChunks = s.chunks.filter((c) => c.docSlug === slug).sort((a, b) => a.chunkIndex - b.chunkIndex);
        if (!docChunks.length) return { outcome: 'not_found' };

        const actualRevision = computeRevision(
          docChunks[0].docTitle,
          docChunks.map((c) => ({ chunkIndex: c.chunkIndex, content: c.content }))
        );
        if (actualRevision !== expectedRevision) return { outcome: 'stale' };

        const statuses = [...new Set(docChunks.map((c) => c.reviewStatus || 'pending-veterinary-review'))];
        if (statuses.length === 1 && statuses[0] === status) return { outcome: 'unchanged' };

        const from = statuses.length === 1 ? statuses[0] : 'mixed';
        const atIso = at instanceof Date ? at.toISOString() : at;

        // Lấy FullName của reviewer từ users (nếu có)
        const reviewer = s.users.find((u) => u.id === reviewerId);

        for (const c of s.chunks.filter((c) => c.docSlug === slug)) {
          c.reviewStatus = status;
          c.reviewedBy = reviewerId;
          c.reviewedAt = atIso;
          c.reviewedByName = reviewer ? reviewer.fullName : null;
        }
        return { outcome: 'ok', chunks: docChunks.length, from };
      },

      async transaction(work) {
        return models.admin.transaction(work);
      }
    },
    chat: {
      transaction: (work) => models.admin.transaction(work),
      async getSessionForUser(sessionId, userId) {
        const cs = s.chatSessions.find((x) => x.id === sessionId && x.userId === userId);
        if (!cs) return null;
        return { id: cs.id, petId: cs.petId || null, title: cs.title, createdAt: cs.createdAt, updatedAt: cs.updatedAt };
      },
      async listSessions({ userId, page, limit }) {
        const all = s.chatSessions
          .filter((x) => x.userId === userId)
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
        const offset = (page - 1) * limit;
        const rows = all.slice(offset, offset + limit).map((cs) => {
          const pet = s.pets.find((p) => p.id === cs.petId);
          return {
            id: cs.id,
            title: cs.title,
            petId: cs.petId || null,
            petName: pet ? pet.name : null,
            messageCount: s.chatMessages.filter((m) => m.sessionId === cs.id).length,
            createdAt: cs.createdAt,
            updatedAt: cs.updatedAt
          };
        });
        return { sessions: rows, meta: buildMeta({ page, limit, total: all.length }) };
      },
      async listMessages({ sessionId, userId, page, limit }) {
        const own = s.chatSessions.some((x) => x.id === sessionId && x.userId === userId);
        if (!own) return { messages: [], meta: buildMeta({ page, limit, total: 0 }) };
        const allDesc = s.chatMessages
          .filter((m) => m.sessionId === sessionId)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
        const offset = (page - 1) * limit;
        const pageRows = allDesc.slice(offset, offset + limit).reverse().map((m) => {
          let sources = [];
          if (m.sources) {
            try {
              const parsed = JSON.parse(m.sources);
              if (Array.isArray(parsed)) sources = parsed.filter((x) => x && typeof x.title === 'string').map((x) => ({ title: x.title }));
            } catch (_) { sources = []; }
          }
          return {
            id: m.id,
            role: m.role,
            content: m.content,
            sources,
            grounded: m.grounded === null || m.grounded === undefined ? null : Boolean(m.grounded),
            createdAt: m.createdAt
          };
        });
        return { messages: pageRows, meta: buildMeta({ page, limit, total: allDesc.length }) };
      },
      async recentExchanges(sessionId, limit) {
        if (!limit || limit <= 0) return [];
        const ordered = s.chatMessages
          .filter((m) => m.sessionId === sessionId)
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
        const pairs = [];
        for (let i = 1; i < ordered.length; i += 1) {
          const cur = ordered[i];
          const prev = ordered[i - 1];
          if (cur.role === 'assistant' && cur.grounded === true && prev.role === 'user') {
            pairs.push({ question: prev.content, answer: cur.content });
          }
        }
        return pairs.slice(-limit);
      },
      async recentUserQuestions(sessionId, n) {
        if (!n || n <= 0) return [];
        return s.chatMessages
          .filter((m) => m.sessionId === sessionId && m.role === 'user')
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id)
          .slice(-n)
          .map((m) => m.content);
      },
      async createSession(_tx, { id, userId, petId, title, at }) {
        const iso = at instanceof Date ? at.toISOString() : at;
        s.chatSessions.push({ id, userId, petId: petId || null, title, createdAt: iso, updatedAt: iso });
      },
      async insertMessages(_tx, sessionId, rows) {
        let assistantMessageId = null;
        for (const row of rows) {
          const id = ++seq;
          const iso = row.createdAt instanceof Date ? row.createdAt.toISOString() : row.createdAt;
          s.chatMessages.push({
            id,
            sessionId,
            role: row.role,
            content: row.content,
            sources: row.sources ?? null,
            grounded: row.grounded === undefined ? null : row.grounded,
            createdAt: iso
          });
          if (row.role === 'assistant') assistantMessageId = id;
        }
        return { assistantMessageId };
      },
      async touchSession(_tx, sessionId, at) {
        const iso = at instanceof Date ? at.toISOString() : at;
        const cs = s.chatSessions.find((x) => x.id === sessionId);
        if (cs) cs.updatedAt = iso;
      },
      async pruneForNewSession(_tx, { userId, retentionCutoffIso, maxSessions }) {
        const cutoff = retentionCutoffIso instanceof Date ? retentionCutoffIso.toISOString() : retentionCutoffIso;
        const removeIds = new Set();
        s.chatSessions.forEach((cs) => {
          if (cs.userId === userId && cs.updatedAt < cutoff) removeIds.add(cs.id);
        });
        const remaining = s.chatSessions
          .filter((cs) => cs.userId === userId && !removeIds.has(cs.id))
          .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt) || a.id.localeCompare(b.id));
        if (remaining.length >= maxSessions) {
          const toDelete = remaining.length - maxSessions + 1;
          for (let i = 0; i < toDelete; i += 1) removeIds.add(remaining[i].id);
        }
        if (removeIds.size > 0) {
          s.chatSessions = s.chatSessions.filter((cs) => !removeIds.has(cs.id));
          s.chatMessages = s.chatMessages.filter((m) => !removeIds.has(m.sessionId));
        }
        return removeIds.size;
      },
      async deleteSession(sessionId, userId) {
        const idx = s.chatSessions.findIndex((cs) => cs.id === sessionId && cs.userId === userId);
        if (idx < 0) return false;
        s.chatSessions.splice(idx, 1);
        s.chatMessages = s.chatMessages.filter((m) => m.sessionId !== sessionId);
        return true;
      }
    },
    /** R2A: yêu cầu đặt lại mật khẩu (mô phỏng UX_Password_Resets_TokenHash + UPDATE có điều kiện của model thật). */
    passwordResets: {
      async issue(tx, { userId, tokenHash, expiresAt, now, requestIpHash, maxPerHour }) { // eslint-disable-line no-unused-vars
        if (!s.users.some((u) => u.id === userId)) return { issued: false };
        const nowMs = new Date(now).getTime();
        const recent = s.passwordResets.filter((r) => r.userId === userId && new Date(r.createdAt).getTime() > nowMs - 3600000).length;
        if (recent >= maxPerHour) return { issued: false };
        s.passwordResets.forEach((r) => { if (r.userId === userId && !r.usedAt) r.usedAt = now; });
        s.passwordResets = s.passwordResets.filter((r) => !(r.userId === userId && new Date(r.expiresAt).getTime() < nowMs - 7 * 86400000));
        if (s.passwordResets.some((r) => r.tokenHash === tokenHash)) {
          const err = new Error('Violation of UNIQUE KEY constraint UX_Password_Resets_TokenHash.');
          err.number = 2627;
          throw err;
        }
        if (!/^[0-9a-f]{64}$/.test(String(tokenHash))) throw new Error('TokenHash must be CHAR(64) hex');
        s.passwordResets.push({ resetId: `pr-${s.passwordResets.length + 1}-${Math.random().toString(16).slice(2, 8)}`, userId, tokenHash, expiresAt, usedAt: null, createdAt: now, requestIpHash: requestIpHash || null });
        return { issued: true };
      },
      async consume(tx, { tokenHash, now }) { // eslint-disable-line no-unused-vars
        const nowMs = new Date(now).getTime();
        const r = s.passwordResets.find((x) => x.tokenHash === tokenHash && !x.usedAt && new Date(x.expiresAt).getTime() > nowMs);
        if (!r) return null;
        r.usedAt = now;
        return { userId: r.userId };
      },
      async invalidateOpenForUser(tx, userId, now) { // eslint-disable-line no-unused-vars
        s.passwordResets.forEach((r) => { if (r.userId === userId && !r.usedAt) r.usedAt = now; });
      }
    },
    async transaction(work) { return models.admin.transaction(work); },
    async ping() { return true; }
  };

  // ---- test-only helpers (not part of the model interface) ----
  const testHelpers = {
    /** Ghi một bản ghi khám tối thiểu cho lịch (lịch khám phải có bệnh án mới hoàn tất được). */
    addClinicalRecord(bookingId) {
      s.records.push({
        id: `clinical-${bookingId}`,
        bookingId: String(bookingId).toLowerCase(),
        vetId: null,
        visitDate: null,
        subjective: '',
        objective: '',
        assessment: '',
        plan: ''
      });
    },
    /** R1: điều khiển/quan sát khóa bác sĩ giả (thứ tự acquire/locked/release, thời gian chờ). */
    vetLock: {
      log: vetLockLog,
      setTimeoutMs(ms) { vetLockConfig.timeoutMs = ms; },
      reset() { vetLockLog.length = 0; vetLockConfig.timeoutMs = 5000; }
    },
    state: s,
    profileWriteCount: () => profileWrites,
    callCounts,
    resetCallCounts() { Object.keys(callCounts).forEach((k) => delete callCounts[k]); },
    seedCatalog() {
      s.providers.push(
        { id: 'clinic-a', name: 'Phòng khám A', area: 'Quận 1', type: 'clinic', isSample: true },
        { id: 'spa-a', name: 'Spa A', area: 'Thảo Điền', type: 'spa', isSample: true });
      s.services.push(
        { id: 'medical-general', providerId: 'clinic-a', category: 'medical', categoryLabel: 'Khám & điều trị', name: 'Khám tổng quát', priceVnd: 250000, unit: 'lượt khám', slotCapacity: 2, durationMinutes: 45, isSample: true },
        { id: 'spa-combo', providerId: 'spa-a', category: 'grooming', categoryLabel: 'Spa', name: 'Combo spa', priceVnd: 320000, unit: 'combo', slotCapacity: 1, durationMinutes: 30, isSample: true },
        { id: 'retired', providerId: 'spa-a', category: 'grooming', categoryLabel: 'Spa', name: 'Dịch vụ ngừng', priceVnd: 1, unit: 'x', slotCapacity: 1, isSample: true, active: false });
    },
    async addStaff(role, { id, email, phone, passwordHash, fullName = 'Bác sĩ Test' }) {
      await models.users.create({ id, role, status: 'active', fullName, email, phone, passwordHash, orgName: null, orgType: null, createdAt: tick() });
    },
    /**
     * Fixture "làm đủ hồ sơ" để vượt cổng `profile_incomplete`: điền trường chuyên môn (nếu còn thiếu) và chèn
     * dòng Vet_Documents với khóa GIẢ (không có tệp thật). Không dùng cho test kiểm đọc tệp.
     */
    completeVetProfile(vetId, { types = ['practice_license', 'degree'] } = {}) {
      const u = s.users.find((x) => x.id === vetId);
      if (!u) throw new Error(`completeVetProfile: không có bác sĩ ${vetId}`);
      if (!u.specialty) u.specialty = 'Nội khoa thú y';
      if (!u.qualifications) u.qualifications = 'Bác sĩ thú y';
      if (u.experienceYears === undefined || u.experienceYears === null) u.experienceYears = 3;
      for (const type of types) {
        if (!s.vetDocuments.some((d) => d.vetId === vetId && d.type === type)) {
          s.vetDocuments.push({ vetId, type, key: `vet-docs/fixture-${vetId}-${type}.pdf`, mime: 'application/pdf', updatedAt: tick() });
        }
      }
    },
    async queryAuditLogs(filter = {}) {
      let logs = s.auditLogs.slice();
      if (filter.action) logs = logs.filter((l) => l.action === filter.action);
      if (filter.targetType) logs = logs.filter((l) => l.targetType === filter.targetType);
      return clone(logs);
    }
  };
  models._state = s;
  const docOrder = (a, b) => DOC_TYPES.indexOf(a.type) - DOC_TYPES.indexOf(b.type);
  models.vetDocuments = {
    async listTypesByVet(vetId) {
      countCall('vetDocuments.listTypesByVet');
      return s.vetDocuments.filter((d) => d.vetId === vetId).map((d) => ({ type: d.type, updatedAt: d.updatedAt })).sort(docOrder);
    },
    async listTypesByVets(vetIds, types = DOC_TYPES) {
      countCall('vetDocuments.listTypesByVets');
      const out = new Map();
      const ids = new Set((vetIds || []).filter(Boolean));
      for (const d of s.vetDocuments) {
        if (!ids.has(d.vetId) || !types.includes(d.type)) continue;
        if (!out.has(d.vetId)) out.set(d.vetId, []);
        out.get(d.vetId).push({ type: d.type, updatedAt: d.updatedAt });
      }
      for (const list of out.values()) list.sort(docOrder);
      return out;
    },
    async getRef(vetId, type) {
      const d = s.vetDocuments.find((x) => x.vetId === vetId && x.type === type);
      return d ? { key: d.key, mime: d.mime, updatedAt: d.updatedAt } : null;
    },
    async lockVet(tx, vetId) { // eslint-disable-line no-unused-vars
      const u = s.users.find((x) => x.id === vetId);
      return u ? { role: u.role, status: u.status, pendingLicenseExpiresOn: u.pendingLicenseExpiresOn || null } : null;
    },
    async upsert(tx, vetId, type, { key, mime, at }) { // eslint-disable-line no-unused-vars
      if (!DOC_TYPES.includes(type)) {
        const err = new Error('The UPDATE/INSERT statement conflicted with the CHECK constraint \"CK_VetDocuments_Type\".');
        err.number = 547;
        throw err;
      }
      const existing = s.vetDocuments.find((x) => x.vetId === vetId && x.type === type);
      if (existing) {
        const prev = { key: existing.key };
        existing.key = key;
        existing.mime = mime;
        existing.updatedAt = at;
        return prev;
      }
      s.vetDocuments.push({ vetId, type, key, mime, updatedAt: at });
      return null;
    },
    async remove(tx, vetId, type) { // eslint-disable-line no-unused-vars
      const i = s.vetDocuments.findIndex((x) => x.vetId === vetId && x.type === type);
      if (i === -1) return null;
      const [d] = s.vetDocuments.splice(i, 1);
      return { key: d.key };
    },
    async removeAll(vetId) {
      const keys = s.vetDocuments.filter((x) => x.vetId === vetId).map((x) => x.key);
      s.vetDocuments = s.vetDocuments.filter((x) => x.vetId !== vetId);
      return keys;
    }
  };
  // Hình thức làm việc: nếu fixture không khai báo thì suy ra đúng như backfill migration 030
  // (liên kết active trùng Users.ProviderId -> full_time, còn lại -> shift; chưa active -> null).
  const workModeOf = (vf) => {
    if (vf.workMode !== undefined) return vf.workMode;
    if (vf.status !== 'active') return null;
    const u = s.users.find((x) => x.id === vf.vetId);
    return u && u.providerId === vf.providerId ? 'full_time' : 'shift';
  };
  models.vetFacilities = {
    async getFacilitySummary(providerId) {
      const p = s.providers.find((x) => x.id === providerId);
      if (!p) return null;
      return { providerId: p.id, name: p.name, isActive: p.isActive !== false && p.active !== false, isSample: Boolean(p.isSample) };
    },
    async listByVet(vetId) {
      const u = s.users.find((x) => x.id === vetId);
      return s.vetFacilities
        .filter((vf) => vf.vetId === vetId)
        .map((vf) => {
          const p = s.providers.find((x) => x.id === vf.providerId);
          return {
            providerId: vf.providerId,
            providerName: p ? p.name : '',
            status: vf.status,
            isPrimary: Boolean(u && u.providerId === vf.providerId),
            workMode: workModeOf(vf),
            requestedWorkMode: vf.requestedWorkMode || 'shift',
            isActive: p ? (p.isActive !== false && p.active !== false) : true, // SQL thật dùng INNER JOIN nên luôn có cơ sở
            requestedAt: vf.requestedAt,
            decidedAt: vf.decidedAt || null
          };
        });
    },
    async listActiveByVet(vetId) {
      countCall('vetFacilities.listActiveByVet');
      const ts = (x) => (x.decidedAt ? new Date(x.decidedAt).getTime() : 0);
      return s.vetFacilities
        .filter((vf) => vf.vetId === vetId && vf.status === 'active')
        .sort((a, b) => (ts(a) - ts(b)) || (a.providerId < b.providerId ? -1 : a.providerId > b.providerId ? 1 : 0))
        .map((vf) => {
          const p = s.providers.find((x) => x.id === vf.providerId);
          return { providerId: vf.providerId, name: p ? p.name : '', isActive: Boolean(p) && p.isActive !== false && p.active !== false, workMode: workModeOf(vf) };
        });
    },
    async getLinkSummary(vetId, providerId) {
      const vf = s.vetFacilities.find((x) => x.vetId === vetId && x.providerId === providerId);
      if (!vf) return null;
      const u = s.users.find((x) => x.id === vetId);
      return { vetId: vf.vetId, vetName: u ? u.fullName : '', status: vf.status };
    },
    async getLink(vetId, providerId) {
      const vf = s.vetFacilities.find((x) => x.vetId === vetId && x.providerId === providerId);
      if (!vf) return null;
      const u = s.users.find((x) => x.id === vetId);
      return {
        vetId: vf.vetId,
        providerId: vf.providerId,
        status: vf.status,
        isPrimary: Boolean(u && u.providerId === vf.providerId),
        workMode: workModeOf(vf),
        requestedWorkMode: vf.requestedWorkMode || 'shift',
        scheduleCustom: Boolean(vf.scheduleCustom),
        requestedAt: vf.requestedAt,
        decidedAt: vf.decidedAt || null
      };
    },
    async countPendingByVet(vetId) {
      return s.vetFacilities.filter((x) => x.vetId === vetId && x.status === 'pending').length;
    },
    async listLinkedVetIds(providerId) {
      return s.vetFacilities.filter((v) => v.providerId === providerId && v.status === 'active').map((v) => v.vetId).sort();
    },
    async hasFutureBookings(vetId, providerId, today) {
      return s.bookings.some((b) =>
        heldVetOf(b) === vetId && b.providerId === providerId &&
        (b.status === 'pending' || b.status === 'confirmed')
      );
    },
    async upsertRequest(vetId, providerId, requestedWorkMode = 'shift') {
      const existing = s.vetFacilities.find((x) => x.vetId === vetId && x.providerId === providerId);
      if (existing) {
        existing.status = 'pending';
        existing.requestedAt = tick();
        existing.decidedBy = null;
        existing.decidedAt = null;
        existing.requestedWorkMode = requestedWorkMode;
        existing.workMode = null;
      } else {
        s.vetFacilities.push({ vetId, providerId, status: 'pending', requestedAt: tick(), decidedBy: null, decidedAt: null, requestedWorkMode, workMode: null });
      }
    },
    async listFullTimeOther(vetId, exceptProviderId) {
      return s.vetFacilities
        .filter((vf) => vf.vetId === vetId && vf.providerId !== exceptProviderId
          && ((vf.status === 'active' && workModeOf(vf) === 'full_time')
            || (vf.status === 'pending' && (vf.requestedWorkMode || 'shift') === 'full_time')))
        .map((vf) => ({ providerId: vf.providerId, status: vf.status }));
    },
    async setWorkMode(vetId, providerId, workMode) {
      const vf = s.vetFacilities.find((x) => x.vetId === vetId && x.providerId === providerId && x.status === 'active');
      if (!vf) return false;
      vf.workMode = workMode;
      return true;
    },
    async setHomeProvider(vetId, providerId) {
      const u = s.users.find((x) => x.id === vetId && x.role === 'vet');
      if (u) u.providerId = providerId || null;
    },
    async insertActive(vetId, providerId, decidedBy) {
      if (!s.vetFacilities.some((x) => x.vetId === vetId && x.providerId === providerId)) {
        s.vetFacilities.push({ vetId, providerId, status: 'active', requestedAt: tick(), decidedBy: decidedBy || null, decidedAt: tick(), workMode: 'full_time', requestedWorkMode: 'full_time', scheduleCustom: false });
      }
    },
    async updateStatus(vetId, providerId, { from, to, decidedBy }) {
      const vf = s.vetFacilities.find((x) => x.vetId === vetId && x.providerId === providerId && x.status === from);
      if (!vf) return false;
      vf.status = to;
      if (to !== 'active') vf.workMode = null;
      vf.decidedBy = decidedBy || null;
      vf.decidedAt = tick();
      return true;
    },
    async listByProvider(providerId, { status, offset = 0, limit = 20 } = {}) {
      const filtered = s.vetFacilities.filter((vf) => vf.providerId === providerId && (!status || vf.status === status));
      const rows = filtered.slice(offset, offset + limit).map((vf) => {
        const u = s.users.find((x) => x.id === vf.vetId);
        return {
          vetId: vf.vetId,
          vetName: u ? u.fullName : '',
          status: vf.status,
          requestedAt: vf.requestedAt,
          decidedAt: vf.decidedAt || null,
          isPrimary: Boolean(u && u.providerId === vf.providerId),
          workMode: workModeOf(vf),
          requestedWorkMode: vf.requestedWorkMode || 'shift',
          licenseNo: (u && u.orgLicenseNo) || null,
          licenseExpiresOn: (u && u.orgLicenseExpiresOn) || null,
          area: (u && u.orgArea) || null,
          specialty: (u && u.specialty) || null,
          qualifications: (u && u.qualifications) || null,
          experienceYears: u && u.experienceYears !== undefined && u.experienceYears !== null ? Number(u.experienceYears) : null,
          bio: (u && u.bio) || null,
          email: vf.status === 'active' ? ((u && u.email) || null) : null,
          phone: vf.status === 'active' ? ((u && u.phone) || null) : null
        };
      });
      return { rows, total: filtered.length };
    }
  };
  models.vetSchedule = {
    async acquireVetLock(tx, vetId) { return fakeAcquireVetLock(tx, vetId); },
    async getForVetFacilities(vetId, providerIds) {
      countCall('vetSchedule.getForVetFacilities');
      const out = new Map();
      for (const providerId of new Set(providerIds || [])) {
        const vf = s.vetFacilities.find((x) => x.vetId === vetId && x.providerId === providerId && x.status === 'active');
        if (!vf) continue;
        const custom = Boolean(vf.scheduleCustom);
        const weeklyRows = custom
          ? s.vetSchedules
            .filter((x) => x.vetId === vetId && x.providerId === providerId)
            .map((x) => ({ Weekday: x.weekday, SlotTime: x.slotTime }))
          : [];
        out.set(providerId, { custom, weeklyRows });
      }
      return out;
    },
    async getForVetFacility(vetId, providerId) {
      countCall('vetSchedule.getForVetFacility');
      const vf = s.vetFacilities.find((x) => x.vetId === vetId && x.providerId === providerId && x.status === 'active');
      if (!vf) return null;
      const p = s.providers.find((x) => x.id === providerId);
      const custom = Boolean(vf.scheduleCustom);
      const weeklyRows = custom
        ? s.vetSchedules
          .filter((x) => x.vetId === vetId && x.providerId === providerId)
          .map((x) => ({ Weekday: x.weekday, SlotTime: x.slotTime }))
        : [];
      return { providerId, providerName: p ? p.name : '', custom, weeklyRows };
    },
    async saveVetSchedule(vetId, providerId, custom, weekly) {
      const vf = s.vetFacilities.find((x) => x.vetId === vetId && x.providerId === providerId && x.status === 'active');
      if (vf) vf.scheduleCustom = Boolean(custom);
      s.vetSchedules = s.vetSchedules.filter((x) => !(x.vetId === vetId && x.providerId === providerId));
      if (custom) {
        for (const item of weekly) {
          for (const slot of item.slots) {
            s.vetSchedules.push({ vetId, providerId, weekday: item.weekday, slotTime: slot });
          }
        }
      }
    },
    async listAbsences(vetId, fromYmd = null) {
      return s.vetAbsences
        .filter((a) => a.vetId === vetId && (!fromYmd || a.to >= fromYmd))
        .map((a) => ({ id: a.id, from: a.from, to: a.to, mode: a.mode, slots: [...(a.slots || [])], reason: a.reason || null }));
    },
    async listAbsenceRanges(vetId, fromYmd) {
      countCall('vetSchedule.listAbsenceRanges');
      return s.vetAbsences
        .filter((a) => a.vetId === vetId && a.to >= fromYmd)
        .sort((a, b) => a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
        .map((a) => ({ fromDate: a.from, toDate: a.to, mode: a.mode || 'closed' }));
    },
    async getAbsenceById(vetId, absenceId) {
      const a = s.vetAbsences.find((x) => x.vetId === vetId && x.id === absenceId);
      return a ? { id: a.id, from: a.from, to: a.to, mode: a.mode, slots: [...(a.slots || [])], reason: a.reason || null } : null;
    },
    async countAbsences(vetId) {
      return s.vetAbsences.filter((a) => a.vetId === vetId).length;
    },
    async createAbsence(vetId, { absenceId, from, to, mode, slots, reason }) {
      const item = { id: absenceId, vetId, from, to, mode, slots: mode === 'custom' ? [...slots] : [], reason: reason || null };
      s.vetAbsences.push(item);
      return { id: item.id, from: item.from, to: item.to, mode: item.mode, slots: [...item.slots], reason: item.reason };
    },
    async updateAbsence(vetId, absenceId, { from, to, mode, slots, reason }) {
      const a = s.vetAbsences.find((x) => x.vetId === vetId && x.id === absenceId);
      if (!a) return null;
      a.from = from;
      a.to = to;
      a.mode = mode;
      a.slots = mode === 'custom' ? [...slots] : [];
      a.reason = reason || null;
      return { id: a.id, from: a.from, to: a.to, mode: a.mode, slots: [...a.slots], reason: a.reason };
    },
    async removeAbsence(vetId, absenceId) {
      const idx = s.vetAbsences.findIndex((x) => x.vetId === vetId && x.id === absenceId);
      if (idx === -1) return false;
      s.vetAbsences.splice(idx, 1);
      return true;
    },
    async countAffectedBookingsForSchedule(vetId, providerId, removedSlotsByWeekday, fromYmd) {
      if (!removedSlotsByWeekday || removedSlotsByWeekday.size === 0) return 0;
      return s.bookings.filter((b) =>
        isBookingHoldingVet(b, vetId) &&
        b.providerId === providerId &&
        (b.status === 'pending' || b.status === 'confirmed') &&
        b.date >= fromYmd &&
        removedSlotsByWeekday.get(weekdayOf(b.date))?.has(b.time)
      ).length;
    },
    async listAffectedBookingsForSchedule(vetId, providerId, removedSlotsByWeekday, todayYmd, nowTime, limit = 20) {
      if (!removedSlotsByWeekday || removedSlotsByWeekday.size === 0) {
        return { total: 0, items: [] };
      }
      const matched = s.bookings
        .filter((b) =>
          isBookingHoldingVet(b, vetId) &&
          b.providerId === providerId &&
          (b.status === 'pending' || b.status === 'confirmed') &&
          (b.date > todayYmd || (b.date === todayYmd && b.time > nowTime)) &&
          removedSlotsByWeekday.get(weekdayOf(b.date))?.has(b.time)
        )
        .sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : (a.time < b.time ? -1 : a.time > b.time ? 1 : 0)))
        .map((b) => ({ date: b.date, time: b.time, petName: b.petName || null }));
      return { total: matched.length, items: matched.slice(0, limit) };
    },
    async countAffectedBookingsForAbsence(vetId, fromYmd, toYmd, mode, slots) {
      const slotSet = mode === 'custom' ? new Set(slots || []) : null;
      return s.bookings.filter((b) =>
        isBookingHoldingVet(b, vetId) &&
        (b.status === 'pending' || b.status === 'confirmed') &&
        b.date >= fromYmd && b.date <= toYmd &&
        (!slotSet || slotSet.has(b.time))
      ).length;
    },
    async listAffectedBookingsForAbsence(vetId, fromYmd, toYmd, mode, slots) {
      const slotSet = mode === 'custom' ? new Set(slots || []) : null;
      return s.bookings
        .filter((b) => isBookingHoldingVet(b, vetId) && (b.status === 'pending' || b.status === 'confirmed')
          && b.date >= fromYmd && b.date <= toYmd && (!slotSet || slotSet.has(b.time)))
        .sort((a, b) => (a.date + a.time + a.id).localeCompare(b.date + b.time + b.id))
        .map((b) => {
          const prov = s.providers.find((p) => p.id === b.providerId);
          return { bookingId: b.id, ownerId: b.ownerId, providerId: b.providerId, providerName: prov ? prov.name : null, date: b.date, time: b.time };
        });
    },
    async getVetAvailabilityData(vetId, providerId, date) {
      const u = s.users.find((x) => x.id === vetId && x.role === 'vet' && x.status === 'active');
      if (!u) return null;
      const vf = s.vetFacilities.find((x) => x.vetId === vetId && x.providerId === providerId && x.status === 'active');
      if (!vf && u.providerId !== providerId) return null;
      const vetCustom = Boolean(vf && vf.scheduleCustom);
      const wd = weekdayOf(date);
      const vetWeekSlots = vetCustom
        ? new Set(s.vetSchedules.filter((x) => x.vetId === vetId && x.providerId === providerId && x.weekday === wd).map((x) => x.slotTime))
        : null;
      const vetAbsences = await this.listAbsences(vetId, date);
      return { vetCustom, vetWeekSlots, vetAbsences };
    },
    async listActiveVetsForProvider(providerId, date) {
      const wd = weekdayOf(date);
      const activeLinks = s.vetFacilities.filter((x) => x.providerId === providerId && x.status === 'active');
      const vets = activeLinks
        .map((vf) => ({ vf, u: s.users.find((x) => x.id === vf.vetId && x.role === 'vet' && x.status === 'active') }))
        .filter((x) => Boolean(x.u) && !isExpiredAt(x.u.orgLicenseExpiresOn, date))
        .slice(0, 50);
      return vets.map(({ vf, u }) => {
        const vetCustom = Boolean(vf.scheduleCustom);
        const vetWeekSlots = vetCustom
          ? new Set(s.vetSchedules.filter((x) => x.vetId === u.id && x.providerId === providerId && x.weekday === wd).map((x) => x.slotTime))
          : null;
        const vetAbsences = s.vetAbsences
          .filter((a) => a.vetId === u.id && a.from <= date && a.to >= date)
          .map((a) => ({ id: a.id, from: a.from, to: a.to, mode: a.mode, slots: new Set(a.slots || []) }));
        const facilities = s.vetFacilities
          .filter((x) => x.vetId === u.id && x.status === 'active')
          .map((x) => s.providers.find((p) => p.id === x.providerId))
          .filter(Boolean)
          .map((p) => ({ providerId: p.id, name: p.name }))
          .sort((a, b) => (a.providerId === providerId ? -1 : b.providerId === providerId ? 1 : a.name.localeCompare(b.name)));
        const completedCount = s.bookings.filter((b) => b.vetId === u.id && b.completedAt).length;
        return {
          vetId: u.id,
          fullName: u.fullName,
          specialty: u.specialty || null,
          experienceYears: u.experienceYears !== undefined && u.experienceYears !== null ? Number(u.experienceYears) : null,
          bio: u.bio || null,
          qualifications: u.qualifications || null,
          avatarUrl: u.avatarUrl || null,
          facilities,
          completedCount,
          vetCustom,
          vetWeekSlots,
          vetAbsences
        };
      });
    }
  };

  /**
   * Thông báo trong ứng dụng (dbo.Notifications). Mô phỏng các ràng buộc của DB thật:
   * FK UserId -> Users (547), độ dài cột, CHECK LinkUrl, unique lọc (UserId, DedupeKey) — trùng thì { inserted: false }.
   */
  const notifError = (message) => Object.assign(new Error(message), { number: 547 });
  const notifOut = (n) => ({
    id: n.id, type: n.type, title: n.title, body: n.body, linkUrl: n.linkUrl,
    entityType: n.entityType, entityId: n.entityId, isRead: n.isRead, readAt: n.readAt, createdAt: n.createdAt
  });
  const notifCmp = (a, b) => (a.createdAt === b.createdAt ? (a.id < b.id ? 1 : a.id > b.id ? -1 : 0) : (a.createdAt < b.createdAt ? 1 : -1));
  models.notifications = {
    async insert(row, tx) { // eslint-disable-line no-unused-vars
      if (!s.users.some((u) => u.id === row.userId)) throw notifError('FK_Notifications_Users');
      if (typeof row.type !== 'string' || !row.type || row.type.length > 50) throw notifError('Type');
      if (typeof row.title !== 'string' || !row.title || row.title.length > 200) throw notifError('Title');
      if (row.body != null && String(row.body).length > 500) throw notifError('Body');
      if (row.linkUrl != null && !isSafeLinkUrl(row.linkUrl)) throw notifError('CK_Notifications_LinkUrl');
      if (row.entityType != null && String(row.entityType).length > 30) throw notifError('EntityType');
      if (row.entityId != null && String(row.entityId).length > 50) throw notifError('EntityId');
      if (row.dedupeKey != null && String(row.dedupeKey).length > 120) throw notifError('DedupeKey');
      if (row.dedupeKey != null && s.notifications.some((n) => n.userId === row.userId && n.dedupeKey === row.dedupeKey)) return { inserted: false };
      const id = row.id || `00000000-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
      if (s.notifications.some((n) => n.id === id)) return { inserted: false };
      s.notifications.push({
        id, userId: row.userId, type: row.type, title: row.title, body: row.body ?? null, linkUrl: row.linkUrl ?? null,
        entityType: row.entityType ?? null, entityId: row.entityId ?? null, dedupeKey: row.dedupeKey ?? null,
        isRead: false, readAt: null, createdAt: row.createdAt ? new Date(row.createdAt).toISOString() : tick()
      });
      return { inserted: true, id };
    },
    async insertMany(rows, tx) {
      let n = 0;
      for (const row of rows || []) {
        const r = await models.notifications.insert(row, tx);
        if (r.inserted) n += 1;
      }
      return n;
    },
    async listByUser(userId, { limit = 20, before = null, unreadOnly = false } = {}) {
      const take = Math.min(Math.max(Number.isInteger(limit) ? limit : 20, 1), 50);
      let list = s.notifications.filter((n) => n.userId === userId && (!unreadOnly || !n.isRead)).sort(notifCmp);
      if (before) list = list.filter((n) => n.createdAt < before.at || (n.createdAt === before.at && n.id < before.id));
      const hasMore = list.length > take;
      const items = list.slice(0, take).map(notifOut);
      const last = items[items.length - 1];
      return { items, nextCursor: hasMore && last ? { at: last.createdAt, id: last.id } : null };
    },
    async countUnread(userId) {
      return s.notifications.filter((n) => n.userId === userId && !n.isRead).length;
    },
    async markRead(userId, notificationId, at = null) {
      const n = s.notifications.find((x) => x.userId === userId && x.id === notificationId);
      if (!n) return 0;
      n.isRead = true;
      if (!n.readAt) n.readAt = at ? new Date(at).toISOString() : tick();
      return 1;
    },
    async markAllRead(userId, at = null) {
      let count = 0;
      for (const n of s.notifications) {
        if (n.userId === userId && !n.isRead) {
          n.isRead = true;
          n.readAt = at ? new Date(at).toISOString() : tick();
          count += 1;
        }
      }
      return count;
    },
    async purgeOld({ readBefore = null, anyBefore = null } = {}) {
      const rb = readBefore ? new Date(readBefore).toISOString() : null;
      const ab = anyBefore ? new Date(anyBefore).toISOString() : null;
      const before = s.notifications.length;
      s.notifications = s.notifications.filter((n) => !((rb && n.isRead && n.createdAt < rb) || (ab && n.createdAt < ab)));
      return before - s.notifications.length;
    },
    async listProviderUserIdsLinkedToVet(vetId) {
      const pids = new Set(s.vetFacilities.filter((vf) => vf.vetId === vetId && vf.status === 'active').map((vf) => vf.providerId));
      return s.users.filter((u) => u.role === 'provider' && u.status === 'active' && pids.has(u.providerId)).map((u) => u.id);
    },
    async filterActiveUserIds(userIds) {
      const ids = [...new Set((userIds || []).filter(Boolean).map((v) => String(v).toLowerCase()))].slice(0, 100);
      return s.users.filter((u) => ids.includes(u.id) && u.status === 'active').map((u) => u.id);
    },
    async listUserIdsByRole(role) {
      return s.users.filter((u) => u.role === role && u.status === 'active').map((u) => u.id);
    },
    async listUserIdsByProvider(providerId, roles = ['provider']) {
      const wanted = new Set(roles || []);
      return s.users.filter((u) => u.status === 'active' && wanted.has(u.role) && (
        u.role === 'vet'
          ? s.vetFacilities.some((vf) => vf.vetId === u.id && vf.providerId === providerId && vf.status === 'active')
          : u.providerId === providerId
      )).map((u) => u.id);
    }
  };

  return { models, testHelpers };
}

module.exports = { createFakeModels };
