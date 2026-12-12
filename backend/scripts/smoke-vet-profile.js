'use strict';
/**
 * V1-BE (F-7) smoke trên SQL Server THẬT: hồ sơ chuyên môn bác sĩ, hạn CCHN, gia hạn, chặn license_expired.
 * Cách chạy: node backend/scripts/smoke-vet-profile.js   (cần migration 020 đã áp dụng)
 * Thoát != 0 khi một bước lỗi, khi dọn dẹp lỗi hoặc khi số liệu nền (baseline) bị lệch.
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
const ymd = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d ? String(d).slice(0, 10) : null);

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.Users) AS u, (SELECT COUNT(*) FROM dbo.Providers) AS p,
           (SELECT COUNT(*) FROM dbo.Services) AS s, (SELECT COUNT(*) FROM dbo.Bookings) AS b,
           (SELECT COUNT(*) FROM dbo.Vet_Facilities) AS vf, (SELECT COUNT(*) FROM dbo.Pets) AS pt,
           (SELECT COUNT(*) FROM dbo.AuditLog) AS al`);
  return r.recordset[0];
}

async function run() {
  console.log('=== PETCARE AI HUB V1-BE VET-PROFILE SMOKE (REAL SQL SERVER) ===');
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
  const pA = `smoke-vp-a-${tag}`;
  const pB = `smoke-vp-b-${tag}`;
  const providerIds = [pA, pB];
  const svcA = `smoke-vp-sa-${tag}`;
  const pw = 'SmokePass123!';
  const L1 = `SMKVP1${suffix}`;
  const L2 = `SMKVP2${suffix}`;
  const L3 = `SMKVP3${suffix}`;
  const L9 = `SMKVP9${suffix}`;
  const BIO = `Smoke bio ${suffix}`;
  const mkU = (k, role, pid, n, extra = {}) => ({ id: crypto.randomUUID(), email: `smoke_vp_${k}_${tag}@example.com`, phone: `0${n}${suffix}`, role, pid, name: `Smoke VP ${k}`, ...extra });
  const users = {
    admin: mkU('admin', 'admin', null, 981), admin2: mkU('admin2', 'admin', null, 982),
    provA: mkU('provA', 'provider', pA, 983), provB: mkU('provB', 'provider', pB, 984),
    vet1: mkU('vet1', 'vet', null, 985, { lic: L1, exp: day(400) }),
    vet2: mkU('vet2', 'vet', null, 986, { lic: L2, exp: null }),
    cust: mkU('cust', 'customer', null, 987)
  };
  const extra = {
    dup: { email: `smoke_vp_dup_${tag}@example.com`, phone: `0988${suffix}` },
    r1: { email: `smoke_vp_r1_${tag}@example.com`, phone: `0989${suffix}` },
    r2: { email: `smoke_vp_r2_${tag}@example.com`, phone: `0976${suffix}` },
    r3: { email: `smoke_vp_r3_${tag}@example.com`, phone: `0977${suffix}` }
  };
  const extraEmails = Object.values(extra).map((x) => x.email);
  const seededIds = Object.values(users).map((u) => u.id);
  const tok = {};
  const login = async (email) => (await api('POST', '/auth/login', { body: { identifier: email, password: pw } })).data?.token;
  const setExpiry = (id, value) => q('UPDATE dbo.Users SET OrgLicenseExpiresOn = @e WHERE UserId = @u', { e: [sql.Date, value], u: [sql.UniqueIdentifier, id] });
  const getUser = async (id) => (await q('SELECT OrgLicenseNo, OrgLicenseExpiresOn, PendingLicenseExpiresOn, Specialty, ExperienceYears, Bio FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, id] })).recordset[0];
  const userIdByEmail = async (em) => String((await q('SELECT UserId FROM dbo.Users WHERE Email = @e', { e: [sql.VarChar(120), em] })).recordset[0].UserId).toLowerCase();
  let petId = null;
  const bookingIds = [];

  try {
    // (a) Migration 020: cột, CHECK, chỉ mục
    await step('a. Migration 020: 7 cột, CK_Users_VetProfile, UX_Users_VetLicense_Active hoạt động đúng', async () => {
      const cols = (await q(`SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA='dbo' AND TABLE_NAME='Users'
        AND COLUMN_NAME IN ('OrgLicenseExpiresOn','PendingLicenseExpiresOn','PendingLicenseRequestedAt','Specialty','Qualifications','ExperienceYears','Bio')`)).recordset;
      assert.equal(cols.length, 7, 'thiếu cột mới trên dbo.Users');
      assert.equal((await q(`SELECT 1 AS x FROM sys.check_constraints WHERE name = 'CK_Users_VetProfile' AND parent_object_id = OBJECT_ID('dbo.Users')`)).recordset.length, 1, 'thiếu CK_Users_VetProfile');
      assert.equal((await q(`SELECT 1 AS x FROM sys.indexes WHERE name = 'UX_Users_VetLicense_Active' AND object_id = OBJECT_ID('dbo.Users')`)).recordset.length, 1, 'thiếu UX_Users_VetLicense_Active');
      const tmp = [];
      const ins = async (role, status, license, tail, cols2 = {}) => {
        const id = crypto.randomUUID();
        tmp.push(id);
        await q(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword, OrgLicenseNo, Specialty, ExperienceYears)
                 VALUES (@id, @e, @ph, 'x', N'Smoke VP chk', @r, @s, NULL, 0, @l, @sp, @ex)`, {
          id: [sql.UniqueIdentifier, id], e: [sql.VarChar(120), `smoke_vp_chk${tail}_${tag}@example.com`], ph: [sql.VarChar(20), `095${tail}${suffix}`.slice(0, 20)],
          r: [sql.VarChar(20), role], s: [sql.VarChar(20), status], l: [sql.VarChar(50), license],
          sp: [sql.NVarChar(120), cols2.specialty || null], ex: [sql.TinyInt, cols2.exp === undefined ? null : cols2.exp]
        });
      };
      try {
        await assert.rejects(() => ins('customer', 'active', null, '1', { specialty: 'Nội khoa' }), /CK_Users_VetProfile/);
        await assert.rejects(() => ins('vet', 'active', `SMKCHK0${suffix}`, '2', { exp: 61 }), /CK_Users_VetProfile|arithmetic|conflicted/i);
        await ins('vet', 'active', `SMKCHK1${suffix}`, '3', { exp: 60 });
        await assert.rejects(() => ins('vet', 'active', `SMKCHK1${suffix}`, '4'), /UX_Users_VetLicense_Active/);
        await ins('vet', 'pending', `SMKCHK2${suffix}`, '5');
        await ins('vet', 'pending', `SMKCHK2${suffix}`, '6');
        await ins('provider', 'pending', `SMKCHK3${suffix}`, '7');
        await ins('provider', 'pending', `SMKCHK3${suffix}`, '8');
      } finally {
        for (const id of tmp) await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, id] });
      }
    });

    // Seed
    const pwHash = bcrypt.hashSync(pw, 10);
    await q(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsSample, IsActive) VALUES (@a, N'Smoke VP A', 'clinic', N'Q1', 0, 1), (@b, N'Smoke VP B', 'clinic', N'Q2', 0, 1)`,
      { a: [sql.VarChar(50), pA], b: [sql.VarChar(50), pB] });
    for (const u of Object.values(users)) {
      await q(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword, OrgLicenseNo, OrgLicenseExpiresOn)
               VALUES (@id, @e, @ph, @h, @n, @r, 'active', @p, 0, @l, @x)`, {
        id: [sql.UniqueIdentifier, u.id], e: [sql.VarChar(120), u.email], ph: [sql.VarChar(20), u.phone], h: [sql.VarChar(200), pwHash],
        n: [sql.NVarChar(100), u.name], r: [sql.VarChar(20), u.role], p: [sql.VarChar(50), u.pid],
        l: [sql.VarChar(50), u.lic || null], x: [sql.Date, u.exp || null]
      });
    }
    for (const v of [users.vet1, users.vet2]) {
      await q(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt) VALUES (@v, @p, 'active', SYSUTCDATETIME())`,
        { v: [sql.UniqueIdentifier, v.id], p: [sql.VarChar(50), pA] });
    }
    await q(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsActive)
             VALUES (@id, @pid, 'medical', N'Khám & điều trị', N'Khám Smoke VP', 100000, N'lần', 5, 1)`, { id: [sql.VarChar(50), svcA], pid: [sql.VarChar(50), pA] });
    for (const [k, u] of Object.entries(users)) tok[k] = await login(u.email);
    assert.ok(Object.values(tok).every(Boolean), 'đăng nhập seed thất bại');
    petId = (await api('POST', '/pets', { token: tok.cust, body: { name: 'Smoke VP Pet', species: 'dog', sex: 'male', birthDate: '2024-01-01' } })).data.id;
    assert.ok(petId, 'tạo thú cưng thất bại');

    // (b) Đăng ký vet với licenseExpiresOn
    const regBody = (e, over = {}) => ({ role: 'vet', fullName: 'Smoke VP Reg', email: e.email, phone: e.phone, password: pw, licenseNo: L1, orgArea: 'Quận 1', licenseExpiresOn: day(500), ...over });
    await step('b. Đăng ký vet: thiếu/quá khứ/xa > 15 năm → 422 errors.licenseExpiresOn; hợp lệ → 201 pending; trùng số CCHN lúc đăng ký KHÔNG bị chặn', async () => {
      for (const bad of [undefined, day(-1), today, day(365 * 16), '2026-13-40']) {
        const r = await api('POST', '/auth/register', { body: regBody(extra.dup, { licenseExpiresOn: bad }) });
        assert.equal(r.status, 422, String(bad));
        assert.ok(r.body.errors && r.body.errors.licenseExpiresOn, String(bad));
      }
      const cust = await api('POST', '/auth/register', { body: { role: 'customer', fullName: 'Smoke VP C', email: extra.r3.email, phone: extra.r3.phone, password: pw, licenseExpiresOn: day(500) } });
      assert.equal(cust.status, 422, 'vai trò khác gửi licenseExpiresOn');
      const ok = await api('POST', '/auth/register', { body: regBody(extra.dup) });
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
      assert.equal(ok.data.user.status, 'pending');
      assert.equal(ymd((await getUser(await userIdByEmail(extra.dup.email))).OrgLicenseExpiresOn), day(500));
    });

    // (c) Trùng số CCHN khi duyệt
    await step('c. Admin duyệt bản trùng số CCHN với bác sĩ active → 409 license_duplicate; hai admin duyệt đồng thời hai bản trùng → đúng một thành công', async () => {
      const dupId = await userIdByEmail(extra.dup.email);
      const r = await api('POST', `/admin/users/${dupId}/approve`, { token: tok.admin, body: {} });
      assert.equal(r.status, 409, JSON.stringify(r.body));
      assert.equal(r.body.code, 'license_duplicate');
      assert.equal((await api('POST', `/admin/users/${dupId}/reject`, { token: tok.admin, body: { reason: 'Smoke trùng CCHN' } })).status, 200);
      assert.equal((await api('POST', '/auth/register', { body: regBody(extra.r1, { licenseNo: L9 }) })).status, 201);
      assert.equal((await api('POST', '/auth/register', { body: regBody(extra.r2, { licenseNo: L9 }) })).status, 201);
      const [id1, id2] = [await userIdByEmail(extra.r1.email), await userIdByEmail(extra.r2.email)];
      const [a, b] = await Promise.all([
        api('POST', `/admin/users/${id1}/approve`, { token: tok.admin, body: {} }),
        api('POST', `/admin/users/${id2}/approve`, { token: tok.admin2, body: {} })
      ]);
      assert.deepEqual([a.status, b.status].sort(), [200, 409], JSON.stringify([a.body, b.body]));
      assert.ok([a.body.code, b.body.code].includes('license_duplicate'));
      const active = (await q(`SELECT COUNT(*) AS c FROM dbo.Users WHERE OrgLicenseNo = @l AND Role = 'vet' AND Status = 'active'`, { l: [sql.VarChar(50), L9] })).recordset[0].c;
      assert.equal(Number(active), 1);
    });

    // (d) Hồ sơ chuyên môn + gia hạn
    await step('d. PUT /auth/me hồ sơ chuyên môn; orgLicenseNo bị khóa; provider gửi specialty 422; vetProfile chỉ của chính mình', async () => {
      assert.equal((await api('PUT', '/auth/me', { token: tok.vet1, body: { orgLicenseNo: 'HACK-1' } })).status, 422);
      assert.equal((await api('PUT', '/auth/me', { token: tok.provA, body: { specialty: 'Nội khoa' } })).status, 422);
      assert.equal((await api('PUT', '/auth/me', { token: tok.vet1, body: { experienceYears: 61 } })).status, 422);
      const r = await api('PUT', '/auth/me', { token: tok.vet1, body: { specialty: 'Ngoại khoa', experienceYears: 4, bio: BIO, orgArea: 'Quận 7' } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.data.user.vetProfile.specialty, 'Ngoại khoa');
      assert.equal(r.data.user.vetProfile.bio, BIO);
      const me = await api('GET', '/auth/me', { token: tok.vet1 });
      assert.equal(me.data.user.vetProfile.licenseNo, L1);
      assert.equal(me.data.user.vetProfile.licenseStatus, 'valid');
      const meProv = await api('GET', '/auth/me', { token: tok.provA });
      assert.ok(!meProv.data.user.vetProfile, 'provider không có vetProfile');
      assert.equal((await getUser(users.vet1.id)).Specialty, 'Ngoại khoa');
    });

    await step('e. Gia hạn: ngày không hợp lệ 422; hợp lệ vào trường chờ; Admin duyệt (409 sai ngày / không có yêu cầu) và từ chối', async () => {
      for (const bad of [today, day(400), day(365 * 16)]) {
        assert.equal((await api('PUT', '/auth/me', { token: tok.vet1, body: { licenseExpiresOn: bad } })).status, 422, bad);
      }
      const r = (await addRenewalRow(q, users.vet1.id), await api('PUT', '/auth/me', { token: tok.vet1, body: { licenseExpiresOn: day(800) } }));
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.equal(r.data.user.vetProfile.pendingLicenseExpiresOn, day(800));
      assert.equal(r.data.user.vetProfile.licenseExpiresOn, day(400));
      const u0 = await getUser(users.vet1.id);
      assert.equal(ymd(u0.OrgLicenseExpiresOn), day(400)); assert.equal(ymd(u0.PendingLicenseExpiresOn), day(800));
      const list = await api('GET', '/admin/users?role=vet&licenseRenewal=pending', { token: tok.admin });
      assert.equal(list.status, 200);
      assert.ok((list.data.users || []).some((u) => u.id === users.vet1.id && u.pendingLicenseExpiresOn === day(800)));
      assert.equal((await api('GET', '/admin/users?role=vet&licenseRenewal=bad', { token: tok.admin })).status, 422);
      assert.equal((await api('GET', '/admin/users?role=customer&licenseRenewal=pending', { token: tok.admin })).status, 422);
      const wrong = await api('POST', `/admin/users/${users.vet1.id}/license-renewal/approve`, { token: tok.admin, body: { expiresOn: day(801) } });
      assert.equal(wrong.status, 409); assert.equal(wrong.body.code, 'renewal_changed');
      const ok = await api('POST', `/admin/users/${users.vet1.id}/license-renewal/approve`, { token: tok.admin, body: { expiresOn: day(800) } });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      const u1 = await getUser(users.vet1.id);
      assert.equal(ymd(u1.OrgLicenseExpiresOn), day(800)); assert.equal(u1.PendingLicenseExpiresOn, null);
      const none = await api('POST', `/admin/users/${users.vet1.id}/license-renewal/approve`, { token: tok.admin, body: { expiresOn: day(800) } });
      assert.equal(none.status, 409); assert.equal(none.body.code, 'no_pending_renewal');
      assert.equal(((await addRenewalRow(q, users.vet1.id), await api('PUT', '/auth/me', { token: tok.vet1, body: { licenseExpiresOn: day(900) } }))).status, 200);
      assert.equal((await api('POST', `/admin/users/${users.vet1.id}/license-renewal/reject`, { token: tok.admin, body: {} })).status, 200);
      const u2 = await getUser(users.vet1.id);
      assert.equal(ymd(u2.OrgLicenseExpiresOn), day(800)); assert.equal(u2.PendingLicenseExpiresOn, null);
      assert.equal((await api('POST', `/admin/users/${users.cust.id}/license-renewal/approve`, { token: tok.admin, body: { expiresOn: day(800) } })).status, 400);
      assert.equal((await api('POST', `/admin/users/${crypto.randomUUID()}/license-renewal/approve`, { token: tok.admin, body: { expiresOn: day(800) } })).status, 404);
    });

    await step('f. Admin PATCH vet-license: trùng số bác sĩ active → 409; hợp lệ → 200; chỉ vet; audit không chứa số CCHN', async () => {
      assert.equal((await api('PATCH', `/admin/users/${users.vet1.id}/vet-license`, { token: tok.admin, body: {} })).status, 422);
      const dup = await api('PATCH', `/admin/users/${users.vet1.id}/vet-license`, { token: tok.admin, body: { licenseNo: L2 } });
      assert.equal(dup.status, 409); assert.equal(dup.body.code, 'license_duplicate');
      const ok = await api('PATCH', `/admin/users/${users.vet1.id}/vet-license`, { token: tok.admin, body: { licenseNo: L3 } });
      assert.equal(ok.status, 200, JSON.stringify(ok.body));
      assert.equal((await getUser(users.vet1.id)).OrgLicenseNo, L3);
      assert.ok((await api('PATCH', `/admin/users/${users.cust.id}/vet-license`, { token: tok.admin, body: { licenseNo: 'ABC123' } })).status >= 400);
      assert.equal((await api('PATCH', `/admin/users/${users.vet1.id}/vet-license`, { token: tok.provA, body: { licenseNo: L1 } })).status, 403);
    });

    // (g) Chặn khi hết hạn
    const mkBooking = async (over) => {
      const r = await api('POST', '/bookings', { token: tok.cust, body: { petId, serviceId: svcA, date: day(3), time: T[0], ...over } });
      if (r.data && r.data.id) bookingIds.push(r.data.id);
      return r;
    };
    await step('g. CCHN hết hạn: ẩn khỏi /services/:id/vets; preferredVetId/assignVet/requestLink → 422 license_expired; needsReassign license_expired; gia hạn → hết cờ', async () => {
      const b1 = await mkBooking({ time: T[0], preferredVetId: users.vet1.id });
      assert.equal(b1.status, 201, JSON.stringify(b1.body));
      assert.equal((await api('PATCH', `/bookings/${b1.data.id}/confirm`, { token: tok.provA })).status, 200);
      const b2 = await mkBooking({ time: T[2] });
      assert.equal(b2.status, 201, JSON.stringify(b2.body));
      await setExpiry(users.vet1.id, day(-1));

      const vets = await api('GET', `/services/${svcA}/vets?date=${day(3)}`);
      const ids = (vets.data.vets || []).map((v) => v.vetId);
      assert.ok(!ids.includes(users.vet1.id), 'vet hết hạn vẫn hiện');
      assert.ok(ids.includes(users.vet2.id), 'vet NULL hạn bị chặn nhầm');

      const pref = await mkBooking({ time: T[1], preferredVetId: users.vet1.id });
      assert.equal(pref.status, 422, JSON.stringify(pref.body)); assert.equal(pref.body.code, 'license_expired');
      const asg = await api('PATCH', `/bookings/${b2.data.id}/vet`, { token: tok.provA, body: { vetId: users.vet1.id } });
      assert.equal(asg.status, 422); assert.equal(asg.body.code, 'license_expired');
      assert.equal((await api('PATCH', `/bookings/${b2.data.id}/vet`, { token: tok.provA, body: { vetId: users.vet2.id } })).status, 200, 'vet NULL hạn phải gán được');
      assert.equal((await api('PATCH', `/bookings/${b2.data.id}/vet`, { token: tok.provA, body: { vetId: null } })).status, 200, 'vetId null luôn được');

      await completeVetProfile(q, users.vet1.id);
      const link = await api('POST', '/vet/facilities/requests', { token: tok.vet1, body: { providerId: pB } });
      assert.equal(link.status, 422, JSON.stringify(link.body)); assert.equal(link.body.code, 'license_expired');

      const nr = await api('GET', '/provider/bookings?needsReassign=1', { token: tok.provA });
      assert.equal(nr.status, 200);
      const row = (nr.data.items || []).find((x) => x.id === b1.data.id);
      assert.ok(row, 'b1 phải có cờ needsReassign');
      assert.equal(row.needsReassign, true); assert.equal(row.reassignReason, 'license_expired');
      assert.ok(nr.data.summary.needsReassign >= 1);

      assert.equal(((await addRenewalRow(q, users.vet1.id), await api('PUT', '/auth/me', { token: tok.vet1, body: { licenseExpiresOn: day(1000) } }))).status, 200);
      assert.equal((await api('GET', '/auth/me', { token: tok.vet1 })).data.user.vetProfile.licenseStatus, 'expired');
      assert.equal((await api('POST', `/admin/users/${users.vet1.id}/license-renewal/approve`, { token: tok.admin, body: { expiresOn: day(1000) } })).status, 200);
      const nr2 = await api('GET', '/provider/bookings?needsReassign=1', { token: tok.provA });
      assert.ok(!(nr2.data.items || []).some((x) => x.id === b1.data.id), 'cờ phải hết sau gia hạn');
      const vets2 = await api('GET', `/services/${svcA}/vets?date=${day(3)}`);
      assert.ok((vets2.data.vets || []).some((v) => v.vetId === users.vet1.id), 'vet phải quay lại danh sách');
    });

    await step('h. Xác nhận lịch có PreferredVetId hết hạn → thành công, KHÔNG tự gán; hoàn tất ca đã qua không bị chặn', async () => {
      const b3 = await mkBooking({ date: day(4), time: T[3], preferredVetId: users.vet1.id });
      assert.equal(b3.status, 201, JSON.stringify(b3.body));
      await setExpiry(users.vet1.id, day(-1));
      const c = await api('PATCH', `/bookings/${b3.data.id}/confirm`, { token: tok.provA });
      assert.equal(c.status, 200, JSON.stringify(c.body));
      const row = (await q('SELECT VetId, Status FROM dbo.Bookings WHERE BookingId = @b', { b: [sql.UniqueIdentifier, b3.data.id] })).recordset[0];
      assert.equal(row.Status, 'confirmed'); assert.equal(row.VetId, null);
      assert.equal((await api('POST', '/auth/login', { body: { identifier: users.vet1.email, password: pw } })).status, 200, 'đăng nhập không bị chặn');
      assert.equal((await api('GET', '/vet/overview', { token: tok.vet1 })).status, 200, 'xem dữ liệu không bị chặn');
      await setExpiry(users.vet1.id, day(1000));
    });

    await step('i. Hạn NULL: không bị chặn, licenseStatus=unknown', async () => {
      assert.equal((await api('GET', '/auth/me', { token: tok.vet2 })).data.user.vetProfile.licenseStatus, 'unknown');
      await completeVetProfile(q, users.vet2.id);
      const link = await api('POST', '/vet/facilities/requests', { token: tok.vet2, body: { providerId: pB } });
      assert.equal(link.status, 201, JSON.stringify(link.body));
      await q(`DELETE FROM dbo.Vet_Facilities WHERE VetId = @v AND ProviderId = @p`, { v: [sql.UniqueIdentifier, users.vet2.id], p: [sql.VarChar(50), pB] });
    });

    await step('j. DTO: khách thấy specialty/experienceYears/bio nhưng KHÔNG có CCHN/ngày/email/SĐT; cơ sở có liên kết thấy hồ sơ + hạn, cơ sở khác không', async () => {
      const vets = await api('GET', `/services/${svcA}/vets?date=${day(3)}`);
      const v1 = (vets.data.vets || []).find((v) => v.vetId === users.vet1.id);
      assert.ok(v1 && v1.specialty === 'Ngoại khoa' && v1.experienceYears === 4 && v1.bio === BIO);
      const raw = JSON.stringify(vets.body);
      for (const s of [L1, L2, L3, 'licenseNo', 'licenseExpiresOn', 'licenseStatus', users.vet1.email, users.vet1.phone]) assert.ok(!raw.includes(s), `lộ ${s}`);
      const links = await api('GET', '/provider/vet-links', { token: tok.provA });
      const it = (links.data.items || links.data || []).find((x) => x.vetId === users.vet1.id);
      assert.ok(it, 'cơ sở A phải thấy vet1');
      assert.equal(it.licenseNo, L3); assert.equal(it.licenseExpiresOn, day(1000)); assert.equal(it.specialty, 'Ngoại khoa');
      assert.ok(!('pendingLicenseExpiresOn' in it), 'cơ sở không được thấy ngày chờ');
      const linksB = await api('GET', '/provider/vet-links', { token: tok.provB });
      assert.ok(!JSON.stringify(linksB.body).includes(users.vet1.id), 'cơ sở B không có liên kết không được thấy vet1');
      assert.ok(!JSON.stringify((await api('GET', '/auth/me', { token: tok.cust })).body).includes('vetProfile'));
    });

    await step('k. AuditLog của F-7: độ dài hợp lệ, không chứa số CCHN / ngày / bio', async () => {
      const rows = (await q(`SELECT Action, TargetType, TargetId, Detail FROM dbo.AuditLog
        WHERE Action IN ('vet_license_renew_req','vet_license_renew_ok','vet_license_renew_no','vet_license_fix','profile_updated') AND TargetId = @t`, { t: [sql.VarChar(50), users.vet1.id] })).recordset;
      const actions = new Set(rows.map((r) => r.Action));
      for (const a of ['vet_license_renew_req', 'vet_license_renew_ok', 'vet_license_renew_no', 'vet_license_fix']) assert.ok(actions.has(a), `thiếu audit ${a}`);
      for (const r of rows) {
        assert.ok(r.Action.length <= 40 && r.TargetType.length <= 20 && String(r.TargetId).length <= 50);
        const d = r.Detail || '';
        assert.ok(d.length <= 500);
        for (const s of [L1, L2, L3, BIO, day(800), day(900), day(1000)]) assert.ok(!d.includes(s), `audit chứa dữ liệu cá nhân: ${s}`);
      }
      const ren = rows.find((r) => r.Action === 'vet_license_renew_req');
      assert.equal(ren.Detail, null);
    });
  } finally {
    let cleanupFailed = false;
    try {
      const extraIds = [];
      for (const em of extraEmails) {
        const r = (await q('SELECT UserId FROM dbo.Users WHERE Email = @e', { e: [sql.VarChar(120), em] })).recordset;
        if (r[0]) extraIds.push(String(r[0].UserId).toLowerCase());
      }
      const allIds = [...seededIds, ...extraIds];
      for (const uid of allIds) {
        await q('DELETE FROM dbo.AuditLog WHERE ActorUserId = @u OR TargetId = @t', { u: [sql.UniqueIdentifier, uid], t: [sql.VarChar(50), uid] });
      }
      for (const bid of bookingIds) await q('DELETE FROM dbo.AuditLog WHERE TargetId = @t', { t: [sql.VarChar(50), bid] });
      await q('DELETE FROM dbo.Bookings WHERE UserId = @u', { u: [sql.UniqueIdentifier, users.cust.id] });
      await q('DELETE FROM dbo.Pets WHERE OwnerId = @u', { u: [sql.UniqueIdentifier, users.cust.id] });
      for (const uid of allIds) {
        await q('DELETE FROM dbo.Vet_Absences WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] }).catch(() => {});
        await q('DELETE FROM dbo.Vet_Schedules WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Vet_Facilities WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await deleteVetDocs(q, uid);
      }
      for (const pid of providerIds) {
        await q('DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
        await q('DELETE FROM dbo.Services WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      }
      for (const uid of allIds) await q('UPDATE dbo.Users SET ApprovedBy = NULL WHERE ApprovedBy = @u', { u: [sql.UniqueIdentifier, uid] });
      for (const uid of allIds) await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
      for (const pid of providerIds) await q('DELETE FROM dbo.Providers WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      const after = await getCounts(pool);
      if (!['u', 'p', 's', 'b', 'vf', 'pt', 'al'].every((k) => after[k] === baseline[k])) {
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
    else console.log('\n=== VET-PROFILE SMOKE: ALL PASSED ===');
  }
}

run().catch((e) => { console.error('Fatal error during vet-profile smoke:', e); process.exitCode = 1; });