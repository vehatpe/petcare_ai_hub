'use strict';

/**
 * F6-B — thông báo cho 8 sự kiện đặt lịch (app thật + DB giả).
 * DB giả không bắt lỗi kiểu/ràng buộc SQL: phần SQL thật do smoke-notifications.js (F6-C) kiểm.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { createBookingService } = require('../src/services/booking.service');

const NOW = '2026-06-15T03:00:00.000Z'; // 10:00 giờ VN, thứ Hai
const TODAY = '2026-06-15';
const SECRET = 'SECRET-NOTE';
const uid = (n) => `cccccccc-cccc-4ccc-8ccc-${String(n).padStart(12, '0')}`;

async function world() {
  const app = await startTestApp({ now: NOW });
  const { state } = app.testHelpers;
  const mkProv = (id, name, extra = {}) => ({ id, name, area: `Quận ${name}`, type: 'clinic', isActive: true, isSample: false, ...extra });
  state.providers.push(mkProv('n-root', 'Gốc'), mkProv('n-b1', 'Chi nhánh Một', { parentProviderId: 'n-root' }), mkProv('n-b2', 'Chi nhánh Hai', { parentProviderId: 'n-root' }), mkProv('n-empty', 'Cơ sở Trống'));
  const mkSvc = (id, providerId) => ({
    id, providerId, category: 'medical', categoryLabel: 'Khám & điều trị', name: `Khám tổng quát ${id}`,
    priceVnd: 100000, unit: 'lượt', slotCapacity: 5, isSample: false, active: true
  });
  state.services.push(mkSvc('nsv-root', 'n-root'), mkSvc('nsv-b1', 'n-b1'), mkSvc('nsv-b2', 'n-b2'), mkSvc('nsv-empty', 'n-empty'));
  let seq = 0;
  const mkUser = (role, providerId, extra = {}) => {
    seq += 1;
    const u = { id: uid(seq), role, status: 'active', fullName: `Người ${seq}`, email: `n${seq}@f6b.test`, phone: `09500000${String(seq).padStart(2, '0')}`, providerId, ...extra };
    state.users.push(u);
    return u;
  };
  const provB1a = mkUser('provider', 'n-b1');
  const provB1b = mkUser('provider', 'n-b1');
  const provB1off = mkUser('provider', 'n-b1', { status: 'disabled' });
  const provB2 = mkUser('provider', 'n-b2');
  const vet1 = mkUser('vet', 'n-b1');
  const vet2 = mkUser('vet', 'n-b1');
  for (const v of [vet1, vet2]) {
    state.vetFacilities.push({ vetId: v.id, providerId: 'n-b1', status: 'active', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  }
  const tok = (u) => makeToken(u, app.config);
  const cust = async () => {
    const c = await app.registerCustomer();
    return { ...c, pet: await app.createPet(c.token, { name: 'Bơ' }) };
  };
  const c1 = await cust();
  const call = (method, path, who, body) => app.call(method, path, { token: who.token || tok(who), body });
  const book = async (c, serviceId = 'nsv-b1', time = '14:00', extra = {}) => {
    const res = await call('POST', '/bookings', c, { petId: c.pet.id, serviceId, date: TODAY, time, notes: SECRET, ...extra });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    return res.data.id;
  };
  const inbox = (user) => state.notifications.filter((n) => n.userId === (user.user ? user.user.id : user.id));
  const types = (user) => inbox(user).map((n) => n.type);
  return { app, state, call, book, tok, inbox, types, cust, c1, provB1a, provB1b, provB1off, provB2, vet1, vet2, mkUser };
}

const allText = (rows) => JSON.stringify(rows);

test('booking.created: mọi provider ACTIVE của cơ sở nhận; provider khóa, cơ sở khác, chính khách không nhận; không lộ ghi chú', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, 'nsv-b1', '14:00', { healthDeclaration: true, healthNotes: SECRET });
  for (const p of [w.provB1a, w.provB1b]) {
    assert.deepEqual(w.types(p), ['booking.created']);
    const n = w.inbox(p)[0];
    assert.equal(n.title, 'Có lịch hẹn mới');
    assert.equal(n.linkUrl, 'provider-bookings.html?status=pending');
    assert.equal(n.entityType, 'booking');
    assert.equal(n.entityId, id);
    assert.match(n.body, /Khám tổng quát nsv-b1 cho Bơ · Chi nhánh Một · 15\/06\/2026 14:00$/);
    assert.equal(n.dedupeKey, `booking:${id}:created`);
  }
  assert.deepEqual(w.types(w.provB1off), []);
  assert.deepEqual(w.types(w.provB2), []);
  assert.deepEqual(w.types(w.c1), []);
  assert.deepEqual(w.types(w.vet1), [], 'lịch chưa gắn bác sĩ nên bác sĩ không nhận');
  assert.ok(!allText(w.state.notifications).includes(SECRET), 'ghi chú khách không được vào thông báo');
});

test('booking.created: chọn bác sĩ ưa thích CHƯA phải gắn bác sĩ → bác sĩ không nhận; cơ sở không có provider active → vẫn 201, không thông báo', async (t) => {
  const w = await world();
  t.after(w.app.close);
  await w.book(w.c1, 'nsv-b1', '14:00', { preferredVetId: w.vet1.id });
  assert.deepEqual(w.types(w.vet1), []);
  const before = w.state.notifications.length;
  await w.book(w.c1, 'nsv-empty', '15:30');
  assert.equal(w.state.notifications.length, before);
});

test('booking.confirmed: khách + bác sĩ được gắn nhận; provider thực hiện không nhận; bấm lại (409) không phát lần hai', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  assert.equal((await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: w.vet1.id })).status, 200);
  const created = w.state.notifications.length;
  assert.equal((await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a)).status, 200);
  const custRows = w.inbox(w.c1.user);
  assert.deepEqual(custRows.map((n) => n.type), ['booking.confirmed']);
  assert.equal(custRows[0].title, 'Lịch hẹn đã được xác nhận');
  assert.equal(custRows[0].linkUrl, 'customer-dashboard.html#bookingList');
  const vetConfirmed = w.inbox(w.vet1).find((n) => n.type === 'booking.confirmed');
  assert.ok(vetConfirmed);
  assert.equal(vetConfirmed.linkUrl, `vet-booking.html?id=${id}`);
  assert.ok(!w.types(w.provB1a).includes('booking.confirmed'), 'người thực hiện không tự nhận');
  assert.ok(!w.types(w.provB1b).includes('booking.confirmed'));
  assert.deepEqual(w.types(w.vet2), []);
  const after = w.state.notifications.length;
  assert.equal(after, created + 2);
  assert.equal((await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a)).status, 409);
  assert.equal(w.state.notifications.length, after, 'lần hai không phát');
});

test('booking.confirmed: bác sĩ ưa thích được tự gắn khi xác nhận cũng nhận thông báo xác nhận', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, 'nsv-b1', '14:00', { preferredVetId: w.vet1.id });
  assert.equal((await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a)).status, 200);
  assert.deepEqual(w.types(w.vet1), ['booking.confirmed']);
});

test('booking.cancelled_by_customer: provider + bác sĩ gắn nhận (khách không nhận); lý do gõ tay không lộ; hủy lại (409) không phát', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: w.vet1.id });
  await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a);
  const before = w.state.notifications.length;
  const res = await w.call('PATCH', `/bookings/${id}/cancel`, w.c1, { reason: SECRET });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  for (const p of [w.provB1a, w.provB1b, w.vet1]) {
    const n = w.inbox(p).find((x) => x.type === 'booking.cancelled_by_customer');
    assert.ok(n, `${p.role} phải nhận`);
    assert.equal(n.title, 'Khách đã hủy lịch hẹn');
  }
  assert.equal(w.inbox(w.vet1).find((x) => x.type === 'booking.cancelled_by_customer').linkUrl, `vet-booking.html?id=${id}`);
  assert.equal(w.inbox(w.provB1a).find((x) => x.type === 'booking.cancelled_by_customer').linkUrl, 'provider-bookings.html');
  assert.ok(!w.types(w.c1).includes('booking.cancelled_by_customer'), 'khách là người thực hiện');
  assert.deepEqual(w.types(w.provB2), []);
  assert.equal(w.state.notifications.length, before + 3);
  assert.ok(!allText(w.state.notifications).includes(SECRET));
  assert.equal((await w.call('PATCH', `/bookings/${id}/cancel`, w.c1, { reason: 'x' })).status, 409);
  assert.equal(w.state.notifications.length, before + 3);
});

test('hủy lịch quá hạn (cancel_window) bị từ chối → KHÔNG có thông báo', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a);
  w.app.clock.current = new Date('2026-06-15T05:30:00.000Z'); // 12:30 VN, còn 90 phút < 120
  const before = w.state.notifications.length;
  const res = await w.call('PATCH', `/bookings/${id}/cancel`, w.c1, {});
  assert.equal(res.status, 409);
  assert.equal(res.body.code, 'cancel_window');
  assert.equal(w.state.notifications.length, before);
});

test('booking.cancelled_by_provider: khách + bác sĩ gắn nhận, provider thực hiện không nhận; lý do không lộ', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: w.vet1.id });
  const before = w.state.notifications.length;
  const res = await w.call('PATCH', `/bookings/${id}/cancel`, w.provB1a, { reason: `Bận việc ${SECRET}` });
  assert.equal(res.status, 200, JSON.stringify(res.body));
  const c = w.inbox(w.c1.user).find((n) => n.type === 'booking.cancelled_by_provider');
  assert.ok(c);
  assert.equal(c.title, 'Cơ sở đã hủy lịch hẹn');
  assert.equal(c.linkUrl, 'customer-dashboard.html#bookingList');
  assert.ok(w.inbox(w.vet1).some((n) => n.type === 'booking.cancelled_by_provider'));
  assert.ok(!w.types(w.provB1a).includes('booking.cancelled_by_provider'));
  assert.equal(w.state.notifications.length, before + 2);
  assert.ok(!allText(w.state.notifications).includes(SECRET));
  assert.equal((await w.call('PATCH', `/bookings/${id}/cancel`, w.provB1a, { reason: 'Lý do khác' })).status, 409);
  assert.equal(w.state.notifications.length, before + 2);
});

test('lý do hủy của provider thiếu/sai (422) hoặc lịch cơ sở khác (404) → không có thông báo', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  const before = w.state.notifications.length;
  assert.equal((await w.call('PATCH', `/bookings/${id}/cancel`, w.provB1a, {})).status, 422);
  assert.equal((await w.call('PATCH', `/bookings/${id}/cancel`, w.provB2, { reason: 'Không phải lịch của tôi' })).status, 404);
  assert.equal((await w.call('PATCH', `/bookings/${id}/confirm`, w.provB2)).status, 404);
  assert.equal(w.state.notifications.length, before);
});

/** Không tính thông báo nhắc thanh toán đi kèm khi hoàn tất. */
const lifecycleCount = (w) => w.state.notifications.filter((n) => n.type !== 'booking.payment_due').length;

