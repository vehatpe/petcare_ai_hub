'use strict';

/** F6-A Việc 4/6 — notification.service: notify KHÔNG BAO GIỜ ném, excludeUserId, dedupe, không rò nội dung vào log. */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createFakeModels } = require('./helpers/fake-models');
const { createNotificationService } = require('../src/services/notification.service');

const BOOKING = {
  bookingId: '3f2a9c1e-6b7d-4e58-9a10-2c4d5e6f7a8b', serviceName: 'Khám tổng quát', providerName: 'Phòng khám A', dateText: '15/06/2026', timeText: '09:30'
};

async function setup({ nodeEnv = 'test', models: override } = {}) {
  const { models, testHelpers } = createFakeModels();
  const warns = [];
  const logger = { warn: (...a) => warns.push(a), error() {} };
  const mkUser = async (role = 'customer') => {
    const id = crypto.randomUUID();
    await models.users.create({ id, role, status: 'active', fullName: 'U', email: `${id}@x.vn`, phone: `0${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`, passwordHash: 'x', orgName: null, orgType: null });
    return id;
  };
  const clockNow = { t: new Date('2026-06-10T03:00:00Z') };
  const service = createNotificationService({ models: override || models, config: { nodeEnv }, clock: () => clockNow.t, logger });
  return { service, models, s: testHelpers.state, warns, mkUser, clockNow };
}

test('notify: tạo cho 1 id hoặc mảng, khử trùng, bỏ rỗng/sai định dạng', async () => {
  const { service, s, mkUser } = await setup();
  const a = await mkUser();
  const b = await mkUser();
  assert.deepEqual(await service.notify(a, { type: 'system.test' }), { created: 1 });
  assert.deepEqual(await service.notify([a, b, a.toUpperCase(), null, '', 'khong-phai-guid', undefined], { type: 'system.test' }), { created: 2 });
  assert.deepEqual(await service.notify([], { type: 'system.test' }), { created: 0 });
  assert.deepEqual(await service.notify(null, { type: 'system.test' }), { created: 0 });
  assert.equal(s.notifications.length, 3);
});

test('notify: nội dung do notification-types dựng; thời điểm lấy từ clock', async () => {
  const { service, s, mkUser } = await setup();
  const a = await mkUser();
  await service.notify(a, { type: 'system.test_booking', params: BOOKING });
  const n = s.notifications[0];
  assert.equal(n.type, 'system.test_booking');
  assert.match(n.title, /Khám tổng quát/);
  assert.equal(n.linkUrl, `customer-dashboard.html?booking=${BOOKING.bookingId}`);
  assert.equal(n.entityType, 'booking');
  assert.equal(n.createdAt, '2026-06-10T03:00:00.000Z');
  assert.equal(n.isRead, false);
});

test('notify: excludeUserId (trong opts hoặc payload) loại người gây ra sự kiện', async () => {
  const { service, s, mkUser } = await setup();
  const actor = await mkUser();
  const other = await mkUser();
  assert.deepEqual(await service.notify([actor, other], { type: 'system.test' }, { excludeUserId: actor }), { created: 1 });
  assert.deepEqual(await service.notify([actor, other], { type: 'system.test', excludeUserId: actor.toUpperCase() }), { created: 1 });
  assert.deepEqual(await service.notify(actor, { type: 'system.test' }, { excludeUserId: actor }), { created: 0 });
  assert.ok(s.notifications.every((n) => n.userId === other));
});

test('notify: dedupeKey chống tạo trùng và chỉ đếm dòng thực chèn', async () => {
  const { service, s, mkUser } = await setup();
  const a = await mkUser();
  const b = await mkUser();
  assert.deepEqual(await service.notify([a], { type: 'system.test', dedupeKey: 'booking:1:confirmed' }), { created: 1 });
  assert.deepEqual(await service.notify([a, b], { type: 'system.test', dedupeKey: 'booking:1:confirmed' }), { created: 1 });
  assert.equal(s.notifications.length, 2);
});

test('notify KHÔNG ném khi model ném; chỉ log type và mã lỗi (không có tham số/nội dung)', async () => {
  const { models, mkUser } = await setup();
  const a = await mkUser();
  const boom = Object.assign(new Error('chi tiết nội bộ: ghi chú bí mật của khách 0912345678'), { number: 1205 });
  const broken = { ...models, notifications: { ...models.notifications, insert: async () => { throw boom; } } };
  const { service, warns } = await setup({ models: broken });
  const result = await service.notify(a, { type: 'system.test_booking', params: BOOKING });
  assert.deepEqual(result, { created: 0 });
  assert.equal(warns.length, 1);
  const logged = JSON.stringify(warns[0]);
  assert.match(logged, /system\.test_booking/);
  assert.match(logged, /1205/);
  assert.ok(!logged.includes('bí mật'), 'không được log message gốc');
  assert.ok(!logged.includes('0912345678'));
  assert.ok(!logged.includes('Khám tổng quát'), 'không được log tham số');
});

test('notify KHÔNG ném với mọi đầu vào xấu', async () => {
  const { service, mkUser } = await setup();
  const a = await mkUser();
  const bad = [
    [a, undefined], [a, null], [a, {}], [a, { type: 123 }], [a, { type: 'khong.ton.tai' }],
    [a, { type: 'system.test', params: { note: 'x' } }], [a, { type: 'system.test_booking', params: {} }],
    [a, { type: 'system.test', dedupeKey: { x: 1 } }], [a, { type: 'system.test', dedupeKey: 'có dấu cách' }],
    [crypto.randomUUID(), { type: 'system.test' }] // người dùng không tồn tại -> FK lỗi
  ];
  for (const [ids, payload] of bad) {
    const r = await service.notify(ids, payload);
    assert.deepEqual(r, { created: 0 }, JSON.stringify(payload));
  }
});

