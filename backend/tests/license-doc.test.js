'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { loadConfig } = require('../src/config');
const { createStorageService } = require('../src/services/storage.service');
const jwt = require('jsonwebtoken');
const { createFakeModels } = require('./helpers/fake-models');

/** Same claims the auth middleware expects elsewhere in the suite: { sub, role, tv }. */
function makeToken(user, config) {
  return jwt.sign({ sub: user.id, role: user.role, tv: user.tokenVersion || 0 }, config.jwtSecret, { expiresIn: '1h' });
}

const PDF_SAMPLE = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const PNG_SAMPLE = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64'
);
const JPG_SAMPLE = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]);
const WEBP_SAMPLE = Buffer.concat([Buffer.from('RIFF', 'ascii'), Buffer.from([0, 0, 0, 0]), Buffer.from('WEBP', 'ascii')]);
const GIF_SAMPLE = Buffer.from('GIF89a\x01\x00\x01\x00', 'ascii');

function setupEnv(t) {
  const uploadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-lic-pub-'));
  const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'petcare-lic-priv-'));
  t.after(() => {
    fs.rmSync(uploadDir, { recursive: true, force: true });
    fs.rmSync(privateDir, { recursive: true, force: true });
  });

  const config = loadConfig({
    NODE_ENV: 'test',
    JWT_SECRET: 'test-secret-test-secret-test-secret-123',
    STORAGE_DRIVER: 'local',
    UPLOAD_DIR: uploadDir,
    PRIVATE_UPLOAD_DIR: privateDir
  });

  const { models, testHelpers } = createFakeModels();
  const { state } = testHelpers;
  state.providers.push({ id: 'prov-main', name: 'Main Clinic', area: 'Q1', type: 'clinic', active: true, isSample: false });
  state.users.push(
    { id: 'u-prov-1', role: 'provider', status: 'active', providerId: 'prov-main', email: 'p1@test.local', fullName: 'P1', tokenVersion: 0 },
    { id: 'u-admin', role: 'admin', status: 'active', providerId: null, email: 'admin@test.local', fullName: 'Admin', tokenVersion: 0 },
    { id: 'u-cust', role: 'customer', status: 'active', providerId: null, email: 'c@test.local', fullName: 'Cust', tokenVersion: 0 }
  );
  const storage = createStorageService({ config });
  const app = createApp({
    models,
    config,
    ai: { embed: async () => [], generate: async () => '' },
    storageService: storage,
    logger: { error() {} }
  });

  return { config, models, state, storage, app, uploadDir, privateDir };
}

async function startServer(t, app) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  t.after(() => new Promise((r) => server.close(r)));
  return `http://127.0.0.1:${server.address().port}`;
}

function makeForm(fieldName, buf, filename = 'doc.pdf', mime = 'application/pdf') {
  const fd = new FormData();
  fd.append(fieldName, new Blob([buf], { type: mime }), filename);
  return fd;
}

function hasAnyKeyOrValue(obj, forbiddenKeys, forbiddenSubstrings) {
  if (obj === null || obj === undefined) return false;
  if (typeof obj === 'string') {
    return forbiddenSubstrings.some((s) => s && obj.includes(s));
  }
  if (typeof obj !== 'object') return false;
  if (Array.isArray(obj)) {
    return obj.some((item) => hasAnyKeyOrValue(item, forbiddenKeys, forbiddenSubstrings));
  }
  for (const [k, v] of Object.entries(obj)) {
    if (forbiddenKeys.includes(k)) return true;
    if (hasAnyKeyOrValue(v, forbiddenKeys, forbiddenSubstrings)) return true;
  }
  return false;
}

