'use strict';
/**
 * S36 smoke — Đánh giá sau dịch vụ trên SQL Server THẬT.
 * Usage: node backend/scripts/smoke-reviews.js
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
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-smoke-rev-'));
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
  const provId = `smoke-rev-p-${tag}`;
  const svcId = `smoke-rev-s-${tag}`;
  const sampleProvId = `smoke-rev-sample-p-${tag}`;
  const sampleSvcId = `smoke-rev-sample-s-${tag}`;
  const provUserId = crypto.randomUUID();
  const custUserId = crypto.randomUUID();
  const petId = crypto.randomUUID();
  const bookingDone1Id = crypto.randomUUID();
  const bookingDone2Id = crypto.randomUUID();
  const bookingPendingId = crypto.randomUUID();
  const bookingSampleId = crypto.randomUUID();

  let cleanupError = null;
  try {
    const hash = await bcrypt.hash('SmokePass123!', 10);
    const today = todayInTz(new Date(), config.timezone);
    const yesterday = addDays(today, -1);
    const tomorrow = addDays(today, 1);

    await pool.request()
      .input('pid', sql.VarChar(50), provId)
      .input('spid', sql.VarChar(50), sampleProvId)
      .query(`
        INSERT INTO dbo.Providers (ProviderId, Name, Area, Type, IsActive, IsSample)
        VALUES (@pid, N'Cơ sở Smoke Review', N'Quận 1', 'clinic', 1, 0),
               (@spid, N'Cơ sở Mẫu Smoke Review', N'Quận 1', 'clinic', 1, 1);
      `);

    await pool.request()
      .input('sid', sql.VarChar(50), svcId)
      .input('pid', sql.VarChar(50), provId)
      .input('ssid', sql.VarChar(50), sampleSvcId)
      .input('spid', sql.VarChar(50), sampleProvId)
      .query(`
        INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsActive, IsSample)
        VALUES (@sid, @pid, 'medical', N'Khám bệnh', N'Khám tổng quát', 150000, N'lượt', 2, 1, 0),
               (@ssid, @spid, 'medical', N'Khám bệnh', N'Khám mẫu', 150000, N'lượt', 2, 1, 1);
      `);

    const pPhone = `09${String(tag).slice(-8)}`;
    const cPhone = `08${String(tag).slice(-8)}`;

    await pool.request()
      .input('puid', sql.UniqueIdentifier, provUserId)
      .input('cuid', sql.UniqueIdentifier, custUserId)
      .input('pid', sql.VarChar(50), provId)
      .input('hash', sql.VarChar(255), hash)
      .input('pEmail', sql.VarChar(120), `smoke-rev-p-${tag}@petcare.local`)
      .input('cEmail', sql.VarChar(120), `smoke-rev-c-${tag}@petcare.local`)
      .input('pPhone', sql.VarChar(20), pPhone)
      .input('cPhone', sql.VarChar(20), cPhone)
      .query(`
        INSERT INTO dbo.Users (UserId, FullName, Email, Phone, PasswordHash, Role, Status, ProviderId, TokenVersion)
        VALUES (@puid, N'Chủ cơ sở Smoke', @pEmail, @pPhone, @hash, 'provider', 'active', @pid, 1),
               (@cuid, N'Nguyễn Văn Smoke', @cEmail, @cPhone, @hash, 'customer', 'active', NULL, 1);
      `);

    await pool.request()
      .input('petId', sql.UniqueIdentifier, petId)
      .input('cuid', sql.UniqueIdentifier, custUserId)
      .query(`
        INSERT INTO dbo.Pets (PetId, OwnerId, Name, Species, Breed, Sex, BirthDate)
        VALUES (@petId, @cuid, N'Milo Smoke', 'dog', N'Poodle', 'male', '2024-01-01');
      `);

    await pool.request()
      .input('b1', sql.UniqueIdentifier, bookingDone1Id)
      .input('b2', sql.UniqueIdentifier, bookingDone2Id)
      .input('b3', sql.UniqueIdentifier, bookingPendingId)
      .input('b4', sql.UniqueIdentifier, bookingSampleId)
      .input('cuid', sql.UniqueIdentifier, custUserId)
      .input('petId', sql.UniqueIdentifier, petId)
      .input('sid', sql.VarChar(50), svcId)
      .input('pid', sql.VarChar(50), provId)
      .input('ssid', sql.VarChar(50), sampleSvcId)
      .input('spid', sql.VarChar(50), sampleProvId)
      .input('yest', sql.Date, yesterday)
      .input('tom', sql.Date, tomorrow)
      .query(`
        INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, PetName, ServiceName, ProviderLabel, PriceVnd, BookingDate, BookingTime, Status, CompletedAt)
        VALUES
          (@b1, 'SMK-REV-1', @cuid, @petId, @sid, @pid, N'Milo Smoke', N'Khám tổng quát', N'Cơ sở Smoke Review', 150000, @yest, '09:00', 'completed', SYSUTCDATETIME()),
          (@b2, 'SMK-REV-2', @cuid, @petId, @sid, @pid, N'Milo Smoke', N'Khám tổng quát', N'Cơ sở Smoke Review', 150000, @yest, '10:00', 'completed', SYSUTCDATETIME()),
          (@b3, 'SMK-REV-3', @cuid, @petId, @sid, @pid, N'Milo Smoke', N'Khám tổng quát', N'Cơ sở Smoke Review', 150000, @tom, '09:00', 'pending', NULL),
          (@b4, 'SMK-REV-4', @cuid, @petId, @ssid, @spid, N'Milo Smoke', N'Khám mẫu', N'Cơ sở Mẫu Smoke Review', 150000, @yest, '11:00', 'completed', SYSUTCDATETIME());
      `);

    const pLogin = await call('POST', '/auth/login', { body: { identifier: `smoke-rev-p-${tag}@petcare.local`, password: 'SmokePass123!' } });
    const cLogin = await call('POST', '/auth/login', { body: { identifier: `smoke-rev-c-${tag}@petcare.local`, password: 'SmokePass123!' } });
    assertOk(pLogin.status === 200 && cLogin.status === 200, 'login provider & customer');
    const pToken = pLogin.body.data.token;
    const cToken = cLogin.body.data.token;

    // 1. POST review 201
    const r1 = await call('POST', `/bookings/${bookingDone1Id}/review`, { token: cToken, body: { rating: 5, comment: 'Rất tốt' } });
    assertOk(r1.status === 201 && r1.body.data.review.rating === 5, 'POST review 201');

    // 2. Duplicate -> 409
    const rDup = await call('POST', `/bookings/${bookingDone1Id}/review`, { token: cToken, body: { rating: 4 } });
    assertOk(rDup.status === 409, 'duplicate review 409');

    // 3. Concurrent -> exactly one 201 and one 409
    const [c1, c2] = await Promise.all([
      call('POST', `/bookings/${bookingDone2Id}/review`, { token: cToken, body: { rating: 4, comment: 'Ổn' } }),
      call('POST', `/bookings/${bookingDone2Id}/review`, { token: cToken, body: { rating: 3 } })
    ]);
    const concStatuses = [c1.status, c2.status].sort();
    assertOk(concStatuses[0] === 201 && concStatuses[1] === 409, 'concurrent review 201 + 409');

    // 4. Pending & Sample -> 409
    const rPending = await call('POST', `/bookings/${bookingPendingId}/review`, { token: cToken, body: { rating: 5 } });
    assertOk(rPending.status === 409, 'pending booking 409');
    const rSample = await call('POST', `/bookings/${bookingSampleId}/review`, { token: cToken, body: { rating: 5 } });
    assertOk(rSample.status === 409, 'sample provider 409');

    // 5. GET /providers/:id/reviews & GET /providers match SQL AVG/COUNT
    const sqlStats = await pool.request()
      .input('pid', sql.VarChar(50), provId)
      .query(`SELECT COUNT(*) AS cnt, ROUND(AVG(CAST(Rating AS FLOAT)), 1) AS avg FROM dbo.Reviews WHERE ProviderId = @pid`);
    const pub = await call('GET', `/providers/${provId}/reviews`);
    assertOk(pub.status === 200, 'GET /providers/:id/reviews 200');
    assertOk(pub.body.data.summary.count === Number(sqlStats.recordset[0].cnt), 'summary.count matches SQL');
    assertOk(pub.body.data.summary.avg === Number(sqlStats.recordset[0].avg), 'summary.avg matches SQL');
    assertOk(pub.body.data.items[0].reviewerName === 'Nguyễn S.', 'masked reviewerName');

    const provs = await call('GET', '/providers');
    const foundProv = provs.body.data.find((x) => x.id === provId);
    assertOk(
      foundProv && foundProv.ratingCount === Number(sqlStats.recordset[0].cnt) && foundProv.ratingAvg === Number(sqlStats.recordset[0].avg),
      'GET /providers ratingAvg/ratingCount'
    );

    // 6. GET /provider/reviews
    const own = await call('GET', '/provider/reviews', { token: pToken });
    assertOk(own.status === 200 && own.body.data.summary.count === 2, 'GET /provider/reviews');
    assertOk(Boolean(own.body.data.items[0].bookingCode && own.body.data.items[0].serviceName), 'provider review has bookingCode & serviceName');

    // 7. GET /bookings has review & canReview
    const myBookings = await call('GET', '/bookings', { token: cToken });
    const b1Item = myBookings.body.data.items.find((x) => x.id === bookingDone1Id.toLowerCase());
    assertOk(b1Item && b1Item.canReview === false && b1Item.review?.rating === 5, 'GET /bookings review & canReview');

    // 8. CK_Reviews_Rating blocks 0 and 6
    for (const badRating of [0, 6]) {
      let blocked = false;
      try {
        await pool.request()
          .input('bid', sql.UniqueIdentifier, bookingPendingId)
          .input('uid', sql.UniqueIdentifier, custUserId)
          .input('pid', sql.VarChar(50), provId)
          .input('r', sql.TinyInt, badRating)
          .query(`INSERT INTO dbo.Reviews (BookingId, UserId, ProviderId, Rating) VALUES (@bid, @uid, @pid, @r)`);
      } catch {
        blocked = true;
      }
      assertOk(blocked, `CK_Reviews_Rating blocks ${badRating}`);
    }

    console.log('smoke-reviews: ALL CHECKS PASSED');
  } finally {
    try {
      await pool.request()
        .input('pid', sql.VarChar(50), provId)
        .input('spid', sql.VarChar(50), sampleProvId)
        .input('puid', sql.UniqueIdentifier, provUserId)
        .input('cuid', sql.UniqueIdentifier, custUserId)
        .query(`
          DELETE FROM dbo.Reviews WHERE ProviderId IN (@pid, @spid);
          DELETE FROM dbo.AuditLog WHERE ActorUserId IN (@puid, @cuid);
          DELETE FROM dbo.Bookings WHERE ProviderId IN (@pid, @spid);
          DELETE FROM dbo.Pets WHERE OwnerId = @cuid;
          DELETE FROM dbo.Users WHERE UserId IN (@puid, @cuid);
          DELETE FROM dbo.Services WHERE ProviderId IN (@pid, @spid);
          DELETE FROM dbo.Providers WHERE ProviderId IN (@pid, @spid);
        `);
    } catch (err) {
      cleanupError = err;
    }

    const after = await getCounts(pool);
    const revLeft = await pool.request()
      .input('pid', sql.VarChar(50), provId)
      .query(`SELECT COUNT(*) AS c FROM dbo.Reviews WHERE ProviderId = @pid`);
    server.close();
    await pool.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });

    if (cleanupError) {
      console.error('CLEANUP ERROR:', cleanupError);
      process.exit(1);
    }
    if (
      after.u !== baseline.u ||
      after.p !== baseline.p ||
      after.s !== baseline.s ||
      after.b !== baseline.b ||
      revLeft.recordset[0].c !== 0
    ) {
      console.error('BASELINE MISMATCH:', { baseline, after, revLeft: revLeft.recordset[0].c });
      process.exit(1);
    }
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
