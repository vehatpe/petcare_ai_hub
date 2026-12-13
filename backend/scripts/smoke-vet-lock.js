'use strict';
/**
 * R1 Việc 3 smoke (SQL Server THẬT): khóa ứng dụng theo bác sĩ (sp_getapplock `vet:<vetId>`).
 *  (a) Chạy song song Promise.all một lần LƯU LỊCH ĐÓNG khung giờ X và một lần ĐẶT LỊCH đúng khung giờ X.
 *      Kết quả hợp lệ duy nhất:
 *        - đặt lịch trước, lưu lịch sau: lưu bị chặn (409 schedule_notice_7_days / schedule_affected_confirm) hoặc,
 *          khi khách đã xác nhận ảnh hưởng, lưu thành công và BÁO có lịch ảnh hưởng (affectedTotal >= 1);
 *        - lưu lịch trước, đặt lịch sau: đặt lịch bị từ chối 409 vet_unavailable.
 *      Không bao giờ có lịch nằm ở khung đã đóng mà không được báo.
 *  (b) Khóa bác sĩ đang bị giữ > 5 giây: tạo lịch có bác sĩ -> 409 busy_retry; xác nhận lịch vẫn 200 nhưng
 *      vetAutoAssign='unavailable'; lưu lịch bác sĩ -> 409 busy_retry. Nhả khóa -> hoạt động lại bình thường.
 * Cách chạy: node backend/scripts/smoke-vet-lock.js  (cần migration 016 trở lên đã áp dụng; mất khoảng 10 giây)
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const sql = require('mssql');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');
const { nowInTz, addDays, weekdayOf } = require('../src/utils/time');

const { TIME_SLOTS } = require('../src/utils/time-slots');
const SLOTS = [...TIME_SLOTS]; // SLOT-0: lưới 6 khung × 90 phút

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT
      (SELECT COUNT(*) FROM dbo.Users) AS u,
      (SELECT COUNT(*) FROM dbo.Providers) AS p,
      (SELECT COUNT(*) FROM dbo.Services) AS s,
      (SELECT COUNT(*) FROM dbo.Bookings) AS b
  `);
  return r.recordset[0];
}

async function req(baseUrl, method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, code: json && (json.code || (json.errors && json.errors.code) || (json.data && json.data.code)) };
}

async function run() {
  console.log('=== PETCARE AI HUB R1 VET-LOCK SMOKE (REAL SQL SERVER) ===');
  const config = loadConfig();
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const dbCfg = {
    server: config.db.server, database: config.db.database, user: config.db.user, password: config.db.password, port: config.db.port,
    options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  };
  const pool = await new sql.ConnectionPool(dbCfg).connect();
  const lockPool = await new sql.ConnectionPool(dbCfg).connect(); // kết nối riêng để GIỮ khóa bác sĩ
  const baseline = await getCounts(pool);

  const tag = Date.now().toString(36);
  const pId = `smk-r1-p-${tag}`;
  const sId = `smk-r1-s-${tag}`;
  const provId = crypto.randomUUID();
  const vetId = crypto.randomUUID();
  const custId = crypto.randomUUID();
  const petId = crypto.randomUUID();
  const userIds = [provId, vetId, custId];
  let holdTx = null;
  let failures = 0;

  try {
    const pwHash = await bcrypt.hash('Smoke@12345', 10);
    const sfx = String(Date.now()).slice(-7);
    await pool.request().query(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample) VALUES ('${pId}', N'Smoke R1 Clinic', 'clinic', N'Q1', 1, 0);`);
    await pool.request().query(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsActive) VALUES ('${sId}', '${pId}', 'medical', N'Khám', N'Khám R1', 200000, N'lần', 5, 1);`);
    await pool.request().query(`
      INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, Role, Status, FullName, ProviderId) VALUES
      ('${provId}', 'smk-r1-p-${tag}@test.local', '09${sfx}0', '${pwHash}', 'provider', 'active', N'Provider R1', '${pId}'),
      ('${vetId}',  'smk-r1-v-${tag}@test.local', '09${sfx}1', '${pwHash}', 'vet', 'active', N'BS Smoke R1', '${pId}'),
      ('${custId}', 'smk-r1-c-${tag}@test.local', '09${sfx}2', '${pwHash}', 'customer', 'active', N'Khách R1', NULL);`);
    await pool.request().query(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status) VALUES ('${vetId}', '${pId}', 'active');`);
    await pool.request().query(`INSERT INTO dbo.Pets (PetId, OwnerId, Name, Species, Sex, BirthDate) VALUES ('${petId}', '${custId}', N'Milo', 'dog', 'male', '2024-01-15');`);

    const login = async (email) => {
      const r = await req(baseUrl, 'POST', '/auth/login', null, { identifier: email, password: 'Smoke@12345' });
      assert.equal(r.status, 200, `Login failed for ${email}`);
      return r.json.data.token;
    };
    const tProv = await login(`smk-r1-p-${tag}@test.local`);
    const tVet = await login(`smk-r1-v-${tag}@test.local`);
    const tCust = await login(`smk-r1-c-${tag}@test.local`);

    const today = nowInTz(new Date(), config.timezone).date;
    const weeklyAll = (slots) => [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, slots }));
    const openAll = () => req(baseUrl, 'PUT', '/vet/schedule', tVet, { providerId: pId, custom: true, weekly: weeklyAll(SLOTS), confirmAffected: true });
    const book = (date, time) => req(baseUrl, 'POST', '/bookings', tCust, { petId, serviceId: sId, date, time, preferredVetId: vetId });

    // (a) chạy đua lưu lịch / đặt lịch: 3 vòng "gần" (<= 7 ngày) + 3 vòng "xa" (confirmAffected = true)
    const rounds = [
      { offset: 2, confirmAffected: false }, { offset: 3, confirmAffected: false }, { offset: 4, confirmAffected: false },
      { offset: 10, confirmAffected: true }, { offset: 11, confirmAffected: true }, { offset: 12, confirmAffected: true }
    ];
    const savedFirstSlots = [];
    for (let i = 0; i < rounds.length; i += 1) {
      const { offset, confirmAffected } = rounds[i];
      const date = addDays(today, offset);
      const x = SLOTS[i]; // mỗi vòng một khung giờ riêng để các vòng không ảnh hưởng nhau
      const open = await openAll();
      assert.equal(open.status, 200, `mở lịch vòng ${i}: ${JSON.stringify(open.json)}`);
      const wd = weekdayOf(date);
      const weeklyClosed = weeklyAll(SLOTS).map((d) => (d.weekday === wd ? { ...d, slots: SLOTS.filter((s) => s !== x) } : d));
      const [save, bk] = await Promise.all([
        req(baseUrl, 'PUT', '/vet/schedule', tVet, { providerId: pId, custom: true, weekly: weeklyClosed, ...(confirmAffected ? { confirmAffected: true } : {}) }),
        book(date, x)
      ]);
      const bookedFirst = bk.status === 201 && (
        (save.status === 409 && /schedule_notice_7_days|schedule_affected_confirm/.test(String(save.code))) ||
        (save.status === 200 && confirmAffected && Number(save.json.data && save.json.data.affectedTotal) >= 1)
      );
      const savedFirst = save.status === 200 && bk.status === 409 && bk.code === 'vet_unavailable';
      assert.ok(bookedFirst || savedFirst,
        `vòng ${i} (${date} ${x}): kết quả không hợp lệ save=${save.status}/${save.code} book=${bk.status}/${bk.code}`);
      if (savedFirst) savedFirstSlots.push({ date, time: x });
      console.log(`[a${i + 1}] ${date} ${x}: ${bookedFirst ? 'đặt lịch trước -> lưu lịch bị chặn/ghi nhận ảnh hưởng' : 'lưu lịch trước -> đặt lịch bị từ chối vet_unavailable'}`);
    }
    // Bất biến SQL: ở các khung "lưu lịch trước" không được tồn tại lịch giữ bác sĩ.
    for (const s of savedFirstSlots) {
      const r = await pool.request().query(`
        SELECT COUNT(*) AS n FROM dbo.Bookings
        WHERE PreferredVetId = '${vetId}' AND BookingDate = '${s.date}' AND BookingTime = '${s.time}' AND Status IN ('pending','confirmed')`);
      assert.equal(r.recordset[0].n, 0, `lịch lọt vào khung đã đóng ${s.date} ${s.time}`);
    }
    console.log('[a] Chạy đua lưu lịch/đặt lịch: kết quả luôn hợp lệ');

    // (b) khóa bác sĩ bị giữ quá 5 giây
    await openAll();
    const pendingDate = addDays(today, 5);
    const pendingBk = await book(pendingDate, '07:00');
    assert.equal(pendingBk.status, 201, JSON.stringify(pendingBk.json));
    const plainDate = addDays(today, 6);
    const plain = await req(baseUrl, 'POST', '/bookings', tCust, { petId, serviceId: sId, date: plainDate, time: '08:30' });
    assert.equal(plain.status, 201, JSON.stringify(plain.json));

    holdTx = new sql.Transaction(lockPool);
    await holdTx.begin();
    const held = await new sql.Request(holdTx)
      .input('res', sql.NVarChar(255), `vet:${vetId.toLowerCase()}`)
      .query(`DECLARE @r INT; EXEC @r = sp_getapplock @Resource = @res, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 1000; SELECT @r AS r;`);
    assert.ok(held.recordset[0].r >= 0, 'không giữ được khóa bác sĩ để thử');

    const t0 = Date.now();
    const [bBusy, cBusy, sBusy] = await Promise.all([
      book(addDays(today, 7), '10:00'),
      req(baseUrl, 'PATCH', `/bookings/${pendingBk.json.data.id}/confirm`, tProv),
      req(baseUrl, 'PUT', '/vet/schedule', tVet, { providerId: pId, custom: true, weekly: weeklyAll(SLOTS), confirmAffected: true })
    ]);
    assert.ok(Date.now() - t0 >= 4500, 'phải chờ ~5 giây rồi mới bỏ cuộc');
    assert.equal(bBusy.status, 409); assert.equal(bBusy.code, 'busy_retry');
    assert.equal(sBusy.status, 409); assert.equal(sBusy.code, 'busy_retry');
    assert.equal(cBusy.status, 200, JSON.stringify(cBusy.json));
    assert.equal(cBusy.json.data.vetAutoAssign, 'unavailable');
    assert.equal(cBusy.json.data.status, 'confirmed');
    const aBusy = await req(baseUrl, 'PATCH', `/bookings/${plain.json.data.id}/vet`, tProv, { vetId });
    assert.equal(aBusy.status, 409); assert.equal(aBusy.code, 'busy_retry');
    console.log('[b] Khóa bị giữ: busy_retry cho tạo lịch/gán bác sĩ/lưu lịch; xác nhận vẫn thành công (unavailable)');

    await holdTx.rollback();
    holdTx = null;
    const after = await req(baseUrl, 'PATCH', `/bookings/${plain.json.data.id}/vet`, tProv, { vetId });
    assert.equal(after.status, 200, JSON.stringify(after.json));
    const afterBook = await book(addDays(today, 7), '10:00');
    assert.equal(afterBook.status, 201, JSON.stringify(afterBook.json));
    console.log('[b2] Nhả khóa: thao tác hoạt động lại bình thường');
    console.log('ALL R1 VET-LOCK SMOKE CHECKS PASSED!');
  } catch (e) {
    failures += 1;
    console.error(e);
  } finally {
    if (holdTx) { try { await holdTx.rollback(); } catch (_) { /* đã đóng */ } }
    const userList = userIds.map((id) => `'${id}'`).join(',');
    const cleanup = async (q) => { try { await pool.request().query(q); } catch (e) { failures += 1; console.error('CLEANUP FAIL:', q.slice(0, 60)); } };
    await cleanup(`DELETE FROM dbo.AuditLog WHERE ActorUserId IN (${userList});`);
    await cleanup(`DELETE FROM dbo.Notifications WHERE UserId IN (${userList});`);
    await cleanup(`DELETE FROM dbo.Vet_AbsenceSlots WHERE AbsenceId IN (SELECT AbsenceId FROM dbo.Vet_Absences WHERE VetId = '${vetId}');`);
    await cleanup(`DELETE FROM dbo.Vet_Absences WHERE VetId = '${vetId}';`);
    await cleanup(`DELETE FROM dbo.Vet_Schedules WHERE VetId = '${vetId}';`);
    await cleanup(`DELETE FROM dbo.Vet_Facilities WHERE VetId = '${vetId}';`);
    await cleanup(`DELETE FROM dbo.Bookings WHERE ProviderId = '${pId}';`);
    await cleanup(`DELETE FROM dbo.Pets WHERE PetId = '${petId}';`);
    await cleanup(`DELETE FROM dbo.Services WHERE ServiceId = '${sId}';`);
    await cleanup(`DELETE FROM dbo.Users WHERE UserId IN (${userList});`);
    await cleanup(`DELETE FROM dbo.Providers WHERE ProviderId = '${pId}';`);
    const after = await getCounts(pool);
    try { assert.deepEqual(after, baseline, `Baseline lệch sau dọn dẹp: ${JSON.stringify({ baseline, after })}`); } catch (e) { failures += 1; console.error(e.message); }
    await lockPool.close();
    await pool.close();
    await appPool.close();
    server.close();
  }
  if (failures > 0) process.exit(1);
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
