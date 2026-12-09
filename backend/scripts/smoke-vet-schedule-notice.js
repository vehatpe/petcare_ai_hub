'use strict';
/**
 * N7-BE smoke (SQL Server thật): quy tắc báo trước N ngày khi bác sĩ cắt bớt giờ làm việc theo kế hoạch.
 * Cách chạy: node backend/scripts/smoke-vet-schedule-notice.js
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

const { TIME_SLOTS } = require('../src/utils/validators');

const ALL_SLOTS = [...TIME_SLOTS];

function fullWeeklyExcluding(excludeWd, excludeSlot) {
  const weekly = [];
  for (let wd = 1; wd <= 7; wd += 1) {
    weekly.push({
      weekday: wd,
      slots: wd === excludeWd ? ALL_SLOTS.filter((s) => s !== excludeSlot) : [...ALL_SLOTS]
    });
  }
  return weekly;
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

async function req(baseUrl, method, path, token, body) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch {}
  return { status: res.status, body: json, raw: text };
}

async function main() {
  const config = loadConfig();
  console.log('=== PETCARE AI HUB N7 VET-SCHEDULE-NOTICE SMOKE (REAL SQL SERVER) ===');
  // createSqlModels nhận config.db và trả { models, pool } (cùng cách server.js khởi tạo).
  const { models, pool } = await createSqlModels(config.db);
  const app = createApp({ models, config });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}/api/v1`;

  const tag = Date.now().toString(36);
  const provA = `prv_smk_n7a_${tag}`;
  const provB = `prv_smk_n7b_${tag}`;
  const vetId = crypto.randomUUID();
  const custId = crypto.randomUUID();
  const svcA = `smk-n7-sa-${tag}`;
  const svcB = `smk-n7-sb-${tag}`;
  const phoneTail = String(Date.now()).slice(-7);
  const petId = crypto.randomUUID();
  const createdBookings = [];

  const before = await getCounts(pool);
  let testErr = null;
  let cleanupErr = null;

  try {
    const hash = await bcrypt.hash('SmokePass123!', 10);
    await pool.request()
      .input('pa', sql.VarChar(50), provA)
      .input('pb', sql.VarChar(50), provB)
      .query(`
        INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample) VALUES (@pa, N'Smoke N7 A', 'clinic', N'Q1', 1, 0);
        INSERT INTO dbo.Providers (ProviderId, Name, Type, Area, IsActive, IsSample) VALUES (@pb, N'Smoke N7 B', 'clinic', N'Q2', 1, 0);
      `);

    const vetEmail = `vet_n7_${tag}@smoke.local`;
    const custEmail = `cust_n7_${tag}@smoke.local`;
    await pool.request()
      .input('vid', sql.UniqueIdentifier, vetId)
      .input('cid', sql.UniqueIdentifier, custId)
      .input('pa', sql.VarChar(50), provA)
      .input('ve', sql.NVarChar(255), vetEmail)
      .input('ce', sql.NVarChar(255), custEmail)
      .input('h', sql.NVarChar(255), hash)
      .query(`
        INSERT INTO dbo.Users (UserId, Email, PasswordHash, Role, FullName, Phone, ProviderId, Status)
        VALUES (@vid, @ve, @h, 'vet', N'BS Smoke N7', '09${phoneTail}1', @pa, 'active');
        INSERT INTO dbo.Users (UserId, Email, PasswordHash, Role, FullName, Phone, Status)
        VALUES (@cid, @ce, @h, 'customer', N'Khách Smoke N7', '09${phoneTail}2', 'active');
      `);

    await pool.request()
      .input('vid', sql.UniqueIdentifier, vetId)
      .input('pa', sql.VarChar(50), provA)
      .input('pb', sql.VarChar(50), provB)
      .query(`
        INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, ScheduleCustom) VALUES (@vid, @pa, 'active', 0);
        INSERT INTO dbo.Vet_Facilities (VetId, ProviderId, Status, ScheduleCustom) VALUES (@vid, @pb, 'active', 0);
      `);

    await pool.request()
      .input('sa', sql.VarChar(50), svcA)
      .input('sb', sql.VarChar(50), svcB)
      .input('pa', sql.VarChar(50), provA)
      .input('pb', sql.VarChar(50), provB)
      .query(`
        INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsActive)
        VALUES (@sa, @pa, 'medical', N'Khám', N'Khám tổng quát', 150000, N'lần', 5, 1);
        INSERT INTO dbo.Services (ServiceId, ProviderId, Category, CategoryLabel, Name, PriceVnd, Unit, SlotCapacity, IsActive)
        VALUES (@sb, @pb, 'medical', N'Khám', N'Khám tổng quát B', 150000, N'lần', 5, 1);
      `);

    await pool.request()
      .input('pid', sql.UniqueIdentifier, petId)
      .input('cid', sql.UniqueIdentifier, custId)
      .query(`
        INSERT INTO dbo.Pets (PetId, OwnerId, Name, Species, Sex, BirthDate)
        VALUES (@pid, @cid, N'MiloN7', 'dog', 'male', '2024-01-15');
      `);

    const login = await req(baseUrl, 'POST', '/auth/login', null, { identifier: vetEmail, password: 'SmokePass123!' });
    assert.equal(login.status, 200, `Login thất bại: ${login.raw}`);
    const vetToken = login.body.data.token;

    const now = nowInTz(new Date(), config.timezone);
    const N = config.vetScheduleNoticeDays || 7;
    const d3 = addDays(now.date, 3);
    const dN = addDays(now.date, N);
    const dN1 = addDays(now.date, N + 1);
    const d12 = addDays(now.date, 12);

    const insertBooking = async ({ id, prov, svc, date, time, status, vet, prefVet }) => {
      createdBookings.push(id);
      await pool.request()
        .input('id', sql.UniqueIdentifier, id)
        .input('cid', sql.UniqueIdentifier, custId)
        .input('pid', sql.UniqueIdentifier, petId)
        .input('prov', sql.VarChar(50), prov)
        .input('svc', sql.VarChar(50), svc)
        .input('code', sql.Char(11), `BK-N7${crypto.randomBytes(3).toString('hex').toUpperCase()}`)
        .input('vid', sql.UniqueIdentifier, vet)
        .input('pvid', sql.UniqueIdentifier, prefVet)
        .input('dt', sql.Date, date)
        .input('tm', sql.VarChar(5), time)
        .input('st', sql.VarChar(20), status)
        .query(`
          INSERT INTO dbo.Bookings (BookingId, BookingCode, UserId, PetId, ServiceId, ProviderId, VetId, PreferredVetId, PetName, ServiceName, ProviderLabel, PriceVnd, BookingDate, BookingTime, Status)
          VALUES (@id, @code, @cid, @pid, @svc, @prov, @vid, @pvid, N'MiloN7', N'Khám tổng quát', N'Smoke N7', 150000, @dt, @tm, @st);
        `);
    };

    // (a) Lịch confirmed ở today + 3 tại cơ sở A -> chặn 409 schedule_notice_7_days
    await insertBooking({ id: crypto.randomUUID(), prov: provA, svc: svcA, date: d3, time: '08:30', status: 'confirmed', vet: vetId, prefVet: null });
    const rA = await req(baseUrl, 'PUT', '/vet/schedule', vetToken, {
      providerId: provA, custom: true, weekly: fullWeeklyExcluding(weekdayOf(d3), '08:30')
    });
    assert.equal(rA.status, 409, `Expected 409 (a): ${rA.raw}`);
    assert.equal(rA.body.code, 'schedule_notice_7_days');
    assert.equal(rA.body.data.lockedTotal, 1);

    // (c) Biên: today + N -> chặn; today + N + 1 -> cần xác nhận
    await insertBooking({ id: crypto.randomUUID(), prov: provA, svc: svcA, date: dN, time: '09:30', status: 'confirmed', vet: vetId, prefVet: null });
    const rBoundaryN = await req(baseUrl, 'PUT', '/vet/schedule', vetToken, {
      providerId: provA, custom: true, weekly: fullWeeklyExcluding(weekdayOf(dN), '09:30')
    });
    assert.equal(rBoundaryN.status, 409);
    assert.equal(rBoundaryN.body.code, 'schedule_notice_7_days');

    // (b) Lịch ở today + 12 (hoặc dN1) -> không confirmAffected -> 409 schedule_affected_confirm; có confirmAffected:true -> 200
    await insertBooking({ id: crypto.randomUUID(), prov: provA, svc: svcA, date: d12, time: '14:00', status: 'confirmed', vet: vetId, prefVet: null });
    const rB409 = await req(baseUrl, 'PUT', '/vet/schedule', vetToken, {
      providerId: provA, custom: true, weekly: fullWeeklyExcluding(weekdayOf(d12), '14:00')
    });
    assert.equal(rB409.status, 409, `Expected 409 (b): ${rB409.raw}`);
    assert.equal(rB409.body.code, 'schedule_affected_confirm');

    const rB200 = await req(baseUrl, 'PUT', '/vet/schedule', vetToken, {
      providerId: provA, custom: true, weekly: fullWeeklyExcluding(weekdayOf(d12), '14:00'), confirmAffected: true
    });
    assert.equal(rB200.status, 200, `Expected 200 (b): ${rB200.raw}`);
    assert.equal(typeof rB200.body.data.affectedBookings, 'number');
    assert.equal(rB200.body.data.affectedTotal, rB200.body.data.affectedBookings);

    // (e) Cơ sở B không bị chặn bởi lịch cơ sở A; thêm giờ (quay về theo lịch cơ sở) không bị chặn
    const rE = await req(baseUrl, 'PUT', '/vet/schedule', vetToken, {
      providerId: provB, custom: true, weekly: fullWeeklyExcluding(weekdayOf(d3), '08:30')
    });
    assert.equal(rE.status, 200, `Expected 200 (e): ${rE.raw}`);

    const rAddBack = await req(baseUrl, 'PUT', '/vet/schedule', vetToken, {
      providerId: provA, custom: false
    });
    assert.equal(rAddBack.status, 200, `Expected 200 (add back): ${rAddBack.raw}`);

    // (g) confirmAffected sai kiểu -> 422
    const r422 = await req(baseUrl, 'PUT', '/vet/schedule', vetToken, {
      providerId: provA, custom: false, confirmAffected: 'yes'
    });
    assert.equal(r422.status, 422);
    assert.ok(r422.body.errors.confirmAffected);

    // (h) Audit log không chứa tên thú cưng
    const audits = await pool.request()
      .input('vid', sql.UniqueIdentifier, vetId)
      .query(`SELECT Detail FROM dbo.AuditLog WHERE ActorUserId = @vid AND Action = 'vet_schedule_update';`);
    assert.ok(audits.recordset.length > 0);
    for (const row of audits.recordset) {
      assert.ok((row.Detail || '').length <= 500);
      assert.equal((row.Detail || '').includes('MiloN7'), false);
    }

    console.log('smoke-vet-schedule-notice: ALL PASSED');
  } catch (err) {
    testErr = err;
  } finally {
    try {
      for (const bid of createdBookings) {
        await pool.request().input('bid', sql.UniqueIdentifier, bid).query('DELETE FROM dbo.Bookings WHERE BookingId = @bid;');
      }
      await pool.request().input('pid', sql.UniqueIdentifier, petId).query('DELETE FROM dbo.Pets WHERE PetId = @pid;');
      await pool.request().input('vid', sql.UniqueIdentifier, vetId).query('DELETE FROM dbo.Vet_Schedules WHERE VetId = @vid;');
      await pool.request().input('vid', sql.UniqueIdentifier, vetId).query('DELETE FROM dbo.Vet_Facilities WHERE VetId = @vid;');
      await pool.request().input('pa', sql.VarChar(50), provA).input('pb', sql.VarChar(50), provB)
        .query('DELETE FROM dbo.Services WHERE ProviderId IN (@pa, @pb);');
      await pool.request().input('vid', sql.UniqueIdentifier, vetId).input('cid', sql.UniqueIdentifier, custId)
        .query('DELETE FROM dbo.AuditLog WHERE ActorUserId IN (@vid, @cid);');
      await pool.request().input('vid', sql.UniqueIdentifier, vetId).input('cid', sql.UniqueIdentifier, custId)
        .query('UPDATE dbo.Users SET ApprovedBy = NULL WHERE ApprovedBy IN (@vid, @cid); DELETE FROM dbo.Users WHERE UserId IN (@vid, @cid);');
      await pool.request().input('pa', sql.VarChar(50), provA).input('pb', sql.VarChar(50), provB)
        .query('DELETE FROM dbo.Providers WHERE ProviderId IN (@pa, @pb);');

      const after = await getCounts(pool);
      assert.deepEqual(after, before, `Baseline lệch sau cleanup: before=${JSON.stringify(before)} after=${JSON.stringify(after)}`);
    } catch (e) {
      cleanupErr = e;
    }
    await new Promise((resolve) => server.close(resolve));
    await pool.close();
  }

  if (testErr || cleanupErr) {
    if (testErr) console.error('TEST ERROR:', testErr);
    if (cleanupErr) console.error('CLEANUP ERROR:', cleanupErr);
    process.exit(1);
  }
}

main();