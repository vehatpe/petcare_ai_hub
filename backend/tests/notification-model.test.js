'use strict';

/** F6-A Việc 3/6 — model thông báo (DB giả khớp hành vi thật; SQL Server thật do smoke-notifications.js kiểm). */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createFakeModels } = require('./helpers/fake-models');

async function setup() {
  const { models, testHelpers } = createFakeModels();
  const mkUser = async (role, over = {}) => {
    const id = crypto.randomUUID();
    await models.users.create({ id, role, status: 'active', fullName: `U ${role}`, email: `${id}@x.vn`, phone: `0${String(Math.floor(Math.random() * 1e9)).padStart(9, '0')}`, passwordHash: 'x', orgName: null, orgType: null, ...over });
    return id;
  };
  return { models, s: testHelpers.state, mkUser };
}
const row = (userId, over = {}) => ({ id: crypto.randomUUID(), userId, type: 'system.test', title: 'Tiêu đề', body: 'Nội dung', ...over });

test('insert: chèn được, trùng (UserId, DedupeKey) trả { inserted:false } và không ném', async () => {
  const { models, s, mkUser } = await setup();
  const u = await mkUser('customer');
  const a = await models.notifications.insert(row(u, { dedupeKey: 'booking:1:confirmed' }));
  const b = await models.notifications.insert(row(u, { dedupeKey: 'booking:1:confirmed' }));
  assert.equal(a.inserted, true);
  assert.equal(b.inserted, false);
  assert.equal(s.notifications.length, 1);
});

test('dedupe tính THEO NGƯỜI: cùng DedupeKey cho hai người khác nhau đều được chèn; không có DedupeKey thì không bao giờ trùng', async () => {
  const { models, s, mkUser } = await setup();
  const u1 = await mkUser('customer');
  const u2 = await mkUser('customer');
  assert.equal(await models.notifications.insertMany([row(u1, { dedupeKey: 'k' }), row(u2, { dedupeKey: 'k' })]), 2);
  assert.equal(await models.notifications.insertMany([row(u1), row(u1)]), 2);
  assert.equal(s.notifications.length, 4);
});

test('insertMany trả số dòng THỰC CHÈN (không tính dòng trùng)', async () => {
  const { models, mkUser } = await setup();
  const u = await mkUser('customer');
  const n = await models.notifications.insertMany([row(u, { dedupeKey: 'a' }), row(u, { dedupeKey: 'a' }), row(u, { dedupeKey: 'b' })]);
  assert.equal(n, 2);
  assert.equal(await models.notifications.insertMany([]), 0);
});

test('insert mô phỏng ràng buộc DB: người dùng không tồn tại, LinkUrl ngoài trang, quá dài đều bị từ chối (lỗi 547)', async () => {
  const { models, mkUser } = await setup();
  const u = await mkUser('customer');
  await assert.rejects(() => models.notifications.insert(row(crypto.randomUUID())), (e) => e.number === 547);
  await assert.rejects(() => models.notifications.insert(row(u, { linkUrl: 'https://evil.com' })), (e) => e.number === 547);
  await assert.rejects(() => models.notifications.insert(row(u, { linkUrl: '//evil.com' })), (e) => e.number === 547);
  await assert.rejects(() => models.notifications.insert(row(u, { title: 'x'.repeat(201) })), (e) => e.number === 547);
  await assert.rejects(() => models.notifications.insert(row(u, { body: 'x'.repeat(501) })), (e) => e.number === 547);
  await assert.rejects(() => models.notifications.insert(row(u, { dedupeKey: 'k'.repeat(121) })), (e) => e.number === 547);
  assert.equal((await models.notifications.insert(row(u, { linkUrl: 'booking.html?id=1' }))).inserted, true);
});

