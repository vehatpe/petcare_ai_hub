'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openPage } = require('./helpers/page-dom');

test('V1-FE contract: register.html + auth.js has vetLicenseExpires with min/max', async () => {
  const { el, settle } = await openPage({ baseUrl: 'http://localhost:3000/api/v1' }, { html: 'register.html' });
  await settle();
  const input = el('vetLicenseExpires');
  assert.ok(input, 'vetLicenseExpires input must exist');
  assert.ok(input.min, 'min date must be set');
  assert.ok(input.max, 'max date must be set');
  assert.ok(el('vetLicenseExpires-error'), 'error element must exist');
});

test('V1-FE contract: account.html + account-vet.js renders vetProfile elements', async () => {
  const { el, settle } = await openPage({ baseUrl: 'http://localhost:3000/api/v1' }, { html: 'account.html' });
  await settle();
  assert.ok(el('vetProfileCard'), 'vetProfileCard must exist');
  assert.ok(el('vetProfLicenseNo'), 'vetProfLicenseNo must exist');
  assert.ok(el('vetProfLicenseExpires'), 'vetProfLicenseExpires must exist');
  assert.ok(el('vetProfLicenseBadge'), 'vetProfLicenseBadge must exist');
  assert.ok(el('vetProfBanner'), 'vetProfBanner must exist');
  assert.ok(el('vetProfPendingNote'), 'vetProfPendingNote must exist');
  assert.ok(el('vetProfQualifications-count'), 'vetProfQualifications-count must exist');
  assert.ok(el('vetProfBio-count'), 'vetProfBio-count must exist');
});

test('V1-FE contract: admin-users.html has renewalPendingChip and editVetLicenseDialog', async () => {
  const { el, settle } = await openPage({ baseUrl: 'http://localhost:3000/api/v1' }, { html: 'admin-users.html' });
  await settle();
  assert.ok(el('renewalPendingChip'), 'renewalPendingChip must exist');
  assert.ok(el('renewalPendingCount'), 'renewalPendingCount must exist');
  assert.ok(el('editVetLicenseDialog'), 'editVetLicenseDialog must exist');
  assert.ok(el('editVetLicNo'), 'editVetLicNo must exist');
  assert.ok(el('editVetLicExpires'), 'editVetLicExpires must exist');
});