test('booking.completed (provider): khách nhận, provider không tự nhận; hoàn tất lại (409) không phát; no-show không phát gì', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  const id2 = await w.book(w.c1, 'nsv-b1', '15:30');
  await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a);
  await w.call('PATCH', `/bookings/${id2}/confirm`, w.provB1a);
  w.app.clock.current = new Date('2026-06-15T09:00:00.000Z'); // 16:00 VN, sau giờ hẹn
  const before = lifecycleCount(w);
  w.app.testHelpers.addClinicalRecord(id);
  assert.equal((await w.call('PATCH', `/bookings/${id}/complete`, w.provB1a)).status, 200);
  const n = w.inbox(w.c1.user).filter((x) => x.type === 'booking.completed');
  assert.equal(n.length, 1);
  assert.equal(n[0].title, 'Lịch hẹn đã hoàn tất — đánh giá dịch vụ');
  assert.equal(n[0].linkUrl, 'customer-dashboard.html#bookingList');
  assert.equal(lifecycleCount(w), before + 1);
  assert.equal((await w.call('PATCH', `/bookings/${id}/complete`, w.provB1a)).status, 409);
  assert.equal(lifecycleCount(w), before + 1);
  assert.equal((await w.call('PATCH', `/bookings/${id2}/no-show`, w.provB1a)).status, 200);
  assert.equal(lifecycleCount(w), before + 1, 'no_show không nằm trong 8 sự kiện');
});

