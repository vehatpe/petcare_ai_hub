'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startTestApp } = require('./helpers/harness');
const { createFakeStorageService } = require('./helpers/fake-storage');
const { missingForLinkRequest, PUBLIC_TO_FACILITY, REQUIRED_DOC_TYPES } = require('../src/utils/vet-documents');

const NOW = '2026-06-10T03:00:00.000Z';
const PDF = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n', 'ascii');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

async function setup(env) {
  const storage = createFakeStorageService();
  const h = await startTestApp({ now: NOW, storageService: storage, env });
  const { state } = h.testHelpers;
  state.providers.push({ id: 'f-a', name: 'Cơ sở A', area: 'Q1', type: 'clinic', isActive: true, isSample: false });
  state.providers.push({ id: 'f-b', name: 'Cơ sở B', area: 'Q2', type: 'clinic', isActive: true, isSample: false });
  const mkProv = async (pid) => {
    const p = await h.loginStaff('provider');
    state.users.find((u) => u.id === p.user.id).providerId = pid;
    return p;
  };
  const provA = await mkProv('f-a');
  const provB = await mkProv('f-b');
  const admin = await h.loginStaff('admin');
  const vet = await h.loginStaff('vet');
  const vet2 = await h.loginStaff('vet');
  const upload = async (token, type, buf = PDF, name = 'x.pdf') => {
    const fd = new FormData();
    fd.append('document', new Blob([buf]), name);
    const res = await fetch(`${h.baseUrl}/vet/profile/documents/${type}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}` }, body: fd });
    return { status: res.status, body: await res.json() };
  };
  const getRaw = async (path, token) => {
    const res = await fetch(h.baseUrl + path, { headers: { Authorization: `Bearer ${token}` } });
    return { status: res.status, buf: Buffer.from(await res.arrayBuffer()), headers: res.headers };
  };
  return { h, state, storage, provA, provB, admin, vet, vet2, upload, getRaw };
}

test('missingForLinkRequest: thứ tự khóa, experienceYears=0 hợp lệ, bio không bắt buộc', () => {
  assert.deepEqual(missingForLinkRequest({}, []), ['specialty', 'qualifications', 'experienceYears', 'doc_practice_license', 'doc_degree']);
  assert.deepEqual(missingForLinkRequest({ specialty: 'x', qualifications: 'y', experienceYears: 0 }, ['practice_license']), ['doc_degree']);
  assert.deepEqual(missingForLinkRequest({ specialty: ' ', qualifications: 'y', experienceYears: 2 }, REQUIRED_DOC_TYPES), ['specialty']);
  assert.deepEqual(missingForLinkRequest({ specialty: 'a', qualifications: 'b', experienceYears: 1, bio: null }, REQUIRED_DOC_TYPES), []);
  assert.ok(!PUBLIC_TO_FACILITY.includes('license_renewal'));
});

test('bác sĩ tải/thay/xem/xóa giấy tờ của mình; loại bắt buộc không xóa được', async (t) => {
  const { h, storage, vet, upload, getRaw } = await setup();
  t.after(() => h.close());
  assert.equal((await upload(vet.token, 'bogus')).status, 404);
  assert.equal((await upload(vet.token, 'degree', Buffer.from('hello'), 'a.pdf')).status, 422); // giả đuôi .pdf
  assert.equal((await upload(vet.token, 'degree', PNG, 'a.png')).status, 200);
  assert.equal(storage.privateFiles.size, 1);
  const first = [...storage.privateFiles.keys()][0];
  assert.ok(first.startsWith('vet-docs/') && !first.includes(vet.user.id));
  assert.equal((await upload(vet.token, 'degree', PDF, 'b.pdf')).status, 200);
  assert.equal(storage.privateFiles.size, 1, 'tệp cũ bị xóa khi thay');
  assert.ok(!storage.privateFiles.has(first));
  const own = await getRaw('/vet/profile/documents/degree', vet.token);
  assert.equal(own.status, 200);
  assert.deepEqual(own.buf, PDF);
  assert.equal(own.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await getRaw('/vet/profile/documents/other', vet.token)).status, 404);

  const del = await h.call('DELETE', '/vet/profile/documents/degree', { token: vet.token });
  assert.equal(del.status, 422);
  assert.equal(del.body.code, 'document_required');
  assert.equal((await upload(vet.token, 'other')).status, 200);
  assert.equal((await h.call('DELETE', '/vet/profile/documents/other', { token: vet.token })).status, 200);
  assert.equal(storage.privateFiles.size, 1);

  const me = await h.call('GET', '/auth/me', { token: vet.token });
  const vp = me.data.user.vetProfile;
  assert.deepEqual(vp.documents.map((d) => d.type), ['degree']);
  assert.equal(vp.profileComplete, false);
  assert.ok(vp.missing.includes('doc_practice_license'));
  assert.ok(!JSON.stringify(me.body).includes('vet-docs/'), 'không lộ khóa tệp');
});

