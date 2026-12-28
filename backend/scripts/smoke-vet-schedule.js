'use strict';
/**
 * B2 smoke (SQL Server thật): lịch làm việc & lịch vắng bác sĩ, khách chọn bác sĩ, chống trùng giờ (sp_getapplock).
 * Cách chạy: node backend/scripts/smoke-vet-schedule.js  (cần migration 016 đã áp dụng)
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
const { completeVetProfile, addRenewalRow, deleteVetDocs } = require('./lib/vet-doc-fixture');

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

async function req(baseUrl, method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function run() {
  console.log('=== PETCARE AI HUB B2 VET-SCHEDULE SMOKE (REAL SQL SERVER) ===');
  const config = loadConfig();
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const pool = await new sql.ConnectionPool({
    server: config.db.server,
    database: config.db.database,
    user: config.db.user,
    password: config.db.password,
    port: config.db.port,
    options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();

  const baseline = await getCounts(pool);
  const tag = Date.now().toString(36);
  const p1Id = `smk-b2-p1-${tag}`;
  const p2Id = `smk-b2-p2-${tag}`;
  const s1Id = `smk-b2-s1-${tag}`;
  const s1bId = `smk-b2-s1b-${tag}`;
  const s2Id = `smk-b2-s2-${tag}`;
  const prov1Id = crypto.randomUUID();
  const prov2Id = crypto.randomUUID();
  const vetId = crypto.randomUUID();
  // (e) cần MỘT bác sĩ thứ hai đủ điều kiện ở cùng cơ sở: từ khi có kiểm tra "quỹ chung" (pool) cho lịch
  // "cơ sở tự sắp xếp" (không chọn bác sĩ), nếu cơ sở chỉ có một bác sĩ và bác sĩ đó đã kín chỗ thì NGAY LÚC
  // TẠO lịch đã bị từ chối ('full'), không đợi tới lúc gán bác sĩ cụ thể. Có vetId2 (còn trống) thì quỹ chung
  // vẫn còn chỗ lúc tạo bNoVet; xung đột chỉ lộ ra khi cơ sở cố gán đích danh vetId (đã kín) cho nó.
  const vetId2 = crypto.randomUUID();
  const cust1Id = crypto.randomUUID();
  const cust2Id = crypto.randomUUID();
  const pet1Id = crypto.randomUUID();
  const pet2Id = crypto.randomUUID();
  // F-8: bác sĩ độc lập riêng + 2 cơ sở riêng cho bước kiểm tra /vet/schedule/overview (không đụng dữ liệu các bước B2).
  const vetOvId = crypto.randomUUID();
  const pOv1Id = `smk-f8-a-${tag}`;
  const pOv2Id = `smk-f8-b-${tag}`;
  const createdUserIds = [prov1Id, prov2Id, vetId, vetId2, cust1Id, cust2Id, vetOvId];
  const createdBookingIds = [];

  try {
    // (a) Check migration 016 schema objects
    const colCheck = await pool.request().query(`SELECT COL_LENGTH('dbo.Vet_Facilities', 'ScheduleCustom') AS ColLen`);
    assert.ok(colCheck.recordset[0].ColLen !== null, 'Vet_Facilities.ScheduleCustom missing');
    const idxCheck = await pool.request().query(`
      SELECT name FROM sys.indexes
      WHERE name IN ('IX_Bookings_PreferredVet', 'IX_VetAbsences_Vet')
    `);
    assert.equal(idxCheck.recordset.length, 2, 'Expected 2 indexes from migration 016');
    console.log('[a] Migration 016 schema verified');

    const pwHash = await bcrypt.hash('Smoke@12345', 10);
    await pool.request().query(`
      INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample) VALUES
      ('${p1Id}', N'Smoke B2 Clinic 1', 'clinic', N'Q1', 1, 0),
      ('${p2Id}', N'Smoke B2 Clinic 2', 'clinic', N'Q2', 1, 0);
    `);
    await pool.request().query(`
      INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, DurationMinutes, IsActive) VALUES
      ('${s1Id}', '${p1Id}', 'medical', N'Khám', N'Khám tổng quát B2', 200000, N'lần', 3, 90, 1),
      ('${s1bId}', '${p1Id}', 'medical', N'Khám', N'Khám bổ sung B2', 150000, N'lần', 3, 90, 1),
      ('${s2Id}', '${p2Id}', 'medical', N'Khám', N'Khám P2 B2', 200000, N'lần', 3, 90, 1);
    `);
    await pool.request().query(`
      INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, Role, Status, FullName, ProviderId) VALUES
      ('${prov1Id}', 'smk-b2-p1-${tag}@test.local', '09${String(Date.now()).slice(-7)}0', '${pwHash}', 'provider', 'active', N'Provider 1', '${p1Id}'),
      ('${prov2Id}', 'smk-b2-p2-${tag}@test.local', '09${String(Date.now()).slice(-7)}1', '${pwHash}', 'provider', 'active', N'Provider 2', '${p2Id}'),
      ('${vetId}',   'smk-b2-v-${tag}@test.local', '09${String(Date.now()).slice(-7)}2',  '${pwHash}', 'vet',      'active', N'BS Smoke B2', '${p1Id}'),
      ('${vetId2}',  'smk-b2-v2-${tag}@test.local', '09${String(Date.now()).slice(-7)}5', '${pwHash}', 'vet',      'active', N'BS Smoke B2 Phu', '${p1Id}'),
      ('${cust1Id}', 'smk-b2-c1-${tag}@test.local', '09${String(Date.now()).slice(-7)}3', '${pwHash}', 'customer', 'active', N'Khách 1', NULL),
      ('${cust2Id}', 'smk-b2-c2-${tag}@test.local', '09${String(Date.now()).slice(-7)}4', '${pwHash}', 'customer', 'active', N'Khách 2', NULL);
    `);
    await pool.request().query(`
      INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status) VALUES
      ('${vetId}', '${p1Id}', 'active'),
      ('${vetId2}', '${p1Id}', 'active');
    `);
    await pool.request().query(`
      INSERT INTO dbo.Pets (PetId, OwnerId, Name, Species, Sex, BirthDate) VALUES
      ('${pet1Id}', '${cust1Id}', N'Milo', 'dog', 'male', '2024-01-15'),
      ('${pet2Id}', '${cust2Id}', N'Luna', 'cat', 'female', '2024-02-15');
    `);

    const login = async (email) => {
      const r = await req(baseUrl, 'POST', '/auth/login', null, { identifier: email, password: 'Smoke@12345' });
      assert.equal(r.status, 200, `Login failed for ${email}`);
      return r.json.data.token;
    };
    const tProv1 = await login(`smk-b2-p1-${tag}@test.local`);
    const tProv2 = await login(`smk-b2-p2-${tag}@test.local`);
    const tVet = await login(`smk-b2-v-${tag}@test.local`);
    const tCust1 = await login(`smk-b2-c1-${tag}@test.local`);
    const tCust2 = await login(`smk-b2-c2-${tag}@test.local`);

    const now = nowInTz(new Date(), config.timezone);
    const d1 = addDays(now.date, 3);
    const d2 = addDays(now.date, 4);
    const wd1 = weekdayOf(d1);

    // (b) Vet custom schedule: only 07:00 & 08:30 on wd1
    const putSched = await req(baseUrl, 'PUT', '/vet/schedule', tVet, {
      providerId: p1Id,
      custom: true,
      weekly: [{ weekday: wd1, slots: ['07:00', '08:30'] }]
    });
    assert.equal(putSched.status, 200);
    const pubVets = await req(baseUrl, 'GET', `/services/${s1Id}/vets?date=${d1}`);
    assert.equal(pubVets.status, 200);
    const vEntry = pubVets.json.data.vets.find((v) => v.vetId === vetId.toLowerCase());
    assert.ok(vEntry, 'Vet should appear in public list');
    assert.equal(vEntry.slots.find((s) => s.time === '07:00').available, true);
    assert.equal(vEntry.slots.find((s) => s.time === '10:00').reason, 'vet_off');

    const resetSched = await req(baseUrl, 'PUT', '/vet/schedule', tVet, { providerId: p1Id, custom: false });
    assert.equal(resetSched.status, 200);
    const pubVets2 = await req(baseUrl, 'GET', `/services/${s1Id}/vets?date=${d1}`);
    assert.equal(pubVets2.json.data.vets[0].slots.find((s) => s.time === '10:00').available, true);
    console.log('[b] Vet custom schedule & reset verified');

    // (c) Vet absences (closed & custom) + no reason leaked
    const absRes = await req(baseUrl, 'POST', '/vet/absences', tVet, {
      from: d2,
      to: d2,
      mode: 'custom',
      slots: ['14:00'],
      reason: 'Rieng tu ca nhan'
    });
    assert.equal(absRes.status, 201);
    const pubD2 = await req(baseUrl, 'GET', `/services/${s1Id}/vets?date=${d2}`);
    assert.equal(pubD2.json.data.vets[0].slots.find((s) => s.time === '14:00').reason, 'vet_off');
    assert.ok(!JSON.stringify(pubD2.json).includes('Rieng tu ca nhan'), 'Reason must not leak');
    console.log('[c] Vet absence verified');

    // (d) Customer A books with preferredVetId; Customer B concurrent/same slot -> 409 vet_slot_taken
    const b1 = await req(baseUrl, 'POST', '/bookings', tCust1, {
      petId: pet1Id, serviceId: s1Id, date: d1, time: '07:00', preferredVetId: vetId
    });
    assert.equal(b1.status, 201);
    createdBookingIds.push(b1.json.data.id);

    const b2 = await req(baseUrl, 'POST', '/bookings', tCust2, {
      petId: pet2Id, serviceId: s1bId, date: d1, time: '07:00', preferredVetId: vetId
    });
    assert.equal(b2.status, 409);
    assert.equal(b2.json.code, 'vet_slot_taken');

    // Concurrent race on 08:30
    const [r1, r2] = await Promise.all([
      req(baseUrl, 'POST', '/bookings', tCust1, { petId: pet1Id, serviceId: s1Id, date: d1, time: '08:30', preferredVetId: vetId }),
      req(baseUrl, 'POST', '/bookings', tCust2, { petId: pet2Id, serviceId: s1bId, date: d1, time: '08:30', preferredVetId: vetId })
    ]);
    const statuses = [r1.status, r2.status].sort();
    assert.deepEqual(statuses, [201, 409], 'Concurrent booking must allow exactly one');
    const winner = r1.status === 201 ? r1.json.data : r2.json.data;
    createdBookingIds.push(winner.id);
    console.log('[d] PreferredVet booking & applock race verified');

    // (e) Pending booking holds vet for assignVet; cancelling releases slot
    const bNoVet = await req(baseUrl, 'POST', '/bookings', tCust2, {
      petId: pet2Id, serviceId: s1bId, date: d1, time: '07:00'
    });
    assert.equal(bNoVet.status, 201);
    createdBookingIds.push(bNoVet.json.data.id);

    const assignConflict = await req(baseUrl, 'PATCH', `/bookings/${bNoVet.json.data.id}/vet`, tProv1, { vetId });
    assert.equal(assignConflict.status, 409);
    assert.equal(assignConflict.json.code, 'vet_slot_taken');

    const cancelB1 = await req(baseUrl, 'PATCH', `/bookings/${b1.json.data.id}/cancel`, tCust1, {});
    assert.equal(cancelB1.status, 200);
    const pubAfterCancel = await req(baseUrl, 'GET', `/services/${s1Id}/vets?date=${d1}`);
    assert.equal(pubAfterCancel.json.data.vets[0].slots.find((s) => s.time === '07:00').available, true);
    console.log('[e] Pending hold & cancel release verified');

    // (f) Link vet to p2; busy at p1 -> vet_busy at p2
    await completeVetProfile((text, inputs) => { const r = pool.request(); for (const [k, [t, v]] of Object.entries(inputs || {})) r.input(k, t, v); return r.query(text); }, vetId); // cổng hồ sơ DOC-BE
    const reqLink = await req(baseUrl, 'POST', '/vet/facilities/requests', tVet, { providerId: p2Id });
    assert.equal(reqLink.status, 201);
    const appLink = await req(baseUrl, 'POST', `/provider/vet-links/${vetId}/approve`, tProv2, {});
    assert.equal(appLink.status, 200);
    const pubP2 = await req(baseUrl, 'GET', `/services/${s2Id}/vets?date=${d1}`);
    assert.equal(pubP2.json.data.vets[0].slots.find((s) => s.time === '08:30').reason, 'vet_busy');
    console.log('[f] Cross-facility vet_busy verified');

    // (g) Absence added AFTER pending booking -> confirm still 200 without assigning; valid -> auto-assigns
    const confirmValid = await req(baseUrl, 'PATCH', `/bookings/${winner.id}/confirm`, tProv1, {});
    assert.equal(confirmValid.status, 200);
    assert.equal(confirmValid.json.data.vet.id, vetId.toLowerCase());

    const b3 = await req(baseUrl, 'POST', '/bookings', tCust1, {
      petId: pet1Id, serviceId: s1Id, date: d2, time: '15:30', preferredVetId: vetId
    });
    assert.equal(b3.status, 201);
    createdBookingIds.push(b3.json.data.id);

    const absLate = await req(baseUrl, 'POST', '/vet/absences', tVet, {
      from: d2, to: d2, mode: 'custom', slots: ['15:30'], reason: 'Dot xuat'
    });
    assert.equal(absLate.status, 201);
    assert.equal(absLate.json.data.affectedBookings, 1);

    const confirmWithAbs = await req(baseUrl, 'PATCH', `/bookings/${b3.json.data.id}/confirm`, tProv1, {});
    assert.equal(confirmWithAbs.status, 200);
    assert.equal(confirmWithAbs.json.data.vet, null);
    assert.equal(confirmWithAbs.json.data.preferredVet.id, vetId.toLowerCase());
    console.log('[g] Confirm auto-assign & graceful fallback verified');

    // (h) assignVet on absent vet -> 409 vet_unavailable
    const assignAbs = await req(baseUrl, 'PATCH', `/bookings/${b3.json.data.id}/vet`, tProv1, { vetId });
    assert.equal(assignAbs.status, 409);
    assert.equal(assignAbs.json.code, 'vet_unavailable');
    console.log('[h] assignVet vet_unavailable verified');

    // (i) completeByVet at linked facility p2 (not primary p1)
    const pastBookingId = crypto.randomUUID();
    createdBookingIds.push(pastBookingId);
    const pastDate = addDays(now.date, -1);
    await pool.request().query(`
      INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, VetId, PetName, ServiceName, ProviderLabel, PriceVnd, BookingDate, BookingTime, Status)
      VALUES ('${pastBookingId}', 'BK-SMKB2001', '${cust1Id}', '${pet1Id}', '${s2Id}', '${p2Id}', '${vetId}', N'Milo', N'Khám P2 B2', N'Smoke B2 Clinic 2', 200000, '${pastDate}', '07:00', 'confirmed');
    `);
    await req(baseUrl, 'POST', `/vet/bookings/${pastBookingId}/medical-record`, tVet, { subjective: 'Smoke', objective: 'o', assessment: 'a', plan: 'p' });
    const compRes = await req(baseUrl, 'PATCH', `/vet/bookings/${pastBookingId}/complete`, tVet, {});
    assert.equal(compRes.status, 200);
    assert.equal(compRes.json.data.status, 'completed');
    console.log('[i] completeByVet at linked facility verified');

    // (j) /provider/vets/options at p2 includes linked vet
    const opts = await req(baseUrl, 'GET', '/provider/vets/options', tProv2);
    assert.equal(opts.status, 200);
    assert.ok(opts.json.data.vets.some((v) => v.id === vetId.toLowerCase()));
    console.log('[j] /provider/vets/options verified');

    // (l) F-8: GET /vet/schedule/overview (SQL thật): 2 cơ sở, thứ tự ổn định, lịch hiệu lực ∩ giờ mở cửa,
    //     không lộ lý do vắng, cơ sở IsActive = 0 bị loại rồi khôi phục.
    await pool.request().query(`
      INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample) VALUES
      ('${pOv1Id}', N'Smoke F8 Cơ sở A', 'clinic', N'Q1', 1, 0),
      ('${pOv2Id}', N'Smoke F8 Cơ sở B', 'clinic', N'Q2', 1, 0);
    `);
    // Cơ sở A có lịch riêng: chỉ mở 07:00 và 08:30 vào thứ wd1. Cơ sở B mở đủ.
    await pool.request().query(`UPDATE dbo.Providers SET ScheduleCustom = 1 WHERE ProviderId = '${pOv1Id}';`);
    await pool.request().query(`
      INSERT INTO dbo.ProviderSchedules (ProviderId, Weekday, SlotTime) VALUES
      ('${pOv1Id}', ${wd1}, '07:00'), ('${pOv1Id}', ${wd1}, '08:30');
    `);
    await pool.request().query(`
      INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, Role, Status, FullName, ProviderId)
      VALUES ('${vetOvId}', 'smk-b2-ov-${tag}@test.local', '09${String(Date.now()).slice(-7)}5', '${pwHash}', 'vet', 'active', N'BS Smoke F8', NULL);
    `);
    // DecidedAt khác nhau: A trước B (thứ tự gán màu phải là A rồi B, không phụ thuộc tên/ID).
    await pool.request().query(`
      INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt) VALUES
      ('${vetOvId}', '${pOv2Id}', 'active', DATEADD(MINUTE, -10, SYSUTCDATETIME())),
      ('${vetOvId}', '${pOv1Id}', 'active', DATEADD(MINUTE, -20, SYSUTCDATETIME()));
    `);
    const tVetOv = await login(`smk-b2-ov-${tag}@test.local`);

    // Tại A bác sĩ chọn lịch riêng: 07:00 (trong giờ mở) và 14:00 (NGOÀI giờ mở). Tại B theo lịch cơ sở.
    const putOv = await req(baseUrl, 'PUT', '/vet/schedule', tVetOv, {
      providerId: pOv1Id, custom: true, weekly: [{ weekday: wd1, slots: ['07:00', '14:00'] }]
    });
    assert.equal(putOv.status, 200, JSON.stringify(putOv.json));

    const ov1 = await req(baseUrl, 'GET', '/vet/schedule/overview', tVetOv);
    assert.equal(ov1.status, 200, JSON.stringify(ov1.json));
    const ovFacs = ov1.json.data.facilities;
    assert.deepEqual(ovFacs.map((f) => f.providerId), [pOv1Id, pOv2Id], 'thứ tự theo DecidedAt');
    const ovA = ovFacs[0];
    const ovB = ovFacs[1];
    const wdSlots = (f, key) => f[key].find((d) => d.weekday === wd1).slots;
    assert.equal(ovA.custom, true);
    assert.deepEqual(wdSlots(ovA, 'openWeekly'), ['07:00', '08:30']);
    assert.deepEqual(wdSlots(ovA, 'weekly'), ['07:00'], 'ô 14:00 ngoài giờ mở cửa phải bị loại khỏi weekly');
    assert.equal(ovB.custom, false);
    // SLOT-0 (migration 026): lưới giờ hiện tại là 6 khung x 90 phút, không phải 8 (lưới cũ).
    assert.equal(wdSlots(ovB, 'weekly').length, 6);
    assert.equal(wdSlots(ovB, 'openWeekly').length, 6);
    assert.equal(ovA.weekly.length, 7);
    assert.equal(ovA.isPrimary, false, 'bác sĩ độc lập không có cơ sở chính');

    const ov2 = await req(baseUrl, 'GET', '/vet/schedule/overview', tVetOv);
    assert.deepEqual(ov2.json.data, ov1.json.data, 'hai lần gọi liên tiếp cho cùng kết quả (thứ tự ổn định)');

    // Lịch vắng: chỉ khoảng ngày + chế độ, không lộ lý do.
    const ovAbsDate = addDays(now.date, 6);
    const ovAbs = await req(baseUrl, 'POST', '/vet/absences', tVetOv, { from: ovAbsDate, to: ovAbsDate, mode: 'closed', reason: 'Rieng tu overview' });
    assert.equal(ovAbs.status, 201, JSON.stringify(ovAbs.json));
    const ov3 = await req(baseUrl, 'GET', '/vet/schedule/overview', tVetOv);
    assert.deepEqual(ov3.json.data.absences, [{ fromDate: ovAbsDate, toDate: ovAbsDate, mode: 'closed' }]);
    assert.ok(!JSON.stringify(ov3.json).includes('Rieng tu overview'), 'overview không được lộ lý do vắng');

    // GET /vet/facilities có isActive; khóa tạm cơ sở thứ hai → overview chỉ còn 1, rồi khôi phục.
    const facList = await req(baseUrl, 'GET', '/vet/facilities', tVetOv);
    assert.equal(facList.status, 200);
    assert.ok(facList.json.data.length === 2 && facList.json.data.every((r) => r.isActive === true), 'isActive là boolean true khi cơ sở đang mở');
    await pool.request().query(`UPDATE dbo.Providers SET IsActive = 0 WHERE ProviderId = '${pOv2Id}';`);
    const ovLocked = await req(baseUrl, 'GET', '/vet/schedule/overview', tVetOv);
    assert.deepEqual(ovLocked.json.data.facilities.map((f) => f.providerId), [pOv1Id], 'cơ sở IsActive = 0 bị loại');
    const facLocked = await req(baseUrl, 'GET', '/vet/facilities', tVetOv);
    assert.equal(facLocked.json.data.find((r) => r.providerId === pOv2Id).isActive, false);
    await pool.request().query(`UPDATE dbo.Providers SET IsActive = 1 WHERE ProviderId = '${pOv2Id}';`);
    const ovRestored = await req(baseUrl, 'GET', '/vet/schedule/overview', tVetOv);
    assert.equal(ovRestored.json.data.facilities.length, 2, 'khôi phục IsActive = 1 → đủ 2 cơ sở');
    console.log('[l] /vet/schedule/overview verified');

    // (k) AuditLog lengths and no user-entered reason
    const auditRows = await pool.request().query(`
      SELECT Action, TargetType, TargetId, Detail
      FROM dbo.AuditLog
      WHERE ActorUserId IN (${createdUserIds.map((id) => `'${id}'`).join(',')})
    `);
    for (const row of auditRows.recordset) {
      assert.ok(row.TargetId.length <= 50, `TargetId too long: ${row.TargetId}`);
      if (row.Detail !== null) {
        assert.equal(typeof row.Detail, 'string');
        assert.ok(!row.Detail.includes('Rieng tu ca nhan') && !row.Detail.includes('Dot xuat'));
      }
    }
    console.log('[k] AuditLog verified');
    console.log('ALL B2 SMOKE CHECKS PASSED!');
  } finally {
    const userList = createdUserIds.map((id) => `'${id}'`).join(',');
    await pool.request().query(`DELETE FROM dbo.AuditLog WHERE ActorUserId IN (${userList});`);
    await pool.request().query(`DELETE FROM dbo.Vet_AbsenceSlots WHERE AbsenceId IN (SELECT AbsenceId FROM dbo.Vet_Absences WHERE VetId = '${vetId}');`);
    await pool.request().query(`DELETE FROM dbo.Vet_Absences WHERE VetId = '${vetId}';`);
    await pool.request().query(`DELETE FROM dbo.Vet_Schedules WHERE VetId = '${vetId}';`);
    await pool.request().query(`DELETE FROM dbo.Vet_Documents WHERE VetId = '${vetId}';`);
    await pool.request().query(`DELETE FROM dbo.Vet_Facilities WHERE VetId IN ('${vetId}', '${vetId2}');`);
    await pool.request().query(`DELETE FROM dbo.Vet_AbsenceSlots WHERE AbsenceId IN (SELECT AbsenceId FROM dbo.Vet_Absences WHERE VetId = '${vetOvId}');`);
    await pool.request().query(`DELETE FROM dbo.Vet_Absences WHERE VetId = '${vetOvId}';`);
    await pool.request().query(`DELETE FROM dbo.Vet_Schedules WHERE VetId = '${vetOvId}';`);
    await pool.request().query(`DELETE FROM dbo.Vet_Facilities WHERE VetId = '${vetOvId}';`);
    if (createdBookingIds.length) {
      await pool.request().query(`DELETE FROM dbo.Medical_Records WHERE BookingId IN (${createdBookingIds.map((id) => `'${id}'`).join(',')});`);
      await pool.request().query(`DELETE FROM dbo.Bookings WHERE BookingId IN (${createdBookingIds.map((id) => `'${id}'`).join(',')});`);
    }
    await pool.request().query(`DELETE FROM dbo.Pets WHERE PetId IN ('${pet1Id}', '${pet2Id}');`);
    await pool.request().query(`DELETE FROM dbo.Services WHERE ServiceId IN ('${s1Id}', '${s1bId}', '${s2Id}');`);
    await pool.request().query(`DELETE FROM dbo.Users WHERE UserId IN (${userList});`);
    await pool.request().query(`DELETE FROM dbo.Providers WHERE ProviderId IN ('${p1Id}', '${p2Id}', '${pOv1Id}', '${pOv2Id}');`);

    const after = await getCounts(pool);
    assert.deepEqual(after, baseline, `Baseline mismatch after cleanup: ${JSON.stringify({ baseline, after })}`);
    await pool.close();
    await appPool.close();
    server.close();
  }
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});