test('listByUser: mới nhất trước, keyset không trùng/không sót, cùng CreatedAt phân biệt bằng NotificationId', async () => {
  const { models, mkUser } = await setup();
  const u = await mkUser('customer');
  const sameTime = '2026-06-10T03:00:00.000Z';
  const ids = [];
  for (let i = 0; i < 7; i += 1) {
    const r = row(u, { title: `T${i}`, createdAt: i < 3 ? sameTime : `2026-06-10T03:00:0${i}.000Z` });
    ids.push(r.id);
    await models.notifications.insert(r);
  }
  const seen = [];
  let cursor = null;
  let pages = 0;
  do {
    const { items, nextCursor } = await models.notifications.listByUser(u, { limit: 3, before: cursor });
    seen.push(...items.map((x) => x.id));
    cursor = nextCursor;
    pages += 1;
  } while (cursor && pages < 10);
  assert.equal(pages, 3);
  assert.equal(seen.length, 7);
  assert.equal(new Set(seen).size, 7, 'không được trùng giữa các trang');
  assert.deepEqual([...seen].sort(), [...ids].sort(), 'không được sót');
  const full = (await models.notifications.listByUser(u, { limit: 50 })).items;
  for (let i = 1; i < full.length; i += 1) {
    assert.ok(full[i - 1].createdAt >= full[i].createdAt, 'phải giảm dần theo CreatedAt');
  }
  assert.equal((await models.notifications.listByUser(u, { limit: 50 })).nextCursor, null);
});

test('listByUser: limit mặc định 20, tối đa 50; unreadOnly; chỉ trả thông báo của chủ', async () => {
  const { models, mkUser } = await setup();
  const u = await mkUser('customer');
  const other = await mkUser('customer');
  for (let i = 0; i < 60; i += 1) await models.notifications.insert(row(u, { title: `T${i}` }));
  await models.notifications.insert(row(other, { title: 'của người khác' }));
  assert.equal((await models.notifications.listByUser(u)).items.length, 20);
  assert.equal((await models.notifications.listByUser(u, { limit: 1000 })).items.length, 50);
  assert.equal((await models.notifications.listByUser(u, { limit: 0 })).items.length, 1, 'limit < 1 được nâng lên 1 (service mới là nơi từ chối)');
  assert.equal((await models.notifications.listByUser(u, { limit: 'x' })).items.length, 20, 'limit không phải số nguyên -> mặc định');
  const first = (await models.notifications.listByUser(u, { limit: 2 })).items[0];
  await models.notifications.markRead(u, first.id);
  const unread = (await models.notifications.listByUser(u, { limit: 50, unreadOnly: true })).items;
  assert.equal(unread.length, 50);
  assert.ok(unread.every((x) => x.isRead === false));
  assert.ok((await models.notifications.listByUser(u, { limit: 50 })).items.every((x) => x.title !== 'của người khác'));
});

test('DTO không lộ userId/dedupeKey', async () => {
  const { models, mkUser } = await setup();
  const u = await mkUser('customer');
  await models.notifications.insert(row(u, { dedupeKey: 'secret-key' }));
  const [item] = (await models.notifications.listByUser(u)).items;
  assert.deepEqual(Object.keys(item).sort(), ['body', 'createdAt', 'entityId', 'entityType', 'id', 'isRead', 'linkUrl', 'readAt', 'title', 'type']);
});

test('markRead chỉ cập nhật thông báo CỦA CHÍNH CHỦ; sai chủ hoặc không tồn tại trả 0; gọi lại vẫn trả 1 (idempotent)', async () => {
  const { models, s, mkUser } = await setup();
  const a = await mkUser('customer');
  const b = await mkUser('customer');
  const r = row(a);
  await models.notifications.insert(r);
  assert.equal(await models.notifications.markRead(b, r.id), 0);
  assert.equal(s.notifications[0].isRead, false);
  assert.equal(await models.notifications.markRead(a, crypto.randomUUID()), 0);
  assert.equal(await models.notifications.markRead(a, r.id, '2026-06-10T04:00:00.000Z'), 1);
  assert.equal(s.notifications[0].isRead, true);
  assert.equal(s.notifications[0].readAt, '2026-06-10T04:00:00.000Z');
  assert.equal(await models.notifications.markRead(a, r.id, '2026-06-10T05:00:00.000Z'), 1);
  assert.equal(s.notifications[0].readAt, '2026-06-10T04:00:00.000Z', 'ReadAt giữ lần đọc đầu');
});

test('markAllRead và countUnread chỉ tác động người gọi', async () => {
  const { models, mkUser } = await setup();
  const a = await mkUser('customer');
  const b = await mkUser('vet');
  for (let i = 0; i < 3; i += 1) await models.notifications.insert(row(a));
  for (let i = 0; i < 2; i += 1) await models.notifications.insert(row(b));
  assert.equal(await models.notifications.countUnread(a), 3);
  assert.equal(await models.notifications.markAllRead(a), 3);
  assert.equal(await models.notifications.countUnread(a), 0);
  assert.equal(await models.notifications.countUnread(b), 2);
  assert.equal(await models.notifications.markAllRead(a), 0);
});

