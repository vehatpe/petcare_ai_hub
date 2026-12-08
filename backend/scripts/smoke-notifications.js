'use strict';
/**
 * F6-A smoke trên SQL Server THẬT: nền tảng thông báo trong ứng dụng (migration 022, model, service, API).
 * Cách chạy: node backend/scripts/smoke-notifications.js   (cần migration 022: node backend/scripts/migrate.js --seed)
 * Thoát != 0 khi một bước lỗi, khi dọn dẹp lỗi hoặc khi baseline Users/Providers/Services/Bookings/Notifications lệch.
 * F6-C: bổ sung luồng nghiệp vụ thật (đặt lịch, liên kết bác sĩ, lịch vắng) sau bước "k".
 * Không kiểm đường đăng ký/gia hạn CCHN (sẽ tạo thông báo cho MỌI admin thật trên DB dev, không dọn được an toàn).
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const sql = require('mssql');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');
const { todayInTz, addDays } = require('../src/utils/time');
const { completeVetProfile, deleteVetDocs } = require('./lib/vet-doc-fixture');

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.Users) AS u, (SELECT COUNT(*) FROM dbo.Providers) AS p,
           (SELECT COUNT(*) FROM dbo.Services) AS s, (SELECT COUNT(*) FROM dbo.Bookings) AS b,
           (SELECT COUNT(*) FROM dbo.Vet_Facilities) AS vf, (SELECT COUNT(*) FROM dbo.Notifications) AS n,
           (SELECT COUNT(*) FROM dbo.AuditLog) AS al, (SELECT COUNT(*) FROM dbo.Pets) AS pets,
           (SELECT COUNT(*) FROM dbo.Vet_Absences) AS abs, (SELECT COUNT(*) FROM dbo.Vet_Documents) AS vdocs`);
  return r.recordset[0];
}

async function run() {
  console.log('=== PETCARE AI HUB F6-A NOTIFICATIONS SMOKE (REAL SQL SERVER) ===');
  const config = loadConfig();
  assert.notEqual(config.nodeEnv, 'production', 'smoke dùng loại thông báo thử, không chạy với NODE_ENV=production');
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const svc = app.app_services.notificationService;
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  const pool = await new sql.ConnectionPool({
    server: config.db.server, port: config.db.port, user: config.db.user, password: config.db.password, database: config.db.database,
    options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();
  const q = (text, inputs) => {
    const r = pool.request();
    for (const [k, [t, v]] of Object.entries(inputs || {})) r.input(k, t, v);
    return r.query(text);
  };
  const baseline = await getCounts(pool);
  console.log(`Baseline: ${JSON.stringify(baseline)}`);

  let failed = 0;
  async function step(name, fn) {
    try {
      const detail = await fn();
      console.log(`[PASS] ${name}${detail ? ' - ' + detail : ''}`);
    } catch (e) {
      failed++;
      console.error(`[FAIL] ${name} - ${e.message}`);
    }
  }
  async function api(method, p, { token, body } = {}) {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json, data: json.data };
  }
  const rowsOf = async (userId) => (await q('SELECT NotificationId, IsRead, ReadAt, DedupeKey FROM dbo.Notifications WHERE UserId = @u', { u: [sql.UniqueIdentifier, userId] })).recordset;
  const rawInsert = (userId, { link = null, dedupe = null, createdAt = null, type = 'system.test' } = {}) => q(
    `INSERT INTO dbo.Notifications (UserId, Type, Title, LinkUrl, DedupeKey, CreatedAt)
     VALUES (@u, @t, N'Smoke thông báo', @l, @d, COALESCE(@c, SYSUTCDATETIME()))`,
    { u: [sql.UniqueIdentifier, userId], t: [sql.VarChar(50), type], l: [sql.VarChar(300), link], d: [sql.VarChar(120), dedupe], c: [sql.DateTime2(3), createdAt] });

  const today = todayInTz(new Date(), config.timezone);
  const day = (n) => addDays(today, n);
  const tag = Date.now();
  const suffix = String(tag).slice(-6);
  const pA = `smoke-nt-a-${tag}`;
  const pw = 'SmokePass123!';
  const mkU = (k, role, pid, n, { lic, status = 'active' } = {}) => ({ id: crypto.randomUUID(), email: `smoke_nt_${k}_${tag}@example.com`, phone: `0${n}${suffix}`, role, pid, status, name: `Smoke NT ${k}`, lic: lic ? `${lic}${suffix}` : null, exp: lic ? day(500) : null });
  const users = {
    cust1: mkU('cust1', 'customer', null, 971), cust2: mkU('cust2', 'customer', null, 972),
    admin: mkU('admin', 'admin', null, 973), provA: mkU('provA', 'provider', pA, 974),
    provOff: mkU('provOff', 'provider', pA, 975, { status: 'disabled' }),
    vetAct: mkU('vetAct', 'vet', null, 976, { lic: 'SMKNT1' }), vetPend: mkU('vetPend', 'vet', null, 977, { lic: 'SMKNT2' }),
    ghostCascade: mkU('ghost', 'customer', null, 978),
    vetReq: mkU('vetReq', 'vet', null, 979, { lic: 'SMKNT3' })
  };
  const svcId = `smoke-nt-svc-${tag}`;
  const petIds = { cust1: crypto.randomUUID(), cust2: crypto.randomUUID() };
  const seededIds = Object.values(users).map((u) => u.id);
  const tok = {};
  const login = async (email) => (await api('POST', '/auth/login', { body: { identifier: email, password: pw } })).data?.token;
  const U = (k) => users[k].id;

  try {
    await step('a. Migration 022: bảng, 3 chỉ mục đúng khóa/bộ lọc, CHECK LinkUrl, FK CASCADE', async () => {
      assert.equal((await q(`SELECT 1 AS x FROM sys.tables WHERE name = 'Notifications'`)).recordset.length, 1, 'thiếu bảng Notifications');
      const idx = (await q(`SELECT name, is_unique, has_filter, filter_definition FROM sys.indexes
        WHERE object_id = OBJECT_ID('dbo.Notifications') AND name IN ('IX_Notifications_User_Created', 'IX_Notifications_User_Unread', 'UX_Notifications_User_Dedupe')`)).recordset;
      assert.equal(idx.length, 3, `thiếu chỉ mục: có ${idx.map((i) => i.name).join(',')}`);
      const byName = Object.fromEntries(idx.map((i) => [i.name, i]));
      assert.equal(byName.IX_Notifications_User_Unread.has_filter, true);
      assert.match(byName.IX_Notifications_User_Unread.filter_definition, /IsRead/i);
      assert.equal(byName.UX_Notifications_User_Dedupe.is_unique, true);
      assert.equal(byName.UX_Notifications_User_Dedupe.has_filter, true);
      assert.match(byName.UX_Notifications_User_Dedupe.filter_definition, /DedupeKey/i);
      const cols = (await q(`SELECT c.name, ic.is_descending_key AS d FROM sys.index_columns ic
        JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
        WHERE ic.object_id = OBJECT_ID('dbo.Notifications') AND ic.key_ordinal > 0
          AND ic.index_id = (SELECT index_id FROM sys.indexes WHERE name = 'IX_Notifications_User_Created' AND object_id = OBJECT_ID('dbo.Notifications'))
        ORDER BY ic.key_ordinal`)).recordset;
      assert.deepEqual(cols.map((c) => `${c.name}:${c.d ? 'desc' : 'asc'}`), ['UserId:asc', 'CreatedAt:desc', 'NotificationId:desc']);
      assert.equal((await q(`SELECT 1 AS x FROM sys.check_constraints WHERE name = 'CK_Notifications_LinkUrl'`)).recordset.length, 1, 'thiếu CK_Notifications_LinkUrl');
      assert.equal((await q(`SELECT 1 AS x FROM sys.foreign_keys WHERE name = 'FK_Notifications_Users' AND delete_referential_action = 1`)).recordset.length, 1, 'FK_Notifications_Users phải CASCADE');
    });

    const pwHash = bcrypt.hashSync(pw, 10);
    await q(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsSample, IsActive) VALUES (@a, N'Smoke NT A', 'clinic', N'Q1', 0, 1)`, { a: [sql.VarChar(50), pA] });
    for (const u of Object.values(users)) {
      await q(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword, OrgLicenseNo, OrgLicenseExpiresOn)
               VALUES (@id, @e, @ph, @h, @n, @r, @st, @p, 0, @l, @x)`, {
        id: [sql.UniqueIdentifier, u.id], e: [sql.VarChar(120), u.email], ph: [sql.VarChar(20), u.phone], h: [sql.VarChar(200), pwHash],
        n: [sql.NVarChar(100), u.name], r: [sql.VarChar(20), u.role], st: [sql.VarChar(10), u.status], p: [sql.VarChar(50), u.pid],
        l: [sql.VarChar(50), u.lic], x: [sql.Date, u.exp]
      });
    }
    await q(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsActive)
             VALUES (@id, @p, 'medical', N'Khám & điều trị', N'Khám Smoke', 100000, N'lần', 5, 1)`, { id: [sql.VarChar(50), svcId], p: [sql.VarChar(50), pA] });
    for (const k of ['cust1', 'cust2']) {
      await q(`INSERT INTO dbo.Pets (PetId, OwnerId, Name, Species, Breed, Sex, BirthDate) VALUES (@p, @o, N'Smoke Pet', 'dog', N'Poodle', 'male', '2024-01-15')`,
        { p: [sql.UniqueIdentifier, petIds[k]], o: [sql.UniqueIdentifier, U(k)] });
    }
    await completeVetProfile(q, U('vetReq'));
    await q(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt) VALUES (@v, @p, 'active', SYSUTCDATETIME())`, { v: [sql.UniqueIdentifier, U('vetAct')], p: [sql.VarChar(50), pA] });
    await q(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status) VALUES (@v, @p, 'pending')`, { v: [sql.UniqueIdentifier, U('vetPend')], p: [sql.VarChar(50), pA] });
    for (const k of ['cust1', 'cust2', 'admin', 'provA', 'vetAct', 'vetReq']) tok[k] = await login(users[k].email);
    assert.ok(Object.values(tok).every(Boolean), 'đăng nhập seed thất bại');

    await step('b. CHECK LinkUrl: http(s)://, //, javascript:, khoảng trắng, dấu nháy bị SQL Server từ chối; đường dẫn nội bộ được nhận', async () => {
      for (const bad of ['https://evil.com', 'http://evil.com/x.html', '//evil.com', '//evil.com/x.html', 'javascript:alert(1)', 'data:text/html,x', '/a b', '/a"b', 'a\\b.html', 'khong-co-gach-va-khong-html']) {
        await assert.rejects(() => rawInsert(U('cust1'), { link: bad }), /CK_Notifications_LinkUrl/, `phải từ chối: ${bad}`);
      }
      for (const good of ['/pages/booking.html', 'booking.html?id=1&x=2', 'customer-dashboard.html?booking=3f2a9c1e#top', '/ai-assistant.html?session=abc-123']) {
        await rawInsert(U('cust1'), { link: good });
      }
      await q('DELETE FROM dbo.Notifications WHERE UserId = @u', { u: [sql.UniqueIdentifier, U('cust1')] });
    });

    await step('c. Dedupe thật: chèn 2 lần cùng DedupeKey qua model → 1 dòng; unique lọc chặn chèn thẳng; NULL không bị coi là trùng; khác người thì được', async () => {
      const base = { userId: U('cust1'), type: 'system.test', title: 'Smoke dedupe' };
      assert.deepEqual(await models.notifications.insert({ ...base, dedupeKey: 'smoke:k1' }).then((r) => r.inserted), true);
      assert.equal((await models.notifications.insert({ ...base, dedupeKey: 'smoke:k1' })).inserted, false);
      assert.equal((await rowsOf(U('cust1'))).length, 1);
      await assert.rejects(() => rawInsert(U('cust1'), { dedupe: 'smoke:k1' }), /UX_Notifications_User_Dedupe/);
      assert.equal((await models.notifications.insert({ ...base, userId: U('cust2'), dedupeKey: 'smoke:k1' })).inserted, true);
      await models.notifications.insert({ ...base });
      await models.notifications.insert({ ...base });
      assert.equal((await rowsOf(U('cust1'))).length, 3, '1 có khóa + 2 không khóa');
      await q('DELETE FROM dbo.Notifications WHERE UserId IN (@a, @b)', { a: [sql.UniqueIdentifier, U('cust1')], b: [sql.UniqueIdentifier, U('cust2')] });
    });

    await step('c2. Tranh chấp: 8 lần chèn ĐỒNG THỜI cùng (UserId, DedupeKey) → đúng 1 dòng và không lần nào ném lỗi', async () => {
      const results = await Promise.all(Array.from({ length: 8 }, () => models.notifications.insert({ userId: U('cust1'), type: 'system.test', title: 'Smoke race', dedupeKey: 'smoke:race' })));
      assert.equal(results.filter((r) => r.inserted).length, 1);
      assert.equal((await rowsOf(U('cust1'))).length, 1);
      await q('DELETE FROM dbo.Notifications WHERE UserId = @u', { u: [sql.UniqueIdentifier, U('cust1')] });
    });

    await step('d. Keyset: trang 3 dòng khớp ĐÚNG thứ tự ORDER BY CreatedAt DESC, NotificationId DESC của SQL, không trùng, không sót (kể cả cùng CreatedAt)', async () => {
      const t0 = Date.now() - 600000;
      const rows = Array.from({ length: 8 }, (_, i) => ({ userId: U('cust1'), type: 'system.test', title: `Smoke keyset ${i}`, createdAt: new Date(t0 + (i < 4 ? 0 : i) * 1000) }));
      assert.equal(await models.notifications.insertMany(rows), 8);
      const expected = (await q('SELECT NotificationId FROM dbo.Notifications WHERE UserId = @u ORDER BY CreatedAt DESC, NotificationId DESC', { u: [sql.UniqueIdentifier, U('cust1')] })).recordset.map((r) => String(r.NotificationId).toLowerCase());
      const seen = [];
      let before = null;
      let pages = 0;
      do {
        const page = await models.notifications.listByUser(U('cust1'), { limit: 3, before });
        seen.push(...page.items.map((i) => i.id));
        before = page.nextCursor;
        pages += 1;
      } while (before && pages < 10);
      assert.equal(pages, 3);
      assert.deepEqual(seen, expected);
      assert.equal((await models.notifications.listByUser(U('cust1'), { limit: 1000 })).items.length, 8);
      assert.equal((await models.notifications.listByUser(U('cust2'), { limit: 50 })).items.length, 0, 'người khác không thấy');
    });

    await step('e. markRead: sai chủ → 0 dòng và dòng không đổi; đúng chủ → 1; gọi lại vẫn 1 và giữ ReadAt đầu; unreadOnly + countUnread + markAllRead đúng', async () => {
      const [first] = (await models.notifications.listByUser(U('cust1'), { limit: 1 })).items;
      assert.equal(await models.notifications.markRead(U('cust2'), first.id), 0);
      assert.equal((await rowsOf(U('cust1'))).find((r) => String(r.NotificationId).toLowerCase() === first.id).IsRead, false);
      assert.equal(await models.notifications.markRead(U('cust1'), first.id, new Date()), 1);
      const readAt1 = (await rowsOf(U('cust1'))).find((r) => String(r.NotificationId).toLowerCase() === first.id).ReadAt;
      assert.ok(readAt1);
      assert.equal(await models.notifications.markRead(U('cust1'), first.id, new Date(Date.now() + 60000)), 1);
      assert.equal(+(await rowsOf(U('cust1'))).find((r) => String(r.NotificationId).toLowerCase() === first.id).ReadAt, +readAt1, 'ReadAt giữ lần đọc đầu');
      assert.equal(await models.notifications.markRead(U('cust1'), crypto.randomUUID()), 0);
      assert.equal(await models.notifications.countUnread(U('cust1')), 7);
      assert.equal((await models.notifications.listByUser(U('cust1'), { limit: 50, unreadOnly: true })).items.length, 7);
      await models.notifications.insert({ userId: U('cust2'), type: 'system.test', title: 'Smoke của cust2' });
      assert.equal(await models.notifications.markAllRead(U('cust1')), 7);
      assert.equal(await models.notifications.countUnread(U('cust1')), 0);
      assert.equal(await models.notifications.countUnread(U('cust2')), 1, 'markAllRead không chạm người khác');
      assert.equal(await models.notifications.markAllRead(U('cust1')), 0);
    });

    await step('f. purgeOld: xóa đã đọc cũ hơn mốc + mọi thông báo cũ hơn mốc; dòng mới và chưa đọc còn nguyên', async () => {
      const ago = (d) => new Date(Date.now() - d * 86400000);
      const mk = (title, createdAt) => ({ userId: U('cust2'), type: 'system.test', title, createdAt });
      await models.notifications.insertMany([mk('old-read', ago(100)), mk('old-unread', ago(100)), mk('ancient', ago(200)), mk('fresh', ago(1))]);
      const rows = (await q('SELECT NotificationId, Title FROM dbo.Notifications WHERE UserId = @u', { u: [sql.UniqueIdentifier, U('cust2')] })).recordset;
      const oldRead = rows.find((r) => r.Title === 'old-read');
      await models.notifications.markRead(U('cust2'), String(oldRead.NotificationId).toLowerCase());
      assert.equal(await models.notifications.purgeOld({}), 0);
      assert.equal(await models.notifications.purgeOld({ readBefore: ago(90), anyBefore: ago(180) }), 2);
      const left = (await q('SELECT Title FROM dbo.Notifications WHERE UserId = @u', { u: [sql.UniqueIdentifier, U('cust2')] })).recordset.map((r) => r.Title).sort();
      assert.deepEqual(left, ['Smoke của cust2', 'fresh', 'old-unread'].sort());
    });

    await step('g. listUserIdsByRole / listUserIdsByProvider trên SQL thật: chỉ người đang hoạt động, vet theo liên kết active', async () => {
      const admins = await models.notifications.listUserIdsByRole('admin');
      assert.ok(admins.includes(U('admin')));
      assert.deepEqual(await models.notifications.listUserIdsByRole('khong-co'), []);
      assert.deepEqual(await models.notifications.listUserIdsByProvider(pA, ['provider']), [U('provA')], 'provider bị khóa không được trả');
      assert.deepEqual(await models.notifications.listUserIdsByProvider(pA, ['vet']), [U('vetAct')], 'vet chờ duyệt không được trả');
      assert.deepEqual((await models.notifications.listUserIdsByProvider(pA, ['provider', 'vet'])).sort(), [U('provA'), U('vetAct')].sort());
      assert.deepEqual(await models.notifications.listUserIdsByProvider(pA, ['hacker']), []);
    });

    await step('h. Service.notify trên DB thật: nội dung dựng đúng, excludeUserId, người nhận lỗi (FK) không chặn người còn lại và KHÔNG ném', async () => {
      await q('DELETE FROM dbo.Notifications WHERE UserId IN (@a, @b)', { a: [sql.UniqueIdentifier, U('cust1')], b: [sql.UniqueIdentifier, U('cust2')] });
      const params = { bookingId: crypto.randomUUID(), serviceName: 'Khám tổng quát', providerName: 'Smoke NT A', dateText: '15/06/2026', timeText: '09:30' };
      assert.deepEqual(await svc.notify(U('cust1'), { type: 'system.test_booking', params, dedupeKey: `smoke:${tag}:bk` }), { created: 1 });
      assert.deepEqual(await svc.notify(U('cust1'), { type: 'system.test_booking', params, dedupeKey: `smoke:${tag}:bk` }), { created: 0 }, 'trùng dedupe');
      const [n] = (await models.notifications.listByUser(U('cust1'), { limit: 5 })).items;
      assert.equal(n.entityType, 'booking');
      assert.equal(n.entityId, params.bookingId);
      assert.equal(n.linkUrl, `customer-dashboard.html?booking=${params.bookingId}`);
      assert.match(n.title, /Khám tổng quát/, 'chữ tiếng Việt phải còn nguyên dấu');
      assert.deepEqual(await svc.notify([U('cust1'), U('cust2')], { type: 'system.test' }, { excludeUserId: U('cust1') }), { created: 1 });
      assert.deepEqual(await svc.notify([crypto.randomUUID(), U('cust2')], { type: 'system.test' }), { created: 1 }, 'user không tồn tại bị bỏ qua, user thật vẫn nhận');
      assert.deepEqual(await svc.notify(U('cust2'), { type: 'khong.ton.tai' }), { created: 0 });
      assert.deepEqual(await svc.notify(U('cust2'), { type: 'system.test', params: { note: 'ghi chú tự do' } }), { created: 0 });
    });

    await step('i. notify trong transaction: nghiệp vụ gốc lỗi → thông báo cùng bị hoàn tác; commit → còn', async () => {
      const before = (await rowsOf(U('cust1'))).length;
      await assert.rejects(() => models.transaction(async (tx) => {
        assert.deepEqual(await svc.notify(U('cust1'), { type: 'system.test' }, { tx }), { created: 1 });
        throw new Error('rollback-smoke');
      }), /rollback-smoke/);
      assert.equal((await rowsOf(U('cust1'))).length, before);
      await models.transaction(async (tx) => { await svc.notify(U('cust1'), { type: 'system.test' }, { tx }); });
      assert.equal((await rowsOf(U('cust1'))).length, before + 1);
    });

    await step('j. API thật: 401, danh sách + unread-count + read + read-all, chéo user 404 giống id không tồn tại, id sai 422, limit chặn ở 50', async () => {
      for (const [m, p] of [['GET', '/notifications'], ['GET', '/notifications/unread-count'], ['POST', '/notifications/read-all']]) assert.equal((await api(m, p)).status, 401, p);
      const list = await api('GET', '/notifications', { token: tok.cust1 });
      assert.equal(list.status, 200);
      assert.ok(list.data.items.length >= 2);
      const unread = await api('GET', '/notifications/unread-count', { token: tok.cust1 });
      assert.equal(unread.data.count, list.data.items.filter((i) => !i.isRead).length);
      const target = list.data.items.find((i) => !i.isRead);
      const cross = await api('POST', `/notifications/${target.id}/read`, { token: tok.cust2 });
      const missing = await api('POST', `/notifications/${crypto.randomUUID()}/read`, { token: tok.cust2 });
      assert.equal(cross.status, 404);
      assert.deepEqual(cross.body, missing.body);
      assert.equal((await api('POST', '/notifications/khong-phai-guid/read', { token: tok.cust1 })).status, 422);
      assert.equal((await api('GET', '/notifications?limit=abc', { token: tok.cust1 })).status, 422);
      assert.equal((await api('GET', '/notifications?limit=9999', { token: tok.cust1 })).body.meta.limit, 50);
      const mine = await api('POST', `/notifications/${target.id}/read`, { token: tok.cust1 });
      assert.equal(mine.status, 200);
      assert.equal(mine.data.isRead, true);
      const all = await api('POST', '/notifications/read-all', { token: tok.cust1 });
      assert.equal(all.status, 200);
      assert.equal(all.data.unreadCount, 0);
      for (const k of ['admin', 'provA', 'vetAct']) assert.equal((await api('GET', '/notifications', { token: tok[k] })).status, 200, `vai trò ${users[k].role}`);
    });

    await step('k. CASCADE: xóa tài khoản thì thông báo của tài khoản đó mất, của người khác còn nguyên', async () => {
      await models.notifications.insertMany([{ userId: U('ghostCascade'), type: 'system.test', title: 'Smoke cascade 1' }, { userId: U('ghostCascade'), type: 'system.test', title: 'Smoke cascade 2' }]);
      assert.equal((await rowsOf(U('ghostCascade'))).length, 2);
      const othersBefore = (await rowsOf(U('cust1'))).length;
      await q('DELETE FROM dbo.AuditLog WHERE ActorUserId = @u OR TargetId = @t', { u: [sql.UniqueIdentifier, U('ghostCascade')], t: [sql.VarChar(50), U('ghostCascade')] });
      await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, U('ghostCascade')] });
      assert.equal((await rowsOf(U('ghostCascade'))).length, 0);
      assert.equal((await rowsOf(U('cust1'))).length, othersBefore);
    });


    const inboxOf = async (userId, type) => (await q('SELECT NotificationId, Type, Title, Body, IsRead, DedupeKey FROM dbo.Notifications WHERE UserId = @u' + (type ? ' AND Type = @t' : ''), {
      u: [sql.UniqueIdentifier, userId], ...(type ? { t: [sql.VarChar(50), type] } : {})
    })).recordset;
    const wipeInboxes = async () => {
      for (const k of ['cust1', 'cust2', 'provA', 'vetAct', 'vetReq', 'admin']) await q('DELETE FROM dbo.Notifications WHERE UserId = @u', { u: [sql.UniqueIdentifier, U(k)] });
    };
    const unreadOf = async (k) => (await api('GET', '/notifications/unread-count', { token: tok[k] })).data.count;
    const bookDay = addDays(today, 3);
    const ids = {};

    await step('l. Luồng đặt lịch thật: đặt lịch → provider 1 thông báo created chưa đọc; xác nhận → khách có confirmed; bấm lại vẫn 1; chéo user 404; read & read-all đúng', async () => {
      await wipeInboxes();
      const b1 = await api('POST', '/bookings', { token: tok.cust1, body: { petId: petIds.cust1, serviceId: svcId, date: bookDay, time: '08:30' } });
      assert.equal(b1.status, 201, JSON.stringify(b1.body));
      ids.b1 = b1.data.id;
      const created = await inboxOf(U('provA'), 'booking.created');
      assert.equal(created.length, 1);
      assert.equal(created[0].IsRead, false);
      assert.equal(await unreadOf('provA'), 1);
      assert.equal((await inboxOf(U('provOff'))).length, 0, 'provider bị khóa không nhận');
      assert.equal((await inboxOf(U('cust1'))).length, 0, 'khách tự đặt không tự nhận');

      assert.equal((await api('PATCH', `/bookings/${ids.b1}/confirm`, { token: tok.provA })).status, 200);
      assert.equal((await inboxOf(U('cust1'), 'booking.confirmed')).length, 1);
      assert.equal((await inboxOf(U('provA'), 'booking.confirmed')).length, 0, 'provider thực hiện không tự nhận');
      assert.equal((await api('PATCH', `/bookings/${ids.b1}/confirm`, { token: tok.provA })).status, 409);
      assert.equal((await inboxOf(U('cust1'), 'booking.confirmed')).length, 1, 'bấm lần hai vẫn 1');
      assert.equal((await inboxOf(U('provA'), 'booking.created')).length, 1);

      const mine = (await inboxOf(U('cust1'), 'booking.confirmed'))[0];
      const nid = String(mine.NotificationId).toLowerCase();
      const cross = await api('POST', `/notifications/${nid}/read`, { token: tok.cust2 });
      assert.equal(cross.status, 404);
      assert.equal((await inboxOf(U('cust1'), 'booking.confirmed'))[0].IsRead, false, 'thông báo của A không đổi sau thao tác của B');
      assert.equal(await unreadOf('cust1'), 1);
      const read = await api('POST', `/notifications/${nid}/read`, { token: tok.cust1 });
      assert.equal(read.status, 200);
      assert.equal(read.data.unreadCount, 0);
      assert.equal(await unreadOf('cust1'), 0);

      const b2 = await api('POST', '/bookings', { token: tok.cust1, body: { petId: petIds.cust1, serviceId: svcId, date: bookDay, time: '14:00' } });
      assert.equal(b2.status, 201, JSON.stringify(b2.body));
      ids.b2 = b2.data.id;
      assert.equal(await unreadOf('provA'), 2);
      await api('PATCH', `/bookings/${ids.b2}/confirm`, { token: tok.provA });
      assert.equal(await unreadOf('cust1'), 1);
      const all = await api('POST', '/notifications/read-all', { token: tok.provA });
      assert.equal(all.status, 200);
      assert.equal(all.data.unreadCount, 0);
      assert.equal(await unreadOf('provA'), 0);
      assert.equal(await unreadOf('cust1'), 1, 'read-all của provider không chạm khách');
    });

    await step('m. Liên kết bác sĩ thật: vet xin liên kết → provider nhận vetlink.requested; provider duyệt → vet nhận vetlink.approved; xin lại 409 không phát', async () => {
      await wipeInboxes();
      const req = await api('POST', '/vet/facilities/requests', { token: tok.vetReq, body: { providerId: pA } });
      assert.equal(req.status, 201, JSON.stringify(req.body));
      const r = await inboxOf(U('provA'), 'vetlink.requested');
      assert.equal(r.length, 1);
      assert.equal(r[0].IsRead, false);
      assert.match(r[0].Body, /Smoke NT vetReq/);
      assert.equal((await inboxOf(U('vetReq'))).length, 0, 'bác sĩ không tự nhận');
      assert.equal((await api('POST', '/vet/facilities/requests', { token: tok.vetReq, body: { providerId: pA } })).status, 409);
      assert.equal((await inboxOf(U('provA'), 'vetlink.requested')).length, 1);
      const ap = await api('POST', `/provider/vet-links/${U('vetReq')}/approve`, { token: tok.provA });
      assert.equal(ap.status, 200, JSON.stringify(ap.body));
      assert.equal((await inboxOf(U('vetReq'), 'vetlink.approved')).length, 1);
      assert.equal((await api('POST', `/provider/vet-links/${U('vetReq')}/approve`, { token: tok.provA })).status, 409);
      assert.equal((await inboxOf(U('vetReq'), 'vetlink.approved')).length, 1);
    });

    await step('n. Lịch vắng thật: bác sĩ vắng → khách có 2 lịch nhận ĐÚNG 1 thông báo, cơ sở 1 thông báo, khách khác không nhận, không lộ lý do, không tự hủy lịch', async () => {
      for (const b of [ids.b1, ids.b2]) {
        const a = await api('PATCH', `/bookings/${b}/vet`, { token: tok.provA, body: { vetId: U('vetAct') } });
        assert.equal(a.status, 200, JSON.stringify(a.body));
      }
      assert.equal((await inboxOf(U('vetAct'), 'booking.vet_assigned')).length, 2, 'bác sĩ nhận thông báo được giao lịch');
      await wipeInboxes();
      const none = await api('POST', '/vet/absences', { token: tok.vetAct, body: { from: addDays(today, 10), to: addDays(today, 10), mode: 'closed' } });
      assert.equal(none.status, 201, JSON.stringify(none.body));
      assert.equal((await inboxOf(U('cust1'))).length + (await inboxOf(U('provA'))).length, 0, 'không có lịch bị ảnh hưởng thì không thông báo');
      await q('DELETE FROM dbo.Vet_AbsenceSlots WHERE AbsenceId = @a', { a: [sql.UniqueIdentifier, none.data.id] }).catch(() => {});
      await q('DELETE FROM dbo.Vet_Absences WHERE AbsenceId = @a', { a: [sql.UniqueIdentifier, none.data.id] });

      const abs = await api('POST', '/vet/absences', { token: tok.vetAct, body: { from: bookDay, to: bookDay, mode: 'closed', reason: 'SMOKE-SECRET-REASON' } });
      assert.equal(abs.status, 201, JSON.stringify(abs.body));
      assert.equal(abs.data.affectedBookings, 2);
      const c1 = await inboxOf(U('cust1'), 'schedule.absence_affected');
      assert.equal(c1.length, 1, 'hai lịch cùng một khách → một thông báo');
      assert.match(c1[0].Body, /08:30/);
      assert.match(c1[0].Body, /14:00/);
      assert.equal((await inboxOf(U('provA'), 'schedule.absence_affected')).length, 1);
      assert.equal((await inboxOf(U('cust2'))).length, 0);
      assert.equal((await inboxOf(U('vetAct'), 'schedule.absence_affected')).length, 0, 'bác sĩ thực hiện không nhận');
      const leaked = await q(`SELECT COUNT(*) AS n FROM dbo.Notifications WHERE Title LIKE N'%SMOKE-SECRET%' OR Body LIKE N'%SMOKE-SECRET%'`);
      assert.equal(leaked.recordset[0].n, 0, 'lý do vắng không được vào thông báo');
      const st = await q('SELECT Status FROM dbo.Bookings WHERE BookingId IN (@a, @b)', { a: [sql.UniqueIdentifier, ids.b1], b: [sql.UniqueIdentifier, ids.b2] });
      assert.ok(st.recordset.every((r) => r.Status === 'confirmed'), 'không tự hủy lịch');
      const mineApi = await api('GET', '/notifications?unread=1', { token: tok.cust1 });
      assert.equal(mineApi.status, 200);
      assert.ok(mineApi.data.items.some((i) => i.type === 'schedule.absence_affected' && /^customer-dashboard\.html/.test(i.linkUrl)));
    });

    await step('o. Phân trang keyset qua 120 thông báo bằng API (limit=50): 50+50+20, không trùng, không sót, đúng thứ tự SQL', async () => {
      await wipeInboxes();
      const t0 = Date.now() - 3600000;
      const rows = Array.from({ length: 120 }, (_, i) => ({ userId: U('cust2'), type: 'system.test', title: `Smoke trang ${i}`, createdAt: new Date(t0 + Math.floor(i / 3) * 1000) }));
      assert.equal(await models.notifications.insertMany(rows), 120);
      const expected = (await q('SELECT NotificationId FROM dbo.Notifications WHERE UserId = @u ORDER BY CreatedAt DESC, NotificationId DESC', { u: [sql.UniqueIdentifier, U('cust2')] })).recordset.map((r) => String(r.NotificationId).toLowerCase());
      const seen = [];
      const sizes = [];
      let before = '';
      let guard = 0;
      do {
        const res = await api('GET', `/notifications?limit=50${before ? `&before=${before}` : ''}`, { token: tok.cust2 });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        sizes.push(res.data.items.length);
        seen.push(...res.data.items.map((i) => i.id));
        before = res.data.nextCursor || '';
        guard += 1;
      } while (before && guard < 10);
      assert.deepEqual(sizes, [50, 50, 20]);
      assert.equal(new Set(seen).size, 120);
      assert.deepEqual(seen, expected);
      assert.equal(await unreadOf('cust2'), 120);
    });
  } finally {
    let cleanupFailed = false;
    try {
      for (const uid of seededIds) {
        await q('DELETE FROM dbo.Notifications WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.AuditLog WHERE ActorUserId = @u OR TargetId = @t', { u: [sql.UniqueIdentifier, uid], t: [sql.VarChar(50), uid] });
        await q('DELETE FROM dbo.Vet_AbsenceSlots WHERE AbsenceId IN (SELECT AbsenceId FROM dbo.Vet_Absences WHERE VetId = @u)', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Vet_Absences WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Bookings WHERE UserId = @u OR VetId = @u OR PreferredVetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Pets WHERE OwnerId = @u', { u: [sql.UniqueIdentifier, uid] });
        await deleteVetDocs(q, uid);
        await q('DELETE FROM dbo.Vet_Facilities WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      await q('DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @p', { p: [sql.VarChar(50), pA] });
      await q('DELETE FROM dbo.Bookings WHERE ProviderId = @p', { p: [sql.VarChar(50), pA] });
      await q('DELETE FROM dbo.Services WHERE ProviderId = @p', { p: [sql.VarChar(50), pA] });
      for (const uid of seededIds) await q('UPDATE dbo.Users SET ApprovedBy = NULL WHERE ApprovedBy = @u', { u: [sql.UniqueIdentifier, uid] });
      for (const uid of seededIds) await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
      await q('DELETE FROM dbo.Providers WHERE ProviderId = @p', { p: [sql.VarChar(50), pA] });
      const after = await getCounts(pool);
      if (!['u', 'p', 's', 'b', 'vf', 'n', 'al', 'pets', 'abs', 'vdocs'].every((k) => after[k] === baseline[k])) {
        failed++;
        console.error(`[FAIL] Baseline lệch: ${JSON.stringify(baseline)} -> ${JSON.stringify(after)}`);
      } else {
        console.log(`[PASS] Baseline khôi phục: ${JSON.stringify(after)}`);
      }
    } catch (e) {
      cleanupFailed = true;
      console.error('[CLEANUP ERROR]', e.message);
    }
    await pool.close();
    if (appPool && typeof appPool.close === 'function') await appPool.close();
    await new Promise((r) => server.close(r));
    if (failed > 0 || cleanupFailed) process.exitCode = 1;
    else console.log('\n=== NOTIFICATIONS SMOKE: ALL PASSED ===');
  }
}

run().catch((e) => { console.error('Fatal error during notifications smoke:', e); process.exitCode = 1; });