test('notify: một người nhận lỗi (FK) không chặn những người còn lại và chỉ log một lần', async () => {
  const { service, mkUser, s, warns } = await setup();
  const a = await mkUser();
  const b = await mkUser();
  assert.deepEqual(await service.notify(crypto.randomUUID(), { type: 'system.test' }), { created: 0 });
  assert.equal(warns.length, 1);
  assert.deepEqual(await service.notify([a, crypto.randomUUID(), b], { type: 'system.test' }), { created: 2 });
  assert.equal(warns.length, 2);
  assert.equal(s.notifications.length, 2);
  assert.deepEqual(s.notifications.map((n) => n.userId).sort(), [a, b].sort());
});

test('notify: loại chỉ-để-thử bị từ chối khi chạy production, vẫn chạy ở môi trường khác', async () => {
  const prod = await setup({ nodeEnv: 'production' });
  const a = await prod.mkUser();
  assert.deepEqual(await prod.service.notify(a, { type: 'system.test' }), { created: 0 });
  assert.equal(prod.s.notifications.length, 0);
  assert.equal(prod.warns.length, 1);
  const dev = await setup({ nodeEnv: 'development' });
  const b = await dev.mkUser();
  assert.deepEqual(await dev.service.notify(b, { type: 'system.test' }), { created: 1 });
});

test('notify với tx: lỗi nghiệp vụ gốc sau đó hoàn tác cả thông báo (cùng transaction)', async () => {
  const { service, models, s, mkUser } = await setup();
  const a = await mkUser();
  await assert.rejects(() => models.transaction(async (tx) => {
    assert.deepEqual(await service.notify(a, { type: 'system.test' }, { tx }), { created: 1 });
    throw new Error('nghiệp vụ gốc hỏng');
  }), /nghiệp vụ gốc hỏng/);
  assert.equal(s.notifications.length, 0);
});

test('list: mặc định 20, tối đa 50, trả nextCursor dạng chuỗi và duyệt hết không trùng', async () => {
  const { service, models, mkUser } = await setup();
  const a = await mkUser();
  for (let i = 0; i < 55; i += 1) {
    await models.notifications.insert({ id: crypto.randomUUID(), userId: a, type: 'system.test', title: `T${i}`, createdAt: new Date(Date.UTC(2026, 5, 10, 3, 0, i)) });
  }
  const first = await service.list({ id: a }, {});
  assert.equal(first.items.length, 20);
  assert.equal(typeof first.nextCursor, 'string');
  assert.equal((await service.list({ id: a }, { limit: '500' })).items.length, 50);
  const seen = new Set();
  let before;
  let guard = 0;
  do {
    const page = await service.list({ id: a }, { limit: '20', before });
    page.items.forEach((x) => seen.add(x.id));
    before = page.nextCursor || undefined;
    guard += 1;
  } while (before && guard < 10);
  assert.equal(seen.size, 55);
});

test('list: tham số sai trả lỗi validation 422 (limit, unread, before)', async () => {
  const { service, mkUser } = await setup();
  const a = await mkUser();
  for (const query of [{ limit: 'abc' }, { limit: '0' }, { limit: '-3' }, { limit: '1.5' }, { limit: '1e3' }, { unread: 'maybe' }, { before: 'khong-phai-con-tro' }, { limit: { x: 1 } }]) {
    await assert.rejects(() => service.list({ id: a }, query), (e) => e.status === 422 && e.code === 'validation', JSON.stringify(query));
  }
  await service.list({ id: a }, { unread: '1' });
  await service.list({ id: a }, { unread: 'true' });
  await service.list({ id: a }, { unread: '0' });
});

test('markRead: id sai định dạng 422; không của mình hoặc không tồn tại 404 (cùng thông điệp)', async () => {
  const { service, models, mkUser } = await setup();
  const a = await mkUser();
  const b = await mkUser();
  const id = crypto.randomUUID();
  await models.notifications.insert({ id, userId: a, type: 'system.test', title: 'x' });
  await assert.rejects(() => service.markRead({ id: b }, 'xyz'), (e) => e.status === 422);
  const other = await service.markRead({ id: b }, id).catch((e) => e);
  const missing = await service.markRead({ id: b }, crypto.randomUUID()).catch((e) => e);
  assert.equal(other.status, 404);
  assert.equal(missing.status, 404);
  assert.equal(other.message, missing.message, 'không phân biệt "không tồn tại" và "của người khác"');
  const ok = await service.markRead({ id: a }, id.toUpperCase());
  assert.deepEqual(ok, { id, isRead: true, unreadCount: 0 });
});

test('markAllRead chỉ ảnh hưởng chính người gọi', async () => {
  const { service, models, mkUser } = await setup();
  const a = await mkUser();
  const b = await mkUser();
  await models.notifications.insertMany([{ userId: a, type: 'system.test', title: 'x' }, { userId: a, type: 'system.test', title: 'y' }, { userId: b, type: 'system.test', title: 'z' }].map((r) => ({ id: crypto.randomUUID(), ...r })));
  assert.deepEqual(await service.markAllRead({ id: a }), { updated: 2, unreadCount: 0 });
  assert.deepEqual(await service.unreadCount({ id: b }), { count: 1 });
});
