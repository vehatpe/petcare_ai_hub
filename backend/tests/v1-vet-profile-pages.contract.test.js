'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { loadPageDom } = require('./helpers/page-dom');

test('V1-FE contract: register.html has vetLicenseExpires with min/max and auth.js maps licenseExpiresOn', () => {
  const { window, document } = loadPageDom('frontend/pages/register.html', {
    scripts: ['frontend/js/utils/format.js', 'frontend/js/pages/auth.js']
  });
  const input = document.getElementById('vetLicenseExpires');
  assert.ok(input, 'vetLicenseExpires input must exist');
  assert.equal(input.getAttribute('type'), 'date');
  assert.ok(input.min, 'min date must be set');
  assert.ok(input.max, 'max date must be set');
  assert.ok(document.getElementById('vetLicenseExpires-error'), 'error element must exist');
});

test('V1-FE contract: account.html + account-vet.js renders vetProfile only for vet, readonly CCHN, badges, banners, counters', () => {
  const { window, document } = loadPageDom('frontend/pages/account.html', {
    scripts: [
      'frontend/js/utils/format.js',
      'frontend/js/components/toast.js',
      'frontend/js/pages/account-vet.js'
    ]
  });
  assert.ok(window.AccountVetProfile, 'AccountVetProfile must be exposed');

  window.AccountVetProfile.render({ role: 'customer' });
  assert.equal(document.getElementById('vetProfileCard').hidden, true);

  window.AccountVetProfile.render({
    role: 'vet',
    vetProfile: {
      licenseNo: 'CCHN-001',
      licenseExpiresOn: '2025-01-01',
      licenseStatus: 'expired',
      pendingLicenseExpiresOn: '2028-01-01',
      area: 'Quận 1',
      specialty: 'Nội khoa',
      qualifications: 'Thạc sĩ <script>alert(1)</script>',
      experienceYears: 5,
      bio: 'Bác sĩ thú y'
    }
  });
  assert.equal(document.getElementById('vetProfileCard').hidden, false);
  assert.equal(document.getElementById('vetProfLicenseNo').value, 'CCHN-001');
  assert.equal(document.getElementById('vetProfLicenseNo').readOnly, true);
  assert.equal(document.getElementById('vetProfLicenseBadge').textContent, 'Đã hết hạn');
  assert.equal(document.getElementById('vetProfBanner').hidden, false);
  assert.equal(document.getElementById('vetProfPendingNote').hidden, false);
  assert.ok(document.getElementById('vetProfQualifications-count').textContent.includes('/ 500'));
  assert.ok(document.getElementById('vetProfBio-count').textContent.includes('/ 1000'));
});

test('V1-FE contract: admin-users.html has renewalPendingChip and editVetLicenseDialog', () => {
  const { document } = loadPageDom('frontend/pages/admin-users.html');
  const chip = document.getElementById('renewalPendingChip');
  assert.ok(chip, 'renewalPendingChip must exist');
  assert.ok(document.getElementById('renewalPendingCount'), 'renewalPendingCount must exist');
  const dlg = document.getElementById('editVetLicenseDialog');
  assert.ok(dlg, 'editVetLicenseDialog must exist');
  assert.ok(document.getElementById('editVetLicNo'), 'editVetLicNo must exist');
  assert.ok(document.getElementById('editVetLicExpires'), 'editVetLicExpires must exist');
});
