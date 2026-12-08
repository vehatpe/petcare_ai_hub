'use strict';

/**
 * F6-C — thông báo: liên kết bác sĩ, giấy tờ, đăng ký, lịch vắng (app thật + DB giả).
 * DB giả không bắt lỗi kiểu/ràng buộc SQL: phần SQL thật do smoke-notifications.js kiểm.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { createFakeStorageService } = require('./helpers/fake-storage');
const { makeToken } = require('./helpers/test-harness');
const { createSafeNotifier } = require('../src/utils/safe-notifier');

const NOW = '2026-06-15T03:00:00.000Z'; // 10:00 giờ VN
const SECRET = 'SECRET-NOTE';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const uid = (n) => `dddddddd-dddd-4ddd-8ddd-${String(n).padStart(12, '0')}`;

async function world() {
  const storage = createFakeStorageService();
  const app = await startTestApp({ now: NOW, storageService: storage });
  const { state } = app.testHelpers;
  state.providers.push(
    { id: 'f-a', name: 'Cơ sở A', area: 'Quận 1', type: 'clinic', isActive: true, isSample: false },
    { id: 'f-b', name: 'Cơ sở B', area: 'Quận 2', type: 'clinic', isActive: true, isSample: false }
  );
  state.services.push({
    id: 'fa-svc', providerId: 'f-a', category: 'medical', categoryLabel: 'Khám & điều trị', name: 'Khám tổng quát',
    priceVnd: 100000, unit: 'lượt', slotCapacity: 5, isSample: false, active: true
  });
  let seq = 0;
  const mk = (role, providerId, extra = {}) => {
    seq += 1;
    const u = { id: uid(seq), role, status: 'active', fullName: `Người ${seq}`, email: `f6c${seq}@t.test`, phone: `09700000${String(seq).padStart(2, '0')}`, providerId, ...extra };
    state.users.push(u);
    return u;
  };
  const provA = mk('provider', 'f-a');
  const provA2 = mk('provider', 'f-a');
  const provAoff = mk('provider', 'f-a', { status: 'disabled' });
  const provB = mk('provider', 'f-b');
  const admin1 = mk('admin', null);
  const admin2 = mk('admin', null);
  const adminOff = mk('admin', null, { status: 'disabled' });
  const mkVet = (extra = {}) => mk('vet', null, { fullName: 'BS Minh', orgLicenseExpiresOn: '2030-12-31', ...extra });
  const tok = (u) => makeToken(u, app.config);
  const call = (method, path, who, body) => app.call(method, path, { token: who.token || tok(who), body });
  const inbox = (u) => state.notifications.filter((n) => n.userId === (u.user ? u.user.id : u.id));
  const types = (u) => inbox(u).map((n) => n.type);
  const upload = async (u, type, buf = PDF, name = 'x.pdf') => {
    const fd = new FormData();
    fd.append('document', new Blob([buf]), name);
    const res = await fetch(`${app.baseUrl}/vet/profile/documents/${type}`, { method: 'PUT', headers: { Authorization: `Bearer ${tok(u)}` }, body: fd });
    return { status: res.status, body: await res.json() };
  };
  const link = (vet, providerId, status = 'active') => state.vetFacilities.push({ vetId: vet.id, providerId, status, requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  return { app, state, storage, call, inbox, types, tok, upload, link, mk, mkVet, provA, provA2, provAoff, provB, admin1, admin2, adminOff };
}
const all = (rows) => JSON.stringify(rows);

test('vetlink.requested: provider active của cơ sở được xin nhận; cơ sở khác/provider khóa/chính bác sĩ không nhận; xin lại (409) không phát', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const vet = w.mkVet();
  w.app.testHelpers.completeVetProfile(vet.id);
  const res = await w.call('POST', '/vet/facilities/requests', vet, { providerId: 'f-a' });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  for (const p of [w.provA, w.provA2]) {
    assert.deepEqual(w.types(p), ['vetlink.requested']);
    const n = w.inbox(p)[0];
    assert.equal(n.title, 'Có yêu cầu liên kết từ bác sĩ');
    assert.equal(n.linkUrl, 'provider-vet-links.html?status=pending');
    assert.equal(n.body, 'Bác sĩ BS Minh xin liên kết với Cơ sở A.');
    assert.equal(n.entityId, vet.id);
  }
  assert.deepEqual(w.types(w.provAoff), []);
  assert.deepEqual(w.types(w.provB), []);
  assert.deepEqual(w.types(vet), []);
  const before = w.state.notifications.length;
  assert.equal((await w.call('POST', '/vet/facilities/requests', vet, { providerId: 'f-a' })).status, 409);
  assert.equal(w.state.notifications.length, before);
});

test('vetlink.approved / rejected: bác sĩ nhận, provider thực hiện không nhận; duyệt lại (409) không phát', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const vet = w.mkVet();
  w.app.testHelpers.completeVetProfile(vet.id);
  await w.call('POST', '/vet/facilities/requests', vet, { providerId: 'f-a' });
  await w.call('POST', '/vet/facilities/requests', vet, { providerId: 'f-b' });
  const before = w.state.notifications.length;
  assert.equal((await w.call('POST', `/provider/vet-links/${vet.id}/approve`, w.provA)).status, 200);
  const approved = w.inbox(vet).find((n) => n.type === 'vetlink.approved');
  assert.ok(approved);
  assert.equal(approved.title, 'Yêu cầu liên kết đã được chấp nhận');
  assert.equal(approved.linkUrl, 'vet-facilities.html');
  assert.equal(approved.body, 'Cơ sở A đã chấp nhận yêu cầu liên kết của bạn.');
  assert.equal((await w.call('POST', `/provider/vet-links/${vet.id}/reject`, w.provB)).status, 200);
  assert.ok(w.inbox(vet).some((n) => n.type === 'vetlink.rejected' && /Cơ sở B/.test(n.body)));
  assert.ok(!w.types(w.provA).includes('vetlink.approved'));
  assert.ok(!w.types(w.provB).includes('vetlink.rejected'));
  const after = w.state.notifications.length;
  assert.equal(after, before + 2);
  assert.equal((await w.call('POST', `/provider/vet-links/${vet.id}/approve`, w.provA)).status, 409);
  assert.equal((await w.call('POST', `/provider/vet-links/${vet.id}/reject`, w.provB)).status, 409);
  assert.equal(w.state.notifications.length, after);
});

test('vetlink.removed: provider gỡ → BÁC SĨ nhận; bác sĩ tự rút → PROVIDER nhận; hai bên khác người, người thực hiện không nhận', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const vet = w.mkVet();
  w.link(vet, 'f-a');
  w.link(vet, 'f-b');
  const before = w.state.notifications.length;
  assert.equal((await w.call('POST', `/provider/vet-links/${vet.id}/remove`, w.provA)).status, 200);
  const byProvider = w.inbox(vet).filter((n) => n.type === 'vetlink.removed');
  assert.equal(byProvider.length, 1);
  assert.equal(byProvider[0].title, 'Liên kết với cơ sở đã bị gỡ');
  assert.equal(byProvider[0].body, 'Cơ sở A đã gỡ liên kết với bạn.');
  assert.equal(byProvider[0].linkUrl, 'vet-facilities.html');
  assert.deepEqual(w.types(w.provA), [], 'provider thực hiện không nhận');
  assert.equal(w.state.notifications.length, before + 1);

  assert.equal((await w.call('POST', '/vet/facilities/f-b/leave', vet)).status, 200);
  const byVet = w.inbox(w.provB).filter((n) => n.type === 'vetlink.removed');
  assert.equal(byVet.length, 1);
  assert.equal(byVet[0].title, 'Bác sĩ đã rời cơ sở');
  assert.equal(byVet[0].body, 'Bác sĩ BS Minh đã rút khỏi liên kết với Cơ sở B.');
  assert.equal(byVet[0].linkUrl, 'provider-vet-links.html');
  assert.equal(w.inbox(vet).filter((n) => n.type === 'vetlink.removed').length, 1, 'bác sĩ tự rút không nhận thêm');
  assert.deepEqual(w.types(w.provA), []);
  assert.equal(w.state.notifications.length, before + 2);

  const after = w.state.notifications.length;
  assert.equal((await w.call('POST', `/provider/vet-links/${vet.id}/remove`, w.provA)).status, 409);
  assert.equal((await w.call('POST', '/vet/facilities/f-b/leave', vet)).status, 409);
  assert.equal(w.state.notifications.length, after, 'thao tác bị từ chối không phát');
});

test('vet.registered: mọi admin ACTIVE nhận khi bác sĩ/cơ sở đăng ký chờ duyệt; khách đăng ký không phát; trùng email (409) không phát', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const reg = (body) => w.app.call('POST', '/auth/register', { body });
  const vetReg = await reg({ role: 'vet', fullName: 'BS Đăng Ký', email: 'newvet@f6c.test', phone: '0961000111', password: 'matkhau123', licenseNo: 'HN-123/2020', orgArea: 'Quận 3', licenseExpiresOn: '2030-12-31' });
  assert.equal(vetReg.status, 201, JSON.stringify(vetReg.body));
  for (const a of [w.admin1, w.admin2]) {
    assert.deepEqual(w.types(a), ['vet.registered']);
    const n = w.inbox(a)[0];
    assert.equal(n.title, 'Có hồ sơ đăng ký mới chờ duyệt');
    assert.equal(n.body, 'Bác sĩ BS Đăng Ký vừa đăng ký và đang chờ duyệt.');
    assert.equal(n.linkUrl, 'admin-partners.html');
  }
  assert.deepEqual(w.types(w.adminOff), []);
  const provReg = await reg({ role: 'provider', fullName: 'Chủ Cơ Sở', email: 'newprov@f6c.test', phone: '0961000112', password: 'Password123!', orgName: 'Phòng Khám Mới', orgType: 'clinic', orgArea: 'Quận 3' });
  assert.equal(provReg.status, 201, JSON.stringify(provReg.body));
  assert.ok(w.inbox(w.admin1).some((n) => n.body === 'Cơ sở Phòng Khám Mới vừa đăng ký và đang chờ duyệt.'));
  const before = w.state.notifications.length;
  assert.equal((await reg({ role: 'customer', fullName: 'Khách', email: 'c@f6c.test', phone: '0961000113', password: 'matkhau123' })).status, 201);
  assert.equal((await reg({ role: 'vet', fullName: 'BS Trùng', email: 'newvet@f6c.test', phone: '0961000114', password: 'matkhau123', licenseNo: 'HN-9/2020', orgArea: 'Quận 3', licenseExpiresOn: '2030-12-31' })).status, 409);
  assert.equal(w.state.notifications.length, before);
});

test('vetdoc.renewal_*: nộp yêu cầu → mọi admin nhận; duyệt/từ chối → CHÍNH bác sĩ nhận; gửi lại cùng giá trị không phát lần hai', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const vet = w.mkVet({ orgLicenseExpiresOn: '2026-12-31' });
  await w.upload(vet, 'practice_license', PDF);
  await w.upload(vet, 'license_renewal', PNG, 'moi.png');
  const before = w.state.notifications.length;
  assert.equal((await w.call('PUT', '/auth/me', vet, { licenseExpiresOn: '2028-01-01' })).status, 200);
  for (const a of [w.admin1, w.admin2]) {
    assert.deepEqual(w.types(a), ['vetdoc.renewal_submitted']);
    assert.equal(w.inbox(a)[0].linkUrl, 'admin-users.html');
    assert.equal(w.inbox(a)[0].body, 'Bác sĩ BS Minh vừa gửi yêu cầu gia hạn kèm tệp chứng chỉ mới.');
  }
  assert.deepEqual(w.types(w.adminOff), []);
  assert.deepEqual(w.types(vet), []);
  assert.equal(w.state.notifications.length, before + 2);
  assert.equal((await w.call('PUT', '/auth/me', vet, { licenseExpiresOn: '2028-01-01' })).status, 200);
  assert.equal(w.state.notifications.length, before + 2, 'không đổi gì thì không phát lại');

  assert.equal((await w.call('POST', `/admin/users/${vet.id}/license-renewal/approve`, w.admin1, { expiresOn: '2028-01-01' })).status, 200);
  const ok = w.inbox(vet).filter((n) => n.type === 'vetdoc.renewal_approved');
  assert.equal(ok.length, 1);
  assert.equal(ok[0].body, 'Chứng chỉ hành nghề của bạn đã được gia hạn đến 01/01/2028.');
  assert.equal(ok[0].linkUrl, 'account.html');
  assert.ok(!w.types(w.admin1).includes('vetdoc.renewal_approved'));
  assert.equal((await w.call('POST', `/admin/users/${vet.id}/license-renewal/approve`, w.admin1, { expiresOn: '2028-01-01' })).status, 409);
  assert.equal(w.inbox(vet).filter((n) => n.type === 'vetdoc.renewal_approved').length, 1);

  await w.upload(vet, 'license_renewal', PDF);
  assert.equal((await w.call('PUT', '/auth/me', vet, { licenseExpiresOn: '2029-01-01' })).status, 200);
  assert.equal((await w.call('POST', `/admin/users/${vet.id}/license-renewal/reject`, w.admin2)).status, 200);
  const no = w.inbox(vet).filter((n) => n.type === 'vetdoc.renewal_rejected');
  assert.equal(no.length, 1);
  assert.equal(no[0].title, 'Yêu cầu gia hạn chưa được chấp nhận');
  assert.equal((await w.call('POST', `/admin/users/${vet.id}/license-renewal/reject`, w.admin2)).status, 409);
  assert.equal(w.inbox(vet).filter((n) => n.type === 'vetdoc.renewal_rejected').length, 1);
});

test('vetdoc.practice_license_replaced: chỉ khi THAY chứng chỉ đã có; chỉ provider của liên kết ACTIVE nhận; loại giấy tờ khác không phát', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const vet = w.mkVet();
  w.link(vet, 'f-a', 'active');
  w.link(vet, 'f-b', 'pending');
  assert.equal((await w.upload(vet, 'practice_license', PDF)).status, 200);
  assert.equal(w.state.notifications.length, 0, 'tải lần đầu chưa có gì để thay');
  assert.equal((await w.upload(vet, 'degree', PDF)).status, 200);
  assert.equal((await w.upload(vet, 'degree', PNG, 'b.png')).status, 200);
  assert.equal(w.state.notifications.length, 0, 'giấy tờ khác không phát');
  assert.equal((await w.upload(vet, 'practice_license', PNG, 'moi.png')).status, 200);
  for (const p of [w.provA, w.provA2]) {
    assert.deepEqual(w.types(p), ['vetdoc.practice_license_replaced']);
    assert.equal(w.inbox(p)[0].title, 'Bác sĩ đã cập nhật chứng chỉ hành nghề');
    assert.equal(w.inbox(p)[0].linkUrl, 'provider-vet-links.html?status=active');
  }
  assert.deepEqual(w.types(w.provAoff), []);
  assert.deepEqual(w.types(w.provB), [], 'liên kết pending không nhận');
  assert.deepEqual(w.types(vet), []);
  assert.equal(w.state.notifications.length, 2);
  assert.equal((await w.upload(vet, 'practice_license', Buffer.from('hello'), 'x.pdf')).status, 422);
  assert.equal(w.state.notifications.length, 2, 'tải lên bị từ chối không phát');
});

async function absenceWorld() {
  const w = await world();
  const vet = w.mkVet();
  w.link(vet, 'f-a');
  const c1 = await w.app.registerCustomer();
  c1.pet = await w.app.createPet(c1.token, { name: 'Bơ' });
  const c2 = await w.app.registerCustomer();
  c2.pet = await w.app.createPet(c2.token, { name: 'Mít' });
  const DAY = '2026-06-16';
  const book = async (c, time, date = DAY) => {
    const r = await w.call('POST', '/bookings', c, { petId: c.pet.id, serviceId: 'fa-svc', date, time, notes: SECRET });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    const a = await w.call('PATCH', `/bookings/${r.data.id}/vet`, w.provA, { vetId: vet.id });
    assert.equal(a.status, 200, JSON.stringify(a.body));
    return r.data.id;
  };
  const clearInboxes = () => { w.state.notifications.length = 0; };
  return { w, vet, c1, c2, DAY, book, clearInboxes };
}

test('schedule.absence_affected: nhiều lịch cùng khách → ĐÚNG MỘT thông báo (tối đa 3 mốc + "và N lịch khác"); mỗi khách một thông báo; cơ sở một thông báo; không lộ lý do/ghi chú', async (t) => {
  const { w, vet, c1, c2, DAY, book, clearInboxes } = await absenceWorld();
  t.after(w.app.close);
  for (const time of ['08:30', '09:30', '10:30', '14:00', '15:30']) await book(c1, time);
  await book(c2, '16:30');
  clearInboxes();
  const res = await w.call('POST', '/vet/absences', vet, { from: DAY, to: DAY, mode: 'closed', reason: SECRET });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.equal(res.data.affectedBookings, 6);

  const n1 = w.inbox(c1);
  assert.equal(n1.length, 1, 'một thông báo cho mỗi đợt vắng');
  assert.equal(n1[0].type, 'schedule.absence_affected');
  assert.equal(n1[0].title, 'Lịch hẹn có thể bị ảnh hưởng');
  assert.equal(n1[0].linkUrl, 'customer-dashboard.html#bookingList');
  assert.match(n1[0].body, /^Lịch hẹn của bạn \(16\/06\/2026 08:30, 16\/06\/2026 09:30, 16\/06\/2026 10:30 và 2 lịch khác\) tại Cơ sở A /);
  assert.equal(n1[0].entityType, 'absence');
  assert.match(n1[0].dedupeKey, /^absence:[0-9a-f-]{36}:[0-9a-f-]{36}$/);

  const n2 = w.inbox(c2);
  assert.equal(n2.length, 1);
  assert.match(n2[0].body, /^Lịch hẹn của bạn \(16\/06\/2026 16:30\) tại Cơ sở A /);
  assert.doesNotMatch(n2[0].body, /lịch khác/);

  for (const p of [w.provA, w.provA2]) {
    assert.equal(w.inbox(p).length, 1);
    assert.equal(w.inbox(p)[0].title, 'Lịch hẹn bị ảnh hưởng bởi lịch vắng của bác sĩ');
    assert.equal(w.inbox(p)[0].linkUrl, 'provider-bookings.html');
    assert.match(w.inbox(p)[0].body, /^Bác sĩ BS Minh: 16\/06\/2026 08:30, .* và 3 lịch khác · Cơ sở A\.$/);
  }
  assert.deepEqual(w.types(w.provAoff), []);
  assert.deepEqual(w.types(w.provB), []);
  assert.deepEqual(w.types(vet), [], 'bác sĩ thực hiện không nhận');
  assert.equal(w.state.notifications.length, 4);
  assert.ok(!all(w.state.notifications).includes(SECRET), 'lý do vắng/ghi chú khách không xuất hiện');
  assert.ok(w.state.bookings.every((b) => b.status === 'pending' || b.status === 'confirmed'), 'không tự hủy lịch nào');
});

test('schedule.absence_affected: không có lịch bị ảnh hưởng → không thông báo; lịch đã hủy/ngoài khoảng/ngoài khung giờ (custom) không tính', async (t) => {
  const { w, vet, c1, c2, DAY, book, clearInboxes } = await absenceWorld();
  t.after(w.app.close);
  const cancelled = await book(c1, '08:30');
  await book(c1, '14:00');
  await book(c2, '15:30', '2026-06-18');
  assert.equal((await w.call('PATCH', `/bookings/${cancelled}/cancel`, c1, {})).status, 200);
  clearInboxes();

  assert.equal((await w.call('POST', '/vet/absences', vet, { from: '2026-06-17', to: '2026-06-17', mode: 'closed' })).status, 201);
  assert.equal(w.state.notifications.length, 0, 'không có lịch nào rơi vào 17/06');

  const custom = await w.call('POST', '/vet/absences', vet, { from: DAY, to: DAY, mode: 'custom', slots: ['14:00'] });
  assert.equal(custom.status, 201, JSON.stringify(custom.body));
  assert.equal(custom.data.affectedBookings, 1);
  assert.equal(w.inbox(c1).length, 1);
  assert.match(w.inbox(c1)[0].body, /\(16\/06\/2026 14:00\)/);
  assert.equal(w.inbox(c2).length, 0, 'lịch 18/06 ngoài khoảng');

  const before = w.state.notifications.length;
  assert.equal((await w.call('POST', '/vet/absences', vet, { from: '2020-01-01', to: '2020-01-01', mode: 'closed' })).status, 422);
  assert.equal(w.state.notifications.length, before, 'thêm vắng bị từ chối không phát');
});

test('admin duyệt/từ chối/khóa/mở khóa tài khoản KHÔNG tạo thông báo cho chính tài khoản đó', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const reg = (n) => w.app.call('POST', '/auth/register', { body: { role: 'vet', fullName: `BS ${n}`, email: `acc${n}@f6c.test`, phone: `096200000${n}`, password: 'matkhau123', licenseNo: `HN-${n}/2020`, orgArea: 'Quận 3', licenseExpiresOn: '2030-12-31' } });
  const a = await reg(1);
  const b = await reg(2);
  assert.equal(a.status, 201);
  assert.equal(b.status, 201);
  const before = w.state.notifications.length;
  assert.equal((await w.call('POST', `/admin/users/${a.data.user.id}/approve`, w.admin1, {})).status, 200);
  assert.equal((await w.call('POST', `/admin/users/${a.data.user.id}/disable`, w.admin1, {})).status, 200);
  assert.equal((await w.call('POST', `/admin/users/${a.data.user.id}/enable`, w.admin1, {})).status, 200);
  assert.equal((await w.call('POST', `/admin/users/${b.data.user.id}/reject`, w.admin1, { reason: SECRET })).status, 200);
  assert.equal(w.state.notifications.length, before, 'không có thông báo mới nào');
  assert.deepEqual(w.types(a.data.user), []);
  assert.deepEqual(w.types(b.data.user), []);
  assert.ok(!all(w.state.notifications).includes(SECRET));
});

test('thông báo/lookup lỗi → nghiệp vụ vẫn thành công, kết quả như cũ (best-effort)', async (t) => {
  const w = await world();
  t.after(w.app.close);
  const m = w.app.models;
  const vet = w.mkVet();
  w.app.testHelpers.completeVetProfile(vet.id);
  m.notifications.insert = async () => { throw Object.assign(new Error(`lỗi ${SECRET}`), { number: 1205 }); };
  const r1 = await w.call('POST', '/vet/facilities/requests', vet, { providerId: 'f-a' });
  assert.equal(r1.status, 201);
  assert.equal((await w.call('POST', `/provider/vet-links/${vet.id}/approve`, w.provA)).status, 200);
  assert.equal((await w.call('POST', `/provider/vet-links/${vet.id}/remove`, w.provA)).status, 200);
  const reg = await w.app.call('POST', '/auth/register', { body: { role: 'vet', fullName: 'BS X', email: 'x@f6c.test', phone: '0962111111', password: 'matkhau123', licenseNo: 'HN-5/2020', orgArea: 'Q3', licenseExpiresOn: '2030-12-31' } });
  assert.equal(reg.status, 201);

  m.notifications.filterActiveUserIds = async () => { throw new Error('lookup lỗi'); };
  m.notifications.listUserIdsByRole = async () => { throw new Error('lookup lỗi'); };
  m.notifications.listUserIdsByProvider = async () => { throw new Error('lookup lỗi'); };
  assert.equal((await w.call('POST', '/vet/facilities/requests', vet, { providerId: 'f-b' })).status, 201);
  assert.equal((await w.call('POST', `/provider/vet-links/${vet.id}/reject`, w.provB)).status, 200);
  assert.equal((await w.app.call('POST', '/auth/register', { body: { role: 'vet', fullName: 'BS Y', email: 'y@f6c.test', phone: '0962111112', password: 'matkhau123', licenseNo: 'HN-6/2020', orgArea: 'Q3', licenseExpiresOn: '2030-12-31' } })).status, 201);
  assert.equal(w.state.notifications.length, 0);

  const { w: w2, vet: v2, c1, DAY, book } = await absenceWorld();
  t.after(w2.app.close);
  await book(c1, '14:00');
  w2.app.models.vetSchedule.listAffectedBookingsForAbsence = async () => { throw new Error('boom'); };
  const abs = await w2.call('POST', '/vet/absences', v2, { from: DAY, to: DAY, mode: 'closed' });
  assert.equal(abs.status, 201);
  assert.equal(abs.data.affectedBookings, 1, 'kết quả như cũ');
});

test('createSafeNotifier: thiếu service → no-op và KHÔNG chạy tra cứu; lỗi bị nuốt; lọc user không active; loại người thực hiện', async () => {
  let ran = false;
  const off = createSafeNotifier({ models: { notifications: {} }, notificationService: null });
  assert.equal(off.enabled, false);
  assert.equal(await off.guard(async () => { ran = true; }), undefined);
  assert.equal(ran, false);
  assert.deepEqual(await off.send(['x'], { type: 't' }), { created: 0 });

  const calls = [];
  const models = { notifications: { filterActiveUserIds: async (ids) => ids.filter((i) => i !== 'off') } };
  const svc = { notify: async (...a) => { calls.push(a); return { created: a[0].length }; } };
  const on = createSafeNotifier({ models, notificationService: svc });
  assert.equal(on.enabled, true);
  assert.deepEqual(await on.send(['a', 'off', 'b'], { type: 't' }, { actorUserId: 'a' }), { created: 2 });
  assert.deepEqual(calls[0][0], ['a', 'b']);
  assert.equal(calls[0][2].excludeUserId, 'a');
  assert.deepEqual(await on.send(['off'], { type: 't' }), { created: 0 });
  assert.equal(calls.length, 1);
  assert.equal(await on.guard(async () => { throw new Error('x'); }), undefined);
  const bad = createSafeNotifier({ models, notificationService: { notify: async () => { throw new Error('x'); } } });
  assert.deepEqual(await bad.send(['a'], { type: 't' }), { created: 0 });
  const broken = createSafeNotifier({ models: { notifications: { filterActiveUserIds: async () => { throw new Error('x'); } } }, notificationService: svc });
  assert.deepEqual(await broken.send(['a'], { type: 't' }), { created: 0 });
});