test('RBAC: khách/provider/ẩn danh không dùng route bác sĩ; tệp thất lạc → 404', async (t) => {
  const { h, storage, provA, admin, vet, upload, getRaw } = await setup();
  t.after(() => h.close());
  await upload(vet.token, 'degree');
  assert.equal((await getRaw('/vet/profile/documents/degree', provA.token)).status, 403);
  assert.equal((await getRaw('/vet/profile/documents/degree', admin.token)).status, 403);
  const anon = await fetch(`${h.baseUrl}/vet/profile/documents/degree`);
  assert.equal(anon.status, 401);
  storage.privateFiles.clear();
  const lost = await getRaw('/vet/profile/documents/degree', vet.token);
  assert.equal(lost.status, 404);
});

test('cổng profile_incomplete: thiếu → 422 kèm missing; đủ → 201; bác sĩ khác bị chặn riêng', async (t) => {
  const { h, vet, vet2, upload } = await setup();
  t.after(() => h.close());
  const r1 = await h.call('POST', '/vet/facilities/requests', { token: vet.token, body: { providerId: 'f-a' } });
  assert.equal(r1.status, 422);
  assert.equal(r1.body.code, 'profile_incomplete');
  assert.deepEqual(r1.body.data.missing, ['specialty', 'qualifications', 'experienceYears', 'doc_practice_license', 'doc_degree']);
  assert.ok(r1.body.errors.doc_degree);
  assert.equal((await h.call('PUT', '/auth/me', { token: vet.token, body: { specialty: 'Nội', qualifications: 'DVM', experienceYears: 0 } })).status, 200);
  await upload(vet.token, 'practice_license');
  const r2 = await h.call('POST', '/vet/facilities/requests', { token: vet.token, body: { providerId: 'f-a' } });
  assert.deepEqual(r2.body.data.missing, ['doc_degree']);
  await upload(vet.token, 'degree');
  const r3 = await h.call('POST', '/vet/facilities/requests', { token: vet.token, body: { providerId: 'f-a' } });
  assert.equal(r3.status, 201);
  const r4 = await h.call('POST', '/vet/facilities/requests', { token: vet2.token, body: { providerId: 'f-a' } });
  assert.equal(r4.status, 422);
});

test('cơ sở chỉ xem giấy tờ khi có liên kết pending|active; admin xem mọi loại; audit chỉ có type', async (t) => {
  const { h, state, provA, provB, admin, vet, upload, getRaw } = await setup();
  t.after(() => h.close());
  h.testHelpers.completeVetProfile(vet.user.id, { types: [] });
  for (const ty of ['practice_license', 'degree', 'other', 'license_renewal']) assert.equal((await upload(vet.token, ty, PDF, 'ten-goc-bi-mat.pdf')).status, 200);
  assert.equal((await h.call('POST', '/vet/facilities/requests', { token: vet.token, body: { providerId: 'f-a' } })).status, 201);

  const path = (ty) => `/provider/vet-links/${vet.user.id}/documents/${ty}`;
  assert.equal((await getRaw(path('practice_license'), provA.token)).status, 200);
  assert.equal((await getRaw(path('license_renewal'), provA.token)).status, 404);
  assert.equal((await getRaw(path('degree'), provB.token)).status, 404);
  assert.equal((await getRaw(path('degree'), admin.token)).status, 403);

  const list = await h.call('GET', '/provider/vet-links', { token: provA.token });
  const row = list.data.find((x) => x.vetId === vet.user.id);
  assert.deepEqual(row.documents.map((d) => d.type).sort(), ['degree', 'other', 'practice_license']);
  assert.ok(!JSON.stringify(list.body).includes('vet-docs/'));

  for (const ty of ['practice_license', 'degree', 'other', 'license_renewal']) {
    assert.equal((await getRaw(`/admin/users/${vet.user.id}/vet-documents/${ty}`, admin.token)).status, 200, ty);
  }
  assert.equal((await getRaw(`/admin/users/${provA.user.id}/vet-documents/degree`, admin.token)).status, 404);
  const users = await h.call('GET', '/admin/users?role=vet', { token: admin.token });
  assert.equal(users.data.users.find((u) => u.id === vet.user.id).documents.length, 4);

  state.vetFacilities.find((x) => x.vetId === vet.user.id).status = 'removed';
  assert.equal((await getRaw(path('degree'), provA.token)).status, 404);
  const afterList = await h.call('GET', '/provider/vet-links?status=removed', { token: provA.token });
  assert.deepEqual(afterList.data.find((x) => x.vetId === vet.user.id).documents, []);

  const viewed = state.auditLogs.filter((a) => a.action === 'vet_doc_viewed');
  assert.equal(viewed.length, 5);
  for (const a of state.auditLogs.filter((x) => x.action.startsWith('vet_doc_'))) {
    assert.ok(a.targetId.length <= 50 && a.detail.length <= 500);
    assert.deepEqual(Object.keys(JSON.parse(a.detail)), ['type']);
    assert.ok(!a.detail.includes('ten-goc'));
  }
});

