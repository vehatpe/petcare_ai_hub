'use strict';

/**
 * R3 Việc 3 — booking.service.expirePending (app thật + DB giả).
 * DB giả không bắt lỗi kiểu/ràng buộc SQL: phần SQL thật (migration 024, khóa READPAST, chạy đua) do smoke-bookings.js kiểm.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { createBookingService } = require('../src/services/booking.service');
const { createNotificationService } = require('../src/services/notification.service');

const NOW = '2026-06-15T03:00:00.000Z'; // 10:00 giờ VN
const NOW_MS = Date.parse(NOW);
const MIN = 60 * 1000;
const HOUR = 60 * MIN;
const SECRET = 'SECRET-NOTE';
const uid = (n) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;
const agoIso = (ms) => new Date(NOW_MS - ms).toISOString();

async function world() {
  const warns = [];
  const logger = { error() {}, warn: (...a) => warns.push(a), info() {} };
  const app = await startTestApp({ now: NOW, logger });
  const { state } = app.testHelpers;
  state.providers.push({ id: 'x-b1', name: 'Chi nhánh Một', area: 'Quận 1', type: 'clinic', isActive: true, isSample: false });
  state.services.push({
    id: 'xsv-b1', providerId: 'x-b1', category: 'medical', categoryLabel: 'Khám & điều trị', name: 'Khám tổng quát',
    priceVnd: 100000, unit: 'lượt', slotCapacity: 1, durationMinutes: 90, isSample: false, active: true
  });
  let seq = 0;
  const mkUser = (role, providerId, extra = {}) => {
    seq += 1;
    const u = { id: uid(seq), role, status: 'active', fullName: `Người ${seq}`, email: `x${seq}@r3.test`, phone: `09600000${String(seq).padStart(2, '0')}`, providerId, ...extra };
    state.users.push(u);
    return u;
  };
  const provA = mkUser('provider', 'x-b1');
  const provB = mkUser('provider', 'x-b1');
  const provOff = mkUser('provider', 'x-b1', { status: 'disabled' });
  const c1 = await app.registerCustomer();
  c1.pet = await app.createPet(c1.token, { name: 'Bơ' });
  const c2 = await app.registerCustomer();
  c2.pet = await app.createPet(c2.token, { name: 'Mít' });

  const clock = () => app.clock.current;
  const notificationService = createNotificationService({ models: app.models, config: app.config, clock, logger });
  const svc = createBookingService({ models: app.models, config: app.config, clock, notificationService, logger });
  const tok = (u) => makeToken(u, app.config);
  const call = (method, path, who, body) => app.call(method, path, { token: who.token || tok(who), body });
  const raw = (id) => state.bookings.find((b) => b.id === id);

  /**
   * Tạo lịch pending qua API tại một khung giờ DUY NHẤT (sức chứa 1/khung, mỗi lần một ngày khác nhau), rồi chỉnh
   * createdAt và ngày/giờ hẹn trực tiếp trong DB giả cho đúng kịch bản (API không cho đặt giờ đã qua).
   */
  let slotSeq = 0;
  const book = async (c, { createdAgo = HOUR, date = '2026-06-16', time = '08:30' } = {}) => {
    slotSeq += 1;
    const uniqueDate = `2026-07-${String(slotSeq).padStart(2, '0')}`;
    const res = await call('POST', '/bookings', c, { petId: c.pet.id, serviceId: 'xsv-b1', date: uniqueDate, time: '08:30', notes: SECRET });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const row = raw(res.data.id);
    row.createdAt = agoIso(createdAgo);
    row.date = date;
    row.time = time;
    return res.data.id;
  };
  const inbox = (u) => state.notifications.filter((n) => n.userId === (u.user ? u.user.id : u.id));
  return { app, state, svc, call, book, raw, inbox, provA, provB, provOff, c1, c2, warns, tok };
}

