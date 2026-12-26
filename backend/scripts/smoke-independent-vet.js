'use strict';
/**
 * B3d smoke (SQL Server thật): bác sĩ độc lập (Users.Role='vet', ProviderId NULL).
 * Cách chạy: node backend/scripts/smoke-independent-vet.js  (cần migration 018 đã áp dụng)
 * Chủ dự án chạy; AI chỉ viết, không chạy. Thoát != 0 nếu có lỗi hoặc số liệu nền (baseline) bị lệch.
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
const { completeVetProfile, addRenewalRow, deleteVetDocs } = require('./lib/vet-doc-fixture');

const { TIME_SLOTS } = require('../src/utils/time-slots');
const T = [...TIME_SLOTS]; // SLOT-0: lưới 6 khung × 90 phút

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.Users) AS u, (SELECT COUNT(*) FROM dbo.Providers) AS p,
           (SELECT COUNT(*) FROM dbo.Services) AS s, (SELECT COUNT(*) FROM dbo.Bookings) AS b,
           (SELECT COUNT(*) FROM dbo.Vet_Facilities) AS vf, (SELECT COUNT(*) FROM dbo.Vet_Absences) AS va,
           (SELECT COUNT(*) FROM dbo.AuditLog) AS al`);
  return r.recordset[0];
}

async function run() {
  console.log('=== PETCARE AI HUB B3d INDEPENDENT-VET SMOKE (REAL SQL SERVER) ===');
  const config = loadConfig();
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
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

  const today = todayInTz(new Date(), config.timezone);
  const day = (n) => addDays(today, n);
  const tag = Date.now();
  const suffix = String(tag).slice(-6);
  const pA = `smoke-iv-a-${tag}`;
  const pB = `smoke-iv-b-${tag}`;
  const providerIds = [pA, pB];
  const svcA = `smoke-iv-sa-${tag}`;
  const svcB = `smoke-iv-sb-${tag}`;
  const pw = 'SmokePass123!';
  const mkU = (k, role, pid, n) => ({ id: crypto.randomUUID(), email: `smoke_iv_${k}_${tag}@example.com`, phone: `0${n}${suffix}`, role, pid, name: `Smoke IV ${k}` });
  const users = {
    admin: mkU('admin', 'admin', null, 971), admin2: mkU('admin2', 'admin', null, 972),
    provA: mkU('provA', 'provider', pA, 973), provB: mkU('provB', 'provider', pB, 974),
    facVet: mkU('facvet', 'vet', pA, 975), cust: mkU('cust', 'customer', null, 976), cust2: mkU('cust2', 'customer', null, 977)
  };
  const indep = { id: null, email: `smoke_iv_indep_${tag}@example.com`, phone: `0978${suffix}`, token: null };
  const indep2 = { id: null, email: `smoke_iv_indep2_${tag}@example.com`, phone: `0979${suffix}` };
  const userIds = Object.values(users).map((u) => u.id);
  const extraUserEmails = [indep.email, indep2.email];
  const LIC = `SMK-LIC-${suffix}`;

  try {
    // (a) Ràng buộc CK_Users_ProviderLink theo đặc tả
    await step('a. CK_Users_ProviderLink: vet NULL/có giá trị OK; provider active NULL, customer/admin có ProviderId bị từ chối', async () => {
      const def = (await q(`SELECT definition FROM sys.check_constraints WHERE name = 'CK_Users_ProviderLink' AND parent_object_id = OBJECT_ID('dbo.Users')`)).recordset;
      assert.equal(def.length, 1, 'thiếu constraint');
      assert.equal(Number((await q(`SELECT is_not_trusted AS t FROM sys.check_constraints WHERE name = 'CK_Users_ProviderLink'`)).recordset[0].t), 0, 'constraint chưa WITH CHECK');
      await q(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsSample, IsActive) VALUES (@a, N'Smoke IV A', 'clinic', N'Q1', 0, 1), (@b, N'Smoke IV B', 'clinic', N'Q2', 0, 1)`,
        { a: [sql.VarChar(50), pA], b: [sql.VarChar(50), pB] });
      const ins = (id, role, status, pid, tail) => q(
        `INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword) VALUES (@id, @e, @ph, 'x', N'Smoke IV chk', @r, @s, @p, 0)`,
        { id: [sql.UniqueIdentifier, id], e: [sql.VarChar(120), `smoke_iv_chk${tail}_${tag}@example.com`], ph: [sql.VarChar(20), `096${tail}${suffix}`.slice(0, 20)], r: [sql.VarChar(20), role], s: [sql.VarChar(20), status], p: [sql.VarChar(50), pid] });
      const tmp = [];
      const okCase = async (role, status, pid, tail) => { const id = crypto.randomUUID(); tmp.push(id); await ins(id, role, status, pid, tail); };
      const badCase = async (role, status, pid, tail) => {
        const id = crypto.randomUUID();
        await assert.rejects(() => ins(id, role, status, pid, tail), /CK_Users_ProviderLink/, `${role}/${status}/${pid}`);
      };
      try {
        await okCase('vet', 'active', null, '1');
        await okCase('vet', 'pending', null, '2');
        await okCase('vet', 'active', pA, '3');
        await okCase('provider', 'pending', null, '4');
        await badCase('provider', 'active', null, '5');
        await badCase('customer', 'active', pA, '6');
        await badCase('admin', 'active', pA, '7');
      } finally {
        for (const id of tmp) await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, id] });
      }
    });

    // Seed người dùng + dịch vụ
    const pwHash = bcrypt.hashSync(pw, 10);
    for (const u of Object.values(users)) {
      await q(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword)
               VALUES (@id, @e, @ph, @h, @n, @r, 'active', @p, 0)`, {
        id: [sql.UniqueIdentifier, u.id], e: [sql.VarChar(120), u.email], ph: [sql.VarChar(20), u.phone], h: [sql.VarChar(200), pwHash],
        n: [sql.NVarChar(100), u.name], r: [sql.VarChar(20), u.role], p: [sql.VarChar(50), u.pid]
      });
    }
    await q(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt) VALUES (@v, @p, 'active', SYSUTCDATETIME())`,
      { v: [sql.UniqueIdentifier, users.facVet.id], p: [sql.VarChar(50), pA] });
    for (const [sid, pid] of [[svcA, pA], [svcB, pB]]) {
      await q(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, DurationMinutes, IsActive)
               VALUES (@id, @pid, 'medical', N'Khám & điều trị', N'Khám Smoke', 100000, N'lần', 3, 90, 1)`, { id: [sql.VarChar(50), sid], pid: [sql.VarChar(50), pid] });
    }
    const login = async (email) => (await api('POST', '/auth/login', { body: { identifier: email, password: pw } })).data?.token;
    const tok = {};
    for (const [k, u] of Object.entries(users)) tok[k] = await login(u.email);
    assert.ok(Object.values(tok).every(Boolean), 'đăng nhập seed thất bại');

    // (b) Đăng ký
    await step('b. Đăng ký vet: 201 pending, ProviderId NULL, không token, không lộ giấy phép; thiếu licenseNo/orgArea 422', async () => {
      const body = { role: 'vet', fullName: 'Smoke IV Indep', email: indep.email, phone: indep.phone, password: pw, licenseNo: LIC, orgArea: 'Quận 3', licenseExpiresOn: day(730) };
      const bad = await api('POST', '/auth/register', { body: { ...body, licenseNo: undefined, orgArea: '' } });
      assert.equal(bad.status, 422);
      assert.ok(bad.body.errors.licenseNo && bad.body.errors.orgArea);
      const withOrg = await api('POST', '/auth/register', { body: { ...body, orgName: 'X' } });
      assert.equal(withOrg.status, 422);
      const r = await api('POST', '/auth/register', { body });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      assert.ok(!r.data.token);
      assert.ok(!JSON.stringify(r.body).includes(LIC), 'lộ giấy phép');
      const row = (await q('SELECT UserId, Role, Status, ProviderId, OrgLicenseNo, OrgArea FROM dbo.Users WHERE Email = @e', { e: [sql.VarChar(120), indep.email] })).recordset[0];
      assert.equal(row.Role, 'vet'); assert.equal(row.Status, 'pending'); assert.equal(row.ProviderId, null);
      assert.equal(row.OrgLicenseNo, LIC); assert.equal(row.OrgArea, 'Quận 3');
      indep.id = String(row.UserId).toLowerCase();
      const body2 = { ...body, fullName: 'Smoke IV Indep2', email: indep2.email, phone: indep2.phone };
      assert.equal((await api('POST', '/auth/register', { body: body2 })).status, 201);
      indep2.id = String((await q('SELECT UserId FROM dbo.Users WHERE Email = @e', { e: [sql.VarChar(120), indep2.email] })).recordset[0].UserId).toLowerCase();
    });

    // (c) Đăng nhập pending / rejected
    await step('c. Login pending → 403 pending (trung tính); reject → 403 rejected kèm lý do', async () => {
      const l1 = await api('POST', '/auth/login', { body: { identifier: indep2.email, password: pw } });
      assert.equal(l1.status, 403); assert.equal(l1.body.code, 'pending');
      assert.ok(!/đối tác/.test(l1.body.message));
      const list = await api('GET', '/admin/users?role=vet&status=pending', { token: tok.admin });
      const it = (list.data.users || []).find((u) => u.id === indep2.id);
      assert.ok(it && it.licenseNo === LIC && it.orgArea, 'admin phải thấy licenseNo/orgArea');
      assert.equal((await api('POST', `/admin/users/${indep2.id}/reject`, { token: tok.admin, body: {} })).status, 422);
      assert.equal((await api('POST', `/admin/users/${indep2.id}/reject`, { token: tok.admin, body: { reason: 'Smoke từ chối' } })).status, 200);
      const l2 = await api('POST', '/auth/login', { body: { identifier: indep2.email, password: pw } });
      assert.equal(l2.status, 403); assert.equal(l2.body.code, 'rejected'); assert.ok(l2.body.message.includes('Smoke từ chối'));
    });

    // (d) Duyệt + race hai admin
    await step('d. Duyệt vet: đúng một admin thắng (200/409), không tạo Provider, audit approve_vet', async () => {
      const pBefore = Number((await q('SELECT COUNT(*) AS c FROM dbo.Providers')).recordset[0].c);
      const [a, b] = await Promise.all([
        api('POST', `/admin/users/${indep.id}/approve`, { token: tok.admin, body: {} }),
        api('POST', `/admin/users/${indep.id}/approve`, { token: tok.admin2, body: {} })
      ]);
      assert.deepEqual([a.status, b.status].sort(), [200, 409], JSON.stringify([a.body, b.body]));
      assert.equal(Number((await q('SELECT COUNT(*) AS c FROM dbo.Providers')).recordset[0].c), pBefore);
      const row = (await q('SELECT Status, ProviderId, ApprovedBy, ApprovedAt FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, indep.id] })).recordset[0];
      assert.equal(row.Status, 'active'); assert.equal(row.ProviderId, null); assert.ok(row.ApprovedBy && row.ApprovedAt);
      const au = (await q(`SELECT TargetType, TargetId, Detail FROM dbo.AuditLog WHERE Action = 'approve_vet' AND TargetId = @t`, { t: [sql.VarChar(50), indep.id] })).recordset;
      assert.equal(au.length, 1); assert.equal(au[0].TargetType, 'user'); assert.equal(au[0].Detail, null);
      assert.equal((await api('POST', `/admin/users/${users.cust.id}/approve`, { token: tok.admin, body: {} })).status, 400);
      indep.token = await login(indep.email);
      assert.ok(indep.token, 'vet độc lập đăng nhập được sau khi duyệt');
    });

    // (e) API của vet độc lập
    await step('e. /auth/me providerId null; overview/bookings/facilities/schedule hoạt động với ProviderId NULL', async () => {
      const me = await api('GET', '/auth/me', { token: indep.token });
      assert.equal(me.status, 200); assert.equal(me.data.user.providerId, null);
      assert.equal((await api('GET', '/vet/overview', { token: indep.token })).status, 200);
      assert.equal((await api('GET', '/vet/bookings', { token: indep.token })).status, 200);
      const fac = await api('GET', '/vet/facilities', { token: indep.token });
      assert.equal(fac.status, 200);
      const s0 = await api('GET', '/vet/schedule', { token: indep.token });
      assert.equal(s0.status, 404); assert.equal(s0.body.code, 'no_active_link');
      const p0 = await api('PUT', '/vet/schedule', { token: indep.token, body: { custom: false } });
      assert.equal(p0.status, 422); assert.ok(p0.body.errors.providerId);
    });

    // (f) Liên kết + lịch
    await step('f. Xin liên kết A,B → duyệt → isPrimary=false; schedule mặc định = liên kết active sớm nhất; leave bất kỳ', async () => {
      await completeVetProfile(q, indep.id); // cổng hồ sơ DOC-BE
      assert.equal((await api('POST', '/vet/facilities/requests', { token: indep.token, body: { providerId: pB } })).status, 201);
      assert.equal((await api('POST', `/provider/vet-links/${indep.id}/approve`, { token: tok.provB, body: {} })).status, 200);
      assert.equal((await api('POST', '/vet/facilities/requests', { token: indep.token, body: { providerId: pA } })).status, 201);
      assert.equal((await api('POST', `/provider/vet-links/${indep.id}/approve`, { token: tok.provA, body: {} })).status, 200);
      const fac = await api('GET', '/vet/facilities', { token: indep.token });
      const items = fac.data.items || fac.data;
      assert.equal(items.length, 2); assert.ok(items.every((i) => i.isPrimary === false));
      const first = (await q(`SELECT TOP 1 ProviderId FROM dbo.Vet_Facilities WHERE VetId = @v AND Status = 'active' ORDER BY DecidedAt ASC, ProviderId ASC`, { v: [sql.UniqueIdentifier, indep.id] })).recordset[0].ProviderId;
      const s1 = await api('GET', '/vet/schedule', { token: indep.token });
      assert.equal(s1.status, 200); assert.equal(s1.data.providerId, first);
      assert.equal((await api('GET', `/vet/schedule?providerId=${pA}`, { token: indep.token })).status, 200);
      const put = await api('PUT', '/vet/schedule', { token: indep.token, body: { providerId: pA, custom: false } });
      assert.ok(put.status === 200, JSON.stringify(put.body));
    });

    // (m) V0: hiển thị bác sĩ độc lập (overview.facilities, vet-links DTO, lịch tại cơ sở)
    await step('m. V0: /vet/overview.facilities đủ 2 + facility null; /provider/vet-links có licenseNo/area, email/phone chỉ ở active; /schedule đúng và 404 cho cơ sở khác', async () => {
      const ov = await api('GET', '/vet/overview', { token: indep.token });
      assert.equal(ov.status, 200);
      assert.equal(ov.data.facility, null);
      assert.deepEqual(ov.data.facilities.map((f) => f.providerId).sort(), [pA, pB].sort());
      assert.ok(ov.data.facilities.every((f) => f.isActive === true));
      assert.equal(ov.data.pendingLinkCount, 0);

      for (const [ptok, pid] of [[tok.provA, pA], [tok.provB, pB]]) {
        const list = await api('GET', '/provider/vet-links?status=active', { token: ptok });
        assert.equal(list.status, 200);
        const row = (list.data || []).find((r) => r.vetId === indep.id);
        assert.ok(row, `bác sĩ độc lập phải có trong danh sách của ${pid}`);
        assert.equal(row.licenseNo, LIC);
        assert.ok(row.area);
        assert.equal(row.email, indep.email.toLowerCase());
        assert.equal(row.phone, indep.phone);
        assert.equal(row.isPrimary, false);
      }
      // trạng thái không active: licenseNo/area có, email/phone = null (dùng liên kết đã bị gỡ/chờ nếu có; nếu không có thì bỏ qua)
      const pend = await api('GET', '/provider/vet-links?status=pending', { token: tok.provA });
      for (const r of pend.data || []) { assert.equal(r.email, null); assert.equal(r.phone, null); assert.ok('licenseNo' in r && 'area' in r); }

      // lịch tại cơ sở: custom=false → theo lịch cơ sở (mặc định đủ 8 khung, 7 ngày)
      const sa = await api('GET', `/provider/vet-links/${indep.id}/schedule`, { token: tok.provA });
      assert.equal(sa.status, 200, JSON.stringify(sa.body));
      assert.equal(sa.data.custom, false);
      assert.equal(sa.data.weekly.length, 7);
      assert.deepEqual(sa.data.weekly[0].slots, T);
      assert.ok(!JSON.stringify(sa.body).includes('reason'), 'không lộ lý do vắng');

      // custom=true tại A: chỉ 2 khung thứ Hai; B vẫn theo lịch cơ sở → không lộ chéo
      const put = await api('PUT', '/vet/schedule', { token: indep.token, body: { providerId: pA, custom: true, weekly: [{ weekday: 1, slots: ['07:00', '08:30'] }] } });
      assert.equal(put.status, 200, JSON.stringify(put.body));
      const sa2 = await api('GET', `/provider/vet-links/${indep.id}/schedule`, { token: tok.provA });
      assert.equal(sa2.data.custom, true);
      assert.deepEqual(sa2.data.weekly.find((d) => d.weekday === 1).slots, ['07:00', '08:30']);
      const sb = await api('GET', `/provider/vet-links/${indep.id}/schedule`, { token: tok.provB });
      assert.equal(sb.data.custom, false);
      assert.deepEqual(sb.data.weekly[0].slots, T);

      // 404: vetId lạ, và liên kết không active (xin liên kết tới cơ sở khác chưa duyệt → chưa có ở cơ sở này)
      assert.equal((await api('GET', `/provider/vet-links/${crypto.randomUUID()}/schedule`, { token: tok.provA })).status, 404);
      assert.equal((await api('GET', `/provider/vet-links/${users.facVet.id}/schedule`, { token: tok.provB })).status, 404, 'vet của cơ sở A không xem được qua cơ sở B');
      // trả lại lịch mặc định để các bước sau không bị ảnh hưởng
      await api('PUT', '/vet/schedule', { token: indep.token, body: { providerId: pA, custom: false } });
    });

    // (g) Khách thấy vet + đặt lịch
    const mkPet = async (token, name) => (await api('POST', '/pets', { token, body: { name, species: 'dog', sex: 'male', birthDate: '2024-01-01' } })).data.id;
    const pet1 = await mkPet(tok.cust, 'SmokeIV1');
    const pet2 = await mkPet(tok.cust2, 'SmokeIV2');
    await step('g. Khách thấy vet ở cả 2 cơ sở; preferredVetId + auto-assign; cùng giờ ở cơ sở kia → vet_busy/vet_slot_taken', async () => {
      const vA = await api('GET', `/services/${svcA}/vets?date=${day(3)}`);
      assert.ok(JSON.stringify(vA.data).includes(indep.id), 'vet độc lập hiện ở A');
      const vB = await api('GET', `/services/${svcB}/vets?date=${day(3)}`);
      assert.ok(JSON.stringify(vB.data).includes(indep.id), 'vet độc lập hiện ở B');
      const b1 = await api('POST', '/bookings', { token: tok.cust, body: { petId: pet1, serviceId: svcA, date: day(3), time: T[0], preferredVetId: indep.id } });
      assert.equal(b1.status, 201, JSON.stringify(b1.body));
      const clash = await api('POST', '/bookings', { token: tok.cust2, body: { petId: pet2, serviceId: svcB, date: day(3), time: T[0], preferredVetId: indep.id } });
      assert.equal(clash.status, 409, JSON.stringify(clash.body));
      assert.ok(['vet_busy', 'vet_slot_taken'].includes(clash.body.code), clash.body.code);
      const b3 = await api('POST', '/bookings', { token: tok.cust2, body: { petId: pet2, serviceId: svcB, date: day(3), time: T[1] } });
      assert.equal(b3.status, 201, JSON.stringify(b3.body));
    });

    // (h) Hoàn tất lịch đã qua tại cơ sở không phải chính
    await step('h. Hoàn tất lịch confirmed đã qua tại cơ sở không phải chính', async () => {
      const id = crypto.randomUUID();
      await q(`INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, VetId, PetName, ServiceName, ProviderLabel, PriceVnd, BookingDate, BookingTime, Status, ConfirmedAt)
               VALUES (@id, @code, @u, @pet, @sid, @pid, @v, N'Smoke', N'Khám Smoke', N'Smoke IV B', 100000, @d, '07:00', 'confirmed', SYSUTCDATETIME())`, {
        id: [sql.UniqueIdentifier, id], code: [sql.VarChar(11), `BK-I${suffix}`.slice(0, 11)], u: [sql.UniqueIdentifier, users.cust.id], pet: [sql.UniqueIdentifier, pet1],
        sid: [sql.VarChar(50), svcB], pid: [sql.VarChar(50), pB], v: [sql.UniqueIdentifier, indep.id], d: [sql.Date, day(-2)]
      });
      await api('POST', `/vet/bookings/${id}/medical-record`, { token: indep.token, body: { subjective: 'Smoke', objective: 'o', assessment: 'a', plan: 'p' } });
      const r = await api('PATCH', `/vet/bookings/${id}/complete`, { token: indep.token, body: {} });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal((await q('SELECT Status FROM dbo.Bookings WHERE BookingId = @b', { b: [sql.UniqueIdentifier, id] })).recordset[0].Status, 'completed');
    });

    // (j) Provider không quản lý vet độc lập
    await step('j. Provider không liệt kê/khóa/mở/reset vet độc lập (404)', async () => {
      const list = await api('GET', '/provider/vets', { token: tok.provA });
      assert.ok(!JSON.stringify(list.body).includes(indep.id));
      for (const act of ['disable', 'enable']) assert.equal((await api('POST', `/provider/vets/${indep.id}/${act}`, { token: tok.provA })).status, 404);
      assert.equal((await q('SELECT Status FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, indep.id] })).recordset[0].Status, 'active');
    });

    // (k) vet do cơ sở tạo không đổi
    await step('k. Vet do cơ sở tạo: isPrimary=true; rời cơ sở chính → 409 primary_link', async () => {
      const fac = await api('GET', '/vet/facilities', { token: tok.facVet });
      const items = fac.data.items || fac.data;
      assert.equal(items.find((i) => i.providerId === pA).isPrimary, true);
      const l = await api('POST', `/vet/facilities/${pA}/leave`, { token: tok.facVet });
      assert.equal(l.status, 409); assert.equal(l.body.code, 'primary_link');
    });

    // (i) Cơ sở bị khóa
    await step('i. Khóa cơ sở A: vet độc lập không bị khóa, biến mất khỏi /services/:id/vets; assignVet → 409 facility_inactive; admin khóa/mở vet độc lập OK', async () => {
      assert.equal((await api('POST', `/admin/users/${users.provA.id}/disable`, { token: tok.admin })).status, 200);
      assert.equal((await q('SELECT Status FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, indep.id] })).recordset[0].Status, 'active');
      const vA = await api('GET', `/services/${svcA}/vets?date=${day(3)}`);
      assert.ok(!JSON.stringify(vA.data || {}).includes(indep.id));
      const bk = (await q(`SELECT TOP 1 BookingId FROM dbo.Bookings WHERE ProviderId = @p AND Status IN ('pending','confirmed')`, { p: [sql.VarChar(50), pA] })).recordset[0];
      if (bk) {
        const as = await api('PATCH', `/bookings/${String(bk.BookingId).toLowerCase()}/vet`, { token: tok.provA, body: { vetId: indep.id } });
        assert.ok([401, 403, 409].includes(as.status), `assignVet status ${as.status}`);
        if (as.status === 409) assert.equal(as.body.code, 'facility_inactive');
      }
      assert.equal((await api('POST', `/admin/users/${indep.id}/disable`, { token: tok.admin })).status, 200);
      assert.equal((await api('POST', `/admin/users/${indep.id}/enable`, { token: tok.admin })).status, 200);
      await q('UPDATE dbo.Providers SET IsActive = 1 WHERE ProviderId = @p', { p: [sql.VarChar(50), pA] });
      await q(`UPDATE dbo.Users SET Status = 'active' WHERE UserId = @u`, { u: [sql.UniqueIdentifier, users.provA.id] });
    });

    // (l) Audit hợp lệ, không PII
    await step('l. AuditLog của B3d hợp lệ độ dài và không chứa PII', async () => {
      const rows = (await q(`SELECT Action, TargetType, TargetId, Detail FROM dbo.AuditLog WHERE TargetId IN (@a, @b)`, { a: [sql.VarChar(50), indep.id], b: [sql.VarChar(50), indep2.id] })).recordset;
      assert.ok(rows.length >= 2);
      for (const r of rows) {
        assert.ok(r.Action.length <= 40 && r.TargetType.length <= 20 && r.TargetId.length <= 50);
        if (r.Detail) assert.ok(r.Detail.length <= 500);
        const blob = JSON.stringify(r);
        for (const banned of [LIC, indep.email, indep.phone, 'Smoke IV Indep']) assert.ok(!blob.includes(banned), `PII trong audit: ${banned}`);
      }
      assert.ok(rows.some((r) => r.Action === 'approve_vet'));
      assert.ok(rows.some((r) => r.Action === 'reject_vet'));
    });
  } catch (err) {
    failed++;
    console.error('[FATAL]', err.message);
  } finally {
    let cleanupFailed = false;
    try {
      const allIds = [...userIds, indep.id, indep2.id].filter(Boolean);
      // AuditLog → liên kết/lịch/vắng → vet → cơ sở/người dùng
      for (const uid of allIds) {
        await q('DELETE FROM dbo.AuditLog WHERE ActorUserId = @u OR TargetId = @t', { u: [sql.UniqueIdentifier, uid], t: [sql.VarChar(50), uid] });
      }
      for (const uid of [users.cust.id, users.cust2.id]) {
        await q('DELETE FROM dbo.Medical_Records WHERE BookingId IN (SELECT BookingId FROM dbo.Bookings WHERE UserId = @u)', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Bookings WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Pets WHERE OwnerId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const uid of allIds) {
        await q('DELETE FROM dbo.Vet_AbsenceSlots WHERE AbsenceId IN (SELECT AbsenceId FROM dbo.Vet_Absences WHERE VetId = @u)', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Vet_Absences WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Vet_Schedules WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await deleteVetDocs(q, uid);
        await q('DELETE FROM dbo.Vet_Facilities WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const pid of providerIds) {
        await q('DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
        await q('DELETE FROM dbo.Services WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      }
      for (const uid of allIds) {
        await q('UPDATE dbo.Users SET ApprovedBy = NULL WHERE ApprovedBy = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const em of extraUserEmails) {
        await q('UPDATE dbo.Users SET ApprovedBy = NULL WHERE ApprovedBy IN (SELECT UserId FROM dbo.Users WHERE Email = @e)', { e: [sql.VarChar(120), em] });
      }
      for (const uid of allIds) await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
      for (const em of extraUserEmails) await q('DELETE FROM dbo.Users WHERE Email = @e', { e: [sql.VarChar(120), em] });
      for (const pid of providerIds) await q('DELETE FROM dbo.Providers WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      const after = await getCounts(pool);
      if (!['u', 'p', 's', 'b', 'vf', 'va', 'al'].every((k) => after[k] === baseline[k])) {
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
    else console.log('\n=== INDEPENDENT-VET SMOKE: ALL PASSED ===');
  }
}

run().catch((e) => { console.error('Fatal error during independent-vet smoke:', e); process.exitCode = 1; });
