'use strict';
/**
 * S32 smoke — GET /provider/overview, serviceCategories, và Admin thấy hồ sơ cơ sở hiện hành (0.1) trên SQL Server THẬT.
 * So từng con số của API với COUNT trực tiếp bằng SQL; kiểm cô lập giữa 2 cơ sở; dọn dữ liệu và kiểm baseline.
 * Usage: node scripts/smoke-provider-overview.js   (cần DB đã migrate; không --seed)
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
const { nowInTz, addDays } = require('../src/utils/time');

const assertOk = (cond, msg) => { if (!cond) throw new Error(`ASSERT FAILED: ${msg}`); };
const eq = (a, b, msg) => assertOk(JSON.stringify(a) === JSON.stringify(b), `${msg} — got ${JSON.stringify(a)}, want ${JSON.stringify(b)}`);

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.Users) AS u, (SELECT COUNT(*) FROM dbo.Providers) AS p,
           (SELECT COUNT(*) FROM dbo.Services) AS s, (SELECT COUNT(*) FROM dbo.Bookings) AS b`);
  return r.recordset[0];
}

async function run() {
  console.log('=== PETCARE AI HUB PROVIDER OVERVIEW SMOKE TESTS (REAL SQL SERVER) ===');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-smoke-overview-'));
  const config = loadConfig({ ...process.env, STORAGE_DRIVER: 'local', UPLOAD_DIR: tmpDir });
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  const pool = await new sql.ConnectionPool({
    server: config.db.server, port: config.db.port, user: config.db.user, password: config.db.password,
    database: config.db.database, options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();
  const baseline = await getCounts(pool);

  const userIds = [];
  const providerIds = [];
  const adminId = crypto.randomUUID();
  const runId = Date.now().toString().slice(-8);
  const pw = `Pw!${crypto.randomBytes(6).toString('hex')}Aa1`;

  const call = async (method, urlPath, { token, body } = {}) => {
    const r = await fetch(baseUrl + urlPath, {
      method,
      headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await r.json().catch(() => ({}));
    return { status: r.status, data: json.data, headers: r.headers };
  };
  const q = (text, params = {}) => {
    const rq = pool.request();
    for (const [k, [type, v]] of Object.entries(params)) rq.input(k, type, v);
    return rq.query(text);
  };
  const scalar = async (text, params) => Number((await q(text, params)).recordset[0].n);

  let failed = false;
  try {
    userIds.push(adminId);
    await q(`INSERT INTO dbo.Users (UserId, Role, Status, FullName, Email, Phone, PasswordHash, MustChangePassword, CreatedAt)
             VALUES (@id,'admin','active',N'Admin Smoke Overview',@e,@p,@h,0,SYSUTCDATETIME())`, {
      id: [sql.UniqueIdentifier, adminId], e: [sql.VarChar(255), `adm_ov_${runId}@petcare.vn`],
      p: [sql.VarChar(20), `0988${runId.slice(-6)}`], h: [sql.VarChar(255), await bcrypt.hash(pw, 10)] });
    const adminToken = (await call('POST', '/auth/login', { body: { identifier: `adm_ov_${runId}@petcare.vn`, password: pw } })).data?.token;
    assertOk(adminToken, 'admin login');

    const mkProvider = async (n) => {
      const email = `pv_ov${n}_${runId}@example.com`;
      const reg = await call('POST', '/auth/register', { body: {
        role: 'provider', fullName: `Smoke Overview ${n}`, email, phone: `09${n}${runId.slice(-7)}`, password: pw,
        orgName: `Smoke Overview Clinic ${n} ${runId}`, orgType: 'clinic', orgArea: 'Quận 1, TP.HCM', licenseNo: `SMK-${n}-${runId}`, taxCode: `03${n}${runId.slice(-7)}` } });
      assertOk(reg.status === 201, `register provider ${n}: ${reg.status}`);
      userIds.push(reg.data.user.id);
      const ap = await call('POST', `/admin/users/${reg.data.user.id}/approve`, { token: adminToken });
      assertOk(ap.status === 200, `approve provider ${n}: ${ap.status}`);
      const login = await call('POST', '/auth/login', { body: { identifier: email, password: pw } });
      assertOk(login.status === 200, `login provider ${n}`);
      providerIds.push(login.data.user.providerId);
      return { token: login.data.token, providerId: login.data.user.providerId, userId: reg.data.user.id };
    };
    const A = await mkProvider(1);
    const B = await mkProvider(2);

    // Khách hàng sở hữu các lịch hẹn
    const custId = crypto.randomUUID();
    userIds.push(custId);
    await q(`INSERT INTO dbo.Users (UserId, Role, Status, FullName, Email, Phone, PasswordHash, MustChangePassword, CreatedAt)
             VALUES (@id,'customer','active',N'Khách Smoke Overview',@e,@p,@h,0,SYSUTCDATETIME())`, {
      id: [sql.UniqueIdentifier, custId], e: [sql.VarChar(255), `cu_ov_${runId}@example.com`],
      p: [sql.VarChar(20), `0977${runId.slice(-6)}`], h: [sql.VarChar(255), await bcrypt.hash(pw, 10)] });

    // Bác sĩ: A có 2 active + 1 disabled, B có 1 active
    const mkVet = async (provider, status, i) => {
      const id = crypto.randomUUID();
      userIds.push(id);
      await q(`INSERT INTO dbo.Users (UserId, Role, Status, FullName, Email, Phone, PasswordHash, MustChangePassword, ProviderId, CreatedAt)
               VALUES (@id,'vet',@st,N'Bác sĩ Smoke',@e,@p,@h,0,@pid,SYSUTCDATETIME())`, {
        id: [sql.UniqueIdentifier, id], st: [sql.VarChar(10), status], e: [sql.VarChar(255), `vet_ov${i}_${runId}@example.com`],
        p: [sql.VarChar(20), `096${i}${runId.slice(-6)}`], h: [sql.VarChar(255), await bcrypt.hash(pw, 10)], pid: [sql.VarChar(50), provider] });
    };
    await mkVet(A.providerId, 'active', 1); await mkVet(A.providerId, 'active', 2);
    await mkVet(A.providerId, 'disabled', 3); await mkVet(B.providerId, 'active', 4);

    // Dịch vụ
    const svc = [];
    const mkSvc = async (provider, category, label, active, i) => {
      const id = `smk-ov-${runId}-${i}`;
      svc.push(id);
      await q(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsSample, IsActive, CreatedAt)
               VALUES (@id,@pid,@c,@l,N'Dịch vụ smoke',100000,N'lần',3,0,@a,SYSUTCDATETIME())`, {
        id: [sql.VarChar(50), id], pid: [sql.VarChar(50), provider], c: [sql.VarChar(10), category], l: [sql.NVarChar(50), label], a: [sql.Bit, active] });
      return id;
    };
    const sA1 = await mkSvc(A.providerId, 'grooming', 'Spa & Grooming', 1, 1);
    await mkSvc(A.providerId, 'grooming', 'Spa & Grooming', 1, 2);
    await mkSvc(A.providerId, 'medical', 'Khám bệnh', 1, 3);
    await mkSvc(A.providerId, 'hotel', 'Lưu trú', 0, 4);
    const sB1 = await mkSvc(B.providerId, 'emergency', 'Cấp cứu', 1, 5);

    // Lịch hẹn — ngày tính từ "hôm nay" theo config.timezone
    const today = nowInTz(new Date(), config.timezone).date;
    let seq = 0;
    const mkBooking = async (provider, serviceId, date, status) => {
      seq += 1;
      await q(`INSERT INTO dbo.Bookings (BookingCode, UserId, ServiceId, PetName, ServiceName, ProviderLabel, PriceVnd, BookingDate, BookingTime, Status, ProviderId, CancelledBy, CancelledAt)
               VALUES (@code,@uid,@sid,N'Bi',N'Dịch vụ smoke',N'Smoke',100000,CAST(@d AS DATE),'09:00',@st,@pid,
                       CASE WHEN @st = 'cancelled' THEN 'provider' END, CASE WHEN @st = 'cancelled' THEN SYSUTCDATETIME() END)`, {
        code: [sql.Char(11), `BK-${runId.slice(-5)}${String(seq).padStart(3, '0')}`], uid: [sql.UniqueIdentifier, custId],
        sid: [sql.VarChar(50), serviceId], d: [sql.VarChar(10), date], st: [sql.VarChar(10), status], pid: [sql.VarChar(50), provider] });
    };
    for (const [date, st] of [[today, 'pending'], [today, 'pending'], [today, 'confirmed'], [today, 'completed'], [today, 'cancelled'], [today, 'no_show'],
      [addDays(today, -1), 'pending'], [addDays(today, 6), 'confirmed'], [addDays(today, 7), 'pending']]) await mkBooking(A.providerId, sA1, date, st);
    await mkBooking(B.providerId, sB1, today, 'pending');

    // --- Việc 1: so API với SQL trực tiếp
    const ov = await call('GET', '/provider/overview', { token: A.token });
    assertOk(ov.status === 200, `overview status ${ov.status}`);
    assertOk(/no-store/.test(ov.headers.get('cache-control') || ''), 'Cache-Control no-store');
    const d = ov.data;
    eq(d.today, today, 'today');
    const cnt = (extra) => scalar(`SELECT COUNT(*) AS n FROM dbo.Bookings WHERE ProviderId=@p ${extra}`, { p: [sql.VarChar(50), A.providerId], t: [sql.VarChar(10), today], w: [sql.VarChar(10), addDays(today, 6)] });
    eq(d.bookings.today.total, await cnt('AND BookingDate=CAST(@t AS DATE)'), 'today.total');
    for (const st of ['pending', 'confirmed', 'completed', 'cancelled', 'no_show']) {
      eq(d.bookings.today[st], await cnt(`AND BookingDate=CAST(@t AS DATE) AND Status='${st}'`), `today.${st}`);
    }
    eq(d.bookings.pendingFromToday, await cnt(`AND Status='pending' AND BookingDate>=CAST(@t AS DATE)`), 'pendingFromToday');
    eq(d.bookings.pendingBeforeToday, await cnt(`AND Status='pending' AND BookingDate<CAST(@t AS DATE)`), 'pendingBeforeToday');
    eq(d.bookings.upcoming7Days, await cnt(`AND Status IN ('pending','confirmed') AND BookingDate>=CAST(@t AS DATE) AND BookingDate<=CAST(@w AS DATE)`), 'upcoming7Days');
    eq(d.bookings.today, { pending: 2, confirmed: 1, completed: 1, cancelled: 1, no_show: 1, total: 6 }, 'today literal');
    eq([d.bookings.pendingFromToday, d.bookings.pendingBeforeToday, d.bookings.upcoming7Days], [3, 1, 4], 'window literals');
    eq(d.vets, { active: 2, disabled: 1 }, 'vets');
    eq(d.services, { active: 3, inactive: 1 }, 'services');
    eq(d.facility.id, A.providerId, 'facility id');
    assertOk(d.facility.isActive === true, 'facility active');
    eq(d.profile.missing, ['address', 'phone', 'description', 'licenseDocument'], 'profile.missing (trước khi sửa)');

    const ovB = (await call('GET', '/provider/overview', { token: B.token })).data;
    eq([ovB.bookings.today.total, ovB.vets.active, ovB.services.active], [1, 1, 1], 'cô lập cơ sở B');

    // --- Việc 2
    const prof = await call('GET', '/provider/profile', { token: A.token });
    const expectedCats = (await q(`SELECT Category, MAX(CategoryLabel) AS L, COUNT(*) AS C FROM dbo.Services WHERE ProviderId=@p AND IsActive=1 GROUP BY Category ORDER BY Category`,
      { p: [sql.VarChar(50), A.providerId] })).recordset.map((r) => ({ category: r.Category, categoryLabel: r.L, count: Number(r.C) }));
    eq(prof.data.serviceCategories, expectedCats, 'serviceCategories (GET) = SQL');
    assertOk(expectedCats.length === 2, 'có 2 nhóm active');

    // --- Việc 0.1: Admin thấy hồ sơ mới
    const put = await call('PUT', '/provider/profile', { token: A.token, body: { address: '99 Lê Lợi, Q.1', phone: '0909111222', description: 'Mô tả smoke overview' } });
    assertOk(put.status === 200, `PUT profile ${put.status}`);
    eq(put.data.serviceCategories, expectedCats, 'serviceCategories (PUT) = SQL');
    const list = await call('GET', '/admin/users?role=provider&limit=100', { token: adminToken });
    const au = (list.data.users || []).find((u) => u.id === A.userId);
    assertOk(au && au.facility, 'admin thấy facility');
    eq([au.facility.address, au.facility.phone, au.facility.description], ['99 Lê Lợi, Q.1', '0909111222', 'Mô tả smoke overview'], 'admin facility = hồ sơ mới');
    assertOk(!/@example\.com|password/i.test(JSON.stringify(d)), 'overview không lộ dữ liệu cá nhân');
    const ov2 = (await call('GET', '/provider/overview', { token: A.token })).data;
    eq(ov2.profile.missing, ['licenseDocument'], 'profile.missing (sau khi sửa)');

    // --- 0.2: /auth/me của provider lấy tên cơ sở từ Providers
    await q(`UPDATE dbo.Providers SET Name=@n WHERE ProviderId=@p`, { n: [sql.NVarChar(200), `Tên mới ${runId}`], p: [sql.VarChar(50), A.providerId] });
    const me = await call('GET', '/auth/me', { token: A.token });
    eq(me.data.user?.orgName ?? me.data.orgName, `Tên mới ${runId}`, '/auth/me orgName từ Providers');

    // --- Phân quyền
    assertOk((await call('GET', '/provider/overview')).status === 401, '401 ẩn danh');
    assertOk((await call('GET', '/provider/overview', { token: adminToken })).status === 403, '403 admin');

    console.log('ALL ASSERTIONS PASSED');
  } catch (err) {
    failed = true;
    console.error(err);
  } finally {
    let cleanupFailed = false;
    try {
      const ids = userIds.map((i) => `'${i}'`).join(',');
      const pids = providerIds.map((i) => `'${i}'`).join(',');
      if (userIds.length) {
        await pool.request().query(`DELETE FROM dbo.Bookings WHERE UserId IN (${ids})`);
        if (pids) await pool.request().query(`DELETE FROM dbo.Bookings WHERE ProviderId IN (${pids})`);
        if (pids) await pool.request().query(`DELETE FROM dbo.Services WHERE ProviderId IN (${pids})`);
        await pool.request().query(`UPDATE dbo.Users SET ApprovedBy = NULL WHERE ApprovedBy IN (${ids})`);
        await pool.request().query(`DELETE FROM dbo.AuditLog WHERE ActorUserId IN (${ids}) OR TargetId IN (${ids})${pids ? ` OR TargetId IN (${pids})` : ''}`);
        await pool.request().query(`DELETE FROM dbo.ChatSessions WHERE UserId IN (${ids})`);
        await pool.request().query(`DELETE FROM dbo.Users WHERE UserId IN (${ids})`);
      }
      if (pids) await pool.request().query(`DELETE FROM dbo.Providers WHERE ProviderId IN (${pids})`);
      const after = await getCounts(pool);
      if (JSON.stringify(after) !== JSON.stringify(baseline)) {
        console.error('BASELINE MISMATCH:', { baseline, after });
        cleanupFailed = true;
      }
    } catch (cleanErr) {
      console.error('CLEANUP ERROR:', cleanErr);
      cleanupFailed = true;
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
    await new Promise((r) => server.close(r));
    await pool.close();
    await appPool.close();
    if (failed || cleanupFailed) process.exit(1);
  }
  console.log('=== PROVIDER OVERVIEW SMOKE TESTS PASSED ===');
}

run().catch((err) => { console.error(err); process.exit(1); });