test('hủy lịch pending quá 24h: CancelledBy=system, lý do cố định, giải phóng slot', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, { createdAgo: 25 * HOUR });
  const blocked = await w.call('POST', '/bookings', w.c2, { petId: w.c2.pet.id, serviceId: 'xsv-b1', date: '2026-06-16', time: '08:30' });
  assert.equal(blocked.status, 409, 'trước khi hủy: khung giờ đã đầy');

  const r = await w.svc.expirePending();
  assert.deepEqual(r, { checked: 1, expired: 1, skipped: 0 });
  const row = w.raw(id);
  assert.equal(row.status, 'cancelled');
  assert.equal(row.cancelledBy, 'system');
  assert.equal(row.cancelReason, 'Quá hạn xác nhận');
  assert.equal(row.cancelledAt, NOW);

  // Khách thấy lịch đã hủy bởi hệ thống, không còn expiresAt.
  const mine = await w.call('GET', '/bookings', w.c1);
  const dto = mine.data.items.find((b) => b.id === id);
  assert.equal(dto.status, 'cancelled');
  assert.equal(dto.cancelledBy, 'system');
  assert.equal(dto.expiresAt, null);

  // Slot (sức chứa 1) được giải phóng: trước khi hủy khung giờ đã đầy, sau khi hủy khách khác đặt lại ĐÚNG khung giờ đó được.
  const again = await w.call('POST', '/bookings', w.c2, { petId: w.c2.pet.id, serviceId: 'xsv-b1', date: '2026-06-16', time: '08:30' });
  assert.equal(again.status, 201, JSON.stringify(again.body));

  // Khách không thể hủy tiếp một lịch đã tự hủy: 409 như hiện nay.
  const cancelAgain = await w.call('PATCH', `/bookings/${id}/cancel`, w.c1, {});
  assert.equal(cancelAgain.status, 409);
});

test('sát giờ hẹn (< 2 giờ): chỉ hủy sau ân hạn 30 phút kể từ lúc tạo', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const urgent = { date: '2026-06-15', time: '11:00' }; // còn 60 phút
  const fresh = await w.book(w.c1, { ...urgent, createdAgo: 29 * MIN });
  assert.deepEqual(await w.svc.expirePending(), { checked: 0, expired: 0, skipped: 0 });
  assert.equal(w.raw(fresh).status, 'pending');

  w.raw(fresh).createdAt = agoIso(30 * MIN + 1);
  assert.deepEqual(await w.svc.expirePending(), { checked: 1, expired: 1, skipped: 0 });
  assert.equal(w.raw(fresh).status, 'cancelled');
  assert.equal(w.raw(fresh).cancelledBy, 'system');
});

test('không đụng tới lịch còn hạn, lịch đã xác nhận, hoàn tất, hủy, vắng mặt', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const ok = await w.book(w.c1, { createdAgo: 23 * HOUR + 59 * MIN });
  const confirmed = await w.book(w.c2, { createdAgo: 72 * HOUR, time: '10:00' });
  w.raw(confirmed).status = 'confirmed';
  for (const status of ['completed', 'no_show']) {
    const id = await w.book(w.c1, { createdAgo: 72 * HOUR, time: status === 'completed' ? '14:00' : '15:30' });
    w.raw(id).status = status;
  }
  assert.deepEqual(await w.svc.expirePending(), { checked: 0, expired: 0, skipped: 0 });
  assert.equal(w.raw(ok).status, 'pending');
  assert.equal(w.raw(confirmed).status, 'confirmed');
  assert.equal(w.raw(confirmed).cancelledBy, undefined);
});

test('lịch vừa được xác nhận giữa lúc quét: bỏ qua (skipped), không hủy, không thông báo', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, { createdAgo: 30 * HOUR });
  const before = w.state.notifications.length;
  // Cơ sở xác nhận SAU khi vòng lọc thô đã chọn lịch này nhưng TRƯỚC khi hủy từng lịch.
  const original = w.app.models.bookings.listPendingExpiryCandidates;
  w.app.models.bookings.listPendingExpiryCandidates = async (args) => {
    const ids = await original(args);
    w.raw(id).status = 'confirmed';
    return ids;
  };
  assert.deepEqual(await w.svc.expirePending(), { checked: 1, expired: 0, skipped: 1 });
  assert.equal(w.raw(id).status, 'confirmed');
  assert.equal(w.raw(id).cancelledBy, undefined);
  assert.equal(w.state.notifications.length, before);
});

test('chạy đua expirePending và xác nhận: đúng một bên thắng, bên kia nhận kết quả hợp lệ', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, { createdAgo: 30 * HOUR });
  const [confirm, expire] = await Promise.all([
    w.call('PATCH', `/bookings/${id}/confirm`, w.provA),
    w.svc.expirePending()
  ]);
  const status = w.raw(id).status;
  if (confirm.status === 200) {
    assert.equal(status, 'confirmed');
    assert.equal(expire.expired, 0);
  } else {
    assert.equal(confirm.status, 409, JSON.stringify(confirm.body));
    assert.equal(status, 'cancelled');
    assert.equal(w.raw(id).cancelledBy, 'system');
    assert.equal(expire.expired, 1);
  }
  assert.ok(expire.checked <= 1);
});

