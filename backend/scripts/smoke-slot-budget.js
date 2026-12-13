'use strict';
/**
 * SLOT-B smoke (SQL Server THẬT): hành vi đặt lịch theo NGÂN SÁCH PHÚT.
 *  (a) Migration 028/029 áp đúng: UX_Bookings_Vet_GlobalSlot không còn; IX_Bookings_Slot_Vet, IX_Bookings_Slot_PreferredVet (lọc) có;
 *      UX_Bookings_Pet_Slot vẫn duy nhất.
 *  (b) Đặt TUẦN TỰ tắm/spa 30 phút đến đúng ngân sách 90 rồi lịch kế bị từ chối 409.
 *  (c) 6 yêu cầu ĐỒNG THỜI (Promise.all) tắm/spa 30 phút vào khung còn 90 phút ⇒ đúng 3 thành công, 3 bị từ chối; tổng phút <= 90.
 *  (d) Hai khách đặt CÙNG MỘT bác sĩ ở HAI cơ sở vào chỗ cuối cùng ⇒ đúng một người thắng; tổng phút bác sĩ <= 90.
 *  (d2) Cơ sở có 2 bác sĩ mở khung, 6 yêu cầu khám 45 phút "cơ sở sắp xếp" song song ⇒ đúng 4 thành công.
 *  (e) ETA đúng thứ tự đặt và dời sớm sau khi hủy lịch giữa.
 * Cách chạy: node backend/scripts/smoke-slot-budget.js  (cần migration 001–029 đã áp dụng; dọn dẹp + so baseline như các smoke khác)
 */
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });

const sql = require('mssql');
const bcrypt = require('bcryptjs');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const { loadConfig } = require('../src/config');
const { createSqlModels } = require('../src/models');
const { createApp } = require('../src/app');
const { nowInTz, addDays } = require('../src/utils/time');
const { TIME_SLOTS } = require('../src/utils/time-slots');

async function getCounts(pool) {
  const r = await pool.request().query(`
    SELECT (SELECT COUNT(*) FROM dbo.Users) AS u, (SELECT COUNT(*) FROM dbo.Providers) AS p,
           (SELECT COUNT(*) FROM dbo.Services) AS s, (SELECT COUNT(*) FROM dbo.Bookings) AS b`);
  return r.recordset[0];
}

async function req(baseUrl, method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json, code: json && json.code };
}