test('booking.completed (bác sĩ): khách nhận, bác sĩ thực hiện không nhận; chưa đến giờ (409) không phát', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: w.vet1.id });
  await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a);
  const before = lifecycleCount(w);
  assert.equal((await w.call('PATCH', `/vet/bookings/${id}/complete`, w.vet1)).status, 409, 'chưa đến giờ');
  assert.equal(lifecycleCount(w), before);
  w.app.clock.current = new Date('2026-06-15T09:00:00.000Z');
  w.app.testHelpers.addClinicalRecord(id);
  assert.equal((await w.call('PATCH', `/vet/bookings/${id}/complete`, w.vet1)).status, 200);
  assert.equal(w.inbox(w.c1.user).filter((n) => n.type === 'booking.completed').length, 1);
  assert.ok(!w.types(w.vet1).includes('booking.completed'));
  assert.equal(w.inbox(w.c1.user).filter((n) => n.type === 'booking.payment_due').length, 1, 'nhắc khoản còn thiếu');
  assert.equal(lifecycleCount(w), before + 1);
  assert.equal((await w.call('PATCH', `/vet/bookings/${id}/complete`, w.vet1)).status, 409);
  assert.equal(lifecycleCount(w), before + 1);
});

test('booking.transferred: provider cơ sở cũ và mới nhận, khách (người khởi xướng) không nhận; chuyển lần hai vẫn phát', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, 'nsv-b1', '14:00');
  const before = w.state.notifications.length;
  const x1 = await w.call('POST', `/bookings/${id}/transfer-branch`, w.c1, { serviceId: 'nsv-b2', date: TODAY, time: '15:30' });
  assert.equal(x1.status, 200, JSON.stringify(x1.body));
  const mine = (u) => w.inbox(u).filter((n) => n.type === 'booking.transferred');
  assert.equal(mine(w.provB2).length, 1);
  assert.equal(mine(w.provB1a).length, 1);
  assert.equal(mine(w.provB1b).length, 1);
  assert.equal(mine(w.provB1off).length, 0);
  assert.equal(mine(w.c1.user).length, 0);
  assert.equal(mine(w.provB2)[0].title, 'Lịch hẹn được chuyển chi nhánh');
  assert.match(mine(w.provB2)[0].body, /^Từ Chi nhánh Một sang Chi nhánh Hai · /);
  assert.equal(mine(w.provB2)[0].dedupeKey, `booking:${id}:transferred:1`);
  assert.equal(w.state.notifications.length, before + 3);
  const x2 = await w.call('POST', `/bookings/${id}/transfer-branch`, w.c1, { serviceId: 'nsv-b1', date: TODAY, time: '17:00' });
  assert.equal(x2.status, 200, JSON.stringify(x2.body));
  assert.equal(mine(w.provB2).length, 2, 'cơ sở Hai nhận thêm vì là cơ sở cũ của lần chuyển 2');
  assert.equal(mine(w.provB1a).length, 2);
  assert.equal(mine(w.provB2)[1].dedupeKey, `booking:${id}:transferred:2`);
  assert.ok(!allText(w.state.notifications).includes(SECRET));
});