test('license-doc: validation (PDF/PNG/JPEG ok; txt/WEBP/GIF/oversize/missing/multi-file rejected)', async (t) => {
  const { state, app, config } = setupEnv(t);
  const provUser = state.users.find((u) => u.role === 'provider' && u.status === 'active' && u.providerId);
  const prov = state.providers.find((p) => p.id === provUser.providerId);
  prov.isSample = false;
  const token = makeToken(provUser, config);
  const origin = await startServer(t, app);

  // PDF ok
  let res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: makeForm('document', PDF_SAMPLE, 'license.pdf', 'application/pdf')
  });
  assert.equal(res.status, 200);
  let body = await res.json();
  assert.equal(body.data.hasLicenseDocument, true);
  assert.ok(body.data.licenseDocumentUpdatedAt);

  // PNG ok
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: makeForm('document', PNG_SAMPLE, 'license.png', 'image/png')
  });
  assert.equal(res.status, 200);

  // JPEG ok
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: makeForm('document', JPG_SAMPLE, 'license.jpg', 'image/jpeg')
  });
  assert.equal(res.status, 200);

  // .txt renamed to .pdf -> 422
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: makeForm('document', Buffer.from('not a pdf'), 'fake.pdf', 'application/pdf')
  });
  assert.equal(res.status, 422);

  // WEBP -> 422
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: makeForm('document', WEBP_SAMPLE, 'x.webp', 'image/webp')
  });
  assert.equal(res.status, 422);

  // GIF -> 422
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: makeForm('document', GIF_SAMPLE, 'x.gif', 'image/gif')
  });
  assert.equal(res.status, 422);

  // > 5 MB -> 413
  const tooBig = Buffer.concat([PDF_SAMPLE, Buffer.alloc(5 * 1024 * 1024 + 100)]);
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: makeForm('document', tooBig, 'big.pdf', 'application/pdf')
  });
  assert.equal(res.status, 413);

  // Missing file -> 422
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: new FormData()
  });
  assert.equal(res.status, 422);

  // Two files -> 422
  const multi = new FormData();
  multi.append('document', new Blob([PDF_SAMPLE], { type: 'application/pdf' }), 'a.pdf');
  multi.append('document', new Blob([PDF_SAMPLE], { type: 'application/pdf' }), 'b.pdf');
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${token}` },
    body: multi
  });
  assert.equal(res.status, 422);
});

test('license-doc: RBAC, inactive/sample guards, Admin audit, headers, privacy & lifecycle', async (t) => {
  const { state, app, config, models, privateDir } = setupEnv(t);
  const provUser = state.users.find((u) => u.role === 'provider' && u.status === 'active' && u.providerId);
  const prov = state.providers.find((p) => p.id === provUser.providerId);
  prov.isSample = false;
  // The fake transaction restores state from clones when a request fails, so a captured object goes stale
  // after any rejected request: always re-read the live provider from state.
  const liveProv = () => state.providers.find((x) => x.id === prov.id);

  // Second provider
  const prov2 = { id: 'prov-other', name: 'Other Clinic', area: 'Q1', type: 'clinic', active: true, isSample: false };
  state.providers.push(prov2);
  const provUser2 = { id: 'u-prov-2', role: 'provider', status: 'active', providerId: 'prov-other', email: 'p2@test.local', fullName: 'P2', tokenVersion: 0 };
  state.users.push(provUser2);

  const adminUser = state.users.find((u) => u.role === 'admin' && u.status === 'active');
  const custUser = state.users.find((u) => u.role === 'customer' && u.status === 'active');

  const provToken = makeToken(provUser, config);
  const prov2Token = makeToken(provUser2, config);
  const adminToken = makeToken(adminUser, config);
  const custToken = makeToken(custUser, config);
  const origin = await startServer(t, app);

  // Unauthenticated -> 401
  let res = await fetch(`${origin}/api/v1/provider/profile/license-document`);
  assert.equal(res.status, 401);

  // Customer -> 403
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    headers: { Authorization: `Bearer ${custToken}` }
  });
  assert.equal(res.status, 403);

  // DELETE when no doc -> 200 idempotent, no audit
  const auditBefore = state.auditLogs.length;
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${provToken}` }
  });
  assert.equal(res.status, 200);
  assert.equal(state.auditLogs.length, auditBefore);

  // Upload PDF
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${provToken}` },
    body: makeForm('document', PDF_SAMPLE, 'orig-name.pdf', 'application/pdf')
  });
  assert.equal(res.status, 200);
  const firstKey = liveProv().licenseDocKey;
  assert.ok(firstKey);
  assert.equal(fs.existsSync(path.join(privateDir, firstKey)), true);

  // Not served under /uploads
  res = await fetch(`${origin}/uploads/${firstKey}`);
  assert.equal(res.status, 404);

  // Provider 2 cannot read provider 1's doc (gets 404 for their own empty doc)
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    headers: { Authorization: `Bearer ${prov2Token}` }
  });
  assert.equal(res.status, 404);

  // Provider 1 reads own doc + headers
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    headers: { Authorization: `Bearer ${provToken}` }
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'application/pdf');
  assert.equal(res.headers.get('content-disposition'), 'inline; filename="giay-phep.pdf"');
  assert.equal(res.headers.get('cache-control'), 'no-store');
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), PDF_SAMPLE);

  // JSON DTOs must not leak key or mime
  for (const [method, url, tok, body] of [
    ['GET', `${origin}/api/v1/provider/profile`, provToken, undefined],
    ['PUT', `${origin}/api/v1/provider/profile`, provToken, JSON.stringify({ description: 'Updated desc' })],
    ['GET', `${origin}/api/v1/admin/users`, adminToken, undefined]
  ]) {
    const r = await fetch(url, {
      method,
      headers: { Authorization: `Bearer ${tok}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body
    });
    assert.equal(r.status, 200);
    const json = await r.json();
    assert.equal(
      hasAnyKeyOrValue(json, ['licenseDocKey', 'licenseDocMime', 'LicenseDocKey', 'LicenseDocMime'], [firstKey, 'application/pdf']),
      false,
      `Leaked private key/mime in ${method} ${url}`
    );
  }

  // Admin reads doc -> 200 + 1 audit log
  const viewAuditsBefore = state.auditLogs.filter((a) => a.action === 'license_doc_viewed').length;
  res = await fetch(`${origin}/api/v1/admin/providers/${prov.id}/license-document`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(res.status, 200);
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), PDF_SAMPLE);
  const viewAuditsAfter = state.auditLogs.filter((a) => a.action === 'license_doc_viewed');
  assert.equal(viewAuditsAfter.length, viewAuditsBefore + 1);
  assert.equal(viewAuditsAfter[viewAuditsAfter.length - 1].targetId, prov.id);
  assert.equal(viewAuditsAfter[viewAuditsAfter.length - 1].detail, null);

  // Admin 404 (no doc / unknown / bad id) -> no audit
  for (const badId of [prov2.id, 'no-such-prov', 'BAD_ID!']) {
    res = await fetch(`${origin}/api/v1/admin/providers/${badId}/license-document`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(res.status, 404);
  }
  assert.equal(state.auditLogs.filter((a) => a.action === 'license_doc_viewed').length, viewAuditsAfter.length);

  // Provider/Customer calling admin route -> 403
  res = await fetch(`${origin}/api/v1/admin/providers/${prov.id}/license-document`, {
    headers: { Authorization: `Bearer ${provToken}` }
  });
  assert.equal(res.status, 403);

  // Replace with PNG -> old PDF deleted, new key different
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${provToken}` },
    body: makeForm('document', PNG_SAMPLE, 'new.png', 'image/png')
  });
  assert.equal(res.status, 200);
  const secondKey = liveProv().licenseDocKey;
  assert.notEqual(secondKey, firstKey);
  assert.equal(fs.existsSync(path.join(privateDir, firstKey)), false);
  assert.equal(fs.existsSync(path.join(privateDir, secondKey)), true);

  // Inactive provider facility -> PUT/DELETE 403, GET still 200
  liveProv().active = false;
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${provToken}` },
    body: makeForm('document', PDF_SAMPLE, 'x.pdf', 'application/pdf')
  });
  assert.equal(res.status, 403);
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${provToken}` }
  });
  assert.equal(res.status, 403);
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    headers: { Authorization: `Bearer ${provToken}` }
  });
  assert.equal(res.status, 200);
  liveProv().active = true;

  // Sample facility -> PUT 403
  liveProv().isSample = true;
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${provToken}` },
    body: makeForm('document', PDF_SAMPLE, 'x.pdf', 'application/pdf')
  });
  assert.equal(res.status, 403);
  liveProv().isSample = false;

  // DB error mid-transaction -> new file cleaned up, old file preserved
  const origSet = models.providerMember.setLicenseDoc;
  models.providerMember.setLicenseDoc = async () => {
    throw new Error('Simulated DB failure');
  };
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'PUT',
    headers: { Authorization: `Bearer ${provToken}` },
    body: makeForm('document', PDF_SAMPLE, 'fail.pdf', 'application/pdf')
  });
  assert.equal(res.status, 500);
  assert.equal(fs.existsSync(path.join(privateDir, secondKey)), true);
  assert.equal(fs.readdirSync(path.join(privateDir, 'licenses')).length, 1);
  models.providerMember.setLicenseDoc = origSet;

  // Delete -> DTO false, file removed, second DELETE 200 without extra audit
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${provToken}` }
  });
  assert.equal(res.status, 200);
  const delBody = await res.json();
  assert.equal(delBody.data.hasLicenseDocument, false);
  assert.equal(delBody.data.licenseDocumentUpdatedAt, null);
  assert.equal(fs.existsSync(path.join(privateDir, secondKey)), false);

  const clearAudits = state.auditLogs.filter((a) => a.action === 'license_doc_clear').length;
  res = await fetch(`${origin}/api/v1/provider/profile/license-document`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${provToken}` }
  });
  assert.equal(res.status, 200);
  assert.equal(state.auditLogs.filter((a) => a.action === 'license_doc_clear').length, clearAudits);
});

test('admin.model.logAudit without a transaction falls back to the db runner (admin license view passes tx = null)', async () => {
  const calls = [];
  const db = { query: async (text, params) => { calls.push({ text, params }); return []; } };
  const adminModel = require('../src/models/admin.model')(db);
  await adminModel.logAudit(null, { actorUserId: 'a1', action: 'license_doc_viewed', targetType: 'provider', targetId: 'prov-1', detail: null });
  assert.equal(calls.length, 1);
  assert.match(calls[0].text, /INSERT INTO dbo\.AuditLog/);

  const tx = { query: async (text) => { calls.push({ text, viaTx: true }); return []; } };
  await adminModel.logAudit(tx, { actorUserId: 'a1', action: 'x', targetType: 'provider', targetId: 'prov-1' });
  assert.equal(calls.length, 2);
  assert.equal(calls[1].viaTx, true, 'a provided tx must still be used');
});
