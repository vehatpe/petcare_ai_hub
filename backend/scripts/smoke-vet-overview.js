'use strict';
/**
 * S33 smoke — GET /vet/overview & GET /vet/bookings?record=none|done|needed trên SQL Server THẬT.
 * So từng con số của API với COUNT trực tiếp bằng SQL; kiểm cô lập giữa 2 bác sĩ; dọn dữ liệu và kiểm baseline.
 * Usage: node scripts/smoke-vet-overview.js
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
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-smoke-vov-'));
  const config = loadConfig({
    ...process.env,
    STORAGE_DRIVER: 'local',
    UPLOAD_DIR: path.join(uploadDir, 'public'),
    PRIVATE_UPLOAD_DIR: path.join(uploadDir, 'private')
  });
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  const pool = await new sql.ConnectionPool({
    server: config.db.server, port: config.db.port, user: config.db.user, password: config.db.password,
    database: config.db.database, options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();

  const call = async (method, p, { token, body } = {}) => {
    const res = await fetch(`${baseUrl}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, data: json.data, meta: json.meta, body: json };
  };

  const baseline = await getCounts(pool);
  const suffix = crypto.randomBytes(4).toString('hex');
  const createdUserIds = [];
  const createdProviderIds = [];
  const createdServiceIds = [];
  const createdPetIds = [];
  const createdBookingIds = [];
  const createdRecordIds = [];
  let cleanupErr = null;

  try {
    const adminId = crypto.randomUUID();
    const provUserId = crypto.randomUUID();
    const vetAId = crypto.randomUUID();
    const vetBId = crypto.randomUUID();
    const custId = crypto.randomUUID();
    createdUserIds.push(adminId, provUserId, vetAId, vetBId, custId);

    const hash = await bcrypt.hash('SmokePass123!', 4);
    const provId = `prov-smk-vov-${suffix}`;
    createdProviderIds.push(provId);

    await pool.request()
      .input('id', sql.UniqueIdentifier, adminId)
      .input('email', sql.VarChar(255), `smk_adm_${suffix}@test.local`)
      .input('phone', sql.VarChar(20), `0900${suffix.slice(0, 6)}`)
      .input('hash', sql.VarChar(255), hash)
      .query(`INSERT INTO dbo.Users (UserId, FullName, Email, Phone, PasswordHash, Role, Status, MustChangePassword) VALUES (@id, N'Admin Smoke', @email, @phone, @hash, 'admin', 'active', 0)`);

    await pool.request()
      .input('pid', sql.VarChar(50), provId)
      .query(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample) VALUES (@pid, N'PK Smoke Vet', 'clinic', N'Q1', 1, 0)`);

    let phoneIdx = 1;
    for (const [uid, role, name, pid] of [
      [provUserId, 'provider', 'Owner Smoke', provId],
      [vetAId, 'vet', 'BS Smoke A', provId],
      [vetBId, 'vet', 'BS Smoke B', provId],
      [custId, 'customer', 'Cust Smoke', null]
    ]) {
      await pool.request()
        .input('id', sql.UniqueIdentifier, uid)
        .input('name', sql.NVarChar(120), name)
        .input('email', sql.VarChar(255), `smk_${role}_${uid.slice(0, 6)}_${suffix}@test.local`)
        .input('phone', sql.VarChar(20), `090${phoneIdx++}${suffix.slice(0, 6)}`)
        .input('hash', sql.VarChar(255), hash)
        .input('role', sql.VarChar(20), role)
        .input('pid', sql.VarChar(50), pid)
        .query(`INSERT INTO dbo.Users (UserId, FullName, Email, Phone, PasswordHash, Role, Status, MustChangePassword, ProviderId) VALUES (@id, @name, @email, @phone, @hash, @role, 'active', 0, @pid)`);
    }

    const svcId = `svc-smk-vov-${suffix}`;
    createdServiceIds.push(svcId);
    await pool.request()
      .input('sid', sql.VarChar(50), svcId)
      .input('pid', sql.VarChar(50), provId)
      .query(`INSERT INTO dbo.Services (ServiceId, ProviderId, Name, Category, CategoryLabel, PriceVnd, Unit, IsActive) VALUES (@sid, @pid, N'Khám Smoke', 'grooming', N'Spa', 150000, N'lần', 1)`);

    const petId = crypto.randomUUID();
    createdPetIds.push(petId);
    await pool.request()
      .input('petId', sql.UniqueIdentifier, petId)
      .input('uid', sql.UniqueIdentifier, custId)
      .query(`INSERT INTO dbo.Pets (PetId, OwnerId, Name, Species, Sex, BirthDate) VALUES (@petId, @uid, N'Mimi Smoke', 'cat', 'female', '2022-01-01')`);

    const today = nowInTz(new Date(), config.timezone).date;
    const bk1 = crypto.randomUUID();
    const bk2 = crypto.randomUUID();
    const bkB = crypto.randomUUID();
    const bkNeed = crypto.randomUUID();   // confirmed, quá khứ, chưa có bệnh án -> "needed"
    const bkPend = crypto.randomUUID();   // pending, quá khứ, chưa có bệnh án -> KHÔNG thuộc needed
    const bkCanc = crypto.randomUUID();   // cancelled, quá khứ, chưa có bệnh án -> KHÔNG thuộc needed
    createdBookingIds.push(bk1, bk2, bkB, bkNeed, bkPend, bkCanc);
    const yesterday = addDays(today, -1);

    for (const [bid, vid, dt, tm, st] of [
      [bk1, vetAId, today, '09:00', 'confirmed'],
      [bk2, vetAId, addDays(today, 2), '09:00', 'pending'],
      [bkB, vetBId, today, '10:00', 'confirmed'],
      [bkNeed, vetAId, yesterday, '09:00', 'confirmed'],
      [bkPend, vetAId, yesterday, '10:00', 'pending'],
      [bkCanc, vetAId, yesterday, '11:00', 'cancelled']
    ]) {
      await pool.request()
        .input('bid', sql.UniqueIdentifier, bid)
        .input('code', sql.VarChar(30), `BK-${bid.slice(0, 8)}`)
        .input('uid', sql.UniqueIdentifier, custId)
        .input('pid', sql.VarChar(50), provId)
        .input('sid', sql.VarChar(50), svcId)
        .input('vid', sql.UniqueIdentifier, vid)
        .input('petId', sql.UniqueIdentifier, petId)
        .input('dt', sql.VarChar(10), dt)
        .input('tm', sql.VarChar(5), tm)
        .input('st', sql.VarChar(20), st)
        .query(`INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, ProviderId, ProviderLabel, ServiceId, ServiceName, PriceVnd, VetId, PetId, PetName, BookingDate, BookingTime, Status, CancelledBy, CancelledAt)
                VALUES (@bid, @code, @uid, @pid, N'PK Smoke Vet', @sid, N'Khám Smoke', 150000, @vid, @petId, N'Mimi Smoke', CAST(@dt AS DATE), @tm, @st,
                        CASE WHEN @st = 'cancelled' THEN 'customer' END, CASE WHEN @st = 'cancelled' THEN SYSUTCDATETIME() END)`);
    }

    const mrId = crypto.randomUUID();
    createdRecordIds.push(mrId);
    await pool.request()
      .input('mrid', sql.UniqueIdentifier, mrId)
      .input('bid', sql.UniqueIdentifier, bk1)
      .input('petId', sql.UniqueIdentifier, petId)
      .input('vid', sql.UniqueIdentifier, vetAId)
      .input('dt', sql.VarChar(10), today)
      .query(`INSERT INTO dbo.Medical_Records (RecordId, BookingId, PetId, VetId, VisitDate, Subjective, Objective, Assessment, PlanText)
              VALUES (@mrid, @bid, @petId, @vid, CAST(@dt AS DATE), N'S', N'O', N'A', N'P')`);

    const vetALogin = await call('POST', '/auth/login', {
      body: { identifier: `smk_vet_${vetAId.slice(0, 6)}_${suffix}@test.local`, password: 'SmokePass123!' }
    });
    assertOk(vetALogin.status === 200, 'Vet A login');
    const tokenA = vetALogin.data.token;

    const ov = await call('GET', '/vet/overview', { token: tokenA });
    assertOk(ov.status === 200, 'GET /vet/overview 200');
    eq(ov.data.bookings.today.confirmed, 1, 'today.confirmed');
    eq(ov.data.bookings.today.total, 1, 'today.total');
    eq(ov.data.bookings.upcoming7Days, 2, 'upcoming7Days');
    eq(ov.data.bookings.needsRecord, 1, 'needsRecord (chỉ bkNeed; bk1 đã có bệnh án, pending/cancelled không tính)');
    eq(ov.data.records.total, 1, 'records.total');

    const recDone = await call('GET', '/vet/bookings?record=done', { token: tokenA });
    assertOk(recDone.status === 200 && recDone.data.items.length === 1, 'record=done');
    const recNone = await call('GET', '/vet/bookings?record=none', { token: tokenA });
    assertOk(recNone.status === 200 && recNone.data.items.length === 4, 'record=none (bk2, bkNeed, bkPend, bkCanc)');

    // G1 — record=needed: khớp COUNT SQL trực tiếp theo đúng định nghĩa và khớp needsRecord
    const sqlNeeded = (await pool.request()
      .input('vid', sql.UniqueIdentifier, vetAId)
      .input('today', sql.VarChar(10), today)
      .query(`SELECT COUNT(*) AS n FROM dbo.Bookings b
              WHERE b.VetId = @vid AND b.Status IN ('confirmed','completed') AND b.BookingDate <= CAST(@today AS DATE)
                AND NOT EXISTS (SELECT 1 FROM dbo.Medical_Records mr WHERE mr.BookingId = b.BookingId)`)).recordset[0].n;
    const recNeeded = await call('GET', '/vet/bookings?record=needed', { token: tokenA });
    assertOk(recNeeded.status === 200, 'record=needed 200');
    eq(recNeeded.meta.total, sqlNeeded, 'record=needed meta.total khớp COUNT SQL');
    eq(recNeeded.meta.total, ov.data.bookings.needsRecord, 'record=needed khớp needsRecord của overview');
    eq(recNeeded.data.items.map((x) => x.id), [bkNeed], 'needed chỉ gồm bkNeed');
    const neededIds = new Set(recNeeded.data.items.map((x) => x.id));
    assertOk(!neededIds.has(bkPend) && !neededIds.has(bkCanc) && !neededIds.has(bk2) && !neededIds.has(bk1), 'pending/cancelled/tương lai/đã ghi không thuộc needed');
    const neededPaged = await call('GET', '/vet/bookings?record=needed&limit=1', { token: tokenA });
    eq(neededPaged.meta.total, 1, 'needed + limit=1 vẫn đúng total');
    const neededDone = await call('GET', '/vet/bookings?record=needed&status=completed', { token: tokenA });
    eq(neededDone.meta.total, 0, 'needed ∩ status=completed = 0');
    const statusOnly = await call('GET', '/vet/bookings?status=confirmed', { token: tokenA });
    assertOk(statusOnly.status === 200, 'status=confirmed 200 (không 500)');
    const ranged = await call('GET', `/vet/bookings?from=${yesterday}&to=${today}`, { token: tokenA });
    assertOk(ranged.status === 200, 'from/to 200 (không 500)');

    console.log('smoke-vet-overview: PASS');
  } finally {
    try {
      for (const mrid of createdRecordIds) {
        await pool.request().input('id', sql.UniqueIdentifier, mrid).query('DELETE FROM dbo.Medical_Records WHERE RecordId = @id');
      }
      for (const bid of createdBookingIds) {
        await pool.request().input('id', sql.UniqueIdentifier, bid).query('DELETE FROM dbo.Bookings WHERE BookingId = @id');
      }
      for (const petId of createdPetIds) {
        await pool.request().input('id', sql.UniqueIdentifier, petId).query('DELETE FROM dbo.Pets WHERE PetId = @id');
      }
      for (const sid of createdServiceIds) {
        await pool.request().input('id', sql.VarChar(50), sid).query('DELETE FROM dbo.Services WHERE ServiceId = @id');
      }
      for (const uid of createdUserIds) {
        await pool.request().input('id', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.AuditLog WHERE ActorUserId = @id');
        await pool.request().input('id', sql.UniqueIdentifier, uid).query('DELETE FROM dbo.Users WHERE UserId = @id');
      }
      for (const pid of createdProviderIds) {
        await pool.request().input('id', sql.VarChar(50), pid).query('DELETE FROM dbo.Providers WHERE ProviderId = @id');
      }
      const after = await getCounts(pool);
      eq(after, baseline, 'Baseline DB sau dọn dẹp');
    } catch (e) {
      cleanupErr = e;
    }
    await new Promise((r) => server.close(r));
    await pool.close();
    await appPool.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
    if (cleanupErr) throw cleanupErr;
  }
}

run().catch((err) => { console.error(err); process.exit(1); });
