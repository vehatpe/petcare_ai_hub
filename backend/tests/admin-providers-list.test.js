'use strict';
/**
 * B3b — GET /admin/providers (admin): lọc chain/q, phân trang, không lộ dữ liệu pháp lý/liên hệ.
 * Express app thật + DB giả. SQL thật được chứng minh bởi smoke-vet-links.js bước h (chủ dự án chạy).
 */
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createTestApp, request, makeToken } = require('./helpers/test-harness');

const ADMIN = { id: '11111111-1111-4111-8111-111111111111', role: 'admin', providerId: null, status: 'active' };
const PROV = { id: '22222222-2222-4222-8222-222222222222', role: 'provider', providerId: 'p-a', status: 'active' };
const CUST = { id: '44444444-4444-4444-8444-444444444444', role: 'customer', providerId: null, status: 'active' };

function setup() {
  const ctx = createTestApp();
  const { state, config } = ctx;
  state.providers.length = 0;
  state.providers.push(
    { id: 'p-a', name: 'Alpha Clinic', area: 'Quận 1', isActive: true, isSample: false, licenseNo: 'GP-SECRET-1', taxCode: 'MST-SECRET-1', phone: '0909111222', address: '1 Đường Bí Mật', email: 'leak@x.test', licenseDocKey: 'k1', ownerUserId: 'owner-1' },
    { id: 'p-b', name: 'Beta Clinic', area: 'Quận 2', isActive: true, isSample: false },
    { id: 'p-c', name: 'Gamma Clinic', area: null, isActive: false, isSample: false },
    { id: 'p-s', name: 'Sample 100%_[x]', area: 'Quận 3', isActive: true, isSample: true },
    { id: 'p-d', name: 'delta pet', area: 'Quận 4', isActive: true, isSample: false }
  );
  state.users.push(ADMIN, PROV, CUST);
  const tok = (u) => makeToken(u, config);
  const get = (qs = '', u = ADMIN) => request(ctx.app, 'GET', `/api/v1/admin/providers${qs}`, null, u ? tok(u) : undefined);
  const patch = (id, parentProviderId) => request(ctx.app, 'PATCH', `/api/v1/admin/providers/${id}/parent`, { parentProviderId }, tok(ADMIN));
  // Liên kết được tạo qua luồng chi nhánh xin / cha duyệt; ở đây dựng thẳng dữ liệu.
  const link = (id, parentProviderId) => { state.providers.find((p) => p.id === id).parentProviderId = parentProviderId; };
  return { ...ctx, get, patch, link, ids: (r) => r.body.data.items.map((i) => i.providerId) };
}