test('purgeOld: đã đọc cũ hơn mốc và mọi thông báo cũ hơn mốc; không mốc thì không xóa gì', async () => {
  const { models, s, mkUser } = await setup();
  const u = await mkUser('customer');
  const day = (d) => new Date(Date.UTC(2026, 5, 10) - d * 86400000).toISOString();
  const oldRead = row(u, { createdAt: day(100) });
  const oldUnread = row(u, { createdAt: day(100) });
  const midRead = row(u, { createdAt: day(50) });
  const ancient = row(u, { createdAt: day(200) });
  const fresh = row(u, { createdAt: day(1) });
  for (const r of [oldRead, oldUnread, midRead, ancient, fresh]) await models.notifications.insert(r);
  await models.notifications.markRead(u, oldRead.id);
  await models.notifications.markRead(u, midRead.id);
  assert.equal(await models.notifications.purgeOld({}), 0);
  const removed = await models.notifications.purgeOld({ readBefore: day(90), anyBefore: day(180) });
  assert.equal(removed, 2); // oldRead (đã đọc > 90 ngày) + ancient (> 180 ngày)
  assert.deepEqual(s.notifications.map((n) => n.id).sort(), [oldUnread.id, midRead.id, fresh.id].sort());
});

test('listUserIdsByRole chỉ trả người dùng đang hoạt động', async () => {
  const { models, mkUser } = await setup();
  const a1 = await mkUser('admin');
  await mkUser('admin', { status: 'disabled' });
  await mkUser('customer');
  assert.deepEqual(await models.notifications.listUserIdsByRole('admin'), [a1]);
  assert.deepEqual(await models.notifications.listUserIdsByRole('khong-co'), []);
});

test('listUserIdsByProvider: provider theo ProviderId; vet theo liên kết active; bỏ qua người bị khóa/liên kết chưa duyệt', async () => {
  const { models, s, mkUser } = await setup();
  s.providers.push({ id: 'clinic-a', name: 'A', area: 'Q1', type: 'clinic', isSample: false });
  s.providers.push({ id: 'clinic-b', name: 'B', area: 'Q1', type: 'clinic', isSample: false });
  const provA = await mkUser('provider', { providerId: 'clinic-a' });
  await mkUser('provider', { providerId: 'clinic-b' });
  await mkUser('provider', { providerId: 'clinic-a', status: 'disabled' });
  const vetActive = await mkUser('vet');
  const vetPending = await mkUser('vet');
  await mkUser('vet');
  s.vetFacilities.push({ vetId: vetActive, providerId: 'clinic-a', status: 'active' });
  s.vetFacilities.push({ vetId: vetPending, providerId: 'clinic-a', status: 'pending' });
  assert.deepEqual(await models.notifications.listUserIdsByProvider('clinic-a', ['provider']), [provA]);
  assert.deepEqual(await models.notifications.listUserIdsByProvider('clinic-a', ['vet']), [vetActive]);
  assert.deepEqual((await models.notifications.listUserIdsByProvider('clinic-a', ['provider', 'vet'])).sort(), [provA, vetActive].sort());
  assert.deepEqual(await models.notifications.listUserIdsByProvider('clinic-a', []), []);
  assert.deepEqual(await models.notifications.listUserIdsByProvider('clinic-a', ['hacker']), []);
  assert.deepEqual(await models.notifications.listUserIdsByProvider('', ['provider']), []);
});

test('transaction giả: lỗi trong callback hoàn tác thông báo đã chèn', async () => {
  const { models, s, mkUser } = await setup();
  const u = await mkUser('customer');
  await assert.rejects(() => models.transaction(async (tx) => {
    await models.notifications.insert(row(u), tx);
    throw new Error('boom');
  }), /boom/);
  assert.equal(s.notifications.length, 0);
});

test('filterActiveUserIds: chỉ giữ người đang hoạt động, khử trùng, không phân biệt hoa thường, id lạ bị loại', async () => {
  const { models, mkUser } = await setup();
  const a = await mkUser('customer');
  const off = await mkUser('customer', { status: 'disabled' });
  assert.deepEqual(await models.notifications.filterActiveUserIds([a, a.toUpperCase(), off, crypto.randomUUID(), null, '']), [a]);
  assert.deepEqual(await models.notifications.filterActiveUserIds([]), []);
  assert.deepEqual(await models.notifications.filterActiveUserIds(null), []);
});
