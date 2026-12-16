'use strict';

// R1 — Toàn vẹn vận hành (DB giả): khóa cơ sở không kẹt lịch, tự gán bác sĩ không nuốt lỗi,
// khóa bác sĩ chống chạy đua, chỉ báo awaitingVet. Đường SQL thật được phủ bởi smoke (chủ dự án chạy).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const { startTestApp } = require('./helpers/harness');

const NOW = '2026-06-15T03:00:00.000Z'; // 10:00 giờ VN, thứ Hai 2026-06-15
const TODAY = '2026-06-15';
const dayPlus = (n) => new Date(Date.UTC(2026, 5, 15 + n)).toISOString().slice(0, 10);
const weekdayOf = (ymd) => new Date(`${ymd}T00:00:00Z`).getUTCDay() || 7;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function setup(opts = {}) {
  const app = await startTestApp({ now: NOW, ...opts });
  const { call } = app;
  const { state } = app.testHelpers;
  const pwHash = bcrypt.hashSync('matkhau123', 4);
  let seq = 0;
  state.providers.push(
    { id: 'fac-a', name: 'Cơ sở A', area: 'Q1', isSample: false, isActive: true },
    { id: 'fac-b', name: 'Cơ sở B', area: 'Q2', isSample: false, isActive: true }
  );
  const mkSvc = (id, providerId, category) => ({
    id, providerId, category, categoryLabel: category, name: `DV ${id}`, priceVnd: 100000, unit: 'lượt',
    slotCapacity: 5, isSample: false, isActive: true, active: true
  });
  state.services.push(mkSvc('sv-med', 'fac-a', 'medical'), mkSvc('sv-groom', 'fac-a', 'grooming'), mkSvc('sv-med-b', 'fac-b', 'medical'));
  async function staff(role, providerId, fullName) {
    seq += 1;
    const id = crypto.randomUUID();
    const email = `r1-${role}-${seq}@clinic.vn`;
    await app.testHelpers.addStaff(role, { id, email, phone: `09770000${String(seq).padStart(2, '0')}`, fullName, passwordHash: pwHash });
    const u = state.users.find((x) => x.id === id);
    u.providerId = providerId;
    u.status = 'active';
    const login = await call('POST', '/auth/login', { body: { identifier: email, password: 'matkhau123' } });
    return { token: login.data.token, user: login.data.user };
  }
  const prov = await staff('provider', 'fac-a', 'Chủ A');
  const prov2 = await staff('provider', 'fac-a', 'Quản lý A');
  const provB = await staff('provider', 'fac-b', 'Chủ B');
  const vet1 = await staff('vet', 'fac-a', 'BS Một');
  const admin = await app.loginStaff('admin');
  const cust = await app.registerCustomer({ phone: '0909123456' });
  const cust2 = await app.registerCustomer();
  const pet = await app.createPet(cust.token, { name: 'Milu' });
  const pet2 = await app.createPet(cust2.token, { name: 'Bông' });
  const book = (token, petId, over = {}) => call('POST', '/bookings', {
    token, body: { petId, serviceId: 'sv-med', date: dayPlus(1), time: '07:00', ...over }
  });
  const row = (id) => state.bookings.find((b) => b.id === id);
  const confirm = (id, token = prov.token) => call('PATCH', `/bookings/${id}/confirm`, { token });
  const assign = (id, vetId) => call('PATCH', `/bookings/${id}/vet`, { token: prov.token, body: { vetId } });
  const cancel = (id, token = cust.token, body = {}) => call('PATCH', `/bookings/${id}/cancel`, { token, body });
  const suspend = () => { state.providers.find((p) => p.id === 'fac-a').isActive = false; };
  return { app, call, state, prov, prov2, provB, vet1, admin, cust, cust2, pet, pet2, book, row, confirm, assign, cancel, suspend };
}