test('xác nhận sau khi đã bị tự hủy: 409 invalid_transition như hiện nay', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, { createdAgo: 30 * HOUR });
  await w.svc.expirePending();
  const res = await w.call('PATCH', `/bookings/${id}/confirm`, w.provA);
  assert.equal(res.status, 409);
});

test('giới hạn limit: mỗi lần chỉ xử lý tối đa limit lịch (cũ nhất trước)', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const times = ['07:00', '08:30', '10:00'];
  const ids = [];
  for (let i = 0; i < 3; i += 1) {
    // Ba lịch ở ba khung giờ khác nhau (sức chứa 1/khung); lịch cũ hơn có createdAt sớm hơn.
    ids.push(await w.book(w.c1, { createdAgo: (50 - i) * HOUR, time: times[i], date: '2026-06-17' }));
  }
  assert.deepEqual(await w.svc.expirePending({ limit: 2 }), { checked: 2, expired: 2, skipped: 0 });
  assert.deepEqual(ids.map((id) => w.raw(id).status), ['cancelled', 'cancelled', 'pending'], 'cũ nhất trước');
  assert.deepEqual(await w.svc.expirePending({ limit: 2 }), { checked: 1, expired: 1, skipped: 0 });
  // limit sai -> dùng mặc định, không ném.
  for (const bad of [0, -3, 1.5, 'x', null]) assert.deepEqual(await w.svc.expirePending({ limit: bad }), { checked: 0, expired: 0, skipped: 0 });
  assert.deepEqual(await w.svc.expirePending(), { checked: 0, expired: 0, skipped: 0 });
});

test('lỗi ở một lịch không chặn các lịch khác; log chỉ có mã lỗi', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const a = await w.book(w.c1, { createdAgo: 60 * HOUR, time: '07:00', date: '2026-06-17' });
  const b = await w.book(w.c1, { createdAgo: 55 * HOUR, time: '08:30', date: '2026-06-17' });
  const c = await w.book(w.c1, { createdAgo: 50 * HOUR, time: '10:00', date: '2026-06-17' });
  const original = w.app.models.bookings.expirePendingOne;
  w.app.models.bookings.expirePendingOne = async (id, opts) => {
    if (id === b) { const e = new Error(`lỗi chứa ${SECRET}`); e.number = 1205; throw e; }
    return original(id, opts);
  };
  assert.deepEqual(await w.svc.expirePending(), { checked: 3, expired: 2, skipped: 1 });
  assert.equal(w.raw(a).status, 'cancelled');
  assert.equal(w.raw(b).status, 'pending');
  assert.equal(w.raw(c).status, 'cancelled');
  const failed = w.warns.filter((x) => x[0] === '[booking] expire_pending_failed');
  assert.equal(failed.length, 1);
  assert.deepEqual(failed[0][1], { code: '1205' });
  assert.ok(!JSON.stringify(w.warns).includes(SECRET), 'log không chứa nội dung lỗi');
  // Lần quét sau xử lý nốt lịch còn lại.
  w.app.models.bookings.expirePendingOne = original;
  assert.deepEqual(await w.svc.expirePending(), { checked: 1, expired: 1, skipped: 0 });
});

test('truy vấn ứng viên ném lỗi: expirePending ném lên (job bắt và log)', async (t) => {
  const w = await world();
  t.after(w.app.close);
  w.app.models.bookings.listPendingExpiryCandidates = async () => { throw new Error('db down'); };
  await assert.rejects(() => w.svc.expirePending(), /db down/);
});