test('chuyển chi nhánh bị từ chối (422/409/404) → không có thông báo', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1, 'nsv-b1', '14:00');
  const before = w.state.notifications.length;
  assert.equal((await w.call('POST', `/bookings/${id}/transfer-branch`, w.c1, { serviceId: 'nsv-b1', date: TODAY, time: '15:30' })).status, 422, 'chính cơ sở hiện tại');
  assert.equal((await w.call('POST', `/bookings/${id}/transfer-branch`, w.c1, { serviceId: 'nsv-b2', date: '2020-01-01', time: '15:30' })).status, 422);
  const other = await w.cust();
  assert.equal((await w.call('POST', `/bookings/${id}/transfer-branch`, other, { serviceId: 'nsv-b2', date: TODAY, time: '15:30' })).status, 404);
  assert.equal(w.state.notifications.length, before);
});

test('booking.vet_assigned / vet_unassigned: chỉ phát khi bác sĩ ĐỔI; gán lại cùng bác sĩ không phát; người thực hiện không nhận', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  const before = w.state.notifications.length;
  assert.equal((await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: w.vet1.id })).status, 200);
  assert.deepEqual(w.types(w.vet1), ['booking.vet_assigned']);
  const a = w.inbox(w.vet1)[0];
  assert.equal(a.title, 'Bạn được giao một lịch hẹn');
  assert.equal(a.linkUrl, `vet-booking.html?id=${id}`);
  assert.equal(w.state.notifications.length, before + 1);

  assert.equal((await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: w.vet1.id })).status, 200);
  assert.equal(w.state.notifications.length, before + 1, 'gán lại cùng bác sĩ không phát');

  w.app.clock.current = new Date(+w.app.clock.current + 5000); // sang giây khác để dedupeKey khác
  assert.equal((await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: w.vet2.id })).status, 200);
  assert.deepEqual(w.types(w.vet1), ['booking.vet_assigned', 'booking.vet_unassigned']);
  assert.deepEqual(w.types(w.vet2), ['booking.vet_assigned']);
  const un = w.inbox(w.vet1)[1];
  assert.equal(un.title, 'Lịch hẹn không còn giao cho bạn');
  assert.equal(un.linkUrl, 'vet-bookings.html');
  assert.equal(w.state.notifications.length, before + 3);

  w.app.clock.current = new Date(+w.app.clock.current + 5000);
  assert.equal((await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: null })).status, 200);
  assert.deepEqual(w.types(w.vet2), ['booking.vet_assigned', 'booking.vet_unassigned']);
  assert.equal(w.state.notifications.length, before + 4);
  assert.deepEqual(w.types(w.provB1a), ['booking.created'], 'provider thực hiện không nhận');
  assert.deepEqual(w.types(w.c1), []);
});

