'use strict';

/**
 * B3c — Khách chuyển lịch hẹn sang chi nhánh khác trong cùng chuỗi.
 * GET /bookings/:id/transfer-options, POST /bookings/:id/transfer-branch (app thật + DB giả).
 * DB giả không bắt lỗi kiểu/ràng buộc → smoke-booking-transfer.js (SQL thật) do chủ dự án chạy.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { makeToken } = require('./helpers/test-harness');
const { todayInTz, addDays } = require('../src/utils/time');

const NOW = new Date('2026-06-10T03:00:00.000Z'); // 10:00 giờ VN
const uid = (n) => `bbbbbbbb-bbbb-4bbb-8bbb-${String(n).padStart(12, '0')}`;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function setup() {
  const app = await startTestApp({ now: NOW.toISOString() });
  const { state } = app.testHelpers;
  const today = todayInTz(NOW, app.config.timezone);
  const mkProv = (id, name, extra = {}) => ({ id, name, area: `Quận ${name}`, type: 'clinic', isActive: true, isSample: false, ...extra });
  state.providers.push(
    mkProv('t-root', 'Chuỗi Gốc'),
    mkProv('t-b1', 'Chi nhánh Một', { parentProviderId: 't-root' }),
    mkProv('t-b2', 'Chi nhánh Hai', { parentProviderId: 't-root' }),
    mkProv('t-b3', 'Chi nhánh Ngừng', { parentProviderId: 't-root', isActive: false }),
    mkProv('t-b4', 'Chi nhánh Mẫu', { parentProviderId: 't-root', isSample: true }),
    mkProv('t-other', 'Chuỗi Khác'),
    mkProv('t-solo', 'Cơ sở Độc Lập')
  );
  const mkSvc = (id, providerId, extra = {}) => ({
    id, providerId, category: 'medical', categoryLabel: 'Khám & điều trị', name: `Khám ${id}`,
    priceVnd: 100000, unit: 'lượt', slotCapacity: 2, durationMinutes: 90, isSample: false, active: true, ...extra
  });
  state.services.push(
    mkSvc('sv-root', 't-root', { priceVnd: 100000 }),
    mkSvc('sv-b1', 't-b1', { priceVnd: 150000 }),
    mkSvc('sv-b2', 't-b2', { priceVnd: 120000, slotCapacity: 1 }),
    mkSvc('sv-b2-spa', 't-b2', { category: 'grooming', categoryLabel: 'Làm đẹp' }),
    mkSvc('sv-b3', 't-b3'),
    mkSvc('sv-b4', 't-b4', { isSample: true }),
    mkSvc('sv-b1-off', 't-b1', { isActive: false, active: false }),
    mkSvc('sv-other', 't-other'),
    mkSvc('sv-solo', 't-solo')
  );
  const mkUser = (n, role, providerId) => ({
    id: uid(n), role, status: 'active', fullName: `Người dùng ${n}`, email: `tr${n}@b3c.test`, phone: `09400000${String(n).padStart(2, '0')}`, providerId
  });
  const provRoot = mkUser(1, 'provider', 't-root');
  const provB1 = mkUser(2, 'provider', 't-b1');
  const provB2 = mkUser(3, 'provider', 't-b2');
  const vetB1 = mkUser(4, 'vet', 't-b1');
  const vetB2 = mkUser(5, 'vet', 't-b2');
  state.users.push(provRoot, provB1, provB2, vetB1, vetB2);
  state.vetFacilities.push(
    { vetId: vetB1.id, providerId: 't-b1', status: 'active', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' },
    { vetId: vetB2.id, providerId: 't-b2', status: 'active', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' }
  );
  const tok = (u) => makeToken(u, app.config);
  const newCust = async () => {
    const c = await app.registerCustomer();
    const pet = await app.createPet(c.token);
    return { ...c, pet };
  };
  const book = (c, serviceId, date, time, preferredVetId) => app.call('POST', '/bookings', {
    token: c.token, body: { petId: c.pet.id, serviceId, date, time, ...(preferredVetId ? { preferredVetId } : {}) }
  });
  const opts = (c, id) => app.call('GET', `/bookings/${id}/transfer-options`, { token: c.token });
  const xfer = (c, id, body) => app.call('POST', `/bookings/${id}/transfer-branch`, { token: c.token, body });
  const d = (n) => addDays(today, n);
  return { app, state, today, d, tok, newCust, book, opts, xfer, users: { provRoot, provB1, provB2, vetB1, vetB2 } };
}

test('B3c transfer-options: điều kiện + danh sách chi nhánh', async (t) => {
  const { app, state, d, newCust, book, opts, tok, users } = await setup();
  t.after(() => app.close());
  const c = await newCust();
  const b = await book(c, 'sv-root', d(3), '07:00');
  assert.equal(b.status, 201);
  const id = b.data.id;

  const r = await opts(c, id);
  assert.equal(r.status, 200);
  assert.equal(r.data.transferable, true);
  assert.equal(r.data.reason, null);
  assert.equal(r.data.transferCount, 0);
  assert.equal(r.data.maxTransfers, 2);
  // Chỉ chi nhánh active, không mẫu, cùng chuỗi, cùng category; không có cơ sở hiện tại/chuỗi khác/độc lập
  assert.deepEqual(r.data.branches.map((x) => x.providerId), ['t-b2', 't-b1']); // sắp theo tên: Hai < Một
  const b2 = r.data.branches.find((x) => x.providerId === 't-b2');
  assert.deepEqual(b2.services.map((s) => s.id), ['sv-b2']); // spa bị loại (khác category)
  const b1 = r.data.branches.find((x) => x.providerId === 't-b1');
  assert.deepEqual(b1.services.map((s) => s.id), ['sv-b1']); // dịch vụ ngừng bị loại
  // Không lộ dữ liệu ngoài phạm vi: chỉ các khóa công khai
  assert.deepEqual(Object.keys(b1).sort(), ['area', 'isCurrent', 'name', 'providerId', 'services']);
  assert.deepEqual(Object.keys(b1.services[0]).sort(), ['category', 'durationMinutes', 'id', 'name', 'priceVnd', 'unit']);

  // Từ chi nhánh con: gốc và anh em đều là đích hợp lệ
  const c2 = await newCust();
  const bc = await book(c2, 'sv-b1', d(3), '08:30');
  const rc = await opts(c2, bc.data.id);
  assert.deepEqual(rc.data.branches.map((x) => x.providerId), ['t-b2', 't-root']);

  // Cơ sở độc lập: không có chi nhánh
  const c3 = await newCust();
  const bs = await book(c3, 'sv-solo', d(3), '08:30');
  const rs = await opts(c3, bs.data.id);
  assert.equal(rs.data.transferable, false);
  assert.equal(rs.data.reason, 'no_branches');
  assert.deepEqual(rs.data.branches, []);

  // Trạng thái không hợp lệ
  const cancel = await app.call('PATCH', `/bookings/${id}/cancel`, { token: c.token, body: {} });
  assert.equal(cancel.status, 200);
  const rx = await opts(c, id);
  assert.equal(rx.data.transferable, false);
  assert.equal(rx.data.reason, 'status');
  assert.deepEqual(rx.data.branches, []);

  // Đã xác nhận + sát giờ (< cancelWindowHours) → too_late
  const c4 = await newCust();
  const soon = await book(c4, 'sv-root', d(0), '14:00');
  assert.equal(soon.status, 201);
  // SLOT-0: không còn khung cách giờ hiện tại 30 phút; đưa lịch về giờ cũ 10:30 trực tiếp trên dữ liệu giả (lịch cũ vẫn tồn tại).
  state.bookings.find((x) => x.id === soon.data.id).time = '10:30';
  const conf = await app.call('PATCH', `/bookings/${soon.data.id}/confirm`, { token: tok(users.provRoot), body: {} });
  assert.equal(conf.status, 200);
  const rl = await opts(c4, soon.data.id);
  assert.equal(rl.data.reason, 'too_late');

  // Có bệnh án → status
  const c5 = await newCust();
  const mr = await book(c5, 'sv-root', d(4), '07:00');
  state.records.push({ id: 'rec-1', bookingId: mr.data.id, petId: c5.pet.id });
  const rm = await opts(c5, mr.data.id);
  assert.equal(rm.data.reason, 'status');

  // Lịch của người khác → 404; không đăng nhập → 401; provider → 403
  const other = await newCust();
  assert.equal((await opts(other, id)).status, 404);
  assert.equal((await app.call('GET', `/bookings/${id}/transfer-options`)).status, 401);
  assert.equal((await app.call('GET', `/bookings/${id}/transfer-options`, { token: tok(users.provRoot) })).status, 403);
  assert.equal((await app.call('GET', '/bookings/khong-phai-uuid/transfer-options', { token: c.token })).status, 404);
});

test('B3c transfer-branch: thành công giữ nguyên lịch, đổi cơ sở/dịch vụ/giá/giờ', async (t) => {
  const { app, state, d, newCust, book, xfer, tok, users } = await setup();
  t.after(() => app.close());
  const c = await newCust();
  const b = await book(c, 'sv-root', d(3), '07:00', null);
  const id = b.data.id;
  const code = b.data.code;
  await app.call('PATCH', `/bookings/${id}/confirm`, { token: tok(users.provRoot), body: {} });

  const r = await xfer(c, id, { serviceId: 'sv-b1', date: d(5), time: '14:00', preferredVetId: users.vetB1.id });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const out = r.data;
  assert.equal(out.id, id);
  assert.equal(out.code, code);
  assert.equal(out.providerId, 't-b1');
  assert.equal(out.serviceId, 'sv-b1');
  assert.equal(out.priceVnd, 150000); // snapshot giá mới
  assert.equal(out.date, d(5));
  assert.equal(out.time, '14:00');
  assert.equal(out.status, 'pending'); // chi nhánh mới phải xác nhận lại
  assert.equal(out.confirmedAt, null);
  assert.equal(out.transferCount, 1);
  assert.equal(out.transferredFrom.providerId, 't-root');
  assert.equal(out.transferredFrom.providerName, 'Chuỗi Gốc');
  assert.equal(out.preferredVet.id, users.vetB1.id);
  assert.equal(out.transfer.toProviderName, 'Chi nhánh Một');

  // Hàng thật trong DB: VetId xóa, preferred vet mới
  const row = state.bookings.find((x) => x.id === id);
  assert.equal(row.vetId || null, null);
  assert.equal(row.preferredVetId, users.vetB1.id);
  assert.equal(state.transfers.length, 1);
  assert.equal(state.transfers[0].fromProviderId, 't-root');
  assert.equal(state.transfers[0].toProviderId, 't-b1');
  assert.equal(state.transfers[0].fromPriceVnd, 100000);
  assert.equal(state.transfers[0].toPriceVnd, 150000);

  // Audit: targetId = BookingId (36 ký tự), detail hợp lệ ≤ 500, không chứa chữ người dùng nhập
  const au = state.auditLogs.filter((x) => x.action === 'booking_transfer');
  assert.equal(au.length, 1);
  assert.equal(au[0].targetType, 'booking');
  assert.equal(au[0].targetId, id);
  assert.equal(au[0].targetId.length, 36);
  assert.ok(au[0].detail.length <= 500);
  assert.deepEqual(JSON.parse(au[0].detail), { from: 't-root', to: 't-b1' });
  assert.ok(UUID_RE.test(au[0].targetId));

  // Khách thấy lịch mới trong danh sách của mình; không đổi số lượng lịch
  const list = await app.call('GET', '/bookings', { token: c.token });
  const mine = list.data.items.find((x) => x.id === id);
  assert.equal(mine.providerId, 't-b1');
  assert.equal(mine.transferCount, 1);
  assert.equal(list.data.items.filter((x) => x.id === id).length, 1);

  // Cơ sở cũ không còn thấy lịch (404), cơ sở mới thấy kèm transferredFrom
  const oldList = await app.call('GET', '/provider/bookings', { token: tok(users.provRoot) });
  assert.equal(oldList.data.items.some((x) => x.id === id), false);
  const newList = await app.call('GET', '/provider/bookings', { token: tok(users.provB1) });
  const seen = newList.data.items.find((x) => x.id === id);
  assert.ok(seen);
  assert.equal(seen.transferredFrom.providerId, 't-root');
  const oldConfirm = await app.call('PATCH', `/bookings/${id}/confirm`, { token: tok(users.provRoot), body: {} });
  assert.equal(oldConfirm.status, 404);
  const newConfirm = await app.call('PATCH', `/bookings/${id}/confirm`, { token: tok(users.provB1), body: {} });
  assert.equal(newConfirm.status, 200);
});

test('B3c transfer-branch: giới hạn 2 lần, quan hệ chuỗi, chuyển lại sau khi đã chuyển', async (t) => {
  const { app, d, newCust, book, xfer, opts } = await setup();
  t.after(() => app.close());
  const c = await newCust();
  const id = (await book(c, 'sv-root', d(3), '07:00')).data.id;

  assert.equal((await xfer(c, id, { serviceId: 'sv-b1', date: d(3), time: '07:00' })).status, 200); // gốc → con
  const r2 = await xfer(c, id, { serviceId: 'sv-b2', date: d(3), time: '08:30' }); // con → con
  assert.equal(r2.status, 200, JSON.stringify(r2.body));
  assert.equal(r2.data.transferCount, 2);
  assert.equal(r2.data.transferredFrom.providerId, 't-b1');

  const r3 = await xfer(c, id, { serviceId: 'sv-root', date: d(3), time: '10:00' });
  assert.equal(r3.status, 409);
  assert.equal(r3.body.code, 'transfer_limit');
  const o = await opts(c, id);
  assert.equal(o.data.transferable, false);
  assert.equal(o.data.reason, 'limit');
  assert.equal(o.data.transferCount, 2);
});

test('B3c transfer-branch: lỗi 422/404/409 theo từng trường và từng luật', async (t) => {
  const { app, state, d, today, newCust, book, xfer, tok, users } = await setup();
  t.after(() => app.close());
  const c = await newCust();
  const id = (await book(c, 'sv-root', d(3), '07:00')).data.id;
  const ok = { serviceId: 'sv-b1', date: d(4), time: '07:00' };
  const snapshot = () => JSON.stringify(state.bookings.find((x) => x.id === id));
  const before = snapshot();

  const v = async (body, field) => {
    const r = await xfer(c, id, body);
    assert.equal(r.status, 422, JSON.stringify(r.body));
    assert.ok(r.body.errors && r.body.errors[field], `thiếu lỗi trường ${field}: ${JSON.stringify(r.body)}`);
  };
  await v({ ...ok, serviceId: '' }, 'serviceId');
  await v({ ...ok, serviceId: 'x'.repeat(80) }, 'serviceId');
  await v({ ...ok, date: 'hôm nay' }, 'date');
  await v({ ...ok, date: addDays(today, -1) }, 'date');
  await v({ ...ok, time: '09:07' }, 'time');
  await v({ ...ok, date: today, time: '07:00' }, 'time'); // đã qua giờ trong ngày
  await v({ ...ok, preferredVetId: 'khong-hop-le' }, 'preferredVetId');
  await v({ serviceId: 'sv-root', date: d(4), time: '07:00' }, 'serviceId'); // chính cơ sở hiện tại
  await v({ serviceId: 'sv-b2-spa', date: d(4), time: '07:00' }, 'serviceId'); // khác loại dịch vụ
  await v({ serviceId: 'sv-other', date: d(4), time: '07:00' }, 'serviceId'); // chuỗi khác
  await v({ serviceId: 'sv-solo', date: d(4), time: '07:00' }, 'serviceId'); // cơ sở độc lập
  await v({ ...ok, preferredVetId: users.vetB2.id }, 'preferredVetId'); // bác sĩ thuộc cơ sở khác

  // Đích không khả dụng → 404
  for (const sid of ['sv-b3', 'sv-b4', 'sv-b1-off', 'aaaaaaaa-0000-4000-8000-000000000000']) {
    assert.equal((await xfer(c, id, { ...ok, serviceId: sid })).status, 404, sid);
  }
  // Slot đóng (ngày nghỉ của cơ sở đích) → 409 slot_closed
  state.providerDaysOff.push({ id: 1, providerId: 't-b1', date: d(4), mode: 'closed', slots: [], reason: null });
  const closed = await xfer(c, id, ok);
  assert.equal(closed.status, 409);
  assert.equal(closed.body.code, 'slot_closed');

  // Không ghi gì khi lỗi
  assert.equal(snapshot(), before);
  assert.equal(state.transfers.length, 0);
  assert.equal(state.auditLogs.filter((x) => x.action === 'booking_transfer').length, 0);

  // Không phải chủ lịch → 404; provider → 403; chưa đăng nhập → 401
  const other = await newCust();
  assert.equal((await xfer(other, id, { ...ok, serviceId: 'sv-b2', date: d(4) })).status, 404);
  const asProv = await app.call('POST', `/bookings/${id}/transfer-branch`, { token: tok(users.provRoot), body: ok });
  assert.equal(asProv.status, 403);
  assert.equal((await app.call('POST', `/bookings/${id}/transfer-branch`, { body: ok })).status, 401);

  // Lịch đã hủy → 409 not_transferable
  const c2 = await newCust();
  const bc = await book(c2, 'sv-root', d(3), '08:30');
  await app.call('PATCH', `/bookings/${bc.data.id}/cancel`, { token: c2.token, body: {} });
  const rc = await xfer(c2, bc.data.id, ok);
  assert.equal(rc.status, 409);
  assert.equal(rc.body.code, 'not_transferable');

  // Có bệnh án → 409 not_transferable
  const c3 = await newCust();
  const bm = await book(c3, 'sv-root', d(3), '10:00');
  state.records.push({ id: 'rec-2', bookingId: bm.data.id, petId: c3.pet.id });
  const rm = await xfer(c3, bm.data.id, ok);
  assert.equal(rm.status, 409);
  assert.equal(rm.body.code, 'not_transferable');

  // Đã xác nhận + sát giờ → 409 transfer_too_late; pending quá giờ cũng bị chặn
  const c4 = await newCust();
  const bs = await book(c4, 'sv-root', d(0), '14:00');
  app.testHelpers.state.bookings.find((x) => x.id === bs.data.id).time = '10:30';
  await app.call('PATCH', `/bookings/${bs.data.id}/confirm`, { token: tok(users.provRoot), body: {} });
  const rs = await xfer(c4, bs.data.id, { serviceId: 'sv-b1', date: d(2), time: '07:00' });
  assert.equal(rs.status, 409);
  assert.equal(rs.body.code, 'transfer_too_late');
});

test('B3c transfer-branch: đầy chỗ, bác sĩ bận, thú cưng trùng giờ', async (t) => {
  const { app, state, d, newCust, book, xfer, users } = await setup();
  t.after(() => app.close());
  const day = d(6);

  // sv-b2 chỉ 1 chỗ: khách khác chiếm 09:00 → đầy
  const holder = await newCust();
  assert.equal((await book(holder, 'sv-b2', day, '07:00')).status, 201);
  const c = await newCust();
  const id = (await book(c, 'sv-root', d(3), '07:00')).data.id;
  const full = await xfer(c, id, { serviceId: 'sv-b2', date: day, time: '07:00' });
  assert.equal(full.status, 409);
  assert.ok(full.body.errors && full.body.errors.time);

  // Bác sĩ bận: khách khác giữ chỗ vetB1 lúc 10:00
  const h2 = await newCust();
  assert.equal((await book(h2, 'sv-b1', day, '08:30', users.vetB1.id)).status, 201);
  const vb = await xfer(c, id, { serviceId: 'sv-b1', date: day, time: '08:30', preferredVetId: users.vetB1.id });
  assert.equal(vb.status, 409);
  assert.equal(vb.body.code, 'vet_slot_taken');
  // SLOT-B: không chọn bác sĩ vẫn phải còn phút trong quỹ bác sĩ của cơ sở đích; bác sĩ duy nhất đã kín khung → 409 (full).
  const noVetFull = await xfer(c, id, { serviceId: 'sv-b1', date: day, time: '08:30' });
  assert.equal(noVetFull.status, 409);
  assert.ok(noVetFull.body.errors && noVetFull.body.errors.time);
  // Khung khác còn phút → chuyển được khi không chọn bác sĩ
  const okNoVet = await xfer(c, id, { serviceId: 'sv-b1', date: day, time: '10:00' });
  assert.equal(okNoVet.status, 200, JSON.stringify(okNoVet.body));
  assert.equal(okNoVet.data.preferredVet, null);

  // Thú cưng trùng giờ: cùng thú cưng đã có lịch khác lúc 11:00
  const c2 = await newCust();
  const first = (await book(c2, 'sv-root', d(3), '07:00')).data.id;
  assert.equal((await book(c2, 'sv-root', day, '10:00')).status, 201);
  const clash = await xfer(c2, first, { serviceId: 'sv-b1', date: day, time: '10:00' });
  assert.equal(clash.status, 409);
  assert.ok(clash.body.errors && clash.body.errors.time);
  assert.equal(state.bookings.find((x) => x.id === first).providerId, 't-root');
});

test('B3c transfer-branch: hai yêu cầu đồng thời chỉ một thành công, không tạo hai bản ghi chuyển', async (t) => {
  const { app, state, d, newCust, book, xfer } = await setup();
  t.after(() => app.close());
  const c = await newCust();
  const id = (await book(c, 'sv-root', d(3), '07:00')).data.id;
  const body = { serviceId: 'sv-b1', date: d(5), time: '07:00' };
  const [a, b] = await Promise.all([xfer(c, id, body), xfer(c, id, body)]);
  const codes = [a.status, b.status].sort();
  assert.equal(codes[0], 200);
  assert.ok([409, 422].includes(codes[1]), `trạng thái thứ hai: ${codes[1]}`);
  assert.equal(state.transfers.length, 1);
  assert.equal(state.auditLogs.filter((x) => x.action === 'booking_transfer').length, 1);
  assert.equal(state.bookings.filter((x) => x.id === id).length, 1);
});

test('B3c: provider overview đếm theo cơ sở hiện tại sau khi chuyển', async (t) => {
  const { app, d, newCust, book, xfer, tok, users } = await setup();
  t.after(() => app.close());
  const c = await newCust();
  const id = (await book(c, 'sv-root', d(3), '07:00')).data.id;
  const total = async (u) => {
    const r = await app.call('GET', '/provider/overview', { token: tok(u) });
    assert.equal(r.status, 200);
    return JSON.stringify(r.data);
  };
  const rootBefore = await total(users.provRoot);
  const b1Before = await total(users.provB1);
  assert.equal((await xfer(c, id, { serviceId: 'sv-b1', date: d(3), time: '07:00' })).status, 200);
  assert.notEqual(await total(users.provRoot), rootBefore);
  assert.notEqual(await total(users.provB1), b1Before);
});

test('SLOT-B chuyển chi nhánh: cập nhật thời lượng theo dịch vụ ĐÍCH; khung kín theo phút (quỹ bác sĩ đích) bị từ chối', async (t) => {
  const { app, state, d, newCust, book, xfer } = await setup();
  t.after(() => app.close());
  state.services.find((x) => x.id === 'sv-b1').durationMinutes = 45;
  const day = d(6);
  const holder = await newCust();
  assert.equal((await book(holder, 'sv-b1', day, '10:00')).status, 201); // 45 phút chưa gán bác sĩ ở chi nhánh đích
  const c = await newCust();
  const id = (await book(c, 'sv-root', d(3), '07:00')).data.id;
  assert.equal(state.bookings.find((x) => x.id === id).durationMinutes, 90, 'thời lượng gốc theo dịch vụ nguồn');
  const moved = await xfer(c, id, { serviceId: 'sv-b1', date: day, time: '10:00' });
  assert.equal(moved.status, 200, JSON.stringify(moved.body));
  assert.equal(moved.data.durationMinutes, 45, 'DurationMinutes đổi theo dịch vụ đích');
  assert.equal(state.bookings.find((x) => x.id === id).durationMinutes, 45);
  // bác sĩ duy nhất của chi nhánh đích chỉ còn 0 phút trong khung → lịch thứ ba bị từ chối
  const c3 = await newCust();
  const id3 = (await book(c3, 'sv-root', d(3), '07:00')).data.id;
  const full = await xfer(c3, id3, { serviceId: 'sv-b1', date: day, time: '10:00' });
  assert.equal(full.status, 409);
  assert.ok(full.body.errors && full.body.errors.time);
  assert.equal(state.bookings.find((x) => x.id === id3).providerId, 't-root', 'lịch không bị đổi khi bị từ chối');
});
