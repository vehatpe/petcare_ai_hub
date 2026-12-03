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
    const app = createApp({ config });
    server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

    const suffix = Date.now().toString(36);
    const providerId = `smoke_vc_${suffix}`;
    const providerUserId = crypto.randomUUID();
    const vetAId = crypto.randomUUID();
    const vetBId = crypto.randomUUID();
    const customerId = crypto.randomUUID();
    const petId = crypto.randomUUID();
    const serviceId = `smoke_svc_${suffix}`;
    const hash = await bcrypt.hash('SmokePass123!', 4);

    await db.query(
      `INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample)
       VALUES (@id, N'Smoke Vet Complete', 'clinic', N'Quận 1', 1, 0)`,
      { id: [db.T.vstr(50), providerId] }
    );
    created.providers.push(providerId);

    for (const u of [
      { id: providerUserId, email: `smoke_p_${suffix}@test.local`, name: 'Smoke Provider', role: 'provider', pid: providerId },
      { id: vetAId, email: `smoke_va_${suffix}@test.local`, name: 'Smoke Vet A', role: 'vet', pid: providerId },
      { id: vetBId, email: `smoke_vb_${suffix}@test.local`, name: 'Smoke Vet B', role: 'vet', pid: providerId },
      { id: customerId, email: `smoke_c_${suffix}@test.local`, name: 'Smoke Customer', role: 'customer', pid: null }
    ]) {
      await db.query(
        `INSERT INTO dbo.Users (UserId, Email, PasswordHash, FullName, Role, Status, ProviderId, TokenVersion)
         VALUES (@id, @email, @hash, @name, @role, 'active', @pid, 0)`,
        {
          id: [db.T.guid, u.id],
          email: [db.T.vstr(255), u.email],
          hash: [db.T.vstr(255), hash],
          name: [db.T.str(100), u.name],
          role: [db.T.vstr(20), u.role],
          pid: [db.T.vstr(50), u.pid]
        }
      );
      created.users.push(u.id);
    }

    await db.query(
      `INSERT INTO dbo.Services (ServiceId, ProviderId, Name, Category, CategoryLabel, PriceVnd, IsActive)
       VALUES (@sid, @pid, N'Khám tổng quát', 'exam', N'Khám bệnh', 150000, 1)`,
      { sid: [db.T.vstr(50), serviceId], pid: [db.T.vstr(50), providerId] }
    );
    created.services.push(serviceId);

    await db.query(
      `INSERT INTO dbo.Pets (PetId, UserId, Name, Species)
       VALUES (@id, @uid, N'Miu', 'cat')`,
      { id: [db.T.guid, petId], uid: [db.T.guid, customerId] }
    );
    created.pets.push(petId);

    const { date: today } = nowInTz(new Date(), config.timezone);
    const pastDate = addDays(today, -1);
    const futureDate = addDays(today, 2);

    const pastBookingId = crypto.randomUUID();
    const futureBookingId = crypto.randomUUID();

    await db.query(
      `INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, VetId, PetName, ServiceName, ProviderLabel, PriceVnd, BookingDate, BookingTime, Status, ConfirmedAt)
       VALUES (@id, @code, @uid, @petId, @sid, @pid, @vetId, N'Miu', N'Khám tổng quát', N'Smoke Vet Complete', 150000, @bdate, '08:30', 'confirmed', SYSUTCDATETIME())`,
      {
        id: [db.T.guid, pastBookingId],
        code: [db.T.vstr(20), `SMK-P-${suffix.slice(-6)}`],
        uid: [db.T.guid, customerId],
        petId: [db.T.guid, petId],
        sid: [db.T.vstr(50), serviceId],
        pid: [db.T.vstr(50), providerId],
        vetId: [db.T.guid, vetAId],
        bdate: [db.T.ymd, pastDate]
      }
    );
    created.bookings.push(pastBookingId);

    await db.query(
      `INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, VetId, PetName, ServiceName, ProviderLabel, PriceVnd, BookingDate, BookingTime, Status, ConfirmedAt)
       VALUES (@id, @code, @uid, @petId, @sid, @pid, @vetId, N'Miu', N'Khám tổng quát', N'Smoke Vet Complete', 150000, @bdate, '10:30', 'confirmed', SYSUTCDATETIME())`,
      {
        id: [db.T.guid, futureBookingId],
        code: [db.T.vstr(20), `SMK-F-${suffix.slice(-6)}`],
        uid: [db.T.guid, customerId],
        petId: [db.T.guid, petId],
        sid: [db.T.vstr(50), serviceId],
        pid: [db.T.vstr(50), providerId],
        vetId: [db.T.guid, vetAId],
        bdate: [db.T.ymd, futureDate]
      }
    );
    created.bookings.push(futureBookingId);

    const providerTok = makeToken({ id: providerUserId, role: 'provider', providerId });
    const vetATok = makeToken({ id: vetAId, role: 'vet', providerId });
    const vetBTok = makeToken({ id: vetBId, role: 'vet', providerId });
    const customerTok = makeToken({ id: customerId, role: 'customer', providerId: null });

    // (a) awaitingClose in list + overview
    const vetList = await req(baseUrl, 'GET', '/vet/bookings?awaitingClose=1', vetATok);
    assert.equal(vetList.status, 200);
    assert.equal(vetList.body.data.length, 1);
    assert.equal(vetList.body.data[0].id, pastBookingId);
    assert.equal(vetList.body.data[0].awaitingClose, true);

    const vetOv = await req(baseUrl, 'GET', '/vet/overview', vetATok);
    assert.equal(vetOv.status, 200);
    assert.equal(vetOv.body.data.awaitingClose, 1);

    const provOv = await req(baseUrl, 'GET', '/provider/overview', providerTok);
    assert.equal(provOv.status, 200);
    assert.equal(provOv.body.data.awaitingClose, 1);

    // (b) Vet B tries to complete Vet A's booking -> 404
    const wrongVet = await req(baseUrl, 'PATCH', `/vet/bookings/${pastBookingId}/complete`, vetBTok, {});
    assert.equal(wrongVet.status, 404);

    // (e) Future booking -> 409 too_early
    const tooEarly = await req(baseUrl, 'PATCH', `/vet/bookings/${futureBookingId}/complete`, vetATok, {});
    assert.equal(tooEarly.status, 409);
    assert.equal(tooEarly.body.code, 'too_early');

    // (c) Vet A completes past booking -> 200
    const comp = await req(baseUrl, 'PATCH', `/vet/bookings/${pastBookingId}/complete`, vetATok, {});
    assert.equal(comp.status, 200);
    assert.equal(comp.body.data.status, 'completed');
    assert.equal(comp.body.data.awaitingClose, false);

    const [auditRow] = await db.query(
      `SELECT TOP 1 Action, ActorUserId, Detail FROM dbo.AuditLog WHERE TargetId = @tid AND Action = 'booking_complete' ORDER BY CreatedAt DESC`,
      { tid: [db.T.vstr(100), pastBookingId] }
    );
    assert.ok(auditRow);
    assert.equal(auditRow.Detail, JSON.stringify({ by: 'vet' }));

    // (d) Second complete -> 409 invalid_transition
    const comp2 = await req(baseUrl, 'PATCH', `/vet/bookings/${pastBookingId}/complete`, vetATok, {});
    assert.equal(comp2.status, 409);
    assert.equal(comp2.body.code, 'invalid_transition');

    // (g) Customer sees canReview: true
    const custList = await req(baseUrl, 'GET', '/bookings', customerTok);
    assert.equal(custList.status, 200);
    const doneItem = custList.body.data.find((x) => x.id === pastBookingId);
    assert.ok(doneItem);
    assert.equal(doneItem.canReview, true);

    console.log('smoke-vet-complete: ALL CHECKS PASSED');
  } catch (err) {
    console.error('smoke-vet-complete FAILED:', err);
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
        await db.query(`DELETE FROM dbo.AuditLog WHERE ActorUserId = @id`, { id: [db.T.guid, uid] });
        await db.query(`DELETE FROM dbo.Users WHERE UserId = @id`, { id: [db.T.guid, uid] });
      }
      for (const pid of created.providers) {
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
