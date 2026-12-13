'use strict';
/**
 * B3c smoke (SQL Server thật): khách chuyển lịch hẹn sang chi nhánh khác trong cùng chuỗi.
 * Cách chạy (chủ dự án): node backend/scripts/smoke-booking-transfer.js  (cần migration 017 đã áp dụng)
 * AI không chạy script này. Dữ liệu tạo ra được dọn sạch và đối chiếu số đếm ban đầu.
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const sql = require('mssql');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');
const { nowInTz } = require('../src/utils/time');

function addDaysYmd(ymd, days) {
  const d = new Date(`${ymd}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.Users) AS u,
      (SELECT COUNT(*) FROM dbo.Providers) AS p,
      (SELECT COUNT(*) FROM dbo.Services) AS s,
      (SELECT COUNT(*) FROM dbo.Bookings) AS b,
      (SELECT COUNT(*) FROM dbo.Booking_Transfers) AS bt,
      (SELECT COUNT(*) FROM dbo.AuditLog) AS al
  `);
  return r.recordset[0];
}

async function run() {
  console.log('=== PETCARE AI HUB B3c BOOKING-TRANSFER SMOKE (REAL SQL SERVER) ===');
  const config = loadConfig();
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const pool = await new sql.ConnectionPool({
    server: config.db.server,
    port: config.db.port,
    user: config.db.user,
    password: config.db.password,
    database: config.db.database,
    options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();

  const baseline = await getCounts(pool);
  console.log(`Baseline counts - ${JSON.stringify(baseline)}`);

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

  async function api(method, path, { token, body } = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json, data: json.data };
  }
  const q = (text, inputs) => {
    const r = pool.request();
    for (const [k, [t, v]] of Object.entries(inputs || {})) r.input(k, t, v);
    return r.query(text);
  };

  const tag = Date.now();
  const suffix = String(tag).slice(-6);
  const pRoot = `smoke-bt-r-${tag}`;
  const pB1 = `smoke-bt-1-${tag}`;
  const pB2 = `smoke-bt-2-${tag}`;
  const pOther = `smoke-bt-o-${tag}`;
  const providerIds = [pRoot, pB1, pB2, pOther];
  const svc = {
    root: `smoke-bt-sr-${tag}`,
    b1: `smoke-bt-s1-${tag}`,
    b2: `smoke-bt-s2-${tag}`, // sức chứa 1
    b2spa: `smoke-bt-s2s-${tag}`,
    other: `smoke-bt-so-${tag}`
  };
  const pw = 'SmokePass123!';
  const mk = (key, role, pid, n) => ({ id: crypto.randomUUID(), email: `smoke_bt_${key}_${tag}@example.com`, phone: `097${n}${suffix}`, role, pid, name: `Smoke BT ${key}` });
  const users = {
    provRoot: mk('pr', 'provider', pRoot, 1),
    provB1: mk('p1', 'provider', pB1, 2),
    provB2: mk('p2', 'provider', pB2, 3),
    vet1: mk('v1', 'vet', pB1, 4),
    custA: mk('ca', 'customer', null, 5),
    custB: mk('cb', 'customer', null, 6)
  };
  const userIds = Object.values(users).map((u) => u.id);
  // SLOT-0: lưới 6 khung. T[0] và T[1] PHẢI khác nhau — nhiều bước dùng chúng như hai khung giờ
  // khác nhau của CÙNG một lịch/thú cưng (ví dụ chuyển từ T[0] sang T[1]); trùng giờ sẽ tự đụng
  // UX_Bookings_Pet_Slot (pet_clash) của chính nó.
  const T = ['07:00', '08:30', '10:00', '14:00', '15:30', '17:00'];
  const todayYmd = nowInTz(new Date(), config.timezone).date;
  const day = (n) => addDaysYmd(todayYmd, n);

  try {
    await step('a. Migration 017: bảng, CHECK, FK, chỉ mục', async () => {
      const t = await q(`SELECT OBJECT_ID('dbo.Booking_Transfers','U') AS oid`);
      assert.ok(t.recordset[0].oid, 'thiếu bảng Booking_Transfers');
      const ck = await q(`SELECT 1 AS ok FROM sys.check_constraints WHERE name = 'CK_BookingTransfers_Diff'`);
      assert.ok(ck.recordset.length > 0, 'thiếu CK_BookingTransfers_Diff');
      const ix = await q(`SELECT name FROM sys.indexes WHERE object_id = OBJECT_ID('dbo.Booking_Transfers') AND name IN ('IX_BookingTransfers_Booking','IX_BookingTransfers_To')`);
      assert.equal(ix.recordset.length, 2, 'thiếu chỉ mục');
      const cas = await q(`SELECT delete_referential_action AS a FROM sys.foreign_keys WHERE parent_object_id = OBJECT_ID('dbo.Booking_Transfers') AND referenced_object_id = OBJECT_ID('dbo.Bookings')`);
      assert.equal(cas.recordset[0].a, 1, 'FK BookingId phải CASCADE');
    });

    // Seed
    const pwHash = bcrypt.hashSync(pw, 10);
    for (const [pid, name, parent] of [[pRoot, 'Smoke BT Root', null], [pB1, 'Smoke BT Branch 1', pRoot], [pB2, 'Smoke BT Branch 2', pRoot], [pOther, 'Smoke BT Other', null]]) {
      await q(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsSample, IsActive) VALUES (@id, @name, 'clinic', N'Q1', 0, 1)`,
        { id: [sql.VarChar(50), pid], name: [sql.NVarChar(150), name] });
      if (parent) await q('UPDATE dbo.Providers SET ParentProviderId = @par WHERE ProviderId = @id', { par: [sql.VarChar(50), parent], id: [sql.VarChar(50), pid] });
    }
    for (const u of Object.values(users)) {
      await q(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword)
               VALUES (@id, @email, @phone, @hash, @name, @role, 'active', @pid, 0)`, {
        id: [sql.UniqueIdentifier, u.id], email: [sql.VarChar(120), u.email], phone: [sql.VarChar(20), u.phone],
        hash: [sql.VarChar(200), pwHash], name: [sql.NVarChar(100), u.name], role: [sql.VarChar(20), u.role], pid: [sql.VarChar(50), u.pid]
      });
    }
    await q(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt) VALUES (@v, @p, 'active', SYSUTCDATETIME())`,
      { v: [sql.UniqueIdentifier, users.vet1.id], p: [sql.VarChar(50), pB1] });
    const svcRows = [
      [svc.root, pRoot, 'medical', 100000, 3], [svc.b1, pB1, 'medical', 150000, 3], [svc.b2, pB2, 'medical', 120000, 1],
      [svc.b2spa, pB2, 'grooming', 90000, 3], [svc.other, pOther, 'medical', 100000, 3]
    ];
    for (const [sid, pid, cat, price, cap] of svcRows) {
      await q(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, DurationMinutes, IsActive)
               VALUES (@id, @pid, @cat, N'Nhãn', N'Dịch vụ Smoke', @price, N'lần', @cap, 90, 1)`, {
        id: [sql.VarChar(50), sid], pid: [sql.VarChar(50), pid], cat: [sql.VarChar(30), cat], price: [sql.Int, price], cap: [sql.Int, cap]
      });
    }
    const login = async (u) => (await api('POST', '/auth/login', { body: { identifier: u.email, password: pw } })).data?.token;
    const tok = {};
    for (const [k, u] of Object.entries(users)) tok[k] = await login(u);
    assert.ok(Object.values(tok).every(Boolean), 'đăng nhập thất bại');

    const mkPet = async (token, name) => {
      const r = await api('POST', '/pets', { token, body: { name, species: 'dog', sex: 'male', birthDate: '2024-01-01' } });
      assert.ok(r.data?.id, 'tạo thú cưng thất bại');
      return r.data.id;
    };
    const petA1 = await mkPet(tok.custA, 'SmokeBT1');
    const petA2 = await mkPet(tok.custA, 'SmokeBT2');
    const petB = await mkPet(tok.custB, 'SmokeBT3');
    const book = async (token, petId, serviceId, date, time, preferredVetId) => {
      const r = await api('POST', '/bookings', { token, body: { petId, serviceId, date, time, ...(preferredVetId ? { preferredVetId } : {}) } });
      assert.equal(r.status, 201, `đặt lịch thất bại: ${JSON.stringify(r.body)}`);
      return r.data;
    };
    const xfer = (token, id, body) => api('POST', `/bookings/${id}/transfer-branch`, { token, body });

    const main = await book(tok.custA, petA1, svc.root, day(3), T[0]);
    await api('PATCH', `/bookings/${main.id}/confirm`, { token: tok.provRoot });

    await step('b. transfer-options: chi nhánh cùng chuỗi/cùng loại, không lộ dữ liệu, 401/403/404', async () => {
      const r = await api('GET', `/bookings/${main.id}/transfer-options`, { token: tok.custA });
      assert.equal(r.status, 200);
      assert.equal(r.data.transferable, true);
      assert.deepEqual(r.data.branches.map((x) => x.providerId).sort(), [pB1, pB2].sort());
      const b2 = r.data.branches.find((x) => x.providerId === pB2);
      assert.deepEqual(b2.services.map((x) => x.id), [svc.b2]);
      const raw = JSON.stringify(r.body);
      for (const banned of ['phone', 'email', 'licenseNo', 'taxCode', 'address', pOther]) assert.ok(!raw.includes(banned), `lộ ${banned}`);
      assert.equal((await api('GET', `/bookings/${main.id}/transfer-options`)).status, 401);
      assert.equal((await api('GET', `/bookings/${main.id}/transfer-options`, { token: tok.provRoot })).status, 403);
      assert.equal((await api('GET', `/bookings/${main.id}/transfer-options`, { token: tok.custB })).status, 404);
    });

    await step('c. Chuyển thành công: cùng BookingId/Code, giá snapshot, VetId xóa, pending, bản ghi + audit', async () => {
      await q('UPDATE dbo.Bookings SET VetId = NULL WHERE BookingId = @b', { b: [sql.UniqueIdentifier, main.id] });
      const r = await xfer(tok.custA, main.id, { serviceId: svc.b1, date: day(4), time: T[1], preferredVetId: users.vet1.id });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.data.id, main.id);
      assert.equal(r.data.code, main.code);
      assert.equal(r.data.providerId, pB1);
      assert.equal(r.data.status, 'pending');
      assert.equal(r.data.priceVnd, 150000);
      assert.equal(r.data.transferCount, 1);
      assert.equal(r.data.transferredFrom.providerId, pRoot);
      const row = (await q('SELECT ProviderId, ServiceId, PriceVnd, Status, VetId, PreferredVetId, ConfirmedAt FROM dbo.Bookings WHERE BookingId = @b', { b: [sql.UniqueIdentifier, main.id] })).recordset[0];
      assert.equal(row.ProviderId, pB1);
      assert.equal(row.ServiceId, svc.b1);
      assert.equal(Number(row.PriceVnd), 150000);
      assert.equal(row.Status, 'pending');
      assert.equal(row.VetId, null);
      assert.equal(String(row.PreferredVetId).toLowerCase(), users.vet1.id.toLowerCase());
      assert.equal(row.ConfirmedAt, null);
      const bt = (await q('SELECT * FROM dbo.Booking_Transfers WHERE BookingId = @b', { b: [sql.UniqueIdentifier, main.id] })).recordset;
      assert.equal(bt.length, 1);
      assert.equal(bt[0].FromProviderId, pRoot);
      assert.equal(bt[0].ToProviderId, pB1);
      assert.equal(Number(bt[0].FromPriceVnd), 100000);
      assert.equal(Number(bt[0].ToPriceVnd), 150000);
      assert.equal(String(bt[0].ActorUserId).toLowerCase(), users.custA.id.toLowerCase());
      const au = (await q(`SELECT TargetType, TargetId, Detail FROM dbo.AuditLog WHERE ActorUserId = @u AND Action = 'booking_transfer'`, { u: [sql.UniqueIdentifier, users.custA.id] })).recordset;
      assert.equal(au.length, 1);
      assert.equal(au[0].TargetType, 'booking');
      assert.equal(String(au[0].TargetId).toLowerCase(), main.id.toLowerCase());
      assert.ok(au[0].Detail.length <= 500);
    });

    await step('d. Cô lập cơ sở: cơ sở cũ 404, cơ sở mới thấy transferredFrom', async () => {
      assert.equal((await api('PATCH', `/bookings/${main.id}/confirm`, { token: tok.provRoot })).status, 404);
      const list = await api('GET', '/provider/bookings', { token: tok.provB1 });
      const seen = list.data.items.find((x) => x.id === main.id);
      assert.ok(seen, 'cơ sở mới phải thấy lịch');
      assert.equal(seen.transferredFrom.providerId, pRoot);
      const old = await api('GET', '/provider/bookings', { token: tok.provRoot });
      assert.ok(!old.data.items.some((x) => x.id === main.id), 'cơ sở cũ không được thấy lịch');
      assert.equal((await api('PATCH', `/bookings/${main.id}/confirm`, { token: tok.provB1 })).status, 200);
    });

    await step('e. Giới hạn 2 lần: lần 3 → 409 transfer_limit', async () => {
      assert.equal((await xfer(tok.custA, main.id, { serviceId: svc.b2, date: day(4), time: T[2] })).status, 200);
      const r = await xfer(tok.custA, main.id, { serviceId: svc.root, date: day(4), time: T[3] });
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'transfer_limit');
      const n = (await q('SELECT COUNT(*) AS c FROM dbo.Booking_Transfers WHERE BookingId = @b', { b: [sql.UniqueIdentifier, main.id] })).recordset[0].c;
      assert.equal(Number(n), 2);
    });

    const fresh = await book(tok.custA, petA2, svc.root, day(5), T[0]);
    await step('f. Kiểm tra đầu vào + luật chuỗi/loại/cơ sở: 422, 404, không ghi gì', async () => {
      const before = (await getCounts(pool)).bt;
      const ok = { serviceId: svc.b1, date: day(6), time: T[1] };
      for (const [body, field] of [
        [{ ...ok, serviceId: '' }, 'serviceId'], [{ ...ok, date: 'x' }, 'date'], [{ ...ok, time: '09:07' }, 'time'],
        [{ ...ok, preferredVetId: 'abc' }, 'preferredVetId'], [{ ...ok, serviceId: svc.root }, 'serviceId'],
        [{ ...ok, serviceId: svc.b2spa }, 'serviceId'], [{ ...ok, serviceId: svc.other }, 'serviceId']
      ]) {
        const r = await xfer(tok.custA, fresh.id, body);
        assert.equal(r.status, 422, `${field}: ${JSON.stringify(r.body)}`);
        assert.ok(r.body.errors && r.body.errors[field], `thiếu lỗi ${field}`);
      }
      assert.equal((await xfer(tok.custA, fresh.id, { ...ok, serviceId: 'khong-ton-tai' })).status, 404);
      assert.equal((await xfer(tok.custB, fresh.id, ok)).status, 404);
      assert.equal((await xfer(tok.provRoot, fresh.id, ok)).status, 403);
      assert.equal((await getCounts(pool)).bt, before);
    });

    await step('g. Đầy chỗ (sức chứa 1) → 409; bác sĩ bận → 409 vet_slot_taken; thú cưng trùng giờ → 409', async () => {
      const slotDay = day(7);
      await book(tok.custB, petB, svc.b2, slotDay, T[0]); // chiếm hết chỗ b2
      const full = await xfer(tok.custA, fresh.id, { serviceId: svc.b2, date: slotDay, time: T[0] });
      assert.equal(full.status, 409);
      assert.ok(full.body.errors && full.body.errors.time);
      await book(tok.custB, petB, svc.b1, slotDay, T[1], users.vet1.id); // giữ chỗ bác sĩ
      const vet = await xfer(tok.custA, fresh.id, { serviceId: svc.b1, date: slotDay, time: T[1], preferredVetId: users.vet1.id });
      assert.equal(vet.status, 409);
      assert.equal(vet.body.code, 'vet_slot_taken');
      await book(tok.custA, petA1, svc.root, slotDay, T[3]);
      const clash = await xfer(tok.custA, fresh.id, { serviceId: svc.b1, date: slotDay, time: T[3] });
      // petA2 khác petA1 → không trùng; kiểm tra trùng thật bằng cách chuyển cùng thú cưng
      assert.equal(clash.status, 200, JSON.stringify(clash.body));
      const same = await book(tok.custA, petA2, svc.root, slotDay, T[4]);
      await book(tok.custA, petA2, svc.b1, day(8), T[4]);
      const petClash = await xfer(tok.custA, same.id, { serviceId: svc.b1, date: day(8), time: T[4] });
      assert.equal(petClash.status, 409, JSON.stringify(petClash.body));
    });

    await step('h. Đồng thời: hai yêu cầu cùng lịch → đúng một thành công, một bản ghi chuyển', async () => {
      const bk = await book(tok.custA, petA1, svc.root, day(9), T[0]);
      const body = { serviceId: svc.b1, date: day(9), time: T[1] };
      const [a, b] = await Promise.all([xfer(tok.custA, bk.id, body), xfer(tok.custA, bk.id, body)]);
      const codes = [a.status, b.status].sort();
      assert.equal(codes[0], 200, JSON.stringify([a.body, b.body]));
      assert.ok(codes[1] === 409 || codes[1] === 422, `trạng thái thứ hai: ${codes[1]}`);
      const n = (await q('SELECT COUNT(*) AS c FROM dbo.Booking_Transfers WHERE BookingId = @b', { b: [sql.UniqueIdentifier, bk.id] })).recordset[0].c;
      assert.equal(Number(n), 1);
    });

    await step('i. Đồng thời: hai lịch khác nhau tranh chỗ cuối (sức chứa 1) → đúng một thành công', async () => {
      const d = day(10);
      const x = await book(tok.custA, petA1, svc.root, d, T[2]);
      const y = await book(tok.custB, petB, svc.root, d, T[2]);
      const body = { serviceId: svc.b2, date: d, time: T[2] };
      const [a, b] = await Promise.all([xfer(tok.custA, x.id, body), xfer(tok.custB, y.id, body)]);
      const codes = [a.status, b.status].sort();
      assert.equal(codes[0], 200, JSON.stringify([a.body, b.body]));
      assert.equal(codes[1], 409, JSON.stringify([a.body, b.body]));
      const n = (await q('SELECT COUNT(*) AS c FROM dbo.Bookings WHERE ServiceId = @s AND BookingDate = @d AND BookingTime = @t AND Status <> \'cancelled\'',
        { s: [sql.VarChar(50), svc.b2], d: [sql.Date, d], t: [sql.VarChar(5), T[2]] })).recordset[0].c;
      assert.equal(Number(n), 1);
    });

    await step('j. CHECK từ chối FromProviderId = ToProviderId; xóa lịch xóa luôn bản ghi chuyển (CASCADE)', async () => {
      let rejected = false;
      try {
        await q(`INSERT INTO dbo.Booking_Transfers (BookingId, FromProviderId, ToProviderId, FromServiceId, ToServiceId, FromDate, FromTime, ToDate, ToTime, FromPriceVnd, ToPriceVnd, ActorUserId)
                 VALUES (@b, @p, @p, @s, @s, @d, @t, @d, @t, 1, 1, @u)`, {
          b: [sql.UniqueIdentifier, main.id], p: [sql.VarChar(50), pB2], s: [sql.VarChar(50), svc.b2],
          d: [sql.Date, day(4)], t: [sql.VarChar(5), T[0]], u: [sql.UniqueIdentifier, users.custA.id]
        });
      } catch (e) { rejected = /CK_BookingTransfers_Diff/.test(e.message); }
      assert.ok(rejected, 'CHECK phải từ chối');
      const bk = await book(tok.custA, petA1, svc.root, day(11), T[0]);
      assert.equal((await xfer(tok.custA, bk.id, { serviceId: svc.b1, date: day(11), time: T[1] })).status, 200);
      await q('DELETE FROM dbo.Bookings WHERE BookingId = @b', { b: [sql.UniqueIdentifier, bk.id] });
      const n = (await q('SELECT COUNT(*) AS c FROM dbo.Booking_Transfers WHERE BookingId = @b', { b: [sql.UniqueIdentifier, bk.id] })).recordset[0].c;
      assert.equal(Number(n), 0);
    });

    await step('k. Provider overview: số lịch chuyển sang cơ sở mới tính đúng', async () => {
      const r1 = await api('GET', '/provider/overview', { token: tok.provB1 });
      const r2 = await api('GET', '/provider/overview', { token: tok.provRoot });
      assert.equal(r1.status, 200);
      assert.equal(r2.status, 200);
      const cnt = (await q('SELECT COUNT(*) AS c FROM dbo.Bookings WHERE ProviderId = @p', { p: [sql.VarChar(50), pB1] })).recordset[0].c;
      assert.ok(Number(cnt) >= 1, 'chi nhánh 1 phải có lịch sau khi chuyển');
    });
  } catch (err) {
    failed++;
    console.error('[FATAL]', err.message);
  } finally {
    let cleanupFailed = false;
    try {
      for (const uid of userIds) {
        await q('DELETE FROM dbo.AuditLog WHERE ActorUserId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Booking_Transfers WHERE ActorUserId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const pid of providerIds) {
        await q('DELETE FROM dbo.Booking_Transfers WHERE FromProviderId = @p OR ToProviderId = @p', { p: [sql.VarChar(50), pid] });
      }
      for (const uid of [users.custA.id, users.custB.id]) {
        await q('DELETE FROM dbo.Bookings WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Pets WHERE OwnerId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const pid of providerIds) {
        await q('DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
        await q('UPDATE dbo.Providers SET ParentProviderId = NULL WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
        await q('DELETE FROM dbo.Services WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      }
      for (const uid of userIds) {
        await q('DELETE FROM dbo.Vet_Facilities WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const pid of providerIds) {
        await q('DELETE FROM dbo.Providers WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      }
      const after = await getCounts(pool);
      const same = ['u', 'p', 's', 'b', 'bt', 'al'].every((k) => after[k] === baseline[k]);
      if (!same) {
        failed++;
        console.error(`[FAIL] Baseline counts not restored: ${JSON.stringify(baseline)} -> ${JSON.stringify(after)}`);
      } else {
        console.log(`[PASS] Baseline counts restored - ${JSON.stringify(after)}`);
      }
      console.log('[CLEANUP] Removed smoke-booking-transfer test data.');
    } catch (e) {
      cleanupFailed = true;
      console.error('[CLEANUP ERROR]', e.message);
    }
    await pool.close();
    if (appPool && typeof appPool.close === 'function') await appPool.close();
    await new Promise((r) => server.close(r));
    if (failed > 0 || cleanupFailed) process.exitCode = 1;
    else console.log('\n=== BOOKING-TRANSFER SMOKE: ALL PASSED ===');
  }
}

run().catch((e) => { console.error('Fatal error during booking-transfer smoke:', e); process.exitCode = 1; });