test('thông báo booking.expired: đúng người, đúng nội dung, không lộ ghi chú, không phát lần hai', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, { createdAgo: 26 * HOUR });
  await w.svc.expirePending();

  const expiredOf = (u) => w.inbox(u).filter((n) => n.type === 'booking.expired');
  const customerRows = expiredOf(w.c1);
  assert.equal(customerRows.length, 1);
  assert.equal(customerRows[0].type, 'booking.expired');
  assert.equal(customerRows[0].title, 'Lịch hẹn đã tự hủy vì cơ sở chưa xác nhận kịp');
  assert.equal(customerRows[0].linkUrl, 'customer-dashboard.html#bookingList');
  assert.equal(customerRows[0].dedupeKey, `booking:${id}:expired`);
  assert.equal(customerRows[0].entityId, id);
  assert.match(customerRows[0].body, /^Khám tổng quát cho Bơ · Chi nhánh Một · 16\/06\/2026 08:30$/);

  for (const p of [w.provA, w.provB]) {
    const rows = expiredOf(p);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].type, 'booking.expired');
    assert.equal(rows[0].title, 'Lịch chờ xác nhận đã hết hạn');
    assert.equal(rows[0].linkUrl, 'provider-bookings.html');
    assert.equal(rows[0].dedupeKey, `booking:${id}:expired`);
  }
  assert.equal(expiredOf(w.provOff).length, 0, 'tài khoản bị khóa không nhận');
  assert.equal(expiredOf(w.c2).length, 0, 'khách khác không nhận');
  assert.ok(!JSON.stringify(w.state.notifications).includes(SECRET), 'không lộ ghi chú của khách');

  // Quét lại: lịch đã hủy không còn là ứng viên -> không phát thêm.
  const total = w.state.notifications.length;
  assert.deepEqual(await w.svc.expirePending(), { checked: 0, expired: 0, skipped: 0 });
  assert.equal(w.state.notifications.length, total);
  // Phát lại cùng dedupeKey (ví dụ tiến trình khác cùng xử lý) cũng không tạo bản thứ hai.
  await w.svc._emit('booking.expired', id, (ctx) => [{ audience: 'customer', userIds: [ctx.ownerId] }], { dedupeKey: `booking:${id}:expired` });
  assert.equal(w.state.notifications.length, total);
});

test('thông báo lỗi không làm đổi kết quả hủy (best-effort)', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, { createdAgo: 26 * HOUR });
  w.app.models.notifications.filterActiveUserIds = async () => { throw new Error('notify down'); };
  assert.deepEqual(await w.svc.expirePending(), { checked: 1, expired: 1, skipped: 0 });
  assert.equal(w.raw(id).status, 'cancelled');
});

test('lịch vừa chuyển chi nhánh (đã được đưa về pending) không bị hủy theo CreatedAt cũ', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, { createdAgo: 48 * HOUR });
  w.state.transfers.push({ bookingId: id, fromProviderId: 'x-old', toProviderId: 'x-b1', createdAt: agoIso(HOUR) });
  assert.deepEqual(await w.svc.expirePending(), { checked: 0, expired: 0, skipped: 0 });
  assert.equal(w.raw(id).status, 'pending');
  w.state.transfers[0].createdAt = agoIso(25 * HOUR);
  assert.deepEqual(await w.svc.expirePending(), { checked: 1, expired: 1, skipped: 0 });
});

test('DTO có expiresAt: khách (danh sách + tạo mới) và cơ sở thấy hạn xác nhận; null khi không còn pending', async (t) => {
  const w = await world();
  t.after(w.app.close);
  // Tạo lúc 10:00 ngày 15, hẹn 08:30 ngày 16: (giờ hẹn - 2 giờ) = 06:30 ngày 16 sớm hơn (tạo + 24h) = 10:00 ngày 16 nên hạn theo giờ hẹn.
  const created = await w.call('POST', '/bookings', w.c1, { petId: w.c1.pet.id, serviceId: 'xsv-b1', date: '2026-06-16', time: '08:30' });
  assert.equal(created.status, 201);
  assert.equal(created.data.expiresAt, '2026-06-15T23:30:00.000Z', 'trước 06:30 giờ VN ngày 16 (= 23:30Z ngày 15)');

  const list = await w.call('GET', '/bookings', w.c1);
  assert.equal(list.data.items.find((b) => b.id === created.data.id).expiresAt, '2026-06-15T23:30:00.000Z');

  const prov = await w.call('GET', '/provider/bookings', w.provA);
  const item = prov.data.items.find((b) => b.id === created.data.id);
  assert.equal(item.expiresAt, '2026-06-15T23:30:00.000Z');

  const confirmed = await w.call('PATCH', `/bookings/${created.data.id}/confirm`, w.provA);
  assert.equal(confirmed.status, 200, JSON.stringify(confirmed.body));
  assert.equal(confirmed.data.expiresAt, null);
  const after = await w.call('GET', '/bookings', w.c1);
  assert.equal(after.data.items.find((b) => b.id === created.data.id).expiresAt, null);

  const cancelled = await w.call('POST', '/bookings', w.c2, { petId: w.c2.pet.id, serviceId: 'xsv-b1', date: '2026-06-18', time: '14:00' });
  const res = await w.call('PATCH', `/bookings/${cancelled.data.id}/cancel`, w.c2, {});
  assert.equal(res.status, 200);
  assert.equal(res.data.expiresAt, null);
});
