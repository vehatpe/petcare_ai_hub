'use strict';
/**
 * R5 Việc 3 smoke — Admin xem lịch hẹn (chỉ đọc) trên SQL Server THẬT.
 * Kiểm: phân quyền; lọc theo trạng thái / cơ sở / khoảng ngày / từ khóa; phân trang không trùng + không sót;
 * `limit` bị chặn; chi tiết không có trường cấm (email/SĐT/ghi chú/lý do tự gõ); AuditLog đúng; không ghi khi 404.
 * Usage: node backend/scripts/smoke-admin-bookings.js   (chủ dự án chạy; AI không chạy)
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sql = require('mssql');
const bcrypt = require('bcryptjs');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');
const { todayInTz, addDays } = require('../src/utils/time');

const assertOk = (cond, msg) => { if (!cond) throw new Error(`ASSERT FAILED: ${msg}`); };

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.Users) AS u,
           (SELECT COUNT(*) FROM dbo.Providers) AS p,
           (SELECT COUNT(*) FROM dbo.Services) AS s,
           (SELECT COUNT(*) FROM dbo.Bookings) AS b`);
  return r.recordset[0];
}

async function run() {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-smoke-abk-'));
  const config = loadConfig({
    ...process.env,
    STORAGE_DRIVER: 'local',
    UPLOAD_DIR: path.join(uploadDir, 'public'),
    PRIVATE_UPLOAD_DIR: path.join(uploadDir, 'private')
  });
  const { models, pool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = app.listen(0);
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const call = async (method, urlPath, { token, body } = {}) => {
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const text = await res.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = { raw: text }; }
    return { status: res.status, body: json };
  };

  const baseline = await getCounts(pool);
  const tag = Date.now();
  const provA = `smoke-abk-a-${tag}`;
  const provB = `smoke-abk-b-${tag}`;
  const svcA = `smoke-abk-sa-${tag}`;
  const svcB = `smoke-abk-sb-${tag}`;
  const adminId = crypto.randomUUID();
  const custId = crypto.randomUUID();
  const petId = crypto.randomUUID();
  const petIdB = crypto.randomUUID(); // thú cưng riêng cho cơ sở B: tránh đụng UX_Bookings_Pet_Slot khi trùng ngày+giờ với A
  const SECRET_NOTE = `GHI-CHU-BI-MAT-${tag}`;
  const SECRET_HEALTH = `SUC-KHOE-BI-MAT-${tag}`;
  const SECRET_REASON = `LY-DO-KHACH-${tag}`;
  const custEmail = `smoke-abk-c-${tag}@petcare.local`;
  const custPhone = `08${String(tag).slice(-8)}`;
  const adminEmail = `smoke-abk-ad-${tag}@petcare.local`;

  let cleanupError = null;
  try {
    const hash = await bcrypt.hash('SmokePass123!', 10);
    const today = todayInTz(new Date(), config.timezone);
    const day = (n) => addDays(today, n);

    await pool.request()
      .input('a', sql.VarChar(50), provA).input('b', sql.VarChar(50), provB)
      .query(`INSERT INTO dbo.Providers (ProviderId, Name, Area, Type, IsActive, IsSample) VALUES
              (@a, N'Cơ sở Smoke Alpha', N'Quận 1', 'clinic', 1, 0),
              (@b, N'Cơ sở Smoke Beta', N'Quận 3', 'spa', 1, 0)`);
    await pool.request()
      .input('sa', sql.VarChar(50), svcA).input('sb', sql.VarChar(50), svcB)
      .input('a', sql.VarChar(50), provA).input('b', sql.VarChar(50), provB)
      .query(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsActive, IsSample) VALUES
              (@sa, @a, 'medical', N'Khám bệnh', N'Khám Smoke Alpha', 150000, N'lượt', 5, 1, 0),
              (@sb, @b, 'grooming', N'Spa & grooming', N'Spa Smoke Beta', 200000, N'lượt', 5, 1, 0)`);
    await pool.request()
      .input('aid', sql.UniqueIdentifier, adminId).input('cid', sql.UniqueIdentifier, custId)
      .input('hash', sql.VarChar(255), hash)
      .input('ae', sql.VarChar(120), adminEmail).input('ce', sql.VarChar(120), custEmail)
      .input('ap', sql.VarChar(20), `07${String(tag).slice(-8)}`).input('cp', sql.VarChar(20), custPhone)
      .query(`INSERT INTO dbo.Users (UserId, FullName, Email, Phone, PasswordHash, Role, Status, ProviderId, TokenVersion) VALUES
              (@aid, N'Admin Smoke', @ae, @ap, @hash, 'admin', 'active', NULL, 1),
              (@cid, N'Khách Smoke Riêng Tư', @ce, @cp, @hash, 'customer', 'active', NULL, 1)`);
    await pool.request()
      .input('pet', sql.UniqueIdentifier, petId).input('petb', sql.UniqueIdentifier, petIdB).input('cid', sql.UniqueIdentifier, custId)
      .query(`INSERT INTO dbo.Pets (PetId, OwnerId, Name, Species, Breed, Sex, BirthDate) VALUES
              (@pet, @cid, N'Milo Smoke', 'dog', N'Poodle', 'male', '2024-01-01'),
              (@petb, @cid, N'Milo Smoke', 'dog', N'Poodle', 'male', '2024-01-01')`);

    // 15 lịch: 9 ở A (ngày -4..+4), 6 ở B; nhiều lịch trùng ngày+giờ để kiểm thứ tự toàn phần.
    const spec = [];
    const statuses = ['pending', 'confirmed', 'completed', 'cancelled', 'no_show'];
    for (let i = 0; i < 9; i += 1) spec.push({ pet: petId, prov: provA, svc: svcA, label: 'Cơ sở Smoke Alpha', sname: 'Khám Smoke Alpha', off: i - 4, time: i % 3 === 0 ? '09:00' : '10:30', status: statuses[i % 5] });
    for (let i = 0; i < 6; i += 1) spec.push({ pet: petIdB, prov: provB, svc: svcB, label: 'Cơ sở Smoke Beta', sname: 'Spa Smoke Beta', off: i - 2, time: '09:00', status: statuses[(i + 2) % 5] });
    // Mã đúng 11 ký tự: BookingCode là CHAR(11), mã ngắn hơn sẽ bị đệm dấu cách khi đọc lại.
    spec.forEach((s, i) => { s.id = crypto.randomUUID(); s.code = `SMKAB${String(i).padStart(6, '0')}`; });

    for (const s of spec) {
      const cancelled = s.status === 'cancelled';
      await pool.request()
        .input('id', sql.UniqueIdentifier, s.id).input('code', sql.VarChar(11), s.code)
        .input('cid', sql.UniqueIdentifier, custId).input('pet', sql.UniqueIdentifier, s.pet)
        .input('sid', sql.VarChar(50), s.svc).input('pid', sql.VarChar(50), s.prov)
        .input('label', sql.NVarChar(260), s.label).input('sname', sql.NVarChar(200), s.sname)
        .input('date', sql.Date, day(s.off)).input('time', sql.VarChar(5), s.time)
        .input('status', sql.VarChar(15), s.status)
        .input('notes', sql.NVarChar(sql.MAX), SECRET_NOTE).input('health', sql.NVarChar(sql.MAX), SECRET_HEALTH)
        .input('reason', sql.NVarChar(300), cancelled ? SECRET_REASON : null)
        .input('cby', sql.VarChar(10), cancelled ? 'customer' : null)
        .query(`INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, PetName, ServiceName, ProviderLabel,
                                          PriceVnd, BookingDate, BookingTime, Notes, HealthDeclaration, HealthNotes, Status, CancelledAt, CancelledBy, CancelReason)
                VALUES (@id, @code, @cid, @pet, @sid, @pid, N'Milo Smoke', @sname, @label, 150000, @date, @time, @notes, 1, @health, @status,
                        CASE WHEN @status = 'cancelled' THEN SYSUTCDATETIME() ELSE NULL END, @cby, @reason)`);
    }

    const login = async (identifier) => {
      const r = await call('POST', '/auth/login', { body: { identifier, password: 'SmokePass123!' } });
      assertOk(r.status === 200, `login ${identifier}`);
      return r.body.data.token;
    };
    const adminToken = await login(adminEmail);
    const custToken = await login(custEmail);
    const list = (qs) => call('GET', `/admin/bookings${qs}`, { token: adminToken });
    const mine = (r) => r.body.data.items.filter((x) => x.code.startsWith('SMKAB'));

    // 1. Phân quyền
    assertOk((await call('GET', '/admin/bookings')).status === 401, 'no token 401');
    assertOk((await call('GET', '/admin/bookings', { token: custToken })).status === 403, 'customer list 403');
    assertOk((await call('GET', `/admin/bookings/${spec[0].id}`, { token: custToken })).status === 403, 'customer detail 403');

    // 2. Lọc theo trạng thái / cơ sở / khoảng ngày / từ khóa (so với dữ liệu đã chèn)
    const expectCodes = (pred) => spec.filter(pred).map((s) => s.code).sort();
    const only = async (provId, qs = '') => {
      const r = await list(`?providerId=${provId}&limit=50${qs}`);
      assertOk(r.status === 200, `list ${qs}`);
      return r.body.data.items.map((x) => x.code).sort();
    };
    const sameCodes = (got, want, label) => assertOk(JSON.stringify(got) === JSON.stringify(want),
      `${label}\n  expected (${want.length}): ${want.join(',')}\n  got      (${got.length}): ${got.join(',')}`);
    sameCodes(await only(provA), expectCodes((s) => s.prov === provA), 'filter by provider A');
    sameCodes(await only(provB), expectCodes((s) => s.prov === provB), 'filter by provider B');
    for (const st of statuses) {
      assertOk(JSON.stringify(await only(provA, `&status=${st}`)) === JSON.stringify(expectCodes((s) => s.prov === provA && s.status === st)), `filter status ${st}`);
    }
    assertOk(JSON.stringify(await only(provA, `&from=${day(-1)}&to=${day(1)}`)) === JSON.stringify(expectCodes((s) => s.prov === provA && s.off >= -1 && s.off <= 1)), 'filter date range (inclusive)');
    assertOk(JSON.stringify(await only(provA, `&from=${day(3)}`)) === JSON.stringify(expectCodes((s) => s.prov === provA && s.off >= 3)), 'filter from only');
    assertOk(JSON.stringify(await only(provA, `&q=${spec[0].code.toLowerCase()}`)) === JSON.stringify([spec[0].code]), 'q by code');
    assertOk(JSON.stringify(await only(provA, `&q=${encodeURIComponent('Khám Smoke Alpha')}`)) === JSON.stringify(expectCodes((s) => s.prov === provA)), 'q by service name');
    assertOk(JSON.stringify(await only(provB, `&q=${encodeURIComponent('Smoke Beta')}`)) === JSON.stringify(expectCodes((s) => s.prov === provB)), 'q by facility name');
    for (const term of [SECRET_NOTE, SECRET_HEALTH, SECRET_REASON, custEmail, custPhone, 'Riêng Tư', 'Milo']) {
      assertOk((await only(provA, `&q=${encodeURIComponent(term)}`)).length === 0, `q must not search "${term}"`);
    }
    // ký tự đặc biệt của LIKE được thoát (không khớp tất cả)
    assertOk((await only(provA, `&q=${encodeURIComponent('%')}`)).length === 0, 'q "%" is escaped');
    assertOk((await only(provA, `&q=${encodeURIComponent('_')}`)).length === 0, 'q "_" is escaped');
    assertOk((await list('?status=bogus')).status === 422, 'invalid status 422');
    assertOk((await list(`?from=${day(2)}&to=${day(1)}`)).status === 422, 'from > to 422');

    // 3. limit bị chặn + phân trang không trùng/không sót (thứ tự ngày↓, giờ↓, id↑)
    const big = await list('?limit=1000');
    assertOk(big.status === 200 && big.body.meta.limit === 50 && big.body.data.items.length <= 50, 'limit clamp 50');
    const seen = [];
    for (let p = 1; p <= 10; p += 1) {
      const r = await list(`?providerId=${provA}&limit=2&page=${p}`);
      assertOk(r.status === 200, `page ${p}`);
      seen.push(...r.body.data.items.map((x) => x.id));
      assertOk(r.body.meta.total === 9, 'meta.total = 9 for provider A');
    }
    assertOk(seen.length === 9 && new Set(seen).size === 9, 'pagination: no duplicates, no omissions');
    assertOk(JSON.stringify([...seen].sort()) === JSON.stringify(spec.filter((s) => s.prov === provA).map((s) => s.id).sort()), 'pagination covers exactly provider A bookings');
    const ordered = (await list(`?providerId=${provA}&limit=50`)).body.data.items;
    for (let i = 1; i < ordered.length; i += 1) {
      const a = ordered[i - 1];
      const b = ordered[i];
      const k1 = `${a.date} ${a.time}`;
      const k2 = `${b.date} ${b.time}`;
      assertOk(k1 > k2 || (k1 === k2 && a.id <= b.id), 'order: date desc, time desc, id asc');
    }

    // 4. Chi tiết: đúng tập khóa, không trường cấm; DTO danh sách cũng sạch
    const cancelledSpec = spec.find((s) => s.prov === provA && s.status === 'cancelled');
    const det = await call('GET', `/admin/bookings/${cancelledSpec.id}`, { token: adminToken });
    assertOk(det.status === 200, 'detail 200');
    const raw = JSON.stringify([det.body, big.body, ...(await Promise.all(spec.slice(0, 3).map((s) => call('GET', `/admin/bookings/${s.id}`, { token: adminToken })))).map((r) => r.body)]);
    for (const secret of [SECRET_NOTE, SECRET_HEALTH, SECRET_REASON, custEmail, custPhone]) assertOk(!raw.includes(secret), `leak: ${secret}`);
    for (const key of ['"email"', '"phone"', '"notes"', '"healthNotes"', '"healthDeclaration"', '"ownerId"', '"userId"']) assertOk(!raw.includes(key), `leak key ${key}`);
    const b = det.body.data.booking;
    assertOk(b.code === cancelledSpec.code && b.status === 'cancelled' && b.cancelledBy === 'customer' && b.cancelReason === null, 'cancelled detail: người hủy có, lý do khách không lộ');
    assertOk(b.customerName === 'Khách Smoke Riêng Tư' && b.petName === 'Milo Smoke' && b.provider.id === provA && b.provider.name === 'Cơ sở Smoke Alpha', 'detail fields');

    // 5. AuditLog: mỗi lần xem chi tiết 1 dòng (id admin + id lịch, Detail NULL); danh sách/404 không ghi
    const countAudit = async () => (await pool.request().input('uid', sql.UniqueIdentifier, adminId)
      .query("SELECT COUNT(*) AS n FROM dbo.AuditLog WHERE ActorUserId = @uid AND Action = 'admin_booking_view'")).recordset[0].n;
    const before = await countAudit();
    assertOk(before === 4, `4 detail views logged so far (got ${before})`);
    await list('?limit=50');
    assertOk((await call('GET', `/admin/bookings/${crypto.randomUUID()}`, { token: adminToken })).status === 404, 'unknown id 404');
    assertOk((await call('GET', '/admin/bookings/not-a-uuid', { token: adminToken })).status === 404, 'bad id 404');
    assertOk((await countAudit()) === before, 'list/404 must not write AuditLog');
    const auditRow = (await pool.request().input('uid', sql.UniqueIdentifier, adminId).input('tid', sql.VarChar(50), cancelledSpec.id)
      .query("SELECT TOP 1 TargetType, TargetId, Detail FROM dbo.AuditLog WHERE ActorUserId = @uid AND Action = 'admin_booking_view' AND TargetId = @tid")).recordset[0];
    assertOk(auditRow && auditRow.TargetType === 'booking' && auditRow.Detail === null, 'audit row: booking + Detail NULL');

    console.log('smoke-admin-bookings: ALL CHECKS PASSED');
  } finally {
    try {
      await pool.request()
        .input('a', sql.VarChar(50), provA).input('b', sql.VarChar(50), provB)
        .input('aid', sql.UniqueIdentifier, adminId).input('cid', sql.UniqueIdentifier, custId)
        .query(`
          DELETE FROM dbo.AuditLog WHERE ActorUserId IN (@aid, @cid);
          DELETE FROM dbo.Bookings WHERE ProviderId IN (@a, @b);
          DELETE FROM dbo.Pets WHERE OwnerId = @cid;
          DELETE FROM dbo.Users WHERE UserId IN (@aid, @cid);
          DELETE FROM dbo.Services WHERE ProviderId IN (@a, @b);
          DELETE FROM dbo.Providers WHERE ProviderId IN (@a, @b);
        `);
    } catch (err) {
      cleanupError = err;
    }
    const after = await getCounts(pool);
    server.close();
    await pool.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
    if (cleanupError) {
      console.error('CLEANUP ERROR:', cleanupError);
      process.exit(1);
    }
    if (after.u !== baseline.u || after.p !== baseline.p || after.s !== baseline.s || after.b !== baseline.b) {
      console.error('BASELINE MISMATCH:', { baseline, after });
      process.exit(1);
    }
  }
}

run().catch((err) => {
  console.error('SMOKE FAILED:', err.message || err);
  process.exit(1);
});
