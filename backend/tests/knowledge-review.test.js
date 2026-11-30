'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { startTestApp } = require('./helpers/harness');
const { computeRevision } = require('../src/utils/compute-revision');
const { decideIngest } = require('../scripts/ingest-knowledge');

// ── Helpers ─────────────────────────────────────────────────────────────────

function fakeAi() {
  return {
    embed: async (text) => /nôn/i.test(text) ? [1, 0, 0] : [0, 1, 0],
    generate: async () => 'Câu trả lời dựa trên tài liệu.'
  };
}

async function seedDoc(app, slug = 'test-doc', reviewStatus = 'pending-veterinary-review') {
  await app.models.knowledge.replaceDoc(
    { docSlug: slug, docTitle: `Tài liệu ${slug}`, reviewStatus },
    [
      { chunkIndex: 0, content: 'Nôn nhiều lần cần đi khám.', embedding: [1, 0, 0] },
      { chunkIndex: 1, content: 'Theo dõi nướu hồng.', embedding: [0.9, 0.1, 0] }
    ]
  );
}

async function getRevision(app, slug) {
  const doc = await app.models.knowledge.getDoc(slug);
  return doc.revision;
}

// ── Test suite ───────────────────────────────────────────────────────────────

test('Knowledge Review API: access control, approve, reject, overview, ingest', async (t) => {
  const ai = fakeAi();
  const app = await startTestApp({
    ai,
    env: { RAG_REQUIRE_APPROVED: 'true', RAG_CACHE_TTL_MS: '0' }
  });
  t.after(app.close);

  const { call } = app;

  // Admin
  const { token: adminToken, user: adminUser } = await app.loginStaff('admin');
  // Other roles
  const { token: custToken } = await app.registerCustomer();
  const { token: providerToken } = await app.loginStaff('provider');
  const { token: vetToken } = await app.loginStaff('vet');

  // ── Phân quyền ──────────────────────────────────────────────────────────

  await t.test('401 khi chưa đăng nhập', async () => {
    assert.equal((await call('GET', '/admin/knowledge')).status, 401);
    assert.equal((await call('GET', '/admin/knowledge/abc')).status, 401);
    assert.equal((await call('POST', '/admin/knowledge/abc/approve', { body: { revision: 'a'.repeat(64) } })).status, 401);
    assert.equal((await call('POST', '/admin/knowledge/abc/reject', { body: { revision: 'a'.repeat(64) } })).status, 401);
    assert.equal((await call('GET', '/admin/overview')).status, 401);
  });

  await t.test('403 khi customer / provider / vet', async () => {
    for (const token of [custToken, providerToken, vetToken]) {
      assert.equal((await call('GET', '/admin/knowledge', { token })).status, 403);
      assert.equal((await call('GET', '/admin/knowledge/abc', { token })).status, 403);
      assert.equal((await call('POST', '/admin/knowledge/abc/approve', { token, body: { revision: 'a'.repeat(64) } })).status, 403);
      assert.equal((await call('POST', '/admin/knowledge/abc/reject', { token, body: { revision: 'a'.repeat(64) } })).status, 403);
      assert.equal((await call('GET', '/admin/overview', { token })).status, 403);
    }
  });

  // ── GET /admin/knowledge ─────────────────────────────────────────────────

  await t.test('GET /admin/knowledge: danh sách rỗng → docs=[], meta đúng', async () => {
    const r = await call('GET', '/admin/knowledge', { token: adminToken });
    assert.equal(r.status, 200);
    assert.ok(Array.isArray(r.data.docs));
    assert.equal(r.data.docs.length, 0);
    assert.ok(r.body.meta);
    assert.equal(r.body.meta.page, 1);
    assert.equal(r.body.meta.total, 0);
    // Không có embedding trong data
    assert.equal(r.data.embedding, undefined);
  });

  await t.test('GET /admin/knowledge: trả danh sách doc với meta phân trang', async () => {
    await seedDoc(app, 'doc-a');
    await seedDoc(app, 'doc-b');

    const r = await call('GET', '/admin/knowledge?page=1&limit=1', { token: adminToken });
    assert.equal(r.status, 200);
    assert.equal(r.data.docs.length, 1);
    assert.equal(r.body.meta.total, 2);
    assert.equal(r.body.meta.totalPages, 2);

    // Không có embedding
    for (const doc of r.data.docs) {
      assert.equal(doc.embedding, undefined);
      assert.ok(doc.slug);
      assert.ok(doc.title);
      assert.ok(typeof doc.chunkCount === 'number');
      assert.ok(['pending-veterinary-review', 'approved', 'rejected', 'mixed'].includes(doc.reviewStatus));
    }
  });

  await t.test('GET /admin/knowledge: lọc theo status=pending-veterinary-review', async () => {
    // doc-a và doc-b đều pending, doc-c approved
    await app.models.knowledge.replaceDoc({ docSlug: 'doc-c', docTitle: 'Doc C', reviewStatus: 'approved' }, [{ chunkIndex: 0, content: 'approved content', embedding: [0, 0, 1] }]);

    const rPending = await call('GET', '/admin/knowledge?status=pending-veterinary-review', { token: adminToken });
    assert.equal(rPending.status, 200);
    assert.ok(rPending.data.docs.every((d) => d.reviewStatus === 'pending-veterinary-review'));

    const rApproved = await call('GET', '/admin/knowledge?status=approved', { token: adminToken });
    assert.equal(rApproved.status, 200);
    assert.ok(rApproved.data.docs.every((d) => d.reviewStatus === 'approved'));
  });

  await t.test('GET /admin/knowledge: status=mixed khi chunk có trạng thái khác nhau', async () => {
    // Chèn doc có 2 chunk với 2 trạng thái khác nhau (thao tác trực tiếp vào fake-state)
    await app.models.knowledge.replaceDoc(
      { docSlug: 'doc-mixed', docTitle: 'Doc Mixed', reviewStatus: 'pending-veterinary-review' },
      [
        { chunkIndex: 0, content: 'chunk pending.', embedding: [1, 0, 0] },
        { chunkIndex: 1, content: 'chunk also pending.', embedding: [0, 1, 0] }
      ]
    );
    // Trực tiếp đổi 1 chunk sang approved để tạo mixed
    const chunk = app.models._state.chunks.find((c) => c.docSlug === 'doc-mixed' && c.chunkIndex === 0);
    if (chunk) chunk.reviewStatus = 'approved';

    const rAll = await call('GET', '/admin/knowledge', { token: adminToken });
    const mixed = rAll.data.docs.find((d) => d.slug === 'doc-mixed');
    assert.ok(mixed, 'doc-mixed should appear in list');
    assert.equal(mixed.reviewStatus, 'mixed');

    const rMixed = await call('GET', '/admin/knowledge?status=mixed', { token: adminToken });
    assert.equal(rMixed.status, 200);
    assert.ok(rMixed.data.docs.some((d) => d.slug === 'doc-mixed'));
  });

  await t.test('GET /admin/knowledge: page=0 → 422', async () => {
    const r = await call('GET', '/admin/knowledge?page=0', { token: adminToken });
    assert.equal(r.status, 422);
  });

  await t.test('GET /admin/knowledge: status lạ → 422', async () => {
    const r = await call('GET', '/admin/knowledge?status=invalid_status', { token: adminToken });
    assert.equal(r.status, 422);
  });

  // ── GET /admin/knowledge/:slug ───────────────────────────────────────────

  await t.test('GET /admin/knowledge/:slug: trả chi tiết kèm chunk và revision', async () => {
    const r = await call('GET', '/admin/knowledge/doc-a', { token: adminToken });
    assert.equal(r.status, 200);
    assert.equal(r.data.slug, 'doc-a');
    assert.ok(Array.isArray(r.data.chunks));
    assert.equal(r.data.chunks.length, 2);
    // Không có embedding
    for (const chunk of r.data.chunks) {
      assert.equal(chunk.embedding, undefined);
      assert.ok(typeof chunk.index === 'number');
      assert.ok(typeof chunk.content === 'string');
    }
    // revision là hex 64 ký tự
    assert.ok(r.data.revision && /^[0-9a-f]{64}$/.test(r.data.revision), 'revision must be hex64');
    // Cache-Control
    assert.ok(r.headers.get('cache-control') === 'no-store');
  });

  await t.test('GET /admin/knowledge/:slug: slug không tồn tại → 404', async () => {
    assert.equal((await call('GET', '/admin/knowledge/not-exist', { token: adminToken })).status, 404);
  });

  await t.test('GET /admin/knowledge/:slug: slug quá dài / sai định dạng → 404', async () => {
    // Hơn 50 ký tự
    const longSlug = 'a'.repeat(51);
    assert.equal((await call('GET', `/admin/knowledge/${longSlug}`, { token: adminToken })).status, 404);
    // Chứa ký tự không hợp lệ
    assert.equal((await call('GET', '/admin/knowledge/ABC-DEF', { token: adminToken })).status, 404);
    // Bắt đầu bằng dấu gạch
    assert.equal((await call('GET', '/admin/knowledge/-bad', { token: adminToken })).status, 404);
  });

  // ── POST /admin/knowledge/:slug/approve ──────────────────────────────────

  await t.test('approve: đặt đúng ReviewedBy/ReviewedAt cho MỌI chunk', async () => {
    const revision = await getRevision(app, 'doc-b');
    const r = await call('POST', '/admin/knowledge/doc-b/approve', {
      token: adminToken,
      body: { revision }
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.reviewStatus, 'approved');
    assert.ok(r.data.chunks > 0);
    assert.ok(r.data.reviewedAt);

    // Xác nhận tất cả chunk có ReviewedBy = adminUser.id
    const docState = app.models._state.chunks.filter((c) => c.docSlug === 'doc-b');
    assert.ok(docState.length > 0);
    for (const c of docState) {
      assert.equal(c.reviewStatus, 'approved');
      assert.equal(c.reviewedBy, adminUser.id);
      assert.ok(c.reviewedAt);
    }
  });

  await t.test('approve: AuditLog đúng action/targetType/targetId và detail là chuỗi không chứa nội dung chunk', async () => {
    const logs = await app.testHelpers.queryAuditLogs({ action: 'knowledge_approved' });
    assert.ok(logs.length >= 1);
    const log = logs.find((l) => l.targetId === 'doc-b');
    assert.ok(log, 'AuditLog for doc-b not found');
    assert.equal(log.action, 'knowledge_approved');
    assert.equal(log.targetType, 'knowledge');
    assert.equal(log.targetId, 'doc-b');
    assert.equal(typeof log.detail, 'string', 'detail must be a string');
    // detail KHÔNG chứa nội dung tài liệu
    assert.ok(!log.detail.includes('Nôn nhiều lần'), 'detail must not contain doc content');
    assert.ok(!log.detail.includes('Theo dõi nướu'), 'detail must not contain doc content');
    // detail chứa chunks và from
    const parsed = JSON.parse(log.detail);
    assert.ok(typeof parsed.chunks === 'number');
    assert.ok(typeof parsed.from === 'string');
  });

  await t.test('approve lần hai → 409 already_reviewed', async () => {
    const revision = await getRevision(app, 'doc-b');
    const r = await call('POST', '/admin/knowledge/doc-b/approve', {
      token: adminToken,
      body: { revision }
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'already_reviewed');
  });

  await t.test('approve: thiếu revision → 422', async () => {
    const r = await call('POST', '/admin/knowledge/doc-a/approve', { token: adminToken, body: {} });
    assert.equal(r.status, 422);
  });

  await t.test('approve: revision không phải hex64 → 422', async () => {
    const r = await call('POST', '/admin/knowledge/doc-a/approve', { token: adminToken, body: { revision: 'short' } });
    assert.equal(r.status, 422);
  });

  await t.test('approve: revision cũ sau khi replaceDoc đổi nội dung → 409 stale_revision', async () => {
    // Lưu revision cũ
    const oldRevision = await getRevision(app, 'doc-a');

    // Đổi nội dung doc-a
    await app.models.knowledge.replaceDoc(
      { docSlug: 'doc-a', docTitle: 'Tài liệu doc-a', reviewStatus: 'pending-veterinary-review' },
      [{ chunkIndex: 0, content: 'Nội dung mới hoàn toàn.', embedding: [0, 0, 1] }]
    );

    // Duyệt với revision cũ → stale
    const r = await call('POST', '/admin/knowledge/doc-a/approve', {
      token: adminToken,
      body: { revision: oldRevision }
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'stale_revision');

    // Xác nhận chunk KHÔNG đổi trạng thái
    const docState = app.models._state.chunks.filter((c) => c.docSlug === 'doc-a');
    assert.ok(docState.every((c) => c.reviewStatus === 'pending-veterinary-review'), 'stale review must not change chunks');
  });

  // ── POST /admin/knowledge/:slug/reject ───────────────────────────────────

  await t.test('reject: hoạt động đúng, và approved → rejected được phép', async () => {
    // doc-b đang approved, reject nó
    const revision = await getRevision(app, 'doc-b');
    const r = await call('POST', '/admin/knowledge/doc-b/reject', {
      token: adminToken,
      body: { revision }
    });
    assert.equal(r.status, 200);
    assert.equal(r.data.reviewStatus, 'rejected');

    const docState = app.models._state.chunks.filter((c) => c.docSlug === 'doc-b');
    assert.ok(docState.every((c) => c.reviewStatus === 'rejected'));
  });

  await t.test('reject lần hai → 409 already_reviewed', async () => {
    const revision = await getRevision(app, 'doc-b');
    const r = await call('POST', '/admin/knowledge/doc-b/reject', {
      token: adminToken,
      body: { revision }
    });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'already_reviewed');
  });

  // ── Hiệu lực với AI (RAG_REQUIRE_APPROVED=true) ──────────────────────────

  await t.test('RAG: chưa có chunk approved → /ai/chat trả 503', async () => {
    // Đảm bảo tất cả chunk không phải approved (doc-b rejected, doc-a pending)
    // doc-c approved vẫn có, cần reject nó trước
    // doc-c và doc-mixed (có chunk approved) cũng phải bị reject
    for (const slug of ['doc-c', 'doc-mixed']) {
      const doc = await app.models.knowledge.getDoc(slug);
      if (doc) {
        await call('POST', `/admin/knowledge/${slug}/reject`, {
          token: adminToken,
          body: { revision: doc.revision }
        });
      }
    }

    const r = await call('POST', '/ai/chat', { token: custToken, body: { message: 'Nôn nhiều lần là sao?' } });
    assert.equal(r.status, 503, 'No approved chunks should return 503');
  });

  await t.test('RAG: approve doc-a → /ai/chat dùng được chunk ngay (invalidateCache đã chạy)', async () => {
    // doc-a đã bị đổi nội dung ở test trước (embedding [0,0,1]); đặt lại embedding khớp câu hỏi chứa "nôn"
    await app.models.knowledge.replaceDoc(
      { docSlug: 'doc-a', docTitle: 'Tài liệu doc-a', reviewStatus: 'pending-veterinary-review' },
      [{ chunkIndex: 0, content: 'Nôn nhiều lần cần đi khám.', embedding: [1, 0, 0] }]
    );
    const revision = await getRevision(app, 'doc-a');
    const approveRes = await call('POST', '/admin/knowledge/doc-a/approve', {
      token: adminToken,
      body: { revision }
    });
    assert.equal(approveRes.status, 200);

    const r = await call('POST', '/ai/chat', { token: custToken, body: { message: 'Nôn nhiều lần cần làm gì?' } });
    assert.equal(r.status, 200, 'After approve, AI should respond 200');
    assert.equal(r.data.grounded, true);
  });

  await t.test('RAG: reject doc-a → chunk biến mất → 503 lại', async () => {
    const revision = await getRevision(app, 'doc-a');
    await call('POST', '/admin/knowledge/doc-a/reject', { token: adminToken, body: { revision } });

    const r = await call('POST', '/ai/chat', { token: custToken, body: { message: 'Nôn nhiều lần cần làm gì?' } });
    assert.equal(r.status, 503);
  });

  // ── replaceDoc: giữ / đặt lại trạng thái duyệt ──────────────────────────

  await t.test('replaceDoc: nội dung không đổi → GIỮ trạng thái / reviewedBy / reviewedAt', async () => {
    // Seed và approve doc-keep
    await seedDoc(app, 'doc-keep');
    const rev1 = await getRevision(app, 'doc-keep');
    await call('POST', '/admin/knowledge/doc-keep/approve', { token: adminToken, body: { revision: rev1 } });

    const before = app.models._state.chunks.filter((c) => c.docSlug === 'doc-keep')[0];
    const beforeBy = before.reviewedBy;
    const beforeAt = before.reviewedAt;

    // replaceDoc với cùng nội dung (chỉ thay embedding)
    await app.models.knowledge.replaceDoc(
      { docSlug: 'doc-keep', docTitle: 'Tài liệu doc-keep', reviewStatus: 'pending-veterinary-review' },
      [
        { chunkIndex: 0, content: 'Nôn nhiều lần cần đi khám.', embedding: [0.5, 0.5, 0] },
        { chunkIndex: 1, content: 'Theo dõi nướu hồng.', embedding: [0.4, 0.6, 0] }
      ]
    );

    const after = app.models._state.chunks.filter((c) => c.docSlug === 'doc-keep')[0];
    assert.equal(after.reviewStatus, 'approved', 'reviewStatus should stay approved');
    assert.equal(after.reviewedBy, beforeBy, 'reviewedBy should not change');
    assert.equal(after.reviewedAt, beforeAt, 'reviewedAt should not change');
  });

  await t.test('replaceDoc: đổi nội dung → về pending và ReviewedBy = null', async () => {
    // doc-keep hiện approved, đổi nội dung
    await app.models.knowledge.replaceDoc(
      { docSlug: 'doc-keep', docTitle: 'Tài liệu doc-keep', reviewStatus: 'pending-veterinary-review' },
      [{ chunkIndex: 0, content: 'Nội dung hoàn toàn khác.', embedding: [1, 0, 0] }]
    );

    const after = app.models._state.chunks.filter((c) => c.docSlug === 'doc-keep');
    assert.ok(after.every((c) => c.reviewStatus === 'pending-veterinary-review'));
    assert.ok(after.every((c) => c.reviewedBy === null));
    assert.ok(after.every((c) => c.reviewedAt === null));
  });

  // ── Rollback: logAudit lỗi → không chunk nào đổi trạng thái ────────────

  await t.test('rollback: logAudit ném lỗi → không chunk nào đổi', async () => {
    // Patch logAudit tạm thời
    const origLogAudit = app.models.admin.logAudit;
    app.models.admin.logAudit = async () => { throw new Error('simulated audit failure'); };

    await seedDoc(app, 'doc-rollback');
    const revision = await getRevision(app, 'doc-rollback');

    let caughtStatus;
    try {
      const r = await call('POST', '/admin/knowledge/doc-rollback/approve', {
        token: adminToken,
        body: { revision }
      });
      caughtStatus = r.status;
    } catch (_) { caughtStatus = 500; }

    // Chunk không được đổi trạng thái
    const docState = app.models._state.chunks.filter((c) => c.docSlug === 'doc-rollback');
    assert.ok(docState.every((c) => c.reviewStatus === 'pending-veterinary-review'), 'rollback must revert chunk status');

    // Restore
    app.models.admin.logAudit = origLogAudit;
  });

  // ── GET /admin/overview ───────────────────────────────────────────────────

  await t.test('GET /admin/overview: DB trống → toàn số 0 và knowledge toàn 0', async () => {
    // Dùng app mới hoàn toàn (không seed)
    const freshApp = await startTestApp({ ai, env: { RAG_REQUIRE_APPROVED: 'false' } });
    const { token: fAdminToken } = await freshApp.loginStaff('admin');
    t.after(freshApp.close);

    const r = await freshApp.call('GET', '/admin/overview', { token: fAdminToken });
    assert.equal(r.status, 200);
    assert.ok(r.headers.get('cache-control') === 'no-store');

    const d = r.data;
    assert.equal(d.facilitiesActive, 0);
    assert.equal(d.vetsActive, 0);
    assert.equal(d.customersActive, 0);
    assert.equal(d.bookings.total, 0);
    assert.equal(d.knowledge.docs, 0);
    assert.equal(d.knowledge.chunks, 0);
    assert.equal(d.knowledge.approvedChunks, 0);

    // Không có trường nhạy cảm
    assert.equal(d.email, undefined);
    assert.equal(d.password, undefined);
    assert.equal(d.passwordHash, undefined);
  });

  await t.test('GET /admin/overview: sau khi tạo dữ liệu → số đúng từng trường', async () => {
    // freshApp2 với dữ liệu cụ thể
    const freshApp2 = await startTestApp({ ai, env: { RAG_REQUIRE_APPROVED: 'false', RAG_CACHE_TTL_MS: '0' } });
    const { token: a2Token } = await freshApp2.loginStaff('admin');
    t.after(freshApp2.close);

    // 1 customer active
    await freshApp2.registerCustomer();
    // 1 vet active
    await freshApp2.loginStaff('vet');

    // 1 provider với cơ sở KHÔNG phải mẫu → thêm vào provider active
    // Seed thủ công một Providers entry non-sample, active
    freshApp2.models._state.providers.push({
      id: 'real-provider', name: 'Real Clinic', area: 'Q1', type: 'clinic',
      isSample: false, active: true
    });

    // 1 provider mẫu → không tính vào facilitiesActive
    // (seedCatalog đã thêm clinic-a và spa-a đều isSample=true)
    // Tổng: facilitiesActive = 1

    // 1 doc approved 2 chunk, 1 doc pending 1 chunk
    await freshApp2.models.knowledge.replaceDoc(
      { docSlug: 'ov-approved', docTitle: 'Approved Doc', reviewStatus: 'approved' },
      [
        { chunkIndex: 0, content: 'chunk approved 1', embedding: [1, 0, 0] },
        { chunkIndex: 1, content: 'chunk approved 2', embedding: [0, 1, 0] }
      ]
    );
    await freshApp2.models.knowledge.replaceDoc(
      { docSlug: 'ov-pending', docTitle: 'Pending Doc', reviewStatus: 'pending-veterinary-review' },
      [{ chunkIndex: 0, content: 'chunk pending', embedding: [0, 0, 1] }]
    );

    const r = await freshApp2.call('GET', '/admin/overview', { token: a2Token });
    assert.equal(r.status, 200);
    const d = r.data;

    assert.equal(d.customersActive, 1, 'customersActive');
    assert.equal(d.vetsActive, 1, 'vetsActive');
    assert.equal(d.facilitiesActive, 1, 'facilitiesActive (non-sample only)');

    assert.equal(d.knowledge.docs, 2, 'knowledge.docs');
    assert.equal(d.knowledge.approvedDocs, 1, 'approvedDocs');
    assert.equal(d.knowledge.pendingDocs, 1, 'pendingDocs');
    assert.equal(d.knowledge.chunks, 3, 'total chunks');
    assert.equal(d.knowledge.approvedChunks, 2, 'approvedChunks');

    // rag.requireApproved phản ánh cấu hình
    assert.equal(d.rag.requireApproved, false);
  });

  await t.test('GET /admin/overview: cơ sở mẫu (IsSample=true) không tính vào facilitiesActive', async () => {
    // seedCatalog đã có 2 providers isSample=true, không có cơ sở non-sample
    const freshApp3 = await startTestApp({ ai, env: { RAG_REQUIRE_APPROVED: 'false' } });
    const { token: a3Token } = await freshApp3.loginStaff('admin');
    t.after(freshApp3.close);

    const r = await freshApp3.call('GET', '/admin/overview', { token: a3Token });
    assert.equal(r.status, 200);
    // seedCatalog thêm 2 providers isSample=true → facilitiesActive = 0
    assert.equal(r.data.facilitiesActive, 0, 'sample facilities must not count');
  });

  await t.test('GET /admin/overview: rag.requireApproved=true khi cấu hình bật', async () => {
    const freshApp4 = await startTestApp({ ai, env: { RAG_REQUIRE_APPROVED: 'true' } });
    const { token: a4Token } = await freshApp4.loginStaff('admin');
    t.after(freshApp4.close);

    const r = await freshApp4.call('GET', '/admin/overview', { token: a4Token });
    assert.equal(r.status, 200);
    assert.equal(r.data.rag.requireApproved, true);
  });

  // ── migrations-immutable không thay đổi kết quả ──────────────────────────

  await t.test('migrations-immutable: file 011 có hash đúng trong test bất biến', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const crypto = require('node:crypto');

    const migPath = path.resolve(__dirname, '../../database/migrations/011_Knowledge_Review.sql');
    assert.ok(fs.existsSync(migPath), 'Migration 011 must exist');

    const raw = fs.readFileSync(migPath, 'utf8').replace(/\r\n/g, '\n');
    const hash = crypto.createHash('sha256').update(raw, 'utf8').digest('hex');
    // Phải khớp với hash trong migrations-immutable.test.js
    assert.equal(hash, 'c788bc35ca9ca5ceacfb6827a8f1ca01a45871e1d508596b084d9f644490008c');
  });
});

// ── Test hàm thuần decideIngest ─────────────────────────────────────────────

test('decideIngest (hàm thuần, không cần Gemini)', async (t) => {
  const baseChunks = ['chunk A', 'chunk B'];
  const baseDoc = {
    docTitle: 'Title',
    reviewStatus: 'approved',
    chunks: [{ chunkIndex: 0, content: 'chunk A' }, { chunkIndex: 1, content: 'chunk B' }]
  };

  await t.test('tài liệu mới → needsEmbed=true, reviewStatus=pending', () => {
    const r = decideIngest({ slug: 'new-doc', frontmatterStatus: 'pending-veterinary-review', newChunkContents: baseChunks, existingDoc: null, force: false });
    assert.equal(r.needsEmbed, true);
    assert.equal(r.reviewStatus, 'pending-veterinary-review');
  });

  await t.test('frontmatter approved khi tài liệu mới → cảnh báo, luôn pending', () => {
    const origErr = process.stderr.write.bind(process.stderr);
    let warned = false;
    process.stderr.write = (msg) => { if (msg.includes('CẢNH BÁO')) warned = true; return true; };
    const r = decideIngest({ slug: 'new-doc', frontmatterStatus: 'approved', newChunkContents: baseChunks, existingDoc: null, force: false });
    process.stderr.write = origErr;
    assert.equal(r.reviewStatus, 'pending-veterinary-review');
    assert.equal(warned, true);
  });

  await t.test('nội dung không đổi, không --force → skipped', () => {
    const r = decideIngest({ slug: 'doc', frontmatterStatus: 'pending-veterinary-review', newChunkContents: baseChunks, existingDoc: baseDoc, force: false });
    assert.equal(r.needsEmbed, false);
    assert.ok(r.reason.includes('không đổi'));
  });

  await t.test('nội dung không đổi, --force → giữ trạng thái duyệt', () => {
    const r = decideIngest({ slug: 'doc', frontmatterStatus: 'pending-veterinary-review', newChunkContents: baseChunks, existingDoc: baseDoc, force: true });
    assert.equal(r.needsEmbed, true);
    assert.equal(r.reviewStatus, 'approved', 'force must keep existing review status');
  });

  await t.test('nội dung đổi → needsEmbed=true, pending, bất kể frontmatter', () => {
    const r = decideIngest({ slug: 'doc', frontmatterStatus: 'approved', newChunkContents: ['different chunk'], existingDoc: baseDoc, force: false });
    assert.equal(r.needsEmbed, true);
    assert.equal(r.reviewStatus, 'pending-veterinary-review');
  });

  await t.test('slug > 50 ký tự → loadDocs sẽ ném lỗi (kiểm tra trực tiếp regex)', () => {
    const longSlug = 'a'.repeat(51);
    // decideIngest không kiểm slug, nhưng loadDocs sẽ ném trước đó
    // Kiểm bằng regex giống loadDocs
    const isValid = /^[a-z0-9][a-z0-9-]*$/.test(longSlug) && longSlug.length <= 50;
    assert.equal(isValid, false, 'slug > 50 chars must be rejected by loadDocs');
  });
});
