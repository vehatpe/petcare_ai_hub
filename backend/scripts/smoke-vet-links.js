'use strict';
require('dotenv').config();
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { config } = require('../src/config');
const db = require('../src/db');
const { createApp } = require('../src/app');
const { nowInTz, addDays } = require('../src/utils/time');

const BASE_COUNTS = {};

async function snapshotCounts() {
  const tables = ['Users', 'Providers', 'Services', 'Bookings'];
  const out = {};
  for (const t of tables) {
    const [r] = await db.query(`SELECT COUNT(*) AS c FROM dbo.${t}`);
    out[t] = Number(r.c);
  }
  return out;
}

function makeToken(user) {
  return jwt.sign(
    { sub: user.id, role: user.role, providerId: user.providerId || null, tokenVersion: 0 },
    config.jwtSecret,
    { expiresIn: '1h' }
  );
}

async function req(baseUrl, method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* ignore */ }
  return { status: res.status, body: json, text };
}

(async () => {
  let server;
  const created = { users: [], providers: [], bookings: [], pets: [], services: [] };
  let exitCode = 0;

  try {
    Object.assign(BASE_COUNTS, await snapshotCounts());

    // (a) Verify migration 015 objects exist
    for (const tbl of ['Vet_Facilities', 'Vet_Schedules', 'Vet_Absences', 'Vet_AbsenceSlots']) {
      const [r] = await db.query(`SELECT OBJECT_ID('dbo.${tbl}', 'U') AS oid`);
      assert.ok(r.oid, `Missing table ${tbl}`);
    }
    const [idx] = await db.query(`SELECT 1 AS ok FROM sys.indexes WHERE name = 'UX_Bookings_Vet_GlobalSlot' AND object_id = OBJECT_ID('dbo.Bookings')`);
    assert.ok(idx, 'Missing UX_Bookings_Vet_GlobalSlot');

    // (b) Backfill check
    const [unlinked] = await db.query(
      `SELECT COUNT(*) AS c FROM dbo.Users u WHERE u.Role = 'vet' AND u.ProviderId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM dbo.Vet_Facilities vf WHERE vf.VetId = u.UserId AND vf.ProviderId = u.ProviderId)`
    );
    assert.equal(Number(unlinked.c), 0, 'Backfill incomplete');

    const app = createApp({ config });
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

    const suffix = Date.now().toString(36);
    const pParent = `smoke_p1_${suffix}`;
    const pChild = `smoke_p2_${suffix}`;
    const pOther = `smoke_p3_${suffix}`;
    const adminId = crypto.randomUUID();
    const prov1UserId = crypto.randomUUID();
    const prov2UserId = crypto.randomUUID();
    const vetId = crypto.randomUUID();
    const custId = crypto.randomUUID();
    const petId = crypto.randomUUID();
    const svcId = `smoke_svc_${suffix}`;
    const hash = await bcrypt.hash('SmokePass123!', 4);

    for (const p of [
      { id: pParent, name: 'Parent Clinic' },
      { id: pChild, name: 'Child Clinic' },
      { id: pOther, name: 'Other Clinic' }
    ]) {
      await db.query(
        `INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample) VALUES (@id, @name, 'clinic', N'Q1', 1, 0)`,
        { id: [db.T.vstr(50), p.id], name: [db.T.str(100), p.name] }
      );
      created.providers.push(p.id);
    }

    for (const u of [
      { id: adminId, email: `smoke_a_${suffix}@test.local`, name: 'Smoke Admin', role: 'admin', pid: null },
      { id: prov1UserId, email: `smoke_p1_${suffix}@test.local`, name: 'Prov 1', role: 'provider', pid: pParent },
      { id: prov2UserId, email: `smoke_p2_${suffix}@test.local`, name: 'Prov 2', role: 'provider', pid: pChild },
      { id: vetId, email: `smoke_v_${suffix}@test.local`, name: 'Smoke Vet', role: 'vet', pid: pParent },
      { id: custId, email: `smoke_c_${suffix}@test.local`, name: 'Smoke Cust', role: 'customer', pid: null }
    ]) {
      await db.query(
        `INSERT INTO dbo.Users (UserId, Email, PasswordHash, FullName, Role, Status, ProviderId, TokenVersion)
         VALUES (@id, @email, @hash, @name, @role, 'active', @pid, 0)`,
        { id: [db.T.guid, u.id], email: [db.T.vstr(255), u.email], hash: [db.T.vstr(255), hash], name: [db.T.str(100), u.name], role: [db.T.vstr(20), u.role], pid: [db.T.vstr(50), u.pid] }
      );
      created.users.push(u.id);
    }
    await db.query(`INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, DecidedAt) VALUES (@vid, @pid, 'active', SYSUTCDATETIME())`, { vid: [db.T.guid, vetId], pid: [db.T.vstr(50), pParent] });

    const adminTok = makeToken({ id: adminId, role: 'admin', providerId: null });
    const prov1Tok = makeToken({ id: prov1UserId, role: 'provider', providerId: pParent });
    const prov2Tok = makeToken({ id: prov2UserId, role: 'provider', providerId: pChild });
    const vetTok = makeToken({ id: vetId, role: 'vet', providerId: pParent });

    // (c) Admin chain
    assert.equal((await req(baseUrl, 'PATCH', `/admin/providers/${pChild}/parent`, adminTok, { parentProviderId: pChild })).status, 422);
    assert.equal((await req(baseUrl, 'PATCH', `/admin/providers/${pChild}/parent`, adminTok, { parentProviderId: pParent })).status, 200);
    assert.equal((await req(baseUrl, 'PATCH', `/admin/providers/${pOther}/parent`, adminTok, { parentProviderId: pChild })).status, 409); // chain_depth
    assert.equal((await req(baseUrl, 'PATCH', `/admin/providers/${pParent}/parent`, adminTok, { parentProviderId: pOther })).status, 409); // chain_has_branches
    assert.equal((await req(baseUrl, 'PATCH', `/admin/providers/${pChild}/parent`, adminTok, { parentProviderId: null })).status, 200);

    // (d) Vet link request -> isolation -> approve -> re-request 409
    assert.equal((await req(baseUrl, 'POST', '/vet/facilities/requests', vetTok, { providerId: pChild })).status, 201);
    const otherList = await req(baseUrl, 'GET', '/provider/vet-links', prov1Tok);
    assert.ok(!otherList.body.data.some((x) => x.vetId === vetId && x.status === 'pending'));
    assert.equal((await req(baseUrl, 'POST', `/provider/vet-links/${vetId}/approve`, prov2Tok, {})).status, 200);
    assert.equal((await req(baseUrl, 'POST', '/vet/facilities/requests', vetTok, { providerId: pChild })).status, 409);

    // (e) Leave blocked by future booking
    await db.query(`INSERT INTO dbo.Services (ServiceId, ProviderId, Name, Category, CategoryLabel, PriceVnd, IsActive) VALUES (@sid, @pid, N'Kham', 'exam', N'Kham', 100000, 1)`, { sid: [db.T.vstr(50), svcId], pid: [db.T.vstr(50), pChild] });
    created.services.push(svcId);
    await db.query(`INSERT INTO dbo.Pets (PetId, UserId, Name, Species) VALUES (@id, @uid, N'Miu', 'cat')`, { id: [db.T.guid, petId], uid: [db.T.guid, custId] });
    created.pets.push(petId);

    const { date: today } = nowInTz(new Date(), config.timezone);
    const futureDate = addDays(today, 2);
    const b1Id = crypto.randomUUID();
    const b2Id = crypto.randomUUID();
    await db.query(
      `INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, VetId, PetName, ServiceName, ProviderLabel, PriceVnd, BookingDate, BookingTime, Status)
       VALUES (@id, @code, @uid, @petId, @sid, @pid, @vetId, N'Miu', N'Kham', N'Child Clinic', 100000, @bdate, '08:30', 'confirmed')`,
      { id: [db.T.guid, b1Id], code: [db.T.vstr(20), `SMK-B1-${suffix.slice(-5)}`], uid: [db.T.guid, custId], petId: [db.T.guid, petId], sid: [db.T.vstr(50), svcId], pid: [db.T.vstr(50), pChild], vetId: [db.T.guid, vetId], bdate: [db.T.ymd, futureDate] }
    );
    created.bookings.push(b1Id);
    assert.equal((await req(baseUrl, 'POST', `/vet/facilities/${pChild}/leave`, vetTok, {})).status, 409);

    // (g) Global slot conflict
    await db.query(
      `INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, PetName, ServiceName, ProviderLabel, PriceVnd, BookingDate, BookingTime, Status)
       VALUES (@id, @code, @uid, @petId, @sid, @pid, N'Miu', N'Kham', N'Parent Clinic', 100000, @bdate, '08:30', 'confirmed')`,
      { id: [db.T.guid, b2Id], code: [db.T.vstr(20), `SMK-B2-${suffix.slice(-5)}`], uid: [db.T.guid, custId], petId: [db.T.guid, petId], sid: [db.T.vstr(50), svcId], pid: [db.T.vstr(50), pParent], bdate: [db.T.ymd, futureDate] }
    );
    created.bookings.push(b2Id);
    const clash = await req(baseUrl, 'PATCH', `/bookings/${b2Id}/vet`, prov1Tok, { vetId });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.code, 'vet_slot_taken');

    console.log('smoke-vet-links: ALL CHECKS PASSED');
  } catch (err) {
    console.error('smoke-vet-links FAILED:', err);
    exitCode = 1;
  } finally {
    if (server) await new Promise((r) => server.close(r));
    try {
      for (const bid of created.bookings) {
        await db.query(`DELETE FROM dbo.Bookings WHERE BookingId = @id`, { id: [db.T.guid, bid] });
      }
      for (const pid of created.pets) {
        await db.query(`DELETE FROM dbo.Pets WHERE PetId = @id`, { id: [db.T.guid, pid] });
      }
      for (const sid of created.services) {
        await db.query(`DELETE FROM dbo.Services WHERE ServiceId = @id`, { id: [db.T.vstr(50), sid] });
      }
      for (const uid of created.users) {
        await db.query(`DELETE FROM dbo.Vet_Facilities WHERE VetId = @id`, { id: [db.T.guid, uid] });
        await db.query(`DELETE FROM dbo.AuditLog WHERE ActorUserId = @id`, { id: [db.T.guid, uid] });
        await db.query(`DELETE FROM dbo.Users WHERE UserId = @id`, { id: [db.T.guid, uid] });
      }
      for (const pid of created.providers) {
        await db.query(`DELETE FROM dbo.Vet_Facilities WHERE ProviderId = @id`, { id: [db.T.vstr(50), pid] });
        await db.query(`DELETE FROM dbo.Providers WHERE ProviderId = @id`, { id: [db.T.vstr(50), pid] });
      }
      const after = await snapshotCounts();
      for (const k of Object.keys(BASE_COUNTS)) {
        if (after[k] !== BASE_COUNTS[k]) {
          console.error(`Baseline mismatch on ${k}: before=${BASE_COUNTS[k]}, after=${after[k]}`);
          exitCode = 1;
        }
      }
    } catch (cleanErr) {
      console.error('Cleanup failed:', cleanErr);
      exitCode = 1;
    }
    await db.closePool();
    process.exit(exitCode);
  }
})();
