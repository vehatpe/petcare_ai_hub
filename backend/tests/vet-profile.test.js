'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTestHarness } = require('./helpers/harness');
const { addDaysYmd, nowInTz } = require('../src/utils/time');

function today() {
  return nowInTz('Asia/Ho_Chi_Minh').ymd;
}

test('V1-BE: vet registration requires valid licenseExpiresOn; PUT /auth/me & admin renewal & expiry blocking', async () => {
  const h = await createTestHarness();
  try {
    const t = today();
    const nextYear = addDaysYmd(t, 365);
    const twoYears = addDaysYmd(t, 730);
    const tooFar = addDaysYmd(t, 365 * 16);

    // 1. Register vet missing licenseExpiresOn -> 422
    const badReg = await h.request('POST', '/auth/register', {
      body: {
        role: 'vet',
        fullName: 'BS Nguyen Van A',
        email: 'veta@example.com',
        phone: '0911000001',
        password: 'Password123',
        licenseNo: 'CCHN-001',
        orgArea: 'Quận 1'
      }
    });
    assert.equal(badReg.status, 422);
    assert.ok(badReg.body.errors.licenseExpiresOn);

    // Register vet > 15 years -> 422
    const farReg = await h.request('POST', '/auth/register', {
      body: {
        role: 'vet',
        fullName: 'BS Nguyen Van A',
        email: 'veta@example.com',
        phone: '0911000001',
        password: 'Password123',
        licenseNo: 'CCHN-001',
        orgArea: 'Quận 1',
        licenseExpiresOn: tooFar
      }
    });
    assert.equal(farReg.status, 422);

    // Valid vet registration -> 201 pending
    const okReg = await h.request('POST', '/auth/register', {
      body: {
        role: 'vet',
        fullName: 'BS Nguyen Van A',
        email: 'veta@example.com',
        phone: '0911000001',
        password: 'Password123',
        licenseNo: 'CCHN-001',
        orgArea: 'Quận 1',
        licenseExpiresOn: nextYear
      }
    });
    assert.equal(okReg.status, 201);
    const vetId = okReg.body.data.user.id;

    // Admin approves vet
    const adminLogin = await h.loginAs('admin');
    const approveRes = await h.request('POST', `/admin/users/${vetId}/approve`, {
      token: adminLogin.token
    });
    assert.equal(approveRes.status, 200);

    // Vet logs in and checks GET /auth/me -> has vetProfile
    const vetLogin = await h.request('POST', '/auth/login', {
      body: { identifier: 'veta@example.com', password: 'Password123' }
    });
    assert.equal(vetLogin.status, 200);
    const vetToken = vetLogin.body.data.token;

    const meRes = await h.request('GET', '/auth/me', { token: vetToken });
    assert.equal(meRes.status, 200);
    assert.equal(meRes.body.data.user.vetProfile.licenseNo, 'CCHN-001');
    assert.equal(meRes.body.data.user.vetProfile.licenseExpiresOn, nextYear);
    assert.equal(meRes.body.data.user.vetProfile.licenseStatus, 'valid');

    // Vet updates specialty, bio (raw HTML preserved), experienceYears; orgLicenseNo -> 422
    const lockRes = await h.request('PUT', '/auth/me', {
      token: vetToken,
      body: { orgLicenseNo: 'CCHN-999' }
    });
    assert.equal(lockRes.status, 422);
    assert.ok(lockRes.body.errors.orgLicenseNo);

    const rawBio = '<img src=x onerror=alert(1)> Bác sĩ chuyên khoa';
    const updRes = await h.request('PUT', '/auth/me', {
      token: vetToken,
      body: {
        specialty: 'Nội khoa thú y',
        experienceYears: 5,
        bio: rawBio,
        licenseExpiresOn: twoYears
      }
    });
    assert.equal(updRes.status, 200);
    assert.equal(updRes.body.data.user.vetProfile.bio, rawBio);
    assert.equal(updRes.body.data.user.vetProfile.pendingLicenseExpiresOn, twoYears);
    assert.equal(updRes.body.data.user.vetProfile.licenseExpiresOn, nextYear);

    // Admin lists pending renewals
    const listRenew = await h.request('GET', '/admin/users?role=vet&licenseRenewal=pending', {
      token: adminLogin.token
    });
    assert.equal(listRenew.status, 200);
    assert.equal(listRenew.body.data.users.length, 1);
    assert.equal(listRenew.body.data.users[0].pendingLicenseExpiresOn, twoYears);

    // Admin approve with wrong expiresOn -> 409 renewal_changed
    const wrongApp = await h.request('POST', `/admin/users/${vetId}/license-renewal/approve`, {
      token: adminLogin.token,
      body: { expiresOn: nextYear }
    });
    assert.equal(wrongApp.status, 409);
    assert.equal(wrongApp.body.code, 'renewal_changed');

    // Admin approve with right expiresOn -> 200
    const rightApp = await h.request('POST', `/admin/users/${vetId}/license-renewal/approve`, {
      token: adminLogin.token,
      body: { expiresOn: twoYears }
    });
    assert.equal(rightApp.status, 200);
    assert.equal(rightApp.body.data.licenseExpiresOn, twoYears);

    // Admin PATCH vet-license
    const patchRes = await h.request('PATCH', `/admin/users/${vetId}/vet-license`, {
      token: adminLogin.token,
      body: { licenseNo: 'CCHN-001-FIX' }
    });
    assert.equal(patchRes.status, 200);
    assert.equal(patchRes.body.data.licenseNo, 'CCHN-001-FIX');

    // Audit log must not contain licenseNo or bio
    const audits = h.testHelpers.state.auditLogs;
    for (const a of audits) {
      if (a.detail) {
        assert.equal(a.detail.includes('CCHN-001-FIX'), false);
        assert.equal(a.detail.includes('onerror=alert'), false);
      }
    }
  } finally {
    await h.close();
  }
});