test('gia hạn CCHN: thiếu tệp → 422; duyệt thay practice_license; từ chối dọn tệp; xóa tệp khi đang chờ → 409', async (t) => {
  const { h, state, storage, admin, vet, upload, getRaw } = await setup();
  t.after(() => h.close());
  state.users.find((u) => u.id === vet.user.id).orgLicenseExpiresOn = '2026-12-31';
  await upload(vet.token, 'practice_license', PDF);
  const req = { token: vet.token, body: { licenseExpiresOn: '2028-01-01' } };
  const no = await h.call('PUT', '/auth/me', req);
  assert.equal(no.status, 422);
  assert.equal(no.body.code, 'renewal_document_required');
  await upload(vet.token, 'license_renewal', PNG, 'moi.png');
  assert.equal((await h.call('PUT', '/auth/me', req)).status, 200);
  const del = await h.call('DELETE', '/vet/profile/documents/license_renewal', { token: vet.token });
  assert.equal(del.status, 409);
  assert.equal(storage.privateFiles.size, 2);
  const ok = await h.call('POST', `/admin/users/${vet.user.id}/license-renewal/approve`, { token: admin.token, body: { expiresOn: '2028-01-01' } });
  assert.equal(ok.status, 200);
  assert.equal(storage.privateFiles.size, 1, 'tệp CCHN cũ bị xóa');
  const lic = await getRaw('/vet/profile/documents/practice_license', vet.token);
  assert.deepEqual(lic.buf, PNG);
  assert.equal((await getRaw('/vet/profile/documents/license_renewal', vet.token)).status, 404);

  await upload(vet.token, 'license_renewal', PDF);
  assert.equal((await h.call('PUT', '/auth/me', { token: vet.token, body: { licenseExpiresOn: '2029-01-01' } })).status, 200);
  assert.equal((await h.call('POST', `/admin/users/${vet.user.id}/license-renewal/reject`, { token: admin.token })).status, 200);
  assert.equal(storage.privateFiles.size, 1, 'tệp gia hạn bị từ chối được dọn');
});

test('khóa tài khoản GIỮ tệp; purgeVetDocuments xóa dòng + tệp; lỗi DB khi lưu thì dọn tệp mới', async (t) => {
  const { h, state, storage, admin, vet, upload } = await setup();
  t.after(() => h.close());
  await upload(vet.token, 'degree');
  await upload(vet.token, 'other');
  assert.equal((await h.call('POST', `/admin/users/${vet.user.id}/disable`, { token: admin.token })).status, 200);
  assert.equal(storage.privateFiles.size, 2);
  assert.equal(state.vetDocuments.length, 2);
  const svc = h.models; // purge qua service của app
  assert.ok(svc.vetDocuments);
  const removed = await require('../src/services/vet-document.service')
    .createVetDocumentService({ models: h.models, storageService: storage }).purgeVetDocuments(vet.user.id);
  assert.equal(removed, 2);
  assert.equal(storage.privateFiles.size, 0);
  assert.equal(state.vetDocuments.length, 0);

  const vet3 = await h.loginStaff('vet');
  const orig = h.models.vetDocuments.upsert;
  h.models.vetDocuments.upsert = async () => { throw new Error('db down'); };
  const res = await upload(vet3.token, 'degree');
  h.models.vetDocuments.upsert = orig;
  assert.equal(res.status, 500);
  assert.equal(storage.privateFiles.size, 0, 'tệp vừa ghi bị xóa khi DB lỗi');
});