describe('B3b: GET /admin/providers', () => {
  it('mặc định trả tất cả, sắp xếp Name ASC, ProviderId ASC; có meta', async () => {
    const { get, ids } = setup();
    const r = await get();
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
    // Collation SQL không phân biệt hoa thường: 'delta pet' đứng giữa Beta và Gamma
    assert.deepEqual(ids(r), ['p-a', 'p-b', 'p-d', 'p-c', 'p-s']);
    assert.deepEqual(r.body.meta, { page: 1, limit: 20, total: 5, totalPages: 1 });
    const alpha = r.body.data.items[0];
    assert.deepEqual(Object.keys(alpha).sort(), ['area', 'branchCount', 'isActive', 'isSample', 'name', 'parentName', 'parentProviderId', 'providerId']);
    assert.equal(alpha.area, 'Quận 1');
    assert.equal(r.body.data.items.find((i) => i.providerId === 'p-s').isSample, true);
    assert.equal(r.body.data.items.find((i) => i.providerId === 'p-c').isActive, false);
  });

  it('chain=root|branch|standalone|parent đúng tập; giá trị khác -> 422 errors.chain', async () => {
    const { get, ids, link } = setup();
    link('p-b', 'p-a');
    assert.deepEqual(ids(await get('?chain=branch')), ['p-b']);
    assert.deepEqual(ids(await get('?chain=parent')), ['p-a']);
    assert.deepEqual(ids(await get('?chain=root')).sort(), ['p-a', 'p-c', 'p-d', 'p-s']);
    assert.deepEqual(ids(await get('?chain=standalone')).sort(), ['p-c', 'p-d', 'p-s']);
    assert.equal((await get('?chain=all')).body.meta.total, 5);
    const bad = await get('?chain=nope');
    assert.equal(bad.status, 422);
    assert.ok(bad.body.errors.chain);
  });

  it('branchCount / parentName đúng sau PATCH gán và gỡ', async () => {
    const { get, patch, link } = setup();
    assert.equal((await patch('p-b', 'p-a')).status, 403, 'admin không còn tự gán');
    link('p-b', 'p-a');
    link('p-d', 'p-a');
    let items = (await get()).body.data.items;
    const a = items.find((i) => i.providerId === 'p-a');
    const b = items.find((i) => i.providerId === 'p-b');
    assert.equal(a.branchCount, 2);
    assert.equal(b.parentProviderId, 'p-a');
    assert.equal(b.parentName, 'Alpha Clinic');
    assert.equal(b.branchCount, 0);
    await patch('p-b', null);
    items = (await get()).body.data.items;
    assert.equal(items.find((i) => i.providerId === 'p-a').branchCount, 1);
    assert.equal(items.find((i) => i.providerId === 'p-b').parentProviderId, null);
    assert.equal(items.find((i) => i.providerId === 'p-b').parentName, null);
  });

  it('q theo tên/ID, không phân biệt hoa thường; ký tự LIKE đặc biệt được xem là chữ thường', async () => {
    const { get, ids } = setup();
    assert.deepEqual(ids(await get('?q=ALPHA')), ['p-a']);
    assert.deepEqual(ids(await get('?q=p-b')), ['p-b']);
    assert.deepEqual(ids(await get('?q=P-B')), ['p-b']);
    assert.deepEqual(ids(await get('?q=clinic')).sort(), ['p-a', 'p-b', 'p-c']);
    assert.deepEqual(ids(await get('?q=' + encodeURIComponent('%'))), ['p-s']);
    assert.deepEqual(ids(await get('?q=' + encodeURIComponent('_'))), ['p-s']);
    assert.deepEqual(ids(await get('?q=' + encodeURIComponent('[x]'))), ['p-s']);
    assert.deepEqual(ids(await get('?q=zzz')), []);
  });

  it('q > 100 ký tự -> 422 errors.q; đúng 100 ký tự được chấp nhận', async () => {
    const { get } = setup();
    const r = await get('?q=' + 'a'.repeat(101));
    assert.equal(r.status, 422);
    assert.ok(r.body.errors.q);
    assert.equal((await get('?q=' + 'a'.repeat(100))).status, 200);
  });

  it('phân trang / meta', async () => {
    const { get, ids } = setup();
    const p1 = await get('?limit=2&page=1');
    assert.equal(p1.body.data.items.length, 2);
    assert.deepEqual(p1.body.meta, { page: 1, limit: 2, total: 5, totalPages: 3 });
    const p3 = await get('?limit=2&page=3');
    assert.equal(p3.body.data.items.length, 1);
    const all = [...ids(p1), ...ids(await get('?limit=2&page=2')), ...ids(p3)];
    assert.equal(new Set(all).size, 5);
    assert.equal((await get('?limit=500')).body.meta.limit, 50);
    assert.equal((await get('?page=0')).status, 422);
    assert.equal((await get('?page=9')).body.data.items.length, 0);
  });

  it('401 không token; 403 provider/customer', async () => {
    const { get } = setup();
    assert.equal((await get('', null)).status, 401);
    assert.equal((await get('', PROV)).status, 403);
    assert.equal((await get('', CUST)).status, 403);
  });

  it('không lộ licenseNo/taxCode/SĐT/email/địa chỉ/giấy phép/OwnerUserId', async () => {
    const { get } = setup();
    const raw = JSON.stringify((await get()).body);
    for (const s of ['GP-SECRET-1', 'MST-SECRET-1', '0909111222', 'Bí Mật', 'leak@x.test', 'licenseNo', 'taxCode', 'phone', 'email', 'address', 'licenseDoc', 'ownerUserId', 'OwnerUserId', 'k1']) {
      assert.ok(!raw.includes(s), `lộ ${s}`);
    }
  });

  it('không ghi AuditLog (chỉ đọc)', async () => {
    const { get, state } = setup();
    const before = state.auditLogs.length;
    await get();
    await get('?chain=parent');
    assert.equal(state.auditLogs.length, before);
  });
});