test('vet_unassigned: bác sĩ cũ đã bị khóa thì không nhận; gán thất bại (422) không phát', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: w.vet1.id });
  w.state.users.find((u) => u.id === w.vet1.id).status = 'disabled';
  const before = w.state.notifications.length;
  w.app.clock.current = new Date(+w.app.clock.current + 5000);
  assert.equal((await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: w.vet2.id })).status, 200);
  assert.deepEqual(w.types(w.vet1), ['booking.vet_assigned'], 'không có vet_unassigned cho người đã khóa');
  assert.equal(w.state.notifications.length, before + 1);
  assert.equal((await w.call('PATCH', `/bookings/${id}/vet`, w.provB1a, { vetId: 'khong-phai-guid' })).status, 422);
  assert.equal(w.state.notifications.length, before + 1);
});

test('người nhận bị khóa (khách) không nhận thông báo', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  w.state.users.find((u) => u.id === w.c1.user.id).status = 'disabled';
  assert.equal((await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a)).status, 200);
  assert.deepEqual(w.types(w.c1), []);
});

test('notify/lookup lỗi → nghiệp vụ vẫn thành công và kết quả như cũ (best-effort)', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const m = w.app.models;
  const id = await w.book(w.c1);
  const baseline = await w.call('GET', '/bookings', w.c1);

  m.notifications.insert = async () => { throw Object.assign(new Error(`lỗi ${SECRET}`), { number: 1205 }); };
  const r1 = await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a);
  assert.equal(r1.status, 200);
  assert.equal(r1.data.status, 'confirmed');
  const created = await w.call('POST', '/bookings', w.c1, { petId: w.c1.pet.id, serviceId: 'nsv-b1', date: TODAY, time: '15:30' });
  assert.equal(created.status, 201);
  assert.equal(created.data.status, 'pending');

  const orig = m.bookings.getNotificationContext;
  m.bookings.getNotificationContext = async () => { throw new Error('ctx lỗi'); };
  assert.equal((await w.call('PATCH', `/bookings/${created.data.id}/cancel`, w.c1, {})).status, 200);
  m.bookings.getNotificationContext = orig;

  const origList = m.notifications.listUserIdsByProvider;
  m.notifications.listUserIdsByProvider = async () => { throw new Error('tra cứu lỗi'); };
  const id3 = await w.book(w.c1, 'nsv-b1', '17:00');
  assert.ok(id3);
  m.notifications.listUserIdsByProvider = origList;

  assert.equal(baseline.status, 200);
  assert.equal((await w.call('GET', '/bookings', w.c1)).status, 200);
});

