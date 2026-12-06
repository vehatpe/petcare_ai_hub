'use strict';
/**
 * S41-BE (F-6) smoke (SQL Server thật): khai báo sức khỏe, health-screening, ngày tái khám, khóa tiêm chủng,
 * vet_not_applicable, cảnh báo điều phối needsReassign, chuyển chi nhánh giữ khai báo, audit hợp lệ.
 * Cách chạy: node backend/scripts/smoke-health-screening.js  (cần migration 019 đã áp dụng)
 * Chủ dự án chạy; AI chỉ viết, không chạy. Thoát != 0 nếu một bước lỗi, dọn dẹp lỗi hoặc baseline bị lệch.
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

const T = ['08:30', '09:30', '10:30', '14:00', '15:30', '16:30', '18:00', '19:30'];
const DECL_MSG = 'Vui lòng xác nhận tình trạng sức khỏe của thú cưng trước khi đặt lịch này.';
const NOTE = 'Bác sĩ đã báo vắng vào thời gian này';
const XSS = '<img src=x onerror=alert(1)>';
const REASON = 'Việc riêng SMOKE-F6';

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.Users) AS u, (SELECT COUNT(*) FROM dbo.Providers) AS p,
           (SELECT COUNT(*) FROM dbo.Services) AS s, (SELECT COUNT(*) FROM dbo.Bookings) AS b,
           (SELECT COUNT(*) FROM dbo.Vet_Facilities) AS vf, (SELECT COUNT(*) FROM dbo.Vet_Absences) AS va,
           (SELECT COUNT(*) FROM dbo.Medical_Records) AS mr, (SELECT COUNT(*) FROM dbo.Vaccinations) AS vc,
           (SELECT COUNT(*) FROM dbo.AuditLog) AS al`);
  return r.recordset[0];
}

async function run() {
  console.log('=== PETCARE AI HUB F-6 HEALTH-SCREENING SMOKE (REAL SQL SERVER) ===');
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
  const pA = `smoke-hs-a-${tag}`;
  const pB = `smoke-hs-b-${tag}`;
  const pBr = `smoke-hs-br-${tag}`; // chi nhánh của pA (chuyển chi nhánh)
  const providerIds = [pBr, pA, pB]; // chi nhánh xóa trước cơ sở gốc
  const svc = { med: `smoke-hs-med-${tag}`, groom: `smoke-hs-gro-${tag}`, hotel: `smoke-hs-hot-${tag}`, emg: `smoke-hs-emg-${tag}`, groomBr: `smoke-hs-grb-${tag}` };
  const pw = 'SmokePass123!';
  const mkU = (k, role, pid, n) => ({ id: crypto.randomUUID(), email: `smoke_hs_${k}_${tag}@example.com`, phone: `0${n}${suffix}`, role, pid, name: `Smoke HS ${k}` });
  const users = {
    provA: mkU('provA', 'provider', pA, 981), provB: mkU('provB', 'provider', pB, 982),
    vet1: mkU('vet1', 'vet', pA, 983), vet2: mkU('vet2', 'vet', pA, 984),
    cust: mkU('cust', 'customer', null, 985), cust2: mkU('cust2', 'customer', null, 986)
  };
  const userIds = Object.values(users).map((u) => u.id);
  const lc = (v) => String(v).toLowerCase();

  try {
    // (a) schema migration 019
    await step('a. migration 019: cột mới, DEFAULT, CK_Bookings_HealthNotes và CK_MedicalRecords_NextVisit tồn tại, đã tin cậy', async () => {
      const cols = (await q(`SELECT o.name AS t, c.name AS c FROM sys.columns c JOIN sys.objects o ON o.object_id = c.object_id
        WHERE (o.name = 'Bookings' AND c.name IN ('HealthDeclaration','HealthNotes','HealthDeclaredAt')) OR (o.name = 'Medical_Records' AND c.name = 'NextVisitDate')`)).recordset;
      assert.equal(cols.length, 4, 'thiếu cột');
      const df = (await q(`SELECT COUNT(*) AS n FROM sys.default_constraints WHERE name = 'DF_Bookings_HealthDecl'`)).recordset[0].n;
      assert.equal(df, 1);
      const cks = (await q(`SELECT name, is_not_trusted AS nt FROM sys.check_constraints WHERE name IN ('CK_Bookings_HealthNotes','CK_MedicalRecords_NextVisit')`)).recordset;
      assert.equal(cks.length, 2, 'thiếu CHECK');
      assert.ok(cks.every((c) => Number(c.nt) === 0), 'CHECK chưa WITH CHECK');
    });

    // Seed
    const pwHash = bcrypt.hashSync(pw, 10);
    for (const [pid, name, parent] of [[pA, 'Smoke HS A', null], [pB, 'Smoke HS B', null], [pBr, 'Smoke HS A CN2', pA]]) {
      await q(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsSample, IsActive) VALUES (@id, @name, 'clinic', N'Q1', 0, 1)`,
        { id: [sql.VarChar(50), pid], name: [sql.NVarChar(150), name] });
      if (parent) await q('UPDATE dbo.Providers SET ParentProviderId = @par WHERE ProviderId = @id', { par: [sql.VarChar(50), parent], id: [sql.VarChar(50), pid] });
    }
    for (const u of Object.values(users)) {
      await q(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, FullName, Role, Status, ProviderId, MustChangePassword)
               VALUES (@id, @e, @ph, @h, @n, @r, 'active', @p, 0)`, {
        id: [sql.UniqueIdentifier, u.id], e: [sql.VarChar(120), u.email], ph: [sql.VarChar(20), u.phone], h: [sql.VarChar(200), pwHash],
        n: [sql.NVarChar(100), u.name], r: [sql.VarChar(20), u.role], p: [sql.VarChar(50), u.pid]
      });
    }
    for (const v of [users.vet1, users.vet2]) {
      await q(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt) VALUES (@v, @p, 'active', SYSUTCDATETIME())`,
        { v: [sql.UniqueIdentifier, v.id], p: [sql.VarChar(50), pA] });
    }
    for (const [sid, pid, cat] of [[svc.med, pA, 'medical'], [svc.groom, pA, 'grooming'], [svc.hotel, pA, 'hotel'], [svc.emg, pA, 'emergency'], [svc.groomBr, pBr, 'grooming']]) {
      await q(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsActive)
               VALUES (@id, @pid, @cat, N'Nhãn', N'Dịch vụ Smoke HS', 100000, N'lần', 5, 1)`, {
        id: [sql.VarChar(50), sid], pid: [sql.VarChar(50), pid], cat: [sql.VarChar(30), cat]
      });
    }
    const login = async (u) => (await api('POST', '/auth/login', { body: { identifier: u.email, password: pw } })).data?.token;
    const tok = {};
    for (const [k, u] of Object.entries(users)) tok[k] = await login(u);
    assert.ok(Object.values(tok).every(Boolean), 'đăng nhập seed thất bại');

    const mkPet = async (token, name) => {
      const r = await api('POST', '/pets', { token, body: { name, species: 'dog', sex: 'male', birthDate: '2024-01-01' } });
      assert.ok(r.data?.id, 'tạo thú cưng thất bại');
      return r.data.id;
    };
    const pet = await mkPet(tok.cust, 'SmokeHS1');
    const pet2 = await mkPet(tok.cust, 'SmokeHS2');
    const book = (token, petId, serviceId, date, time, extra = {}) => api('POST', '/bookings', { token, body: { petId, serviceId, date, time, ...extra } });
    const must = async (p) => { const r = await p; assert.ok([200, 201].includes(r.status), `HTTP ${r.status}: ${JSON.stringify(r.body)}`); return r.data; };
    const dbBooking = async (id) => (await q('SELECT HealthDeclaration AS d, HealthNotes AS n, HealthDeclaredAt AS at, VetId, PreferredVetId FROM dbo.Bookings WHERE BookingId = @id', { id: [sql.UniqueIdentifier, id] })).recordset[0];


   const providerList = async (token, qs = '') => {
  const query = qs.includes('limit=') ? qs.replace(/^&/, '') : `limit=50${qs}`;
  const r = await api('GET', `/provider/bookings?${query}`, { token });
  assert.equal(r.status, 200, `providerList HTTP ${r.status}: ${JSON.stringify(r.body)}`);
  return r;
};




    let g1; let h1; let m1;

    // (b) grooming
    await step('b. đặt grooming: thiếu/false -> 422; có khai báo + ghi chú -> 201; DTO khách/cơ sở đúng; CK_Bookings_HealthNotes hiệu lực', async () => {
      for (const body of [{}, { healthDeclaration: false }]) {
        const r = await book(tok.cust, pet, svc.groom, day(1), T[0], body);
        assert.equal(r.status, 422);
        assert.equal(r.body.errors.healthDeclaration, DECL_MSG);
      }
      assert.equal((await book(tok.cust, pet, svc.groom, day(1), T[0], { healthDeclaration: true, healthNotes: 'x'.repeat(501) })).status, 422);
      const r = await book(tok.cust, pet, svc.groom, day(1), T[0], { healthDeclaration: true, healthNotes: `  ${XSS}  ` });
      assert.equal(r.status, 201, JSON.stringify(r.body));
      g1 = r.data;
      assert.equal(g1.healthDeclaration, true);
      assert.equal(g1.healthNotes, XSS);
      const db = await dbBooking(g1.id);
      assert.equal(Boolean(db.d), true);
      assert.equal(db.n, XSS, 'lưu nguyên văn');
      assert.ok(db.at, 'HealthDeclaredAt do server ghi');
      const own = (await providerList(tok.provA)).data.items.find((x) => x.id === g1.id);
      assert.ok(own && own.healthDeclaration === true && own.healthNotes === XSS);
      assert.ok(!JSON.stringify((await providerList(tok.provB)).body).includes(XSS), 'cơ sở khác không thấy');
      const mine = (await api('GET', '/bookings?limit=50', { token: tok.cust })).data.items.find((x) => x.id === g1.id);
      assert.equal(mine.healthNotes, XSS);
      await assert.rejects(
        () => q('UPDATE dbo.Bookings SET HealthDeclaration = 0 WHERE BookingId = @id', { id: [sql.UniqueIdentifier, g1.id] }),
        /CK_Bookings_HealthNotes/
      );
    });

    // (c) hotel + medical + emergency
    await step('c. hotel tương tự; medical/emergency bỏ qua khai báo (gửi true vẫn lưu 0/NULL)', async () => {
      assert.equal((await book(tok.cust, pet, svc.hotel, day(1), T[1], {})).status, 422);
      const h = await book(tok.cust, pet, svc.hotel, day(1), T[1], { healthDeclaration: true });
      assert.equal(h.status, 201, JSON.stringify(h.body));
      h1 = h.data;
      assert.equal(h1.healthNotes, null);
      for (const [sid, t] of [[svc.med, T[2]], [svc.emg, T[3]]]) {
        const r = await book(tok.cust, pet, sid, day(1), t, { healthDeclaration: true, healthNotes: 'bỏ qua' });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        assert.equal(r.data.healthDeclaration, false);
        assert.equal(r.data.healthNotes, null);
        const db = await dbBooking(r.data.id);
        assert.equal(Boolean(db.d), false);
        assert.equal(db.n, null);
        assert.equal(db.at, null);
        if (sid === svc.med) m1 = r.data;
      }
    });

    // (d) health-screening
    await step('d. health-screening: đúng quyền/trường, ≤ 10 mũi, hasOverdueVaccine, 404/409', async () => {
      for (let i = 1; i <= 12; i += 1) {
        const d = String(i).padStart(2, '0');
        await must(api('POST', `/pets/${pet}/vaccinations`, { token: tok.cust, body: { vaccineName: `SmokeVac ${d}`, administeredOn: day(-60 - i), nextDueOn: day(300 + i) } }));
      }
      const url = (id) => `/provider/bookings/${id}/health-screening`;
      let r = await api('GET', url(g1.id), { token: tok.provA });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      assert.deepEqual(Object.keys(r.data).sort(), ['bookingId', 'hasOverdueVaccine', 'healthDeclaration', 'healthDeclaredAt', 'healthNotes', 'pet', 'vaccinations']);
      assert.deepEqual(Object.keys(r.data.pet).sort(), ['id', 'name', 'species']);
      assert.equal(r.data.vaccinations.length, 10);
      assert.equal(r.data.hasOverdueVaccine, false);
      assert.equal(r.data.healthNotes, XSS);
      assert.ok(!JSON.stringify(r.body).includes(users.cust.phone) && !JSON.stringify(r.body).includes(users.cust.email));
      await must(api('POST', `/pets/${pet}/vaccinations`, { token: tok.cust, body: { vaccineName: 'SmokeOverdue', administeredOn: day(-400), nextDueOn: day(-30) } }));
      r = await api('GET', url(g1.id), { token: tok.provA });
      assert.equal(r.data.hasOverdueVaccine, true);
      assert.equal(r.data.vaccinations.length, 10);
      assert.equal((await api('GET', url(g1.id), { token: tok.provB })).status, 404, 'cơ sở khác');
      assert.equal((await api('GET', url(g1.id), { token: tok.cust })).status, 403);
      assert.equal((await api('GET', url(g1.id), { token: tok.vet1 })).status, 403);
      const nm = await api('GET', url(m1.id), { token: tok.provA });
      assert.equal(nm.status, 409);
      assert.equal(nm.body.code, 'not_applicable');
      const before = Number((await q('SELECT COUNT(*) AS n FROM dbo.AuditLog')).recordset[0].n);
      await api('GET', url(g1.id), { token: tok.provA });
      assert.equal(Number((await q('SELECT COUNT(*) AS n FROM dbo.AuditLog')).recordset[0].n), before, 'xem không ghi audit');
      const gc = (await book(tok.cust, pet2, svc.groom, day(2), T[1], { healthDeclaration: true })).data;
      await must(api('PATCH', `/bookings/${gc.id}/cancel`, { token: tok.cust, body: {} }));
      const cr = await api('GET', url(gc.id), { token: tok.provA });
      assert.equal(cr.status, 409);
      assert.equal(cr.body.code, 'not_applicable');
    });

    // (e) ngày tái khám
    const closedVisit = async (petId, time, visitDay) => {
      const b = (await must(book(tok.cust, petId, svc.med, day(5), time))).id;
      await must(api('PATCH', `/bookings/${b}/confirm`, { token: tok.provA }));
      await must(api('PATCH', `/bookings/${b}/vet`, { token: tok.provA, body: { vetId: users.vet1.id } }));
      await q('UPDATE dbo.Bookings SET BookingDate = CAST(@d AS DATE) WHERE BookingId = @id', { d: [sql.VarChar(10), day(visitDay)], id: [sql.UniqueIdentifier, b] });
      return b;
    };
    const mr = (b, next) => api('POST', `/vet/bookings/${b}/medical-record`, { token: tok.vet1, body: { subjective: 's', objective: 'o', assessment: 'a', plan: 'p', ...(next === undefined ? {} : { nextVisitDate: next }) } });
    await step('e. nextVisitDate: kiểm hợp lệ, lưu, khách thấy ở bệnh án + nextVisits đúng thứ tự (chỉ >= hôm nay); CK hiệu lực', async () => {
      const bA = await closedVisit(pet, T[0], -3);
      for (const bad of [day(-4), day(-3 + 367), '2026-13-40']) {
        const r = await mr(bA, bad);
        assert.equal(r.status, 422, String(bad));
        assert.ok(r.body.errors.nextVisitDate);
      }
      const okA = await mr(bA, day(30));
      assert.equal(okA.status, 201, JSON.stringify(okA.body));
      assert.equal(okA.data.nextVisitDate, day(30));
      const bB = await closedVisit(pet, T[1], -3);
      assert.equal((await mr(bB, day(10))).status, 201);
      const bC = await closedVisit(pet, T[2], -3);
      assert.equal((await mr(bC, day(-3))).status, 201, 'bằng ngày khám hợp lệ nhưng đã qua');
      const bD = await closedVisit(pet2, T[3], -3);
      assert.equal((await mr(bD)).status, 201);
      const recs = (await api('GET', `/pets/${pet}/medical-records`, { token: tok.cust })).data.items;
      assert.ok(recs.some((x) => x.nextVisitDate === day(30)));
      const dash = (await api('GET', '/dashboard/customer', { token: tok.cust })).data;
      const dates = dash.nextVisits.map((x) => x.date);
      assert.deepEqual(dates, [day(10), day(30)], 'tăng dần, loại ngày đã qua');
      assert.deepEqual(Object.keys(dash.nextVisits[0]).sort(), ['date', 'petId', 'petName', 'recordId']);
      assert.deepEqual((await api('GET', '/dashboard/customer', { token: tok.cust2 })).data.nextVisits, []);
      await assert.rejects(
        () => q('UPDATE dbo.Medical_Records SET NextVisitDate = DATEADD(DAY, -1, VisitDate) WHERE BookingId = @b', { b: [sql.UniqueIdentifier, bA] }),
        /CK_MedicalRecords_NextVisit/
      );
    });

    // (f) tiêm chủng clinic
    await step('f. tiêm chủng clinic khóa với khách; owner xóa được; người khác 404', async () => {
      const b = await closedVisit(pet2, T[4], -2);
      const vc = await api('POST', `/vet/bookings/${b}/vaccinations`, { token: tok.vet1, body: { vaccineName: 'SmokeClinicVac', administeredOn: day(-2), nextDueOn: day(300) } });
      assert.equal(vc.status, 201, JSON.stringify(vc.body));
      assert.equal(vc.data.source, 'clinic');
      assert.equal((await api('DELETE', `/pets/${pet2}/vaccinations/${vc.data.id}`, { token: tok.cust })).status, 409);
      assert.equal((await api('PUT', `/pets/${pet2}/vaccinations/${vc.data.id}`, { token: tok.cust, body: { vaccineName: 'x' } })).status, 404);
      const own = await must(api('POST', `/pets/${pet2}/vaccinations`, { token: tok.cust, body: { vaccineName: 'SmokeOwnVac', administeredOn: day(-5) } }));
      assert.equal((await api('DELETE', `/pets/${pet2}/vaccinations/${own.id}`, { token: tok.cust2 })).status, 404);
      assert.equal((await api('DELETE', `/pets/${pet2}/vaccinations/${own.id}`, { token: tok.cust })).status, 200);
      const left = Number((await q('SELECT COUNT(*) AS n FROM dbo.Vaccinations WHERE VaccinationId = @v', { v: [sql.UniqueIdentifier, vc.data.id] })).recordset[0].n);
      assert.equal(left, 1);
    });

    // (g) vet_not_applicable
    await step('g. vet_not_applicable: assignVet/preferredVetId bị chặn cho grooming; vetId null OK; /services/:id/vets rỗng; medical bình thường', async () => {
      const r1 = await api('PATCH', `/bookings/${g1.id}/vet`, { token: tok.provA, body: { vetId: users.vet1.id } });
      assert.equal(r1.status, 422);
      assert.equal(r1.body.code, 'vet_not_applicable');
      assert.equal(r1.body.message, 'Dịch vụ này không cần bác sĩ thú y.');
      assert.equal((await api('PATCH', `/bookings/${h1.id}/vet`, { token: tok.provA, body: { vetId: users.vet1.id } })).status, 422);
      assert.equal((await api('PATCH', `/bookings/${g1.id}/vet`, { token: tok.provA, body: { vetId: null } })).status, 200);
      const p = await book(tok.cust, pet2, svc.groom, day(3), T[5], { healthDeclaration: true, preferredVetId: users.vet1.id });
      assert.equal(p.status, 422);
      assert.equal(p.body.code, 'vet_not_applicable');
      const gv = await api('GET', `/services/${svc.groom}/vets?date=${day(3)}`);
      assert.equal(gv.status, 200);
      assert.deepEqual(gv.data.vets, []);
      const mv = await api('GET', `/services/${svc.med}/vets?date=${day(3)}`);
      assert.equal(mv.status, 200);
      assert.ok(mv.data.vets.length >= 1);
      const ok = await book(tok.cust, pet2, svc.med, day(3), T[5], { preferredVetId: users.vet1.id });
      assert.equal(ok.status, 201, JSON.stringify(ok.body));
      // dữ liệu cũ: ép PreferredVetId vào lịch grooming rồi xác nhận -> KHÔNG tự gán
      const legacy = (await must(book(tok.cust, pet2, svc.groom, day(3), T[6], { healthDeclaration: true }))).id;
      await q('UPDATE dbo.Bookings SET PreferredVetId = @v WHERE BookingId = @id', { v: [sql.UniqueIdentifier, users.vet1.id], id: [sql.UniqueIdentifier, legacy] });
      await must(api('PATCH', `/bookings/${legacy}/confirm`, { token: tok.provA }));
      assert.equal((await dbBooking(legacy)).VetId, null);
      // DTO bác sĩ không có trường sức khỏe
      const vl = await api('GET', '/vet/bookings', { token: tok.vet1 });
      assert.equal(vl.status, 200);
      assert.ok(!/health/i.test(JSON.stringify(vl.body)));
    });

    // (h) needsReassign
    await step('h. bác sĩ báo vắng: affectedBookings, needsReassign, summary, lọc, custom khác giờ, gán lại/xóa vắng làm hết cờ', async () => {
      const d = 7;
      const b1 = (await must(book(tok.cust, pet, svc.med, day(d), T[0]))).id; // confirmed + vet1
      await must(api('PATCH', `/bookings/${b1}/confirm`, { token: tok.provA }));
      await must(api('PATCH', `/bookings/${b1}/vet`, { token: tok.provA, body: { vetId: users.vet1.id } }));
      const b2 = (await must(book(tok.cust, pet, svc.med, day(d), T[1], { preferredVetId: users.vet1.id }))).id; // pending + preferred
      const b3 = (await must(book(tok.cust, pet, svc.med, day(d), T[2]))).id; // không bác sĩ
      const flagged = async (qs = '') => (await providerList(tok.provA, qs)).data.items.filter((x) => x.needsReassign).map((x) => x.id).sort();
      const want = (...ids) => ids.sort();


      assert.deepEqual(await flagged(), []);

      
      const abs = await api('POST', '/vet/absences', { token: tok.vet1, body: { from: day(d), to: day(d), mode: 'closed', reason: REASON } });
      assert.ok([200, 201].includes(abs.status), JSON.stringify(abs.body));
      assert.ok(abs.data.affectedBookings >= 2, `affectedBookings=${abs.data.affectedBookings}`);
      assert.deepEqual(await flagged(), want(b1, b2));
      const list = await providerList(tok.provA);
      assert.equal(list.data.summary.needsReassign, 2);
      assert.equal(list.data.items.find((x) => x.id === b1).reassignNote, NOTE);
      assert.equal(list.data.items.find((x) => x.id === b3).needsReassign, false);
      assert.ok(!JSON.stringify(list.body).includes(REASON), 'không trả lý do tự gõ');
      const paged = await providerList(tok.provA, '&needsReassign=1&limit=1');
      assert.equal(paged.data.items.length, 1);
      assert.equal(paged.data.summary.needsReassign, 2, 'summary tính toàn bộ, không theo trang');
      assert.deepEqual((await providerList(tok.provA, '&needsReassign=1')).data.items.map((x) => x.id).sort(), want(b1, b2));
      assert.equal((await api('GET', '/provider/bookings?limit=50&needsReassign=0', { token: tok.provA })).status, 422);
      assert.equal((await providerList(tok.provB)).data.summary.needsReassign, 0);
      const ov = await api('GET', '/provider/overview', { token: tok.provA });
      assert.equal(ov.data.needsReassignCount, 2);
      // custom khác giờ -> hết cờ; trùng giờ -> cờ b1
      let put = await api('PUT', `/vet/absences/${abs.data.id}`, { token: tok.vet1, body: { from: day(d), to: day(d), mode: 'custom', slots: [T[3]] } });
      assert.equal(put.status, 200, JSON.stringify(put.body));
      assert.equal(put.data.affectedBookings, 0);
      assert.deepEqual(await flagged(), []);
      put = await api('PUT', `/vet/absences/${abs.data.id}`, { token: tok.vet1, body: { from: day(d), to: day(d), mode: 'custom', slots: [T[0]] } });
      assert.equal(put.data.affectedBookings, 1);
      assert.deepEqual(await flagged(), want(b1));
      await must(api('PUT', `/vet/absences/${abs.data.id}`, { token: tok.vet1, body: { from: day(d), to: day(d), mode: 'closed' } }));
      assert.deepEqual(await flagged(), want(b1, b2));
      // gán bác sĩ khác / gỡ -> cờ hết
      await must(api('PATCH', `/bookings/${b1}/vet`, { token: tok.provA, body: { vetId: users.vet2.id } }));
      assert.deepEqual(await flagged(), want(b2));
      await must(api('PATCH', `/bookings/${b2}/vet`, { token: tok.provA, body: { vetId: users.vet2.id } }));
      assert.deepEqual(await flagged(), []);
      // xóa lịch vắng -> trả lại bác sĩ cũ vẫn không còn cờ
      await must(api('DELETE', `/vet/absences/${(put.data && put.data.id) || abs.data.id}`, { token: tok.vet1 }));
      await must(api('PATCH', `/bookings/${b1}/vet`, { token: tok.provA, body: { vetId: users.vet1.id } }));
      assert.deepEqual(await flagged(), []);
      // gỡ bác sĩ
      await must(api('PATCH', `/bookings/${b1}/vet`, { token: tok.provA, body: { vetId: null } }));
      assert.equal((await dbBooking(b1)).VetId, null);
    });

    // (i) chuyển chi nhánh giữ khai báo
    await step('i. chuyển chi nhánh giữ nguyên khai báo sức khỏe', async () => {
      const b = (await must(book(tok.cust, pet2, svc.groom, day(9), T[0], { healthDeclaration: true, healthNotes: 'dị ứng nhẹ' }))).id;
      const before = await dbBooking(b);
      const r = await api('POST', `/bookings/${b}/transfer-branch`, { token: tok.cust, body: { serviceId: svc.groomBr, date: day(9), time: T[1] } });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const after = await dbBooking(b);
      assert.equal(Boolean(after.d), true);
      assert.equal(after.n, 'dị ứng nhẹ');
      assert.equal(String(after.at), String(before.at));
      assert.equal(r.data.healthDeclaration, true);
    });

    // (j) audit
    await step('j. AuditLog hợp lệ độ dài, không chứa ghi chú sức khỏe / lý do vắng', async () => {
      const ids = userIds.map((u) => u);
      const rows = (await q(`SELECT Action, TargetType, TargetId, Detail FROM dbo.AuditLog WHERE ActorUserId IN (${ids.map((_, i) => `@u${i}`).join(',')})`,
        Object.fromEntries(ids.map((u, i) => [`u${i}`, [sql.UniqueIdentifier, u]])))).recordset;
      assert.ok(rows.length > 0);
      for (const r of rows) {
        assert.ok(r.Action.length <= 40 && r.TargetType.length <= 20 && r.TargetId.length <= 50);
        if (r.Detail) assert.ok(r.Detail.length <= 500);
        const blob = JSON.stringify(r);
        for (const banned of [XSS, 'dị ứng nhẹ', REASON, 'bỏ qua']) assert.ok(!blob.includes(banned), `văn bản người dùng trong audit: ${banned}`);
      }
    });
  } catch (err) {
    failed++;
    console.error('[FATAL]', err.message);
  } finally {
    let cleanupFailed = false;
    try {
      for (const uid of userIds) {
        await q('DELETE FROM dbo.AuditLog WHERE ActorUserId = @u OR TargetId = @t', { u: [sql.UniqueIdentifier, uid], t: [sql.VarChar(50), lc(uid)] });
      }
      for (const uid of [users.cust.id, users.cust2.id]) {
        // Pets trước: Medical_Records/Vaccinations CASCADE theo thú cưng, Bookings.PetId SET NULL
        await q('DELETE FROM dbo.Pets WHERE OwnerId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Bookings WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const uid of userIds) {
        await q('DELETE FROM dbo.Vet_AbsenceSlots WHERE AbsenceId IN (SELECT AbsenceId FROM dbo.Vet_Absences WHERE VetId = @u)', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Vet_Absences WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Vet_Schedules WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
        await q('DELETE FROM dbo.Vet_Facilities WHERE VetId = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const pid of providerIds) {
        await q('DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
        await q('DELETE FROM dbo.Services WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      }
      for (const uid of userIds) {
        await q('UPDATE dbo.Users SET ApprovedBy = NULL WHERE ApprovedBy = @u', { u: [sql.UniqueIdentifier, uid] });
      }
      for (const uid of userIds) await q('DELETE FROM dbo.Users WHERE UserId = @u', { u: [sql.UniqueIdentifier, uid] });
      for (const pid of providerIds) await q('DELETE FROM dbo.Providers WHERE ProviderId = @p', { p: [sql.VarChar(50), pid] });
      const after = await getCounts(pool);
      if (!Object.keys(baseline).every((k) => after[k] === baseline[k])) {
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
    else console.log('\n=== HEALTH-SCREENING SMOKE: ALL PASSED ===');
  }
}

run().catch((e) => { console.error('Fatal error during health-screening smoke:', e); process.exitCode = 1; });
