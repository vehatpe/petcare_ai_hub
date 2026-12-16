'use strict';
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { createTestApp, request, makeToken } = require('./helpers/test-harness');

describe('B1: provider chain & vet-facility links & global vet slot', () => {
  it('admin chain management + 403 for non-admin', async () => {
    const { app, state, config } = createTestApp();
    state.providers.push(
      { id: 'p-a', name: 'Clinic A', isActive: true, isSample: false },
      { id: 'p-b', name: 'Clinic B', isActive: true, isSample: false },
      { id: 'p-c', name: 'Clinic C', isActive: true, isSample: false },
      { id: 'p-s', name: 'Sample', isActive: true, isSample: true }
    );
    const admin = { id: '11111111-1111-4111-8111-111111111111', role: 'admin', providerId: null, status: 'active' };
    const prov = { id: '22222222-2222-4222-8222-222222222222', role: 'provider', providerId: 'p-a', status: 'active' };
    const vet = { id: '33333333-3333-4333-8333-333333333333', role: 'vet', providerId: 'p-a', status: 'active' };
    state.users.push(admin, prov, vet);

    const aTok = makeToken(admin, config);
    const pTok = makeToken(prov, config);
    const vTok = makeToken(vet, config);

    assert.equal((await request(app, 'PATCH', '/api/v1/admin/providers/p-b/parent', { parentProviderId: 'p-a' }, pTok)).status, 403);
    assert.equal((await request(app, 'PATCH', '/api/v1/admin/providers/p-b/parent', { parentProviderId: 'p-a' }, vTok)).status, 403);

    assert.equal((await request(app, 'PATCH', '/api/v1/admin/providers/p-b/parent', { parentProviderId: 'p-b' }, aTok)).status, 422);
    assert.equal((await request(app, 'PATCH', '/api/v1/admin/providers/p-s/parent', { parentProviderId: 'p-a' }, aTok)).status, 409);

    const ok1 = await request(app, 'PATCH', '/api/v1/admin/providers/p-b/parent', { parentProviderId: 'p-a' }, aTok);
    assert.equal(ok1.status, 200);
    assert.equal(ok1.body.data.parentProviderId, 'p-a');

    assert.equal((await request(app, 'PATCH', '/api/v1/admin/providers/p-c/parent', { parentProviderId: 'p-b' }, aTok)).status, 409);
    assert.equal((await request(app, 'PATCH', '/api/v1/admin/providers/p-a/parent', { parentProviderId: 'p-c' }, aTok)).status, 409);

    const branches = await request(app, 'GET', '/api/v1/admin/providers/p-a/branches', null, aTok);
    assert.equal(branches.status, 200);
    assert.equal(branches.body.data.length, 1);
    assert.equal(branches.body.data[0].providerId, 'p-b');
  });

  it('vet-facility links, privacy, primary guard, and global vet_slot_taken', async () => {
    const fixedNow = new Date('2026-12-03T05:00:00.000Z');
    const { app, state, config, testHelpers } = createTestApp({ clock: () => fixedNow });
    state.providers.push(
      { id: 'p-1', name: 'Clinic 1', isActive: true, isSample: false },
      { id: 'p-2', name: 'Clinic 2', isActive: true, isSample: false }
    );
    const prov1 = { id: '22222222-2222-4222-8222-222222222221', role: 'provider', providerId: 'p-1', status: 'active', fullName: 'P1' };
    const prov2 = { id: '22222222-2222-4222-8222-222222222222', role: 'provider', providerId: 'p-2', status: 'active', fullName: 'P2' };
    const vet1 = { id: '33333333-3333-4333-8333-333333333331', role: 'vet', providerId: 'p-1', status: 'active', fullName: 'Vet One', phone: '0909', email: 'v@test.local' };
    state.users.push(prov1, prov2, vet1);
    testHelpers.completeVetProfile(vet1.id); // cổng hồ sơ DOC-BE: làm đủ hồ sơ trước khi xin liên kết
    state.vetFacilities.push({ vetId: vet1.id, providerId: 'p-1', status: 'active', requestedAt: '2026-12-01T00:00:00.000Z', decidedAt: '2026-12-01T00:00:00.000Z' });

    const p1Tok = makeToken(prov1, config);
    const p2Tok = makeToken(prov2, config);
    const v1Tok = makeToken(vet1, config);

    // Vet requests p-2 -> 201
    const reqRes = await request(app, 'POST', '/api/v1/vet/facilities/requests', { providerId: 'p-2' }, v1Tok);
    assert.equal(reqRes.status, 201);
    assert.equal(reqRes.body.data.status, 'pending');

    // Duplicate pending -> 409 link_pending
    const dupRes = await request(app, 'POST', '/api/v1/vet/facilities/requests', { providerId: 'p-2' }, v1Tok);
    assert.equal(dupRes.status, 409);
    assert.equal(dupRes.body.code, 'link_pending');

    // Provider 1 cannot see p-2 pending link
    const p1List = await request(app, 'GET', '/api/v1/provider/vet-links?status=pending', null, p1Tok);
    assert.equal(p1List.status, 200);
    assert.equal(p1List.body.data.length, 0);

    // Provider 2 sees pending link without phone/email
    const p2List = await request(app, 'GET', '/api/v1/provider/vet-links?status=pending', null, p2Tok);
    assert.equal(p2List.status, 200);
    assert.equal(p2List.body.data.length, 1);
    // V0: liên hệ chỉ mở khi liên kết `active`; trạng thái khác trả null (trước V0: không có khóa).
    assert.equal(p2List.body.data[0].phone ?? null, null);
    assert.equal(p2List.body.data[0].email ?? null, null);

    // Approve -> active
    const appRes = await request(app, 'POST', `/api/v1/provider/vet-links/${vet1.id}/approve`, {}, p2Tok);
    assert.equal(appRes.status, 200);
    assert.equal(appRes.body.data.status, 'active');

    // Leave primary p-1 -> 409 primary_link
    const leavePrimary = await request(app, 'POST', '/api/v1/vet/facilities/p-1/leave', {}, v1Tok);
    assert.equal(leavePrimary.status, 409);
    assert.equal(leavePrimary.body.code, 'primary_link');

    // Global vet_slot_taken
    state.bookings.push(
      { id: '44444444-4444-4444-8444-444444444441', code: 'BK-1', providerId: 'p-1', vetId: vet1.id, date: '2026-12-05', time: '08:30', durationMinutes: 60, status: 'confirmed', petName: 'Miu', serviceName: 'Kham', priceVnd: 100000 },
      { id: '44444444-4444-4444-8444-444444444442', code: 'BK-2', providerId: 'p-1', vetId: null, date: '2026-12-05', time: '08:30', durationMinutes: 45, status: 'confirmed', petName: 'Lu', serviceName: 'Kham', priceVnd: 100000 }
    );
    const assignClash = await request(app, 'PATCH', '/api/v1/bookings/44444444-4444-4444-8444-444444444442/vet', { vetId: vet1.id }, p1Tok);
    assert.equal(assignClash.status, 409);
    assert.equal(assignClash.body.code, 'vet_slot_taken');
  });

  it('audit.log for all 5 vet-link actions uses 36-char vetId and JSON detail even with 50-char providerId', async () => {
    const { app, state, config, testHelpers } = createTestApp();
    const longPid = 'p-' + 'x'.repeat(48); // length 50
    assert.equal(longPid.length, 50);
    state.providers.push({ id: longPid, name: 'Long Clinic', isActive: true, isSample: false });
    const prov = { id: '22222222-2222-4222-8222-222222222229', role: 'provider', providerId: longPid, status: 'active', fullName: 'P Long' };
    const vet = { id: '33333333-3333-4333-8333-333333333339', role: 'vet', providerId: 'p-other', status: 'active', fullName: 'Vet Long' };
    state.users.push(prov, vet);
    testHelpers.completeVetProfile(vet.id); // cổng hồ sơ DOC-BE

    const pTok = makeToken(prov, config);
    const vTok = makeToken(vet, config);

    // 1. request
    assert.equal((await request(app, 'POST', '/api/v1/vet/facilities/requests', { providerId: longPid }, vTok)).status, 201);
    // 2. reject
    assert.equal((await request(app, 'POST', `/api/v1/provider/vet-links/${vet.id}/reject`, {}, pTok)).status, 200);
    // 3. re-request -> approve -> leave
    assert.equal((await request(app, 'POST', '/api/v1/vet/facilities/requests', { providerId: longPid }, vTok)).status, 201);
    assert.equal((await request(app, 'POST', `/api/v1/provider/vet-links/${vet.id}/approve`, {}, pTok)).status, 200);
    assert.equal((await request(app, 'POST', `/api/v1/vet/facilities/${longPid}/leave`, {}, vTok)).status, 200);
    // 4. re-request -> approve -> remove
    assert.equal((await request(app, 'POST', '/api/v1/vet/facilities/requests', { providerId: longPid }, vTok)).status, 201);
    assert.equal((await request(app, 'POST', `/api/v1/provider/vet-links/${vet.id}/approve`, {}, pTok)).status, 200);
    assert.equal((await request(app, 'POST', `/api/v1/provider/vet-links/${vet.id}/remove`, {}, pTok)).status, 200);

    for (const action of ['vet_link_request', 'vet_link_reject', 'vet_link_approve', 'vet_link_leave', 'vet_link_remove']) {
      const rows = state.auditLogs.filter((a) => a.action === action);
      assert.ok(rows.length >= 1, `Missing audit for ${action}`);
      for (const row of rows) {
        assert.equal(row.targetId, vet.id);
        assert.equal(row.targetId.length, 36);
        // Yêu cầu/duyệt ghi thêm hình thức làm việc (migration 030); các hành động còn lại chỉ có providerId.
        const expected = {
          vet_link_request: { providerId: longPid, workMode: 'shift' },
          vet_link_approve: { providerId: longPid, workMode: 'shift', requestedWorkMode: 'shift' }
        }[action] || { providerId: longPid };
        assert.equal(row.detail, JSON.stringify(expected));
      }
    }
  });
});