async function run() {
  console.log('=== PETCARE AI HUB SLOT-B BUDGET SMOKE (REAL SQL SERVER) ===');
  const config = loadConfig();
  const { models, pool: appPool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  const pool = await new sql.ConnectionPool({
    server: config.db.server, database: config.db.database, user: config.db.user, password: config.db.password, port: config.db.port,
    options: { encrypt: config.db.encrypt, trustServerCertificate: config.db.trustServerCertificate }
  }).connect();
  const baseline = await getCounts(pool);

  const tag = Date.now().toString(36);
  const p1 = `smk-sb-p1-${tag}`;
  const p2 = `smk-sb-p2-${tag}`;
  const sSpa = `smk-sb-spa-${tag}`;
  const sMed = `smk-sb-med-${tag}`;
  const sMed2 = `smk-sb-med2-${tag}`;
  const provId = crypto.randomUUID();
  const vetA = crypto.randomUUID();
  const vetB = crypto.randomUUID();
  const vetC = crypto.randomUUID();
  const staffIds = [provId, vetA, vetB, vetC];
  const custs = []; // { id, petId, email, token }
  let failures = 0;
  const pw = 'Smoke@12345';
  const sfx = String(Date.now()).slice(-6);

  try {
    const pwHash = await bcrypt.hash(pw, 10);
    await pool.request().query(`INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample) VALUES
      ('${p1}', N'Smoke SB 1', 'clinic', N'Q1', 1, 0), ('${p2}', N'Smoke SB 2', 'clinic', N'Q2', 1, 0);`);
    await pool.request().query(`INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, DurationMinutes, IsActive) VALUES
      ('${sSpa}', '${p1}', 'grooming', N'Spa', N'Tắm SB', 100000, N'lần', 1, 30, 1),
      ('${sMed}', '${p1}', 'medical', N'Khám', N'Khám SB 45', 200000, N'lần', 5, 45, 1),
      ('${sMed2}', '${p2}', 'medical', N'Khám', N'Khám SB 45 cơ sở 2', 200000, N'lần', 5, 45, 1);`);
    await pool.request().query(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, Role, Status, FullName, ProviderId) VALUES
      ('${provId}', 'smk-sb-p-${tag}@test.local', '09${sfx}0', '${pwHash}', 'provider', 'active', N'Provider SB', '${p1}'),
      ('${vetA}', 'smk-sb-a-${tag}@test.local', '09${sfx}1', '${pwHash}', 'vet', 'active', N'BS SB A', '${p1}'),
      ('${vetB}', 'smk-sb-b-${tag}@test.local', '09${sfx}2', '${pwHash}', 'vet', 'active', N'BS SB B', '${p1}'),
      ('${vetC}', 'smk-sb-c-${tag}@test.local', '09${sfx}3', '${pwHash}', 'vet', 'active', N'BS SB C', '${p1}');`);
    await pool.request().query(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status) VALUES
      ('${vetA}', '${p1}', 'active'), ('${vetB}', '${p1}', 'active'), ('${vetC}', '${p1}', 'active'), ('${vetC}', '${p2}', 'active');`);
    for (let i = 0; i < 8; i += 1) {
      const id = crypto.randomUUID();
      const petId = crypto.randomUUID();
      const email = `smk-sb-c${i}-${tag}@test.local`;
      await pool.request().query(`INSERT INTO dbo.Users (UserId, Email, Phone, PasswordHash, Role, Status, FullName) VALUES
        ('${id}', '${email}', '08${sfx}${i}', '${pwHash}', 'customer', 'active', N'Khách SB ${i}');`);
      await pool.request().query(`INSERT INTO dbo.Pets (PetId, OwnerId, Name, Species, Sex, BirthDate) VALUES ('${petId}', '${id}', N'Pet${i}', 'dog', 'male', '2024-01-15');`);
      const login = await req(baseUrl, 'POST', '/auth/login', null, { identifier: email, password: pw });
      assert.equal(login.status, 200, `login ${email}`);
      custs.push({ id, petId, email, token: login.json.data.token });
    }
    const provTok = (await req(baseUrl, 'POST', '/auth/login', null, { identifier: `smk-sb-p-${tag}@test.local`, password: pw })).json.data.token;
    const today = nowInTz(new Date(), config.timezone).date;
    const bookAs = (c, serviceId, date, time, vetId) => req(baseUrl, 'POST', '/bookings', c.token, {
      petId: c.petId, serviceId, date, time, ...(vetId ? { preferredVetId: vetId } : {}), ...(serviceId === sSpa ? { healthDeclaration: true } : {})
    });
    const minutesOf = async (where) => (await pool.request().query(
      `SELECT COALESCE(SUM(DurationMinutes), 0) AS m FROM dbo.Bookings WHERE ${where} AND Status IN ('pending','confirmed','completed')`)).recordset[0].m;

    // (a) migration state
    const idx = async (name) => (await pool.request().query(
      `SELECT is_unique, has_filter FROM sys.indexes WHERE name = '${name}' AND object_id = OBJECT_ID('dbo.Bookings')`)).recordset;
    assert.equal((await idx('UX_Bookings_Vet_GlobalSlot')).length, 0, 'UX_Bookings_Vet_GlobalSlot phải đã bị bỏ (029)');
    assert.equal((await idx('IX_Bookings_Slot_Vet')).length, 1, 'thiếu IX_Bookings_Slot_Vet (028)');
    const pref = await idx('IX_Bookings_Slot_PreferredVet');
    assert.equal(pref.length, 1, 'thiếu IX_Bookings_Slot_PreferredVet (029)');
    assert.equal(Boolean(pref[0].has_filter), true);
    assert.equal(Boolean(pref[0].is_unique), false);
    const petUx = await idx('UX_Bookings_Pet_Slot');
    assert.equal(petUx.length, 1);
    assert.equal(Boolean(petUx[0].is_unique), true, 'UX_Bookings_Pet_Slot phải còn duy nhất');
    console.log('[a] Chỉ mục: UX_Bookings_Vet_GlobalSlot đã bỏ; IX_Bookings_Slot_Vet + IX_Bookings_Slot_PreferredVet(lọc, không duy nhất) có; UX_Bookings_Pet_Slot còn duy nhất');

    // (b) tuần tự đến đúng ngân sách
    const dB = addDays(today, 3);
    const seq = [];
    for (let i = 0; i < 3; i += 1) {
      const r = await bookAs(custs[i], sSpa, dB, TIME_SLOTS[0]);
      assert.equal(r.status, 201, `(b) lịch ${i + 1}: ${JSON.stringify(r.json)}`);
      seq.push(r.json.data.id);
    }
    const over = await bookAs(custs[3], sSpa, dB, TIME_SLOTS[0]);
    assert.equal(over.status, 409, '(b) lịch thứ tư phải bị từ chối');
    assert.equal(await minutesOf(`ServiceId = '${sSpa}' AND BookingDate = '${dB}' AND BookingTime = '${TIME_SLOTS[0]}'`), 90);
    console.log('[b] Tuần tự: 3 × 30 phút nhận, lịch thứ tư bị từ chối 409; tổng 90 phút');

    // (e) ETA + hủy lịch giữa (dùng 3 lịch của (b))
    const mine = async (c, id) => {
      const r = await req(baseUrl, 'GET', '/bookings?scope=all&limit=50', c.token);
      assert.equal(r.status, 200);
      const items = Array.isArray(r.json.data) ? r.json.data : r.json.data.items;
      return items.find((x) => x.id === id);
    };
    assert.deepEqual([await mine(custs[0], seq[0]), await mine(custs[1], seq[1]), await mine(custs[2], seq[2])].map((x) => x.etaTime), ['07:00', '07:30', '08:00']);
    const cancel = await req(baseUrl, 'PATCH', `/bookings/${seq[1]}/cancel`, custs[1].token, {});
    assert.equal(cancel.status, 200, JSON.stringify(cancel.json));
    const third = await mine(custs[2], seq[2]);
    assert.equal(third.etaTime, '07:30', 'hủy lịch giữa → ETA dời sớm');
    assert.equal(third.queueOrder, 2);
    console.log('[e] ETA đúng thứ tự đặt (07:00 / 07:30 / 08:00) và dời sớm sau khi hủy lịch giữa');

    // (c) song song: 6 yêu cầu tắm 30 phút vào khung còn 90 phút
    const dC = addDays(today, 4);
    const resC = await Promise.all(custs.slice(0, 6).map((c) => bookAs(c, sSpa, dC, TIME_SLOTS[1])));
    const okC = resC.filter((r) => r.status === 201).length;
    const rejC = resC.filter((r) => r.status === 409).length;
    assert.equal(okC, 3, `(c) đúng 3 thành công, thực tế ${okC}: ${resC.map((r) => `${r.status}/${r.code}`).join(', ')}`);
    assert.equal(rejC, 3, '(c) đúng 3 bị từ chối (409)');
    assert.ok(await minutesOf(`ServiceId = '${sSpa}' AND BookingDate = '${dC}' AND BookingTime = '${TIME_SLOTS[1]}'`) <= 90, '(c) tổng phút không vượt 90');
    console.log('[c] Song song 6 yêu cầu: 3 thành công, 3 từ chối; tổng phút <= 90');

    // (d) hai khách, cùng một bác sĩ, hai cơ sở, chỗ cuối cùng (45 + 45 = 90): bác sĩ C đã có 45 ở cơ sở 1 → còn đúng 45
    const dD = addDays(today, 5);
    const first = await bookAs(custs[0], sMed, dD, TIME_SLOTS[2], vetC);
    assert.equal(first.status, 201, JSON.stringify(first.json));
    const [r1, r2] = await Promise.all([bookAs(custs[1], sMed, dD, TIME_SLOTS[2], vetC), bookAs(custs[2], sMed2, dD, TIME_SLOTS[2], vetC)]);
    const winners = [r1, r2].filter((r) => r.status === 201).length;
    assert.equal(winners, 1, `(d) đúng một người thắng: ${[r1, r2].map((r) => `${r.status}/${r.code}`).join(', ')}`);
    const loser = [r1, r2].find((r) => r.status !== 201);
    assert.equal(loser.status, 409);
    assert.equal(loser.code, 'vet_slot_taken');
    assert.ok(await minutesOf(`(VetId = '${vetC}' OR (VetId IS NULL AND PreferredVetId = '${vetC}')) AND BookingDate = '${dD}' AND BookingTime = '${TIME_SLOTS[2]}'`) <= 90);
    console.log('[d] Hai khách / hai cơ sở / chỗ cuối cùng của một bác sĩ: đúng một người thắng; tổng phút bác sĩ <= 90');

    // (d2) cơ sở 1 có 3 bác sĩ liên kết (A, B, C); gỡ liên kết C (Status='removed') để còn 2 bác sĩ mở khung → quỹ 180 phút = 4 lịch khám 45
    await pool.request().query(`UPDATE dbo.Vet_Facilities SET Status = 'removed' WHERE VetId = '${vetC}' AND ProviderId = '${p1}';`);
    const dE = addDays(today, 6);
    const resD2 = await Promise.all(custs.slice(0, 6).map((c) => bookAs(c, sMed, dE, TIME_SLOTS[3])));
    const okD2 = resD2.filter((r) => r.status === 201).length;
    console.log(`[d2] 6 yêu cầu khám 45 phút "cơ sở sắp xếp" song song: ${okD2} thành công (${resD2.map((r) => r.status).join(',')})`);
    assert.equal(okD2, 4, '(d2) đúng 4 thành công (2 bác sĩ × 90 phút / 45)');
    assert.ok(await minutesOf(`ServiceId = '${sMed}' AND BookingDate = '${dE}' AND BookingTime = '${TIME_SLOTS[3]}'`) <= 180);

    // danh sách bác sĩ có thể gán (Việc 3b) trên dữ liệu thật
    const okBk = resD2.find((r) => r.status === 201);
    const av = await req(baseUrl, 'GET', `/bookings/${okBk.json.data.id}/assignable-vets`, provTok);
    assert.equal(av.status, 200, JSON.stringify(av.json));
    assert.ok(Array.isArray(av.json.data) && av.json.data.every((v) => typeof v.canAssign === 'boolean' && Number.isInteger(v.remainingMinutes)));
    console.log('[3b] GET /bookings/:id/assignable-vets trả remainingMinutes/canAssign');
    console.log('ALL SLOT-B BUDGET SMOKE CHECKS PASSED!');
  } catch (e) {
    failures += 1;
    console.error(e);
  } finally {
    const userList = [...staffIds, ...custs.map((c) => c.id)].map((id) => `'${id}'`).join(',');
    const cleanup = async (q) => { try { await pool.request().query(q); } catch (e) { failures += 1; console.error('CLEANUP FAIL:', q.slice(0, 80)); } };
    await cleanup(`DELETE FROM dbo.AuditLog WHERE ActorUserId IN (${userList});`);
    await cleanup(`DELETE FROM dbo.Notifications WHERE UserId IN (${userList});`);
    await cleanup(`DELETE FROM dbo.Bookings WHERE ProviderId IN ('${p1}','${p2}');`);
    await cleanup(`DELETE FROM dbo.Pets WHERE OwnerId IN (${custs.length ? custs.map((c) => `'${c.id}'`).join(',') : "'00000000-0000-0000-0000-000000000000'"});`);
    await cleanup(`DELETE FROM dbo.Vet_Facilities WHERE VetId IN ('${vetA}','${vetB}','${vetC}');`);
    await cleanup(`DELETE FROM dbo.Services WHERE ServiceId IN ('${sSpa}','${sMed}','${sMed2}');`);
    await cleanup(`DELETE FROM dbo.Users WHERE UserId IN (${userList});`);
    await cleanup(`DELETE FROM dbo.Providers WHERE ProviderId IN ('${p1}','${p2}');`);
    const after = await getCounts(pool);
    try { assert.deepEqual(after, baseline, `Baseline lệch sau dọn dẹp: ${JSON.stringify({ baseline, after })}`); } catch (e) { failures += 1; console.error(e.message); }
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