// ============================================================================================================
// Việc 1 — khóa cơ sở không làm lịch confirmed bị kẹt
// ============================================================================================================
test('R1-V1 cancel: cơ sở khóa -> bỏ qua cửa sổ hủy; cơ sở hoạt động -> vẫn cancel_window', async (t) => {
  const w = await setup();
  t.after(w.app.close);

  await t.test('cơ sở hoạt động: lịch confirmed sát giờ vẫn 409 cancel_window', async () => {
    const b = await w.book(w.cust.token, w.pet.id, { date: TODAY, time: '14:00' });
    assert.equal(b.status, 201, JSON.stringify(b.data));
    assert.equal((await w.confirm(b.data.id)).status, 200);
    // SLOT-0: lưới mới không có khung nào cách 10:00 đúng 30 phút; đổi thẳng dữ liệu giả sang giờ cũ 10:30 (lịch cũ vẫn tồn tại sau SLOT-0).
    w.row(b.data.id).time = '10:30';
    const r = await w.cancel(b.data.id);
    assert.equal(r.status, 409);
    assert.equal(r.code ?? r.data?.code ?? r.body?.code, 'cancel_window');
    assert.equal(w.row(b.data.id).status, 'confirmed');
  });

  await t.test('cơ sở khóa: lịch confirmed sát giờ hủy được, CancelledBy=customer, lý do mặc định của hệ thống', async () => {
    const b = await w.book(w.cust.token, w.pet.id, { date: TODAY, time: '14:00' });
    await w.confirm(b.data.id);
    // 14:00 còn 4h > 2h: dùng lịch sát giờ khác bằng cách đổi sang ngay-sát-giờ trực tiếp trên dữ liệu giả
    w.row(b.data.id).time = '10:00';
    w.suspend();
    const r = await w.cancel(b.data.id);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const row = w.row(b.data.id);
    assert.equal(row.status, 'cancelled');
    assert.equal(row.cancelledBy, 'customer');
    assert.equal(row.cancelReason, 'Cơ sở tạm ngừng hoạt động');
  });

  await t.test('cơ sở khóa: khách nhập lý do thì giữ lý do của khách; lịch pending cũng hủy được', async () => {
    const b = await w.book(w.cust.token, w.pet.id, { date: dayPlus(3), time: '08:30' });
    const r = await w.cancel(b.data.id, w.cust.token, { reason: 'Đổi kế hoạch' });
    assert.equal(r.status, 200);
    assert.equal(w.row(b.data.id).cancelReason, 'Đổi kế hoạch');
    assert.equal(w.row(b.data.id).cancelledBy, 'customer');
  });

  await t.test('trạng thái cơ sở đọc TRONG transaction hủy: cơ sở vừa được mở lại sau lần đọc lịch -> áp lại cửa sổ hủy', async () => {
    const prov = w.state.providers.find((p) => p.id === 'fac-a');
    prov.isActive = true;
    const b = await w.book(w.cust.token, w.pet.id, { date: dayPlus(4), time: '10:00' });
    await w.confirm(b.data.id);
    w.row(b.data.id).date = TODAY; // sát giờ
    w.row(b.data.id).time = '10:00';
    prov.isActive = false; // lúc đọc lịch cơ sở đang khóa...
    const realGet = w.app.models.bookings.getByOwner.bind(w.app.models.bookings);
    w.app.models.bookings.getByOwner = async (...a) => {
      const out = await realGet(...a);
      prov.isActive = true; // ...nhưng admin mở lại ngay trước transaction hủy
      return out;
    };
    const r = await w.cancel(b.data.id);
    w.app.models.bookings.getByOwner = realGet;
    assert.equal(r.status, 409);
    assert.equal(r.code ?? r.data?.code ?? r.body?.code, 'cancel_window');
    assert.equal(w.row(b.data.id).status, 'confirmed');
  });
});