test('_emit không bao giờ ném: notifier ném, ngữ cảnh null; thiếu notificationService → no-op', async () => {
  const noop = createBookingService({ models: {}, config: { timezone: 'Asia/Ho_Chi_Minh' } });
  assert.equal(await noop._emit('booking.created', 'x', () => []), undefined);

  const calls = [];
  const models = {
    bookings: { getNotificationContext: async (id) => (id === 'none' ? null : { id, ownerId: uid(99), providerId: 'p', providerName: 'P', vetId: null, serviceName: 'S', petName: null, date: '2026-06-15', time: '08:30' }) },
    notifications: { filterActiveUserIds: async (ids) => ids, listUserIdsByProvider: async () => [] }
  };
  const throwing = createBookingService({ models, config: { timezone: 'Asia/Ho_Chi_Minh' }, notificationService: { notify: async (...a) => { calls.push(a); throw new Error('boom'); } } });
  assert.equal(await throwing._emit('booking.confirmed', 'b1', (c) => [{ audience: 'customer', userIds: [c.ownerId] }], { actorUserId: uid(1), dedupeKey: 'booking:b1:confirmed' }), undefined);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][1].params.audience, 'customer');
  assert.equal(calls[0][1].params.whenText, '15/06/2026 08:30');
  assert.equal(calls[0][1].params.petName, undefined, 'không có tên thú cưng thì không gửi khóa');
  assert.equal(calls[0][2].excludeUserId, uid(1));
  assert.equal(await throwing._emit('booking.confirmed', 'none', () => { throw new Error('không được gọi'); }), undefined);
  assert.equal(calls.length, 1);
});

test('người nhận đọc được thông báo qua API /notifications (liên kết nội bộ, không có dữ liệu tự do)', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const id = await w.book(w.c1);
  await w.call('PATCH', `/bookings/${id}/confirm`, w.provB1a);
  const prov = await w.call('GET', '/notifications', w.provB1b);
  assert.equal(prov.status, 200);
  assert.deepEqual(prov.data.items.map((i) => i.type), ['booking.created']);
  assert.equal(prov.data.items[0].linkUrl, 'provider-bookings.html?status=pending');
  const cust = await w.call('GET', '/notifications', w.c1);
  assert.deepEqual(cust.data.items.map((i) => i.type), ['booking.confirmed']);
  assert.equal((await w.call('GET', '/notifications/unread-count', w.c1)).data.count, 1);
  assert.ok(!JSON.stringify(cust.body).includes(SECRET));
});