test('GET /provider/vet-links không N+1 theo số bác sĩ', async (t) => {
  const { h, state, provA } = await setup();
  t.after(() => h.close());
  for (let i = 0; i < 4; i += 1) {
    const v = await h.loginStaff('vet');
    state.vetFacilities.push({ vetId: v.user.id, providerId: 'f-a', status: 'active', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  }
  h.testHelpers.resetCallCounts();
  const r = await h.call('GET', '/provider/vet-links', { token: provA.token });
  assert.equal(r.data.length, 4);
  assert.equal(h.testHelpers.callCounts['vetDocuments.listTypesByVets'], 1);
  assert.ok(!h.testHelpers.callCounts['vetDocuments.listTypesByVet']);
});

test('v2.1: đang có yêu cầu gia hạn chờ → thay license_renewal bị 409 renewal_pending, không đổi dữ liệu; loại khác vẫn thay được', async (t) => {
  const { h, state, storage, admin, vet, upload, getRaw } = await setup();
  t.after(() => h.close());
  state.users.find((u) => u.id === vet.user.id).orgLicenseExpiresOn = '2026-12-31';
  await upload(vet.token, 'practice_license', PDF);
  await upload(vet.token, 'degree', PDF);
  await upload(vet.token, 'other', PDF);
  assert.equal((await upload(vet.token, 'license_renewal', PDF)).status, 200);
  assert.equal((await upload(vet.token, 'license_renewal', PNG)).status, 200, 'chưa gửi yêu cầu: thay bình thường');
  assert.equal((await h.call('PUT', '/auth/me', { token: vet.token, body: { licenseExpiresOn: '2028-01-01' } })).status, 200);

  const before = state.vetDocuments.find((d) => d.vetId === vet.user.id && d.type === 'license_renewal');
  const keyBefore = before.key;
  const filesBefore = [...storage.privateFiles.keys()].sort();
  const blocked = await upload(vet.token, 'license_renewal', PDF);
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'renewal_pending');
  assert.equal(state.vetDocuments.find((d) => d.vetId === vet.user.id && d.type === 'license_renewal').key, keyBefore);
  assert.deepEqual([...storage.privateFiles.keys()].sort(), filesBefore, 'tệp mới không còn trên kho, tệp cũ nguyên vẹn');
  assert.deepEqual((await getRaw('/vet/profile/documents/license_renewal', vet.token)).buf, PNG);

  for (const ty of ['practice_license', 'degree', 'other']) assert.equal((await upload(vet.token, ty, PNG)).status, 200, ty);

  assert.equal((await h.call('POST', `/admin/users/${vet.user.id}/license-renewal/reject`, { token: admin.token })).status, 200);
  assert.equal((await upload(vet.token, 'license_renewal', PDF)).status, 200, 'hết yêu cầu chờ: tải lại được');
  assert.equal((await h.call('PUT', '/auth/me', { token: vet.token, body: { licenseExpiresOn: '2029-01-01' } })).status, 200);
  assert.equal((await upload(vet.token, 'license_renewal', PNG)).status, 409);
  assert.equal((await h.call('POST', `/admin/users/${vet.user.id}/license-renewal/approve`, { token: admin.token, body: { expiresOn: '2029-01-01' } })).status, 200);
  assert.equal((await upload(vet.token, 'license_renewal', PNG)).status, 200, 'sau khi duyệt: tải lại được');
});

test('v2.1: documentViewLimiter — 429 rate_limited ở cả ba route xem, theo người dùng, PUT/DELETE không đếm chung', async (t) => {
  const { h, state, provA, admin, vet, vet2, upload } = await setup({ ME_RATE_LIMIT_MAX: '3' });
  t.after(() => h.close());
  await upload(vet.token, 'degree');
  state.vetFacilities.push({ vetId: vet.user.id, providerId: 'f-a', status: 'active', requestedAt: '2026-05-01T00:00:00.000Z', decidedAt: '2026-05-01T00:00:00.000Z' });
  const get = async (path, token) => {
    const res = await fetch(h.baseUrl + path, { headers: { Authorization: `Bearer ${token}` } });
    return { status: res.status, body: await res.json().catch(() => ({})) };
  };
  const cases = [
    ['/vet/profile/documents/degree', vet.token],
    [`/admin/users/${vet.user.id}/vet-documents/degree`, admin.token],
    [`/provider/vet-links/${vet.user.id}/documents/degree`, provA.token]
  ];
  for (const [path, token] of cases) {
    for (let i = 0; i < 3; i += 1) assert.equal((await get(path, token)).status, 200, `${path} lần ${i + 1}`);
    const limited = await get(path, token);
    assert.equal(limited.status, 429, path);
    assert.equal(limited.body.code, 'rate_limited');
  }
  // người dùng khác không bị ảnh hưởng
  assert.equal((await get('/vet/profile/documents/other', vet2.token)).status, 404);
  // PUT/DELETE của chính người đang bị giới hạn xem vẫn chạy (không đếm chung)
  assert.equal((await upload(vet.token, 'other')).status, 200);
  assert.equal((await h.call('DELETE', '/vet/profile/documents/other', { token: vet.token })).status, 200);
});