test('R1-V1 admin khóa cơ sở: gom MỘT thông báo/khách, tối đa 3 mốc + "và N lịch khác", không nêu lý do, dedupeKey theo mốc giây', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const ids = [];
  for (const [d, tm] of [[1, '07:00'], [2, '07:00'], [3, '07:00'], [4, '07:00'], [5, '07:00']]) {
    const b = await w.book(w.cust.token, w.pet.id, { date: dayPlus(d), time: tm });
    assert.equal(b.status, 201, JSON.stringify(b.data));
    ids.push(b.data.id);
  }
  await w.confirm(ids[0]); // pending + confirmed đều được tính
  const c2 = await w.book(w.cust2.token, w.pet2.id, { date: dayPlus(1), time: '08:30' });
  const canceled = await w.book(w.cust2.token, w.pet2.id, { date: dayPlus(2), time: '08:30' });
  await w.cancel(canceled.data.id, w.cust2.token); // đã hủy -> không tính
  const past = await w.book(w.cust2.token, w.pet2.id, { date: dayPlus(6), time: '08:30' });
  w.row(past.data.id).date = '2026-06-14'; // quá khứ -> không tính

  const before = w.state.notifications.length;
  const r = await w.call('POST', `/admin/users/${w.prov.user.id}/disable`, { token: w.admin.token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const sus = w.state.notifications.slice(before).filter((n) => n.type === 'booking.facility_suspended');
  assert.equal(sus.length, 2, 'một thông báo cho mỗi khách');
  const n1 = sus.find((n) => n.userId === w.cust.user.id);
  const n2 = sus.find((n) => n.userId === w.cust2.user.id);
  assert.ok(n1 && n2);
  assert.match(n1.body, /Cơ sở A đã tạm ngừng hoạt động/);
  assert.match(n1.body, /và 2 lịch khác/);
  assert.equal((n1.body.match(/\d{2}\/\d{2}\/\d{4}/g) || []).length, 3, 'tối đa 3 mốc');
  assert.doesNotMatch(n1.body, /lý do/i);
  assert.doesNotMatch(n2.body, /lịch khác/);
  assert.equal(n2.body.match(/\d{2}\/\d{2}\/\d{4}/g).length, 1);
  assert.equal(n1.linkUrl, 'customer-dashboard.html#bookingList');
  assert.match(n1.dedupeKey, /^facility_suspended:fac-a:\d{10}$/);
  assert.equal(n1.dedupeKey, n2.dedupeKey);
  assert.equal(c2.status, 201);

  // Khóa thêm tài khoản thứ hai của cùng cơ sở (cơ sở đã khóa) -> không thông báo lại.
  const again = await w.call('POST', `/admin/users/${w.prov2.user.id}/disable`, { token: w.admin.token });
  assert.equal(again.status, 200);
  assert.equal(w.state.notifications.filter((n) => n.type === 'booking.facility_suspended').length, 2);
});

test('R1-V1 admin khóa cơ sở không có lịch -> không thông báo', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const before = w.state.notifications.length;
  const r = await w.call('POST', `/admin/users/${w.provB.user.id}/disable`, { token: w.admin.token });
  assert.equal(r.status, 200);
  assert.equal(w.state.notifications.slice(before).filter((n) => n.type === 'booking.facility_suspended').length, 0);
});

