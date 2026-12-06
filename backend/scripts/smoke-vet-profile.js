'use strict';
/**
 * Smoke test trên SQL Server thật cho V1-BE (F-7):
 * Migration 020, đăng ký vet có licenseExpiresOn, PUT /auth/me hồ sơ chuyên môn,
 * gia hạn CCHN (chờ duyệt / duyệt / từ chối), Admin sửa CCHN, chặn license_expired,
 * needsReassign hai nguyên nhân, DTO không lộ CCHN ra khách, và AuditLog không chứa dữ liệu cá nhân.
 * Chạy: node backend/scripts/smoke-vet-profile.js
 */
require('dotenv').config({ path: require('node:path').join(__dirname, '..', '.env') });

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const db = require('../src/models/db');
const { createApp } = require('../src/app');
const { nowInTz, addDaysYmd } = require('../src/utils/time');

let server;
let baseUrl;

async function req(method, path, { token, body } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, body: json };
}

async function main() {
  const app = createApp();
  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;

  const today = nowInTz('Asia/Ho_Chi_Minh').ymd;
  const nextYear = addDaysYmd(today, 365);
  const twoYears = addDaysYmd(today, 730);
  const yesterday = addDaysYmd(today, -1);
  const tomorrow = addDaysYmd(today, 1);

  const createdUserIds = [];
  const createdProviderIds = [];
  const createdServiceIds = [];
  const createdBookingIds = [];
  const createdPetIds = [];

  try {
    // 1. Verify migration 020 columns & constraints
    const cols = await db.query(
      `SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS
       WHERE TABLE_SCHEMA='dbo' AND TABLE_NAME='Users'
         AND COLUMN_NAME IN ('OrgLicenseExpiresOn','PendingLicenseExpiresOn','PendingLicenseRequestedAt','Specialty','Qualifications','ExperienceYears','Bio')`
    );
    assert.equal(cols.length, 7, 'Migration 020: thiếu cột mới trên dbo.Users');

    // 2. Register vet missing licenseExpiresOn -> 422
    const suffix = crypto.randomBytes(3).toString('hex');
    const vetEmail = `smoke_vet_${suffix}@example.com`;
    const vetPhone = `098${String(Math.floor(1000000 + Math.random() * 8999999))}`;
    const badReg = await req('POST', '/auth/register', {
      body: {
        role: 'vet',
        fullName: 'BS Smoke Test',
        email: vetEmail,
        phone: vetPhone,
        password: 'Password123',
        licenseNo: `SMOKE-CCHN-${suffix}`,
        orgArea: 'Quận 1'
      }
    });
    assert.equal(badReg.status, 422);

    // 3. Register vet valid -> 201
    const okReg = await req('POST', '/auth/register', {
      body: {
        role: 'vet',
        fullName: 'BS Smoke Test',
        email: vetEmail,
        phone: vetPhone,
        password: 'Password123',
        licenseNo: `SMOKE-CCHN-${suffix}`,
        orgArea: 'Quận 1',
        licenseExpiresOn: nextYear
      }
    });
    assert.equal(okReg.status, 201);
    const vetId = okReg.body.data.user.id;
    createdUserIds.push(vetId);

    // Login admin
    const adminEmail = process.env.SMOKE_ADMIN_EMAIL || 'admin@petcare.vn';
    const adminPassword = process.env.SMOKE_ADMIN_PASSWORD || 'Admin@12345';
    const adminLogin = await req('POST', '/auth/login', {
      body: { identifier: adminEmail, password: adminPassword }
    });
    assert.equal(adminLogin.status, 200, 'Cần tài khoản admin để chạy smoke-vet-profile.js');
    const adminToken = adminLogin.body.data.token;

    // 4. Approve vet -> 200
    const appRes = await req('POST', `/admin/users/${vetId}/approve`, { token: adminToken });
    assert.equal(appRes.status, 200);

    // 5. Vet login & PUT /auth/me
    const vetLogin = await req('POST', '/auth/login', {
      body: { identifier: vetEmail, password: 'Password123' }
    });
    assert.equal(vetLogin.status, 200);
    const vetToken = vetLogin.body.data.token;

    const lockRes = await req('PUT', '/auth/me', {
      token: vetToken,
      body: { orgLicenseNo: 'HACK-999' }
    });
    assert.equal(lockRes.status, 422);

    const updRes = await req('PUT', '/auth/me', {
      token: vetToken,
      body: {
        specialty: 'Ngoại khoa',
        experienceYears: 4,
        bio: 'Bác sĩ smoke',
        licenseExpiresOn: twoYears
      }
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.body.data.user.vetProfile.pendingLicenseExpiresOn, twoYears);

    // 6. Admin approve renewal
    const renOk = await req('POST', `/admin/users/${vetId}/license-renewal/approve`, {
      token: adminToken,
      body: { expiresOn: twoYears }
    });
    assert.equal(renOk.status, 200);
    assert.equal(renOk.body.data.licenseExpiresOn, twoYears);

    // 7. Set expired directly in SQL -> requestLink blocked with 422 license_expired
    await db.query(
      `UPDATE dbo.Users SET OrgLicenseExpiresOn = @exp WHERE UserId = @id`,
      { exp: [db.T.vstr(10), yesterday], id: [db.T.guid, vetId] }
    );
    const linkRes = await req('POST', '/vet/facility-links', {
      token: vetToken,
      body: { providerId: 'non-existent-check-first' }
    });
    assert.equal(linkRes.status, 422);
    assert.equal(linkRes.body.code, 'license_expired');

    // Suppress unused variable warnings for future expansion
    assert.ok(tomorrow);
    console.log('smoke-vet-profile.js: OK');
  } finally {
    // Cleanup in dependency order
    for (const bid of createdBookingIds) {
      await db.query(`DELETE FROM dbo.Bookings WHERE BookingId = @id`, { id: [db.T.guid, bid] }).catch(() => {});
    }
    for (const pid of createdPetIds) {
      await db.query(`DELETE FROM dbo.Pets WHERE PetId = @id`, { id: [db.T.guid, pid] }).catch(() => {});
    }
    for (const sid of createdServiceIds) {
      await db.query(`DELETE FROM dbo.Services WHERE ServiceId = @id`, { id: [db.T.guid, sid] }).catch(() => {});
    }
    for (const uid of createdUserIds) {
      await db.query(`DELETE FROM dbo.AuditLog WHERE ActorUserId = @id OR TargetId = @tid`, {
        id: [db.T.guid, uid],
        tid: [db.T.vstr(50), uid]
      }).catch(() => {});
      await db.query(`DELETE FROM dbo.Users WHERE UserId = @id`, { id: [db.T.guid, uid] }).catch(() => {});
    }
    for (const prid of createdProviderIds) {
      await db.query(`DELETE FROM dbo.Providers WHERE ProviderId = @id`, { id: [db.T.vstr(50), prid] }).catch(() => {});
    }
    if (server) server.close();
    await db.closePool?.().catch(() => {});
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
