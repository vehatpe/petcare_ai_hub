'use strict';
/**
 * S34 smoke — Lịch làm việc theo tuần và ngày nghỉ của cơ sở trên SQL Server THẬT.
 * Usage: node backend/scripts/smoke-provider-schedule.js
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
const { todayInTz, addDays, weekdayOf } = require('../src/utils/time');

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
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-smoke-ps-'));
  const config = loadConfig({
    ...process.env,
    STORAGE_DRIVER: 'local',
    UPLOAD_DIR: path.join(uploadDir, 'public'),
    PRIVATE_UPLOAD_DIR: path.join(uploadDir, 'private'),
    RATE_LIMIT_ENABLED: 'false'
  });

  const { models, pool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const srv = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const baseUrl = `http://127.0.0.1:${srv.address().port}/api/v1`;

  async function api(method, urlPath, { token, body } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${baseUrl}${urlPath}`, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined
    });
    const json = await res.json().catch(() => ({}));
    return { status: res.status, body: json, data: json.data };
  }

  const baseline = await getCounts(pool);
  const tag = Date.now().toString(36);
  const providerId = `smk-ps-${tag}`.slice(0, 50);
  const serviceId = `smk-svc-${tag}`.slice(0, 50);
  const providerUserId = crypto.randomUUID();
  const custUserId = crypto.randomUUID();
  const petId = crypto.randomUUID();
  const hash = await bcrypt.hash('SmokePass123!', 10);

  try {
    await pool.request()
      .input('pid', sql.VarChar(50), providerId)
      .input('pname', sql.NVarChar(200), `Smoke Clinic ${tag}`)
      .query(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample)
              VALUES (@pid, @pname, 'clinic', N'Quận 1', 1, 0);`);

    await pool.request()
      .input('uid', sql.UniqueIdentifier, providerUserId)
      .input('email', sql.VarChar(255), `smk-ps-p-${tag}@test.local`)
      .input('phone', sql.VarChar(20), `098${String(Date.now()).slice(-7)}`)
      .input('hash', sql.VarChar(255), hash)
      .input('pid', sql.VarChar(50), providerId)
      .query(`INSERT INTO dbo.Users (UserId, FullName, Email, Phone, PasswordHash, Role, Status, ProviderId)
              VALUES (@uid, N'Smoke Provider', @email, @phone, @hash, 'provider', 'active', @pid);`);

    await pool.request()
      .input('sid', sql.VarChar(50), serviceId)
      .input('pid', sql.VarChar(50), providerId)
      .query(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsActive)
              VALUES (@sid, @pid, 'medical', N'Khám & điều trị', N'Khám tổng quát', 100000, N'lần', 1, 1);`);

    await pool.request()
      .input('uid', sql.UniqueIdentifier, custUserId)
      .input('email', sql.VarChar(255), `smk-ps-c-${tag}@test.local`)
      .input('phone', sql.VarChar(20), `097${String(Date.now()).slice(-7)}`)
      .input('hash', sql.VarChar(255), hash)
      .query(`INSERT INTO dbo.Users (UserId, FullName, Email, Phone, PasswordHash, Role, Status)
              VALUES (@uid, N'Smoke Customer', @email, @phone, @hash, 'customer', 'active');`);

    await pool.request()
      .input('petId', sql.UniqueIdentifier, petId)
      .input('ownerId', sql.UniqueIdentifier, custUserId)
      .query(`INSERT INTO dbo.Pets (PetId, OwnerId, Name, Species, Breed, Sex, BirthDate)
              VALUES (@petId, @ownerId, N'Milo', 'dog', N'Poodle', 'male', '2024-01-15');`);

    const pLogin = await api('POST', '/auth/login', { body: { identifier: `smk-ps-p-${tag}@test.local`, password: 'SmokePass123!' } });
    assertOk(pLogin.status === 200, 'provider login');
    const pToken = pLogin.data.token;

    const cLogin = await api('POST', '/auth/login', { body: { identifier: `smk-ps-c-${tag}@test.local`, password: 'SmokePass123!' } });
    assertOk(cLogin.status === 200, 'customer login');
    const cToken = cLogin.data.token;

    const today = todayInTz(new Date(), config.timezone);
    let targetDate = addDays(today, 2);
    const targetWd = weekdayOf(targetDate);

    // 1. PUT custom schedule: only 08:30 on targetWd
    const putRes = await api('PUT', '/provider/schedule', {
      token: pToken,
      body: { custom: true, weekly: [{ weekday: targetWd, slots: ['08:30'] }] }
    });
    assertOk(putRes.status === 200 && putRes.data.custom === true, 'PUT /provider/schedule');

    const getSched1 = await api('GET', '/provider/schedule', { token: pToken });
    assertOk(
      getSched1.status === 200
      && getSched1.data.custom === true
      && Array.isArray(getSched1.data.weekly) && getSched1.data.weekly.length === 7
      && JSON.stringify(getSched1.data.weekly[targetWd - 1].slots) === JSON.stringify(['08:30']),
      'GET /provider/schedule after PUT custom'
    );

    const slots1 = await api('GET', `/services/${serviceId}/slots?date=${targetDate}`);
    assertOk(slots1.status === 200, 'GET slots');
    assertOk(slots1.data.find((s) => s.time === '14:00')?.reason === 'closed', '14:00 closed');

    // Đặt lịch vào khung MỞ (08:30) khi chưa có ngày nghỉ -> 201
    const bkOpen = await api('POST', '/bookings', {
      token: cToken,
      body: { petId, serviceId, date: targetDate, time: '08:30' }
    });
    assertOk(bkOpen.status === 201 && bkOpen.data?.id, 'POST /bookings open slot -> 201');
    const openBookingId = bkOpen.data.id;

    const bkClosed = await api('POST', '/bookings', {
      token: cToken,
      body: { petId, serviceId, date: targetDate, time: '14:00' }
    });
    assertOk(bkClosed.status === 409 && bkClosed.body.code === 'slot_closed', 'POST /bookings closed -> 409 slot_closed');

    // 2. POST day off + affectedBookings === 1 + booking vẫn pending + duplicate constraint 409
    const offRes = await api('POST', '/provider/days-off', {
      token: pToken,
      body: { date: targetDate, reason: 'Nghỉ kiểm thử' }
    });
    assertOk(offRes.status === 201 && offRes.data.affectedBookings === 1, 'POST /provider/days-off affectedBookings === 1');
    const dayOffId = offRes.data.dayOff.id;

    const bkRow = await pool.request()
      .input('bid', sql.VarChar(50), openBookingId)
      .query('SELECT Status FROM dbo.Bookings WHERE BookingId = @bid;');
    assertOk(bkRow.recordset[0]?.Status === 'pending', 'existing booking stays pending after day off');

    const getSched2 = await api('GET', '/provider/schedule', { token: pToken });
    assertOk(
      getSched2.status === 200
      && getSched2.data.daysOff.some((d) => d.date === targetDate && d.reason === 'Nghỉ kiểm thử'),
      'GET /provider/schedule includes added dayOff with reason'
    );

    const dupOff = await api('POST', '/provider/days-off', {
      token: pToken,
      body: { date: targetDate, reason: 'Trùng' }
    });
    assertOk(dupOff.status === 409, 'duplicate day off -> 409');

    const bkDayOff = await api('POST', '/bookings', {
      token: cToken,
      body: { petId, serviceId, date: targetDate, time: '08:30' }
    });
    assertOk(bkDayOff.status === 409 && bkDayOff.body.code === 'slot_closed', 'POST /bookings day_off -> 409 slot_closed');

    // 3. DELETE day off -> 200, lần 2 -> 404, slots hết day_off
    const del1 = await api('DELETE', `/provider/days-off/${dayOffId}`, { token: pToken });
    assertOk(del1.status === 200, 'DELETE /provider/days-off -> 200');
    const del2 = await api('DELETE', `/provider/days-off/${dayOffId}`, { token: pToken });
    assertOk(del2.status === 404, 'DELETE /provider/days-off second time -> 404');

    const slotsAfterDel = await api('GET', `/services/${serviceId}/slots?date=${targetDate}`);
    assertOk(slotsAfterDel.status === 200, 'GET slots after DELETE day off');
    assertOk(slotsAfterDel.data.find((s) => s.time === '08:30')?.reason !== 'day_off', '08:30 no longer day_off');

    // 4. S37: Date overrides (range 3 days custom ['14:00'], PUT closed, duplicate range 409, DELETE + ProviderDayOffSlots, CK_ProviderDaysOff_Mode, vet too_early)
    const rangeFrom = addDays(targetDate, 2);
    const rangeMid = addDays(targetDate, 3);
    const rangeTo = addDays(targetDate, 4);
    const rangeRes = await api('POST', '/provider/days-off', {
      token: pToken,
      body: { from: rangeFrom, to: rangeTo, mode: 'custom', slots: ['14:00'], reason: 'Ca chiều' }
    });
    assertOk(rangeRes.status === 201 && rangeRes.data.created.length === 3, 'POST range 3 days custom -> 201');
    const [ov1, ov2] = rangeRes.data.created;

    const rSlots = await api('GET', `/services/${serviceId}/slots?date=${rangeFrom}`);
    assertOk(rSlots.status === 200 && rSlots.data.find((s) => s.time === '14:00')?.available === true, 'rangeFrom 14:00 available');
    assertOk(rSlots.data.find((s) => s.time === '08:30')?.reason === 'closed', 'rangeFrom 08:30 closed');
    assertOk(rSlots.data.find((s) => s.time === '14:00')?.note === 'Ca chiều', 'rangeFrom note matches reason');

    const bkCustomOk = await api('POST', '/bookings', {
      token: cToken,
      body: { petId, serviceId, date: rangeFrom, time: '14:00' }
    });
    assertOk(bkCustomOk.status === 201, 'POST /bookings custom 14:00 -> 201');
    const bkCustomFail = await api('POST', '/bookings', {
      token: cToken,
      body: { petId, serviceId, date: rangeFrom, time: '08:30' }
    });
    assertOk(bkCustomFail.status === 409 && bkCustomFail.body.code === 'slot_closed', 'POST /bookings custom 08:30 -> 409');

    const putOv1 = await api('PUT', `/provider/days-off/${ov1.id}`, {
      token: pToken,
      body: { mode: 'closed', reason: 'Đóng hẳn' }
    });
    assertOk(putOv1.status === 200 && putOv1.data.affectedBookings === 1, 'PUT override to closed -> affectedBookings === 1');

    const dupRange = await api('POST', '/provider/days-off', {
      token: pToken,
      body: { from: rangeMid, to: addDays(rangeTo, 1), mode: 'closed' }
    });
    assertOk(dupRange.status === 409 && dupRange.body.code === 'day_off_exists', 'overlapping range -> 409 day_off_exists');

    const delOv2 = await api('DELETE', `/provider/days-off/${ov2.id}`, { token: pToken });
    assertOk(delOv2.status === 200, 'DELETE custom override -> 200');
    const slotCount = await pool.request().input('did', sql.Int, ov2.id)
      .query('SELECT COUNT(*) AS Cnt FROM dbo.ProviderDayOffSlots WHERE DayOffId = @did;');
    assertOk(Number(slotCount.recordset[0].Cnt) === 0, 'ProviderDayOffSlots cleaned on DELETE');

    let ckFailed = false;
    try {
      await pool.request()
        .input('pid', sql.VarChar(50), providerId)
        .input('d', sql.Date, addDays(rangeTo, 5))
        .query("INSERT INTO dbo.ProviderDaysOff (ProviderId, OffDate, Mode) VALUES (@pid, @d, 'x');");
    } catch { ckFailed = true; }
    assertOk(ckFailed, 'CK_ProviderDaysOff_Mode rejects invalid Mode');

    // Vet too_early check
    await api('PATCH', `/bookings/${openBookingId}/confirm`, { token: pToken });
    const vetRes = await api('POST', '/provider/vets', {
      token: pToken,
      body: { fullName: 'Smoke Vet Sched', email: `smoke-vet-sched-${Date.now()}@clinic.vn`, phone: `0988${String(Date.now()).slice(-6)}` }
    });
    if (vetRes.status === 201 && vetRes.data?.vet?.id) {
      const vetId = vetRes.data.vet.id;
      await pool.request().input('vid', sql.UniqueIdentifier, vetId)
        .query('UPDATE dbo.Users SET MustChangePassword = 0 WHERE UserId = @vid;');
      await api('PATCH', `/bookings/${openBookingId}/vet`, { token: pToken, body: { vetId } });
      const vetToken = (await api('POST', '/auth/login', {
        body: { identifier: vetRes.data.vet.email, password: vetRes.data.tempPassword }
      })).data?.token;
      if (vetToken) {
        const mrEarly = await api('POST', `/vet/bookings/${openBookingId}/medical-record`, {
          token: vetToken,
          body: { subjective: 'S', objective: 'O', assessment: 'A', plan: 'P' }
        });
        assertOk(mrEarly.status === 409 && mrEarly.body.code === 'too_early', 'vet medical-record before appointment -> 409 too_early');
      }
      await pool.request().input('vid', sql.UniqueIdentifier, vetId).query('DELETE FROM dbo.Bookings WHERE VetId = @vid;');
      await pool.request().input('vid', sql.UniqueIdentifier, vetId).query('DELETE FROM dbo.AuditLog WHERE ActorUserId = @vid;');
      await pool.request().input('vid', sql.UniqueIdentifier, vetId).query('DELETE FROM dbo.Vet_Facilities WHERE VetId = @vid;');
      await pool.request().input('vid', sql.UniqueIdentifier, vetId).query('DELETE FROM dbo.Users WHERE UserId = @vid;');
    }

    console.log('smoke-provider-schedule: all assertions passed');
  } finally {
    // Cleanup: Bookings -> AuditLog -> Pets -> Users -> Providers (CASCADE cleans ProviderSchedules & ProviderDaysOff) -> Services
    await pool.request().input('pid', sql.VarChar(50), providerId).query('DELETE FROM dbo.Bookings WHERE ProviderId = @pid;');
    await pool.request().input('pid', sql.VarChar(50), providerId)
      .query('DELETE FROM dbo.AuditLog WHERE ActorUserId IN (SELECT UserId FROM dbo.Users WHERE ProviderId = @pid);');
    await pool.request().input('pid', sql.VarChar(50), providerId).query('DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @pid;');
    await pool.request().input('pid', sql.VarChar(50), providerId).query('DELETE FROM dbo.Users WHERE ProviderId = @pid;');
    await pool.request()
      .input('u1', sql.UniqueIdentifier, providerUserId)
      .input('u2', sql.UniqueIdentifier, custUserId)
      .query('DELETE FROM dbo.AuditLog WHERE ActorUserId IN (@u1, @u2);');
    await pool.request().input('petId', sql.UniqueIdentifier, petId).query('DELETE FROM dbo.Pets WHERE PetId = @petId;');
    await pool.request()
      .input('u1', sql.UniqueIdentifier, providerUserId)
      .input('u2', sql.UniqueIdentifier, custUserId)
      .query('DELETE FROM dbo.Users WHERE UserId IN (@u1, @u2);');
    await pool.request().input('sid', sql.VarChar(50), serviceId).query('DELETE FROM dbo.Services WHERE ServiceId = @sid;');
    await pool.request().input('pid', sql.VarChar(50), providerId).query('DELETE FROM dbo.Providers WHERE ProviderId = @pid;');

    const leftSched = await pool.request().input('pid', sql.VarChar(50), providerId)
      .query('SELECT COUNT(*) AS c FROM dbo.ProviderSchedules WHERE ProviderId = @pid;');
    const leftOff = await pool.request().input('pid', sql.VarChar(50), providerId)
      .query('SELECT COUNT(*) AS c FROM dbo.ProviderDaysOff WHERE ProviderId = @pid;');
    assertOk(leftSched.recordset[0].c === 0, 'CASCADE cleaned ProviderSchedules');
    assertOk(leftOff.recordset[0].c === 0, 'CASCADE cleaned ProviderDaysOff');

    const after = await getCounts(pool);
    assertOk(
      after.u === baseline.u && after.p === baseline.p && after.s === baseline.s && after.b === baseline.b,
      `Baseline mismatch: before=${JSON.stringify(baseline)}, after=${JSON.stringify(after)}`
    );

    srv.close();
    await pool.close();
    fs.rmSync(uploadDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