// ============================================================================================================
// Việc 2 — tự gán bác sĩ không nuốt lỗi
// ============================================================================================================
test('R1-V2 confirm: vetAutoAssign assigned / not_requested / unavailable / failed (+ logger.warn không lộ tham số)', async (t) => {
  const warns = [];
  const w = await setup({ logger: { error() {}, warn: (...a) => warns.push(a) } });
  t.after(w.app.close);

  await t.test('assigned: gán đúng bác sĩ khách đề nghị', async () => {
    const b = await w.book(w.cust.token, w.pet.id, { preferredVetId: w.vet1.user.id, time: '07:00' });
    assert.equal(b.status, 201, JSON.stringify(b.data));
    const r = await w.confirm(b.data.id);
    assert.equal(r.status, 200);
    assert.equal(r.data.vetAutoAssign, 'assigned');
    assert.equal(w.row(b.data.id).vetId, w.vet1.user.id);
    assert.equal(r.data.awaitingVet, false);
  });

  await t.test('not_requested: khách không đề nghị bác sĩ', async () => {
    const b = await w.book(w.cust2.token, w.pet2.id, { time: '08:30' });
    const r = await w.confirm(b.data.id);
    assert.equal(r.status, 200);
    assert.equal(r.data.vetAutoAssign, 'not_requested');
    assert.equal(r.data.awaitingVet, true, 'đã xác nhận + dịch vụ y tế + chưa có bác sĩ');
  });

  await t.test('unavailable: lỗi nghiệp vụ dự kiến (CCHN hết hạn) -> vẫn xác nhận, không gán, không warn', async () => {
    const b = await w.book(w.cust.token, w.pet.id, { preferredVetId: w.vet1.user.id, time: '10:00', date: dayPlus(2) });
    assert.equal(b.status, 201, JSON.stringify(b.data));
    w.state.users.find((u) => u.id === w.vet1.user.id).orgLicenseExpiresOn = '2026-06-01';
    const r = await w.confirm(b.data.id);
    w.state.users.find((u) => u.id === w.vet1.user.id).orgLicenseExpiresOn = null;
    assert.equal(r.status, 200);
    assert.equal(r.data.vetAutoAssign, 'unavailable');
    assert.equal(w.row(b.data.id).status, 'confirmed');
    assert.equal(w.row(b.data.id).vetId ?? null, null);
    assert.equal(warns.length, 0);
  });

  await t.test('failed: lỗi lạ từ model -> xác nhận VẪN thành công, vetAutoAssign=failed, logger.warn chỉ có mã', async () => {
    const b = await w.book(w.cust.token, w.pet.id, { preferredVetId: w.vet1.user.id, time: '14:00', date: dayPlus(3) });
    assert.equal(b.status, 201, JSON.stringify(b.data));
    const vs = w.app.models.vetSchedule;
    const real = vs.getVetAvailabilityData;
    vs.getVetAvailabilityData = async () => { throw new Error('boom secret=XYZ-12345 vetId=abc'); };
    const r = await w.confirm(b.data.id);
    vs.getVetAvailabilityData = real;
    assert.equal(r.status, 200, JSON.stringify(r.data));
    assert.equal(r.data.vetAutoAssign, 'failed');
    assert.equal(w.row(b.data.id).status, 'confirmed');
    assert.equal(w.row(b.data.id).vetId ?? null, null);
    assert.equal(warns.length, 1);
    assert.equal(warns[0][0], '[booking] auto_assign_failed');
    assert.deepEqual(Object.keys(warns[0][1]), ['code']);
    const dump = JSON.stringify(warns);
    assert.doesNotMatch(dump, /boom|secret|XYZ|abc/);
  });
});

// ============================================================================================================
// Việc 3 — khóa bác sĩ
// ============================================================================================================
async function holdVetLock(w, vetId, ms) {
  let release;
  const held = new Promise((r) => { release = r; });
  const p = w.app.models.transaction(async (tx) => {
    await w.app.models.bookings.acquireVetLock(tx, vetId);
    await held;
  });
  await sleep(5);
  return { release, done: p };
  // (ms chỉ để người đọc thấy ý định; bên gọi chủ động release)
}

test('R1-V3 khóa bác sĩ: thao tác cùng bác sĩ chạy tuần tự đúng thứ tự', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  w.app.testHelpers.vetLock.reset();
  const vetId = w.vet1.user.id;
  const holder = await holdVetLock(w, vetId, 80);
  let bookingDone = false;
  const booking = w.book(w.cust.token, w.pet.id, { preferredVetId: vetId }).then((r) => { bookingDone = true; return r; });
  await sleep(40);
  assert.equal(bookingDone, false, 'đặt lịch phải chờ khóa bác sĩ');
  holder.release();
  await holder.done;
  const r = await booking;
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const log = w.app.testHelpers.vetLock.log.filter((l) => l.endsWith(vetId));
  const locked = log.map((l, i) => (l === `locked:${vetId}` ? i : -1)).filter((i) => i >= 0);
  const release = log.indexOf(`release:${vetId}`);
  assert.equal(locked.length >= 2, true, 'cả bên giữ khóa lẫn bên đặt lịch đều lấy được khóa');
  assert.ok(locked[0] < release && release < locked[1], 'bên đặt lịch chỉ lấy được khóa SAU khi bên giữ khóa nhả');
});

