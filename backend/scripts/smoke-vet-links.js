'use strict';
/**
 * B1 smoke (SQL Server thật): chuỗi chi nhánh + liên kết bác sĩ–cơ sở + khóa lịch bác sĩ toàn cục.
 * Cách chạy: node backend/scripts/smoke-vet-links.js  (cần migration 015 đã áp dụng)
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
const { completeVetProfile, addRenewalRow, deleteVetDocs } = require('./lib/vet-doc-fixture');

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
      (SELECT COUNT(*) FROM dbo.Vet_Facilities) AS vf
  `);
  return r.recordset[0];
}

async function run() {
  console.log('=== PETCARE AI HUB B1 VET-LINKS SMOKE (REAL SQL SERVER) ===');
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
  console.log(`Baseline counts - Users: ${baseline.u}, Providers: ${baseline.p}, Services: ${baseline.s}, Bookings: ${baseline.b}, Vet_Facilities: ${baseline.vf}`);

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
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {})
      },
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json, data: json.data };
  }

  const tag = Date.now();
  const suffix = String(tag).slice(-6);
  const pParent = `smoke-vl-p1-${tag}`;
  const pChild = `smoke-vl-p2-${tag}`;
  const pOther = `smoke-vl-p3-${tag}`;
  const providerIds = [pParent, pChild, pOther];
  const svcParent = `smoke-vl-svc1-${tag}`;
  const svcChild = `smoke-vl-svc2-${tag}`;
  const pw = 'SmokePass123!';
  const users = {
    admin: { id: crypto.randomUUID(), email: `smoke_vl_admin_${tag}@example.com`, phone: `0981${suffix}`, role: 'admin', pid: null, name: 'Smoke VL Admin' },
    prov1: { id: crypto.randomUUID(), email: `smoke_vl_p1_${tag}@example.com`, phone: `0982${suffix}`, role: 'provider', pid: pParent, name: 'Smoke VL Prov 1' },
    prov2: { id: crypto.randomUUID(), email: `smoke_vl_p2_${tag}@example.com`, phone: `0983${suffix}`, role: 'provider', pid: pChild, name: 'Smoke VL Prov 2' },
    vet: { id: crypto.randomUUID(), email: `smoke_vl_vet_${tag}@example.com`, phone: `0984${suffix}`, role: 'vet', pid: pParent, name: 'Smoke VL Vet' },
    cust: { id: crypto.randomUUID(), email: `smoke_vl_cust_${tag}@example.com`, phone: `0985${suffix}`, role: 'customer', pid: null, name: 'Smoke VL Customer' }
  };
  const userIds = Object.values(users).map((u) => u.id);

  try {
    // (a) Migration 015 đã có đủ đối tượng
    await step('a. Migration 015 objects exist', async () => {
      for (const tbl of ['Vet_Facilities', 'Vet_Schedules', 'Vet_Absences', 'Vet_AbsenceSlots']) {
        const r = await pool.request().query(`SELECT OBJECT_ID('dbo.${tbl}', 'U') AS oid`);
        assert.ok(r.recordset[0].oid, `Missing table ${tbl}`);
      }
      const idx = await pool.request().query(
        `SELECT 1 AS ok FROM sys.indexes WHERE name = 'IX_Bookings_Slot_Vet' AND object_id = OBJECT_ID('dbo.Bookings')`
      );
      assert.ok(idx.recordset.length > 0, 'Missing IX_Bookings_Slot_Vet');
      // SLOT-B (migration 029): chỉ mục duy nhất bác sĩ-khung đã bị BỎ (cộng dồn phút thay cho một-bác-sĩ-một-khung).
      const oldUx = await pool.request().query(`SELECT 1 AS ok FROM sys.indexes WHERE name = 'UX_Bookings_Vet_GlobalSlot' AND object_id = OBJECT_ID('dbo.Bookings')`);
      assert.equal(oldUx.recordset.length, 0, 'UX_Bookings_Vet_GlobalSlot phải đã bị bỏ bởi migration 029');
    });

    // (b) Backfill: mọi vet có ProviderId đều có dòng Vet_Facilities
    await step('b. Backfill Vet_Facilities complete', async () => {
      const r = await pool.request().query(
        `SELECT COUNT(*) AS c FROM dbo.Users u
         WHERE u.Role = 'vet' AND u.ProviderId IS NOT NULL
           AND NOT EXISTS (SELECT 1 FROM dbo.Vet_Facilities vf WHERE vf.VetId = u.UserId AND vf.ProviderId = u.ProviderId)`
      );
      assert.equal(Number(r.recordset[0].c), 0, `unlinked vets: ${r.recordset[0].c}`);
    });

    // Seed dữ liệu
    const pwHash = bcrypt.hashSync(pw, 10);
    for (const [pid, name] of [[pParent, 'Smoke VL Parent'], [pChild, 'Smoke VL Child'], [pOther, 'Smoke VL Other']]) {
      await pool.request()
        .input('id', sql.VarChar(50), pid)
        .input('name', sql.NVarChar(150), name)
        .query(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsSample, IsActive) VALUES (@id, @name, 'clinic', N'Q1', 0, 1)`);
    }
    for (const u of Object.values(users)) {
      await pool.request()
        .input('id', sql.UniqueIdentifier, u.id)
        .input('email', sql.VarChar(120), u.email)
        .input('phone', sql.VarChar(20), u.phone)
        .input('hash', sql.VarChar(200), pwHash)
        .input('name', sql.NVarChar(100), u.name)
        .input('role', sql.VarChar(20), u.role)
        .input('pid', sql.VarChar(50), u.pid)
        .query(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword)
                VALUES (@id, @email, @phone, @hash, @name, @role, 'active', @pid, 0)`);
    }
    await pool.request()
      .input('vid', sql.UniqueIdentifier, users.vet.id)
      .input('pid', sql.VarChar(50), pParent)
      .query(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt) VALUES (@vid, @pid, 'active', SYSUTCDATETIME())`);
    for (const [sid, pid] of [[svcParent, pParent], [svcChild, pChild]]) {
      await pool.request()
        .input('id', sql.VarChar(50), sid)
        .input('pid', sql.VarChar(50), pid)
        .query(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, DurationMinutes, IsActive)
                VALUES (@id, @pid, 'medical', N'Khám & điều trị', N'Khám Smoke', 100000, N'lần', 3, 90, 1)`);
    }

    const login = async (u) => (await api('POST', '/auth/login', { body: { identifier: u.email, password: pw } })).data?.token;
    const tok = {};
    for (const [k, u] of Object.entries(users)) tok[k] = await login(u);
    assert.ok(Object.values(tok).every(Boolean), 'login failed for a seeded user');

    // (c) Chuỗi chi nhánh
    await step('c. Admin chain: self-parent 422, set 200, depth 409, has_branches 409, clear 200', async () => {
      const set = (id, parent) => api('PATCH', `/admin/providers/${id}/parent`, { token: tok.admin, body: { parentProviderId: parent } });
      assert.equal((await set(pChild, pChild)).status, 422);
      assert.equal((await set(pChild, pParent)).status, 200);
      const depth = await set(pOther, pChild);
      assert.equal(depth.status, 409); assert.equal(depth.body.code, 'chain_depth');
      const hasBr = await set(pParent, pOther);
      assert.equal(hasBr.status, 409); assert.equal(hasBr.body.code, 'chain_has_branches');
      assert.equal((await set(pChild, null)).status, 200);
      const nonAdmin = await api('PATCH', `/admin/providers/${pChild}/parent`, { token: tok.prov1, body: { parentProviderId: pParent } });
      assert.equal(nonAdmin.status, 403);
    });

    // (d) Yêu cầu liên kết -> cô lập -> duyệt -> yêu cầu lại 409
    await step('d. Vet link request -> isolation -> approve -> re-request 409', async () => {
      await completeVetProfile((text, inputs) => { const r = pool.request(); for (const [k, [t, v]] of Object.entries(inputs || {})) r.input(k, t, v); return r.query(text); }, users.vet.id); // cổng hồ sơ DOC-BE
      assert.equal((await api('POST', '/vet/facilities/requests', { token: tok.vet, body: { providerId: pChild } })).status, 201);
      const other = await api('GET', '/provider/vet-links?status=pending', { token: tok.prov1 });
      assert.equal(other.status, 200);
      assert.ok(!other.data.some((x) => x.vetId === users.vet.id), 'provider 1 must not see a link to another facility');
      const mine = await api('GET', '/provider/vet-links?status=pending', { token: tok.prov2 });
      assert.ok(mine.data.some((x) => x.vetId === users.vet.id), 'provider 2 must see the pending request');
      assert.equal((await api('POST', `/provider/vet-links/${users.vet.id}/approve`, { token: tok.prov2, body: {} })).status, 200);
      assert.equal((await api('POST', '/vet/facilities/requests', { token: tok.vet, body: { providerId: pChild } })).status, 409);
    });

    // (d2) V0: DTO liên kết cho cơ sở + giờ làm tại cơ sở + tổng quan bác sĩ
    await step('d2. V0: vet-links có licenseNo/area, email/phone chỉ ở active; /schedule custom=false/true, 404 cơ sở khác; /vet/overview.facilities', async () => {
      await pool.request()
        .input('u', sql.UniqueIdentifier, users.vet.id)
        .input('lic', sql.NVarChar(50), `SMK-VL-${suffix}`)
        .input('area', sql.NVarChar(100), 'Quan Smoke')
        .query(`UPDATE dbo.Users SET OrgLicenseNo = @lic, OrgArea = @area WHERE UserId = @u`);

      const act = await api('GET', '/provider/vet-links?status=active', { token: tok.prov2 });
      assert.equal(act.status, 200);
      const row = act.data.find((r) => r.vetId === users.vet.id);
      assert.ok(row, 'bác sĩ phải nằm trong danh sách active của cơ sở 2');
      assert.equal(row.licenseNo, `SMK-VL-${suffix}`);
      assert.equal(row.area, 'Quan Smoke');
      assert.equal(row.email, users.vet.email);
      assert.equal(row.phone, users.vet.phone);
      assert.equal(row.isPrimary, false);
      // dòng cơ sở chính (pParent): bác sĩ là bác sĩ của cơ sở → isPrimary = true
      const act1 = await api('GET', '/provider/vet-links?status=active', { token: tok.prov1 });
      const row1 = act1.data.find((r) => r.vetId === users.vet.id);
      assert.ok(row1 && row1.isPrimary === true);

      // lịch tại cơ sở 2: mặc định (custom=false) → 7 ngày × 8 khung; không lộ lý do vắng
      const s1 = await api('GET', `/provider/vet-links/${users.vet.id}/schedule`, { token: tok.prov2 });
      assert.equal(s1.status, 200, JSON.stringify(s1.body));
      assert.equal(s1.data.custom, false);
      assert.equal(s1.data.weekly.length, 7);
      // SLOT-0 (migration 026): lưới giờ hiện tại là 6 khung x 90 phút (backend/src/utils/time-slots.js
      // TIME_SLOTS). 8 là lưới CŨ trước migration 026, chỉ còn dùng để đọc dữ liệu cũ.
      assert.ok(s1.data.weekly.every((d) => d.slots.length === 6));
      assert.ok(!JSON.stringify(s1.body).includes('reason'));
      // custom=true ở cơ sở 2 → chỉ khung đã chọn; cơ sở 1 (chính) không bị ảnh hưởng
      const put = await api('PUT', '/vet/schedule', { token: tok.vet, body: { providerId: pChild, custom: true, weekly: [{ weekday: 2, slots: ['08:30'] }] } });
      assert.equal(put.status, 200, JSON.stringify(put.body));
      const s2 = await api('GET', `/provider/vet-links/${users.vet.id}/schedule`, { token: tok.prov2 });
      assert.equal(s2.data.custom, true);
      assert.deepEqual(s2.data.weekly.find((d) => d.weekday === 2).slots, ['08:30']);
      assert.equal(s2.data.weekly.find((d) => d.weekday === 1).slots.length, 0);
      const s3 = await api('GET', `/provider/vet-links/${users.vet.id}/schedule`, { token: tok.prov1 });
      assert.equal(s3.status, 200);
      assert.equal(s3.data.custom, false, 'lịch riêng ở cơ sở 2 không lộ sang cơ sở 1');
      assert.equal((await api('PUT', '/vet/schedule', { token: tok.vet, body: { providerId: pChild, custom: false } })).status, 200);

      // 404: cơ sở khác chưa liên kết (pOther không có liên kết với bác sĩ)
      const outsider = { id: crypto.randomUUID() };
      assert.equal((await api('GET', `/provider/vet-links/${outsider.id}/schedule`, { token: tok.prov2 })).status, 404);

      const ov = await api('GET', '/vet/overview', { token: tok.vet });
      assert.equal(ov.status, 200);
      assert.deepEqual(ov.data.facilities.map((f) => f.providerId).sort(), [pParent, pChild].sort());
      assert.equal(ov.data.pendingLinkCount, 0);
      assert.ok(ov.data.facility && ov.data.facility.id === pParent, 'facility (cơ sở chính) giữ nguyên');
    });

    // Chuẩn bị lịch: 2 thú cưng, 2 booking cùng ngày giờ ở 2 cơ sở khác nhau
    const todayYmd = nowInTz(new Date(), config.timezone).date;
    const futureDate = addDaysYmd(todayYmd, 2);
    const pet1 = (await api('POST', '/pets', { token: tok.cust, body: { name: 'SmokeVL1', species: 'dog', sex: 'male', birthDate: '2024-01-01' } })).data;
    const pet2 = (await api('POST', '/pets', { token: tok.cust, body: { name: 'SmokeVL2', species: 'cat', sex: 'female', birthDate: '2024-01-01' } })).data;
    assert.ok(pet1?.id && pet2?.id, 'pet creation failed');
    const bkChild = (await api('POST', '/bookings', { token: tok.cust, body: { petId: pet1.id, serviceId: svcChild, date: futureDate, time: '07:00' } })).data;
    const bkParent = (await api('POST', '/bookings', { token: tok.cust, body: { petId: pet2.id, serviceId: svcParent, date: futureDate, time: '07:00' } })).data;
    assert.ok(bkChild?.id && bkParent?.id, 'booking creation failed');
    assert.equal((await api('PATCH', `/bookings/${bkChild.id}/confirm`, { token: tok.prov2 })).status, 200);
    assert.equal((await api('PATCH', `/bookings/${bkParent.id}/confirm`, { token: tok.prov1 })).status, 200);
    // Gán bác sĩ cho booking ở cơ sở phụ trực tiếp bằng SQL: API gán vet hiện chỉ nhận bác sĩ thuộc cơ sở chính.
    await pool.request()
      .input('b', sql.UniqueIdentifier, bkChild.id)
      .input('v', sql.UniqueIdentifier, users.vet.id)
      .query(`UPDATE dbo.Bookings SET VetId = @v WHERE BookingId = @b`);

    // (e) Rời cơ sở bị chặn khi còn lịch sắp tới
    await step('e. Leave blocked: future booking (409 has_active_bookings), primary (409 primary_link)', async () => {
      const r = await api('POST', `/vet/facilities/${pChild}/leave`, { token: tok.vet, body: {} });
      assert.equal(r.status, 409);
      assert.equal(r.body.code, 'has_active_bookings');
      const prim = await api('POST', `/vet/facilities/${pParent}/leave`, { token: tok.vet, body: {} });
      assert.equal(prim.status, 409);
      assert.equal(prim.body.code, 'primary_link');
    });

    // (g) Trùng khung giờ bác sĩ trên toàn hệ thống
    await step('g. Global vet slot conflict -> 409 vet_slot_taken', async () => {
      const clash = await api('PATCH', `/bookings/${bkParent.id}/vet`, { token: tok.prov1, body: { vetId: users.vet.id } });
      assert.equal(clash.status, 409);
      assert.equal(clash.body.code, 'vet_slot_taken');
    });

    // (h) B3b: GET /admin/providers trên SQL Server thật (alias cột, COUNT + trang, LIKE escape, không lộ dữ liệu pháp lý)
    await step('h. Admin providers list: chain filters, q + LIKE escape, paging meta, no legal/contact leak, 422/403/401', async () => {
      const tagStr = String(tag);
      const get = (qs, token = tok.admin) => api('GET', `/admin/providers${qs}`, { token });
      const set = (id, parent) => api('PATCH', `/admin/providers/${id}/parent`, { token: tok.admin, body: { parentProviderId: parent } });
      const mine = (r) => r.data.items.filter((i) => i.providerId.includes(tagStr)).map((i) => i.providerId);
      const base = `?q=${encodeURIComponent('-' + tagStr)}&limit=50`;

      // Gắn dữ liệu pháp lý/liên hệ để chứng minh API không trả ra
      await pool.request()
        .input('id', sql.VarChar(50), pParent)
        .input('lic', sql.NVarChar(50), `SMK-LIC-${suffix}`)
        .input('tax', sql.VarChar(20), `SMK${suffix}`)
        .input('ph', sql.VarChar(20), `0977${suffix}`)
        .input('addr', sql.NVarChar(200), `Dia chi bi mat ${suffix}`)
        .query(`UPDATE dbo.Providers SET LicenseNo = @lic, TaxCode = @tax, Phone = @ph, Address = @addr WHERE ProviderId = @id`);

      // 1) Tất cả: tổng đúng, sắp xếp Name ASC (Child, Other, Parent), có area, branchCount = 0
      assert.equal((await set(pChild, null)).status, 200);
      const all = await get(base);
      assert.equal(all.status, 200);
      assert.deepEqual(all.data.items.map((i) => i.providerId), [pChild, pOther, pParent]);
      assert.equal(all.body.meta.total, 3);
      assert.equal(all.body.meta.page, 1);
      assert.ok(all.data.items.every((i) => i.area === 'Q1' && i.branchCount === 0 && i.parentProviderId === null && i.parentName === null && i.isActive === true && i.isSample === false));

      // 2) Gán chi nhánh -> từng giá trị chain
      assert.equal((await set(pChild, pParent)).status, 200);
      const parentSet = await get(`${base}&chain=parent`);
      assert.deepEqual(mine(parentSet), [pParent]);
      assert.equal(parentSet.data.items.find((i) => i.providerId === pParent).branchCount, 1);
      const branchSet = await get(`${base}&chain=branch`);
      assert.deepEqual(mine(branchSet), [pChild]);
      assert.equal(branchSet.data.items[0].parentProviderId, pParent);
      assert.equal(branchSet.data.items[0].parentName, 'Smoke VL Parent');
      assert.deepEqual(mine(await get(`${base}&chain=root`)), [pOther, pParent]);
      assert.deepEqual(mine(await get(`${base}&chain=standalone`)), [pOther]);
      assert.equal((await get(`${base}&chain=all`)).body.meta.total, 3);

      // 3) Gỡ -> branchCount về 0
      assert.equal((await set(pChild, null)).status, 200);
      assert.deepEqual(mine(await get(`${base}&chain=parent`)), []);
      assert.deepEqual(mine(await get(`${base}&chain=standalone`)), [pChild, pOther, pParent]);
      assert.equal((await get(base)).data.items.find((i) => i.providerId === pParent).branchCount, 0);

      // 4) q khớp tên (không phân biệt hoa thường) và ProviderId
      assert.deepEqual(mine(await get(`?q=${encodeURIComponent('smoke vl child')}&limit=50`)), [pChild]);
      assert.deepEqual(mine(await get(`?q=${encodeURIComponent(pOther.toUpperCase())}&limit=50`)), [pOther]);
      assert.deepEqual(mine(await get(`?q=${encodeURIComponent(pOther)}&limit=50`)), [pOther]);

      // 5) Ký tự đặc biệt của LIKE không khớp tràn lan
      for (const special of ['%', '_', '[', '[a-z]', '%%']) {
        const r = await get(`?q=${encodeURIComponent(special)}&limit=50`);
        assert.equal(r.status, 200, `q=${special}`);
        assert.deepEqual(mine(r), [], `q=${special} không được khớp cơ sở smoke`);
      }

      // 6) Phân trang / meta
      const p1 = await get(`?q=${encodeURIComponent('-' + tagStr)}&limit=2&page=1`);
      assert.equal(p1.data.items.length, 2);
      assert.deepEqual(p1.body.meta, { page: 1, limit: 2, total: 3, totalPages: 2 });
      const p2 = await get(`?q=${encodeURIComponent('-' + tagStr)}&limit=2&page=2`);
      assert.equal(p2.data.items.length, 1);
      const p3 = await get(`?q=${encodeURIComponent('-' + tagStr)}&limit=2&page=3`);
      assert.equal(p3.data.items.length, 0);
      assert.equal(p3.body.meta.total, 3);
      assert.equal(new Set([...p1.data.items, ...p2.data.items].map((i) => i.providerId)).size, 3);

      // 7) Không lộ dữ liệu pháp lý/liên hệ
      const raw = JSON.stringify((await get(base)).body);
      for (const banned of ['licenseNo', 'taxCode', 'phone', 'email', 'address', 'licenseDoc', 'ownerUserId', `SMK-LIC-${suffix}`, `SMK${suffix}`, `0977${suffix}`, `Dia chi bi mat ${suffix}`]) {
        assert.ok(!raw.includes(banned), `lộ ${banned}`);
      }

      // 8) 422 / 403 / 401
      const badChain = await get('?chain=nope');
      assert.equal(badChain.status, 422); assert.ok(badChain.body.errors && badChain.body.errors.chain);
      const badQ = await get(`?q=${'a'.repeat(101)}`);
      assert.equal(badQ.status, 422); assert.ok(badQ.body.errors && badQ.body.errors.q);
      assert.equal((await get('', tok.prov1)).status, 403);
      assert.equal((await get('', tok.cust)).status, 403);
      assert.equal((await get('', null)).status, 401);
    });
  } catch (err) {
    failed++;
    console.error('[FATAL]', err.message);
  } finally {
    let cleanupFailed = false;
    try {
      const q = (text, inputs) => {
        const r = pool.request();
        for (const [k, [t, v]] of Object.entries(inputs || {})) r.input(k, t, v);
        return r.query(text);
      };
      for (const uid of userIds) {
        await q('DELETE FROM dbo.AuditLog WHERE ActorUserId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      await q('DELETE FROM dbo.Bookings WHERE UserId = @u', { u: [sql.UniqueIdentifier, users.cust.id] });
      await q('DELETE v FROM dbo.Vaccinations v JOIN dbo.Pets p ON p.PetId = v.PetId WHERE p.OwnerId = @u', { u: [sql.UniqueIdentifier, users.cust.id] });
      await q('DELETE FROM dbo.Pets WHERE OwnerId = @u', { u: [sql.UniqueIdentifier, users.cust.id] });
      for (const pid of providerIds) {
        await q('DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
        await q('UPDATE dbo.Providers SET ParentProviderId = NULL WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      }
      for (const uid of userIds) {
        await deleteVetDocs(q, uid);
        await q('DELETE FROM dbo.Vet_Facilities WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const pid of providerIds) {
        await q('DELETE FROM dbo.Services WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      }
      for (const uid of userIds) {
        await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const pid of providerIds) {
        await q('DELETE FROM dbo.Providers WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      }
      const after = await getCounts(pool);
      const ok = ['u', 'p', 's', 'b', 'vf'].every((k) => after[k] === baseline[k]);
      if (!ok) {
        failed++;
        console.error(`[FAIL] Baseline counts not restored: ${JSON.stringify(baseline)} -> ${JSON.stringify(after)}`);
      } else {
        console.log(`[PASS] Baseline counts restored - U:${after.u} P:${after.p} S:${after.s} B:${after.b} VF:${after.vf}`);
      }
      console.log('[CLEANUP] Removed smoke-vet-links test data.');
    } catch (e) {
      cleanupFailed = true;
      console.error('[CLEANUP ERROR]', e.message);
    }
    await pool.close();
    if (appPool && typeof appPool.close === 'function') await appPool.close();
    await new Promise((r) => server.close(r));
    if (failed > 0 || cleanupFailed) process.exitCode = 1;
    else console.log('\n=== VET-LINKS SMOKE: ALL PASSED ===');
  }
}

run().catch((e) => { console.error('Fatal error during vet-links smoke:', e); process.exitCode = 1; });