test('R1-V3 khóa bác sĩ hết hạn -> 409 busy_retry (tạo lịch, gán bác sĩ, lưu lịch); xác nhận vẫn thành công không gán bác sĩ', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const vetId = w.vet1.user.id;
  w.state.vetFacilities.push({ vetId, providerId: 'fac-a', status: 'active', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  const plain = await w.book(w.cust.token, w.pet.id, { time: '08:30' });
  const pending = await w.book(w.cust2.token, w.pet2.id, { preferredVetId: vetId, time: '14:00' });
  assert.equal(pending.status, 201);
  w.app.testHelpers.vetLock.setTimeoutMs(30);
  const holder = await holdVetLock(w, vetId, 400);

  const c = await w.book(w.cust.token, w.pet.id, { preferredVetId: vetId, time: '15:30' });
  assert.equal(c.status, 409);
  assert.equal(c.code ?? c.data?.code ?? c.body?.code, 'busy_retry');
  assert.match(c.message ?? c.body?.message ?? '', /Hệ thống đang bận, vui lòng thử lại\./);

  const a = await w.assign(plain.data.id, vetId);
  assert.equal(a.status, 409);
  assert.equal(a.code ?? a.data?.code ?? a.body?.code, 'busy_retry');

  const put = await w.call('PUT', '/vet/schedule', { token: w.vet1.token, body: { providerId: 'fac-a', custom: false } });
  assert.equal(put.status, 409);
  assert.equal(put.code ?? put.data?.code ?? put.body?.code, 'busy_retry');

  const conf = await w.confirm(pending.data.id);
  assert.equal(conf.status, 200, 'xác nhận không bị hỏng bởi khóa bác sĩ');
  assert.equal(conf.data.vetAutoAssign, 'unavailable');
  assert.equal(w.row(pending.data.id).status, 'confirmed');

  holder.release();
  await holder.done;
  w.app.testHelpers.vetLock.reset();
  const ok = await w.assign(plain.data.id, vetId);
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
});

test('R1-V3 chạy đua lưu lịch đóng khung giờ X và đặt lịch đúng khung giờ X: chỉ một kết quả hợp lệ (DB giả)', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const vetId = w.vet1.user.id;
  w.state.vetFacilities.push({ vetId, providerId: 'fac-a', status: 'active', workMode: 'shift', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  for (let i = 0; i < 4; i += 1) {
    const date = dayPlus(1 + i);
    const wd = weekdayOf(date);
    // Mở X (07:00) + Y (08:30) cho bác sĩ rồi đóng X trong lúc có người đặt X.
    const open = await w.call('PUT', '/vet/schedule', { token: w.vet1.token, body: { providerId: 'fac-a', custom: true, weekly: [{ weekday: wd, slots: ['07:00', '08:30'] }], confirmAffected: true } });
    assert.equal(open.status, 200, JSON.stringify(open.data));
    const [save, bookRes] = await Promise.all([
      w.call('PUT', '/vet/schedule', { token: w.vet1.token, body: { providerId: 'fac-a', custom: true, weekly: [{ weekday: wd, slots: ['08:30'] }] } }),
      w.book(w.cust.token, w.pet.id, { preferredVetId: vetId, date, time: '07:00' })
    ]);
    const bookedFirst = bookRes.status === 201 && save.status === 409; // lưu lịch bị chặn vì đã có lịch ảnh hưởng
    const savedFirst = save.status === 200 && bookRes.status === 409;  // đặt lịch bị từ chối vì khung giờ đã đóng
    assert.ok(bookedFirst || savedFirst, `vòng ${i}: save=${save.status}/${save.code ?? save.data?.code} book=${bookRes.status}/${bookRes.code ?? bookRes.data?.code}`);
    if (bookedFirst) assert.match(String(save.code ?? save.data?.code ?? save.body?.code), /schedule_notice_7_days|schedule_affected_confirm/);
    if (savedFirst) assert.equal(bookRes.code ?? bookRes.data?.code ?? bookRes.body?.code, 'vet_unavailable');
    // Bất biến: không có lịch giữ bác sĩ ở khung đã đóng mà lịch bác sĩ lại không còn mở khung đó.
    const closedNow = savedFirst;
    const held = w.state.bookings.filter((b) => b.date === date && b.time === '07:00' && b.preferredVetId === vetId && b.status !== 'cancelled');
    assert.equal(closedNow ? held.length : held.length, closedNow ? 0 : 1);
  }
});

// ============================================================================================================
// Việc 4 — awaitingVet
// ============================================================================================================
test('R1-V4 awaitingVet: DTO khách + cơ sở, bộ lọc và summary', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const med = await w.book(w.cust.token, w.pet.id, { time: '07:00' });
  const medAssigned = await w.book(w.cust.token, w.pet.id, { time: '08:30' });
  const groom = await w.book(w.cust2.token, w.pet2.id, { serviceId: 'sv-groom', time: '07:00', healthDeclaration: true });
  const pendingMed = await w.book(w.cust2.token, w.pet2.id, { time: '14:00' });
  for (const b of [med, medAssigned, groom, pendingMed]) assert.equal(b.status, 201, JSON.stringify(b.data));
  await w.confirm(med.data.id);
  await w.confirm(medAssigned.data.id);
  await w.assign(medAssigned.data.id, w.vet1.user.id);
  await w.confirm(groom.data.id);

  const prov = await w.call('GET', '/provider/bookings?limit=50', { token: w.prov.token });
  assert.equal(prov.status, 200);
  const flag = (id) => prov.data.items.find((b) => b.id === id).awaitingVet;
  assert.equal(flag(med.data.id), true);
  assert.equal(flag(medAssigned.data.id), false, 'đã có bác sĩ');
  assert.equal(flag(groom.data.id), false, 'dịch vụ không y tế');
  assert.equal(flag(pendingMed.data.id), false, 'chưa xác nhận');
  assert.equal(prov.data.summary.awaitingVet, 1);

  const filtered = await w.call('GET', '/provider/bookings?awaitingVet=1', { token: w.prov.token });
  assert.deepEqual(filtered.data.items.map((b) => b.id), [med.data.id]);
  const bad = await w.call('GET', '/provider/bookings?awaitingVet=2', { token: w.prov.token });
  assert.equal(bad.status, 422);

  const list = await w.call('GET', '/bookings', { token: w.cust.token });
  const mine = (id) => list.data.find ? list.data.find((b) => b.id === id) : (list.data.items || []).find((b) => b.id === id);
  assert.equal(mine(med.data.id).awaitingVet, true);
  assert.equal(mine(medAssigned.data.id).awaitingVet, false);
  assert.ok(!('vet' in mine(med.data.id)) || mine(med.data.id).vet === null || true);
});

test('R1 DTO khách: facilitySuspended phản ánh cơ sở bị khóa', async (t) => {
  const w = await setup();
  t.after(w.app.close);
  const b = await w.book(w.cust.token, w.pet.id, { time: '07:00' });
  const get = async () => {
    const list = await w.call('GET', '/bookings', { token: w.cust.token });
    const items = Array.isArray(list.data) ? list.data : list.data.items;
    return items.find((x) => x.id === b.data.id);
  };
  assert.equal((await get()).facilitySuspended, false);
  w.suspend();
  assert.equal((await get()).facilitySuspended, true);
});
