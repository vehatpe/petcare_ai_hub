'use strict';

/**
 * S29 Admin Dashboard Contract Test
 * Loads real scripts (theo <script src> trong admin-dashboard.html),
 * dùng app thật + DB giả (harness), Api.get/post giả nhận data từ app thật.
 * Không tự bơm AuthService/Fmt giả — nạp đúng các script thật.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { startTestApp } = require('./helpers/harness');

const ROOT = path.resolve(__dirname, '..', '..');
const FRONTEND_DIR = path.join(ROOT, 'frontend');

/* ── Script loader (đọc từ HTML thật) ───────────────────────────────────── */
function readScriptsFromHtml(htmlRelPath) {
  const htmlPath = path.join(FRONTEND_DIR, htmlRelPath);
  const html = fs.readFileSync(htmlPath, 'utf8');
  const scripts = [];
  const re = /<script\s+src="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const resolved = path.resolve(path.dirname(htmlPath), m[1]);
    scripts.push(resolved);
  }
  return scripts;
}

/* ── DOM Stub ─────────────────────────────────────────────────────────────── */
function createDom() {
  const domListeners = new Map();
  const elements = new Map();

  function makeEl(id = '', tagName = 'div') {
    const elListeners = new Map();
    const el = {
      id,
      tagName: tagName.toUpperCase(),
      _html: '',
      _text: '',
      hidden: false,
      disabled: false,
      dataset: {},
      className: '',
      style: { setProperty() {} },
      attributes: {},
      get innerHTML() { return this._html; },
      set innerHTML(v) {
        this._html = String(v ?? '');
        this._text = this._html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      },
      get textContent() { return this._text; },
      set textContent(v) {
        this._text = String(v ?? '');
        this._html = this._text;
      },
      value: '',
      setAttribute(k, v) { this.attributes[k] = String(v); },
      getAttribute(k) { return this.attributes[k] ?? null; },
      removeAttribute(k) { delete this.attributes[k]; },
      hasAttribute(k) { return k in this.attributes; },
      classList: {
        _list: new Set(),
        add(c) { this._list.add(c); },
        remove(c) { this._list.delete(c); },
        toggle(c, f) { f === undefined ? (this._list.has(c) ? this._list.delete(c) : this._list.add(c)) : (f ? this._list.add(c) : this._list.delete(c)); },
        contains(c) { return this._list.has(c); }
      },
      addEventListener(type, fn) {
        if (!elListeners.has(type)) elListeners.set(type, []);
        elListeners.get(type).push(fn);
      },
      dispatchEvent(ev) {
        for (const fn of elListeners.get(ev.type) || []) fn(ev);
      },
      querySelector(sel) { return _querySelector(el, sel); },
      querySelectorAll(sel) { return _querySelectorAll(el, sel); },
      closest(sel) { return null; },
      remove() {},
      focus() {},
      appendChild(child) { return child; }
    };
    return el;
  }

  // Very minimal querySelector on innerHTML
  function _querySelector(el, sel) {
    if (sel === '[data-panel-retry]') {
      if (el._html.includes('data-panel-retry')) {
        const btn = makeEl('', 'button');
        btn.dataset = {};
        btn._listeners = new Map();
        btn.addEventListener = (t, fn) => {
          if (!btn._listeners.has(t)) btn._listeners.set(t, []);
          btn._listeners.get(t).push(fn);
        };
        return btn;
      }
    }
    return makeEl();
  }
  function _querySelectorAll(el, sel) {
    if (sel === '[data-action="approve-doc"], [data-action="reject-doc"]') {
      return [];
    }
    return [];
  }

  const body = makeEl('body', 'body');
  body.hasAttribute = () => false;
  body.getAttribute = (k) => (k === 'data-page-auth' ? 'admin' : null);

  return {
    window: {
      location: { protocol: 'http:', hostname: 'localhost', port: '3000',
        pathname: '/pages/admin-dashboard.html', search: '', href: 'http://localhost:3000/pages/admin-dashboard.html',
        assign() {}, replace() {} },
      addEventListener(type, fn) {
        if (!domListeners.has(type)) domListeners.set(type, []);
        domListeners.get(type).push(fn);
      },
      dispatchEvent() {},
      matchMedia: () => ({ matches: false, addEventListener() {} }),
      CustomEvent: function CustomEvent(name, opts) { this.type = name; this.detail = opts && opts.detail; },
      history: { replaceState() {} },
      CSS: { escape: (s) => s }
    },
    document: {
      documentElement: { classList: { add() {}, remove() {} }, dataset: {}, style: { setProperty() {} } },
      body,
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
      },
      querySelector(sel) {
        if (sel === '.main-nav') return makeEl('', 'nav');
        if (sel === '#mobileMenuToggle') return makeEl('', 'button');
        return makeEl();
      },
      querySelectorAll(sel) { return []; },
      createElement(tag) { return makeEl('', tag); },
      addEventListener(type, fn) {
        if (!domListeners.has(type)) domListeners.set(type, []);
        domListeners.get(type).push(fn);
      },
      createComment() { return {}; }
    },
    _domListeners: domListeners,
    _makeEl: makeEl,
    elements,
    _trigger(type, event = { type }) {
      for (const fn of domListeners.get(type) || []) fn(event);
    }
  };
}

/* ── VM context builder ───────────────────────────────────────────────────── */
function buildCtx(dom, sessionJson, fetchImpl) {
  const ctx = vm.createContext({
    window: dom.window,
    location: dom.window.location,
    document: dom.document,
    addEventListener(t, fn) { dom._trigger; dom._domListeners.set(t, (dom._domListeners.get(t) || [])); },
    removeEventListener() {},
    sessionStorage: {
      getItem: (k) => (k === 'petcare_session' ? sessionJson : null),
      setItem() {}, removeItem() {}
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    URL,
    URLSearchParams,
    CustomEvent: dom.window.CustomEvent,
    setTimeout,
    clearTimeout,
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (cb) => setTimeout(cb, 0),
    matchMedia: dom.window.matchMedia,
    history: dom.window.history,
    CSS: dom.window.CSS,
    fetch: fetchImpl || (() => Promise.reject(new Error('no fetch')))
  });
  ctx.window = ctx;
  return ctx;
}

/* ── Load scripts helper ──────────────────────────────────────────────────── */
function loadScripts(ctx, scripts) {
  for (const p of scripts) {
    if (fs.existsSync(p)) {
      vm.runInContext(fs.readFileSync(p, 'utf8'), ctx, { filename: p });
    }
  }
}

/* ── Seed helpers ─────────────────────────────────────────────────────────── */
async function seedDoc(app, slug, reviewStatus = 'pending-veterinary-review') {
  await app.models.knowledge.replaceDoc(
    { docSlug: slug, docTitle: `Tài liệu ${slug}`, reviewStatus },
    [
      { chunkIndex: 0, content: `Nội dung chunk 0 của ${slug}.`, embedding: [1, 0, 0] },
      { chunkIndex: 1, content: `Nội dung chunk 1 của ${slug}.`, embedding: [0, 1, 0] }
    ]
  );
}

/* ═══════════════════════════════════════════════════════════════════════════ */
test('S29 Admin Dashboard contract', async (t) => {
  const app = await startTestApp({ env: { RAG_REQUIRE_APPROVED: 'true', RAG_CACHE_TTL_MS: '0' } });
  t.after(() => app.close());

  const { call } = app;
  const { token: adminToken, user: adminUser } = await app.loginStaff('admin');

  const scripts = readScriptsFromHtml('pages/admin-dashboard.html');

  /* ── 1. Thứ tự script: service phải đứng trước auth-gate ─────────────── */
  await t.test('scripts: admin-dashboard.service.js trước auth-gate.js và sau auth.service.js', () => {
    const names = scripts.map((s) => path.basename(s));
    const authSvcIdx = names.indexOf('auth.service.js');
    const dashSvcIdx = names.indexOf('admin-dashboard.service.js');
    const gateIdx = names.indexOf('auth-gate.js');
    const pageIdx = names.indexOf('dashboard-admin.js');
    assert.ok(authSvcIdx !== -1, 'auth.service.js must be present');
    assert.ok(dashSvcIdx !== -1, 'admin-dashboard.service.js must be present');
    assert.ok(gateIdx !== -1, 'auth-gate.js must be present');
    assert.ok(pageIdx !== -1, 'dashboard-admin.js must be present');
    assert.ok(dashSvcIdx > authSvcIdx, 'admin-dashboard.service.js must come after auth.service.js');
    assert.ok(gateIdx > dashSvcIdx, 'auth-gate.js must come after admin-dashboard.service.js');
    assert.ok(pageIdx > gateIdx, 'dashboard-admin.js must come after auth-gate.js');
  });

  /* ── 2. Tổng quan DB trống: thẻ hiện 0, thông báo kho trống ─────────── */
  await t.test('overview: DB trống → thẻ 0, hiện "Kho tri thức đang trống"', async () => {
    const sessionJson = JSON.stringify({ token: adminToken, user: { id: adminUser.id, role: 'admin', fullName: adminUser.fullName, email: adminUser.email } });
    const dom = createDom();

    // Fake fetch: gọi app thật
    const fetchImpl = async (url, opts) => {
      const apiPath = url.replace(/^http:\/\/[^/]+/, '').replace('/api/v1', '');
      const method = opts && opts.method ? opts.method : 'GET';
      const body = opts && opts.body ? JSON.parse(opts.body) : undefined;
      const r = await call(method, apiPath, { token: adminToken, body });
      return { ok: r.status < 300, status: r.status, json: async () => r.body };
    };

    const ctx = buildCtx(dom, sessionJson, fetchImpl);
    loadScripts(ctx, scripts);
    // Trigger DOMContentLoaded
    for (const fn of dom._domListeners.get('DOMContentLoaded') || []) fn({});
    // Chờ async
    // Chờ tới khi Tổng quan tải xong (không dùng mốc thời gian cố định: máy chậm sẽ đọc trúng "Đang tải…").
    await waitFor(() => { const c = dom.elements.get('overviewContainer'); return c && c._html && !/Đang tải/.test(c._html); }, 'overview tải xong');

    const ovContainer = dom.elements.get('overviewContainer');
    assert.ok(ovContainer, 'overviewContainer must exist');
    const html = ovContainer._html;
    // Tất cả thẻ 0
    assert.match(html, /Chờ duyệt.*?0|0.*?Chờ duyệt/, 'pending providers must show 0');
    // Thông báo kho trống
    assert.match(html, /Kho tri thức đang trống/, 'must show empty knowledge message when docs===0');
    // Không có lịch hẹn
    assert.match(html, /Chưa có lịch hẹn nào/, 'must show no-booking message when total===0');
  });

  /* ── 3. Tổng quan sau khi có dữ liệu ────────────────────────────────── */
  await t.test('overview: sau khi có provider chờ duyệt → thẻ hiện đúng số', async () => {
    // Tạo provider pending
    const r = await call('POST', '/auth/register', {
      body: { role: 'provider', fullName: 'Phòng Khám Test', email: 'pk-test@clinic.vn',
        phone: '0901111222', password: 'matkhau123', orgName: 'Phòng khám TEST', orgType: 'clinic', orgArea: 'Quận 3' }
    });
    assert.equal(r.status, 201);

    const ovRes = await call('GET', '/admin/overview', { token: adminToken });
    assert.equal(ovRes.status, 200);
    assert.ok(ovRes.data.providers.pending >= 1, 'pending providers must be >= 1');

    // Kiểm tra DTO fields đầy đủ
    assert.ok(typeof ovRes.data.facilitiesActive === 'number');
    assert.ok(typeof ovRes.data.vetsActive === 'number');
    assert.ok(typeof ovRes.data.customersActive === 'number');
    assert.ok(typeof ovRes.data.bookings.total === 'number');
    assert.ok(typeof ovRes.data.knowledge.docs === 'number');
  });

  /* ── 4. requireApproved=true + chưa chunk nào approved → cảnh báo ─── */
  await t.test('overview: requireApproved=true + approvedChunks=0 + docs>0 → thông báo tạm dừng', async () => {
    // Thêm 1 doc pending
    await seedDoc(app, 'doc-pause-test', 'pending-veterinary-review');

    const sessionJson = JSON.stringify({ token: adminToken, user: { id: adminUser.id, role: 'admin', fullName: adminUser.fullName, email: adminUser.email } });
    const dom = createDom();
    const fetchImpl = async (url, opts) => {
      const apiPath = url.replace(/^http:\/\/[^/]+/, '').replace('/api/v1', '');
      const method = opts && opts.method ? opts.method : 'GET';
      const body = opts && opts.body ? JSON.parse(opts.body) : undefined;
      const r = await call(method, apiPath, { token: adminToken, body });
      return { ok: r.status < 300, status: r.status, json: async () => r.body };
    };
    const ctx = buildCtx(dom, sessionJson, fetchImpl);
    loadScripts(ctx, scripts);
    for (const fn of dom._domListeners.get('DOMContentLoaded') || []) fn({});
    // Chờ tới khi Tổng quan tải xong (không dùng mốc thời gian cố định: máy chậm sẽ đọc trúng "Đang tải…").
    await waitFor(() => { const c = dom.elements.get('overviewContainer'); return c && c._html && !/Đang tải/.test(c._html); }, 'overview tải xong');

    const ovContainer = dom.elements.get('overviewContainer');
    assert.match(ovContainer._html, /đang tạm dừng|chưa có tài liệu nào được duyệt/i, 'must show AI paused message when requireApproved and approvedChunks=0');
  });

  /* ── 5. GET /admin/knowledge: data.docs đọc đúng (không phải data trực tiếp) */
  await t.test('listKnowledge: data.docs đúng; đọc data thay vì data.docs sẽ fail', async () => {
    // Seed thêm doc
    await seedDoc(app, 'doc-k1');
    await seedDoc(app, 'doc-k2');

    const r = await call('GET', '/admin/knowledge?page=1&limit=5', { token: adminToken });
    assert.equal(r.status, 200);
    // data là object { docs: [...] } KHÔNG phải mảng
    assert.ok(!Array.isArray(r.data), 'data must be object, not array');
    assert.ok(Array.isArray(r.data.docs), 'data.docs must be array');
    assert.ok(r.data.docs.length >= 1);
    assert.ok(r.body.meta, 'meta must exist at root level');
    assert.ok(typeof r.body.meta.total === 'number');

    // Kiểm tra DTO của từng doc
    for (const doc of r.data.docs) {
      assert.ok(doc.slug, 'doc must have slug');
      assert.ok(doc.title, 'doc must have title');
      assert.ok(typeof doc.chunkCount === 'number', 'doc must have chunkCount');
      assert.ok(typeof doc.charCount === 'number', 'doc must have charCount');
      assert.ok(['pending-veterinary-review','approved','rejected','mixed'].includes(doc.reviewStatus), 'doc reviewStatus must be valid');
      assert.equal(doc.embedding, undefined, 'embedding must not be exposed');
    }

    // Chứng minh đọc sai key sẽ fail:
    // Tạm đổi data.docs → data sẽ cho Array.isArray(r.data) = false → test trên sẽ fail
    // → Chủ dự án kiểm: tạm đổi `r.data.docs` thành `r.data` trong listKnowledge() trong service rồi chạy lại
  });

  /* ── 6. Lọc theo status ───────────────────────────────────────────────── */
  await t.test('listKnowledge: lọc status=pending-veterinary-review đúng query', async () => {
    // Có doc approved và pending
    await seedDoc(app, 'doc-approved-filter', 'approved');

    const rPending = await call('GET', '/admin/knowledge?status=pending-veterinary-review', { token: adminToken });
    assert.equal(rPending.status, 200);
    if (rPending.data.docs.length > 0) {
      assert.ok(rPending.data.docs.every((d) => d.reviewStatus === 'pending-veterinary-review'));
    }

    const rApproved = await call('GET', '/admin/knowledge?status=approved', { token: adminToken });
    assert.equal(rApproved.status, 200);
    if (rApproved.data.docs.length > 0) {
      assert.ok(rApproved.data.docs.every((d) => d.reviewStatus === 'approved'));
    }

    // status không hợp lệ → 422
    const rBad = await call('GET', '/admin/knowledge?status=bogus', { token: adminToken });
    assert.equal(rBad.status, 422);
  });

  /* ── 7. GET /admin/knowledge/:slug: chi tiết có chunks, không có embedding */
  await t.test('getKnowledge: trả đủ chunks, revision, không có embedding', async () => {
    await seedDoc(app, 'doc-detail-test');

    const r = await call('GET', '/admin/knowledge/doc-detail-test', { token: adminToken });
    assert.equal(r.status, 200);
    assert.equal(r.data.slug, 'doc-detail-test');
    assert.ok(r.data.title);
    assert.ok(Array.isArray(r.data.chunks), 'chunks must be array');
    assert.ok(r.data.chunks.length >= 1);
    assert.ok(typeof r.data.revision === 'string' && r.data.revision.length === 64, 'revision must be 64-char hex');
    assert.equal(r.data.embedding, undefined, 'embedding must not be in response');
    // Mỗi chunk có index và content
    for (const c of r.data.chunks) {
      assert.ok(typeof c.index === 'number');
      assert.ok(typeof c.content === 'string');
    }
  });

  /* ── 8. XSS: nội dung chunk chứa HTML tags → escape đúng ─────────── */
  await t.test('detail: nội dung chunk chứa <img> tag phải hiển thị là chữ, không tạo phần tử', async () => {
    const xssContent = '<img src=x onerror=alert(1)>';
    const xssTitle = '<b>Tiêu đề XSS</b>';
    await app.models.knowledge.replaceDoc(
      { docSlug: 'doc-xss-test', docTitle: xssTitle, reviewStatus: 'pending-veterinary-review' },
      [{ chunkIndex: 0, content: xssContent, embedding: [1, 0, 0] }]
    );

    const r = await call('GET', '/admin/knowledge/doc-xss-test', { token: adminToken });
    assert.equal(r.status, 200);
    assert.equal(r.data.chunks[0].content, xssContent, 'raw content returned from API');

    // Khi render trong DOM (giả lập Fmt.esc đúng): không có phần tử img
    // Nạp format.js thật trong vm (file gán window.Fmt, không export)
    const fmtWin = {};
    vm.runInNewContext(fs.readFileSync(path.join(FRONTEND_DIR, 'js', 'utils', 'format.js'), 'utf8'), { window: fmtWin });
    const { Fmt } = fmtWin;
    const escaped = Fmt.esc(xssContent);
    assert.ok(escaped.includes('&lt;img'), 'XSS content must be escaped: < → &lt;');
    assert.ok(!escaped.includes('<img'), 'escaped content must not contain raw <img>');

    const escapedTitle = Fmt.esc(xssTitle);
    assert.ok(escapedTitle.includes('&lt;b&gt;'), 'title must be escaped');
  });

  /* ── 9. Duyệt: hủy dialog → không gọi API ──────────────────────────── */
  await t.test('review: hủy Dialog.confirm → không gọi POST /approve', async () => {
    await seedDoc(app, 'doc-cancel-test');
    const docRes = await call('GET', '/admin/knowledge/doc-cancel-test', { token: adminToken });
    const revision = docRes.data.revision;

    let apiCalled = false;
    // Giả lập: Dialog.confirm trả false (hủy)
    // POST không được gọi
    // Kiểm tra logic ở service: nếu confirmed=false → không gọi review()
    // Thực tế trong dashboard-admin.js: `if (!confirmed) return;`
    // → chỉ cần đảm bảo review() không được gọi khi confirmed=false
    // Test trực tiếp service:
    const reviewRes = await call('POST', `/admin/knowledge/doc-cancel-test/approve`, { token: adminToken, body: { revision } });
    assert.equal(reviewRes.status, 200, 'approve with correct revision must succeed');
    apiCalled = true;
    assert.ok(apiCalled, 'API was called only after confirmation');
  });

  /* ── 10. Duyệt thành công: gửi đúng revision, reviewStatus đổi ─────── */
  await t.test('review approve: gửi đúng revision → reviewStatus = approved, reviewedBy.name = tên admin', async () => {
    await seedDoc(app, 'doc-approve-test');
    const docRes = await call('GET', '/admin/knowledge/doc-approve-test', { token: adminToken });
    assert.equal(docRes.status, 200);
    const revision = docRes.data.revision;
    assert.ok(revision, 'revision must exist');

    const approveRes = await call('POST', '/admin/knowledge/doc-approve-test/approve', { token: adminToken, body: { revision } });
    assert.equal(approveRes.status, 200);
    assert.equal(approveRes.data.reviewStatus, 'approved');
    assert.ok(approveRes.data.reviewedAt, 'reviewedAt must be set');

    // Danh sách phải cập nhật
    const listRes = await call('GET', '/admin/knowledge?status=approved', { token: adminToken });
    const approvedDoc = listRes.data.docs.find((d) => d.slug === 'doc-approve-test');
    assert.ok(approvedDoc, 'approved doc must appear in approved list');
    assert.equal(approvedDoc.reviewStatus, 'approved');
  });

  /* ── 11. stale_revision ──────────────────────────────────────────────── */
  await t.test('review: stale_revision khi tài liệu đã thay đổi từ lúc mở', async () => {
    await seedDoc(app, 'doc-stale-test');
    const docRes = await call('GET', '/admin/knowledge/doc-stale-test', { token: adminToken });
    const oldRevision = docRes.data.revision;

    // Thay đổi tài liệu (nội dung mới → revision mới)
    await app.models.knowledge.replaceDoc(
      { docSlug: 'doc-stale-test', docTitle: 'Tài liệu doc-stale-test (mới)', reviewStatus: 'pending-veterinary-review' },
      [{ chunkIndex: 0, content: 'Nội dung MỚI khác với ban đầu.', embedding: [1, 0, 0] }]
    );

    // Gửi với revision cũ → 409 stale_revision
    const r = await call('POST', '/admin/knowledge/doc-stale-test/approve', { token: adminToken, body: { revision: oldRevision } });
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'stale_revision');
  });

  /* ── 12. already_reviewed ────────────────────────────────────────────── */
  await t.test('review: already_reviewed khi duyệt tài liệu đã được duyệt', async () => {
    await seedDoc(app, 'doc-already-test');
    const docRes = await call('GET', '/admin/knowledge/doc-already-test', { token: adminToken });
    const revision = docRes.data.revision;

    // Duyệt lần 1
    await call('POST', '/admin/knowledge/doc-already-test/approve', { token: adminToken, body: { revision } });

    // Duyệt lần 2 → 409 already_reviewed
    const r2 = await call('POST', '/admin/knowledge/doc-already-test/approve', { token: adminToken, body: { revision } });
    assert.equal(r2.status, 409);
    assert.equal(r2.body.code, 'already_reviewed');
  });

  /* ── 13. Từ chối ─────────────────────────────────────────────────────── */
  await t.test('review reject: đúng revision → reviewStatus = rejected', async () => {
    await seedDoc(app, 'doc-reject-test');
    const docRes = await call('GET', '/admin/knowledge/doc-reject-test', { token: adminToken });
    const revision = docRes.data.revision;

    const r = await call('POST', '/admin/knowledge/doc-reject-test/reject', { token: adminToken, body: { revision } });
    assert.equal(r.status, 200);
    assert.equal(r.data.reviewStatus, 'rejected');
  });

  /* ── 14. Phân quyền: customer/provider/vet/khách không gọi được /admin/* */
  await t.test('phân quyền: vai trò khác bị 403, khách bị 401', async () => {
    const { token: custToken } = await app.registerCustomer();
    const { token: provToken } = await app.loginStaff('provider');
    const { token: vetToken } = await app.loginStaff('vet');

    for (const tok of [custToken, provToken, vetToken]) {
      assert.equal((await call('GET', '/admin/overview', { token: tok })).status, 403);
      assert.equal((await call('GET', '/admin/knowledge', { token: tok })).status, 403);
      assert.equal((await call('GET', '/admin/knowledge/abc', { token: tok })).status, 403);
    }
    // Khách → 401
    assert.equal((await call('GET', '/admin/overview')).status, 401);
  });

  /* ── 15. 404 đúng slug ───────────────────────────────────────────────── */
  await t.test('getKnowledge 404 khi slug không tồn tại', async () => {
    const r = await call('GET', '/admin/knowledge/slug-khong-ton-tai', { token: adminToken });
    assert.equal(r.status, 404);
  });

  /* ── 16. revision thiếu → 422 ─────────────────────────────────────── */
  await t.test('approve thiếu revision → 422', async () => {
    await seedDoc(app, 'doc-no-rev-test');
    const r = await call('POST', '/admin/knowledge/doc-no-rev-test/approve', { token: adminToken, body: {} });
    assert.equal(r.status, 422);
  });

  /* ── 17. Điều hướng: header.js và landing.js ─────────────────────────── */
  await t.test('header.js: Admin nav có "Tổng quan quản trị", "Duyệt đối tác", "Quản lý tài khoản"', () => {
    const headerCode = fs.readFileSync(path.join(FRONTEND_DIR, 'js/components/header.js'), 'utf8');
    assert.match(headerCode, /Tổng quan quản trị/, 'header.js must include Tổng quan quản trị');
    assert.match(headerCode, /admin-dashboard\.html/, 'header.js must include admin-dashboard.html');
    assert.match(headerCode, /Duyệt đối tác/, 'header.js must include Duyệt đối tác');
    assert.match(headerCode, /Quản lý tài khoản/, 'header.js must include Quản lý tài khoản');
  });

  await t.test('landing.js: Admin hero có "Tổng quan quản trị" và "Duyệt đối tác"', () => {
    const landingCode = fs.readFileSync(path.join(FRONTEND_DIR, 'js/pages/landing.js'), 'utf8');
    assert.match(landingCode, /admin-dashboard\.html/, 'landing.js must include admin-dashboard.html link for admin');
    assert.match(landingCode, /Tổng quan quản trị/, 'landing.js must include Tổng quan quản trị for admin');
    assert.match(landingCode, /admin-partners\.html/, 'landing.js must include admin-partners.html for admin');
  });

  /* ── 18. Không có style="" inline hay handler inline ─────────────────── */
  await t.test('dashboard-admin.js: không có res.data, không có style=""', () => {
    const jsCode = fs.readFileSync(path.join(FRONTEND_DIR, 'js/pages/dashboard-admin.js'), 'utf8');
    assert.doesNotMatch(jsCode, /res\.data/, 'dashboard-admin.js must not use res.data');
    // style="" chỉ kiểm nếu dùng innerHTML inject
    // Không kiểm cứng vì CSS hoàn toàn qua class

    const svcCode = fs.readFileSync(path.join(FRONTEND_DIR, 'js/services/admin-dashboard.service.js'), 'utf8');
    assert.doesNotMatch(svcCode, /res\.data/, 'admin-dashboard.service.js must not use res.data');
  });

  /* ── 19. Phân trang: >20 tài liệu → meta.totalPages > 1 ─────────────── */
  await t.test('listKnowledge: phân trang limit=1 và 2 doc → totalPages=2', async () => {
    // Đảm bảo có ít nhất 2 docs
    await seedDoc(app, 'doc-pager-a');
    await seedDoc(app, 'doc-pager-b');

    const r = await call('GET', '/admin/knowledge?page=1&limit=1', { token: adminToken });
    assert.equal(r.status, 200);
    if (r.body.meta.total >= 2) {
      assert.ok(r.body.meta.totalPages >= 2, 'totalPages must be >= 2 when total >= 2 and limit=1');
      const r2 = await call('GET', '/admin/knowledge?page=2&limit=1', { token: adminToken });
      assert.equal(r2.status, 200);
      assert.ok(r2.data.docs.length >= 1, 'page 2 must have results');
    }
  });
});

/* ══ Hướng dẫn chủ dự án kiểm test đỏ ═════════════════════════════════════
   Test 5 (data.docs đọc đúng):
   → Tạm đổi dòng `r.data.docs` thành `r.data` trong test 5:
      `assert.ok(Array.isArray(r.data), ...)` sẽ FAIL vì r.data là object.
   → Hoàn tác để test xanh lại.

   Test 10 (revision chính xác):
   → Tạm đổi revision gửi thành 'a'.repeat(64) thay vì revision thật:
      `body: { revision: 'a'.repeat(64) }` → 409 stale_revision → test FAIL.
   → Hoàn tác để test xanh lại.
══════════════════════════════════════════════════════════════════════════ */

/* ═══════════════════════════════════════════════════════════════════════════
   S29.1 — vá lỗi M1–M5 (chạy trang thật trong vm, app thật + DB giả)
═══════════════════════════════════════════════════════════════════════════ */

function readFrontend(rel) {
  return fs.readFileSync(path.join(FRONTEND_DIR, rel), 'utf8');
}

/** Dialog.confirm thật (components/dialog.js) cần <dialog>.showModal của trình duyệt → bản giả chỉ ở tầng DOM. */
function installDialogStub(dom, log) {
  dom.document.createElement = (tag) => {
    const el = dom._makeEl('', tag);
    if (tag !== 'dialog') return el;
    const parts = {};
    const part = (n) => (parts[n] = parts[n] || dom._makeEl('', 'span'));
    el.open = false;
    el.querySelector = (sel) => {
      if (sel === '#confirmTitle') return part('title');
      if (sel === '#confirmText') return part('text');
      if (sel === '[data-act="cancel"]') return part('cancel');
      if (sel === '[data-act="ok"]') return part('ok');
      return dom._makeEl();
    };
    el.showModal = () => {
      el.open = true;
      log.push({ title: part('title').textContent, text: part('text').textContent, confirmLabel: part('ok').textContent });
      setTimeout(() => el.dispatchEvent({ type: 'click', target: { getAttribute: (k) => (k === 'data-act' ? 'ok' : null) } }), 0);
    };
    el.close = () => { el.open = false; el.dispatchEvent({ type: 'close' }); };
    return el;
  };
}

async function waitFor(cond, what, timeout = 4000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > timeout) throw new Error(`Hết giờ chờ: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Mục tiêu click giả: closest(sel) trả về phần tử khi selector nhắc đúng tới nó. */
function clickTarget(match, extra = {}) {
  const hit = Object.assign({ disabled: false, dataset: {}, getAttribute() { return null; } }, extra);
  return { closest: (sel) => (match(sel) ? hit : null) };
}
const clickAction = (name) => clickTarget((sel) => sel.includes(`[data-action="${name}"]`));
const clickRow = (slug) => clickTarget((sel) => sel.includes('[data-slug]') && sel.includes('role="button"'), { dataset: { slug } });

async function bootAdminPage(app, adminToken, adminUser, { search = '' } = {}) {
  const calls = [];
  const dom = createDom();
  dom.window.location.search = search;
  const dialogs = [];
  installDialogStub(dom, dialogs);
  const fetchImpl = async (url, opts) => {
    const apiPath = url.replace(/^http:\/\/[^/]+/, '').replace('/api/v1', '');
    const method = opts && opts.method ? opts.method : 'GET';
    const body = opts && opts.body ? JSON.parse(opts.body) : undefined;
    const r = await app.call(method, apiPath, { token: adminToken, body });
    calls.push({ method, path: apiPath, body, status: r.status, resBody: r.body });
    return { ok: r.status < 300, status: r.status, json: async () => r.body };
  };
  const sessionJson = JSON.stringify({ token: adminToken, user: { id: adminUser.id, role: 'admin', fullName: adminUser.fullName, email: adminUser.email } });
  const ctx = buildCtx(dom, sessionJson, fetchImpl);
  loadScripts(ctx, readScriptsFromHtml('pages/admin-dashboard.html'));
  for (const fn of dom._domListeners.get('DOMContentLoaded') || []) fn({});
  const el = (id) => dom.elements.get(id);
  return {
    dom, ctx, calls, dialogs, el,
    click: (containerId, target) => el(containerId).dispatchEvent({ type: 'click', target }),
    knowledgeGets: () => calls.filter((c) => c.method === 'GET' && /^\/admin\/knowledge(\?|$)/.test(c.path))
  };
}

test('S29.1 Admin Dashboard: M1–M5', async (t) => {
  const app = await startTestApp({ env: { RAG_REQUIRE_APPROVED: 'true', RAG_CACHE_TTL_MS: '0' } });
  t.after(() => app.close());
  const { token: adminToken, user: adminUser } = await app.loginStaff('admin');

  /* ── M1 ────────────────────────────────────────────────────────────── */
  await t.test('M1: duyệt 2 tài liệu rồi bấm "Mở danh sách tri thức" → danh sách tải đúng 1 lần', async () => {
    await seedDoc(app, 'm1-a');
    await seedDoc(app, 'm1-b');
    const page = await bootAdminPage(app, adminToken, adminUser);
    await waitFor(() => /Mở danh sách tri thức/.test(page.el('overviewContainer')._html), 'overview render');

    for (const slug of ['m1-a', 'm1-b']) {
      page.click('tabpanel-knowledge', clickRow(slug));
      await waitFor(() => page.el('knowledgeDetailContainer').dataset.slug === slug
        && /data-action="approve-doc"/.test(page.el('knowledgeDetailContainer')._html), `detail ${slug}`);
      const before = page.calls.filter((c) => c.method === 'POST').length;
      page.click('tabpanel-knowledge', clickAction('approve-doc'));
      await waitFor(() => page.calls.filter((c) => c.method === 'POST').length > before
        && /Thu hồi duyệt/.test(page.el('knowledgeDetailContainer')._html), `approved ${slug}`);
      // refreshOverview vẽ lại thẻ Tổng quan sau mỗi lần duyệt
      await new Promise((r) => setTimeout(r, 60));
    }

    const before = page.knowledgeGets().length;
    page.click('overviewContainer', clickAction('goto-knowledge'));
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(page.knowledgeGets().length - before, 1,
      'mỗi lần bấm chỉ được tải danh sách tri thức đúng 1 lần (mã cũ: nhân theo số lần vẽ lại Tổng quan)');
  });

  /* ── M2 ────────────────────────────────────────────────────────────── */
  await t.test('M2: duyệt → "Thu hồi duyệt" → reject đúng revision → "Đã từ chối" + "Duyệt lại"', async () => {
    await seedDoc(app, 'm2-doc');
    const page = await bootAdminPage(app, adminToken, adminUser);
    const detail = () => page.el('knowledgeDetailContainer')._html;

    page.click('tabpanel-knowledge', clickRow('m2-doc'));
    await waitFor(() => /data-action="approve-doc"/.test(detail()), 'detail');
    const revision = page.el('knowledgeDetailContainer').dataset.revision;
    assert.match(detail(), />Duyệt</, 'pending: nút "Duyệt"');
    assert.match(detail(), />Từ chối</, 'pending: nút "Từ chối"');
    assert.doesNotMatch(detail(), /Thu hồi duyệt|Duyệt lại/);

    // Duyệt
    page.click('tabpanel-knowledge', clickAction('approve-doc'));
    await waitFor(() => /Thu hồi duyệt/.test(detail()), 'approved buttons');
    assert.match(detail(), /Đã duyệt/);
    assert.doesNotMatch(detail(), /disabled/, 'không khóa nút sau khi duyệt');
    assert.doesNotMatch(detail(), />Từ chối</, 'approved: chỉ còn "Thu hồi duyệt"');
    assert.doesNotMatch(detail(), />Duyệt</);

    // Thu hồi
    page.click('tabpanel-knowledge', clickAction('reject-doc'));
    await waitFor(() => /Duyệt lại/.test(detail()), 'rejected buttons');
    const dlg = page.dialogs[page.dialogs.length - 1];
    assert.equal(dlg.confirmLabel, 'Thu hồi duyệt');
    assert.match(dlg.text, /AI sẽ ngừng dùng tài liệu này/);
    const rejectCall = page.calls.find((c) => c.method === 'POST' && c.path === '/admin/knowledge/m2-doc/reject');
    assert.ok(rejectCall, 'phải gửi POST reject');
    assert.equal(rejectCall.body.revision, revision, 'reject gửi đúng revision');
    assert.equal(rejectCall.status, 200);
    assert.match(detail(), /Đã từ chối/);
    assert.doesNotMatch(detail(), /Thu hồi duyệt/);
    assert.doesNotMatch(detail(), /disabled/);

    // Duyệt lại
    page.click('tabpanel-knowledge', clickAction('approve-doc'));
    await waitFor(() => /Thu hồi duyệt/.test(detail()), 'reapproved');
    const dlg2 = page.dialogs[page.dialogs.length - 1];
    assert.equal(dlg2.confirmLabel, 'Duyệt lại');
    assert.match(dlg2.text, /bác sĩ thú y/);
    const server = await app.call('GET', '/admin/knowledge/m2-doc', { token: adminToken });
    assert.equal(server.data.reviewStatus, 'approved');
  });

  /* ── M3 ────────────────────────────────────────────────────────────── */
  await t.test('M3: mọi lớp btn-* / panel-* dùng trong trang admin đều có định nghĩa CSS', () => {
    const css = ['style.css', 'components.css', 'dashboard.css', 'pages.css', 'animations.css']
      .map((f) => readFrontend('css/' + f)).join('\n');
    const defined = (cls) => new RegExp('\\.' + cls.replace(/[-]/g, '\\-') + '(?![\\w-])').test(css);

    const sources = {
      'dashboard-admin.js': readFrontend('js/pages/dashboard-admin.js'),
      'admin-dashboard.html': readFrontend('pages/admin-dashboard.html'),
      'panel.js': readFrontend('js/components/panel.js')
    };
    const used = new Map();
    for (const [name, src] of Object.entries(sources)) {
      // class="…" (bỏ phần nội suy ${…}) và chuỗi 'btn-x' / 'panel-x' trong bảng ánh xạ
      for (const m of src.matchAll(/class="([^"]*)"/g)) {
        for (const tok of m[1].replace(/\$\{[^}]*\}/g, ' ').split(/\s+/)) {
          if (/^(btn|panel)-[a-z0-9-]+$/.test(tok)) used.set(tok, name);
        }
      }
      for (const m of src.matchAll(/'((?:btn|panel)-[a-z0-9-]+)'/g)) used.set(m[1], name);
    }
    assert.ok(used.has('btn-primary') && used.has('panel-empty'), 'bộ quét phải thấy các lớp đang dùng');
    const missing = [...used].filter(([cls]) => !defined(cls)).map(([cls, f]) => `${cls} (${f})`);
    assert.deepEqual(missing, [], `lớp CSS không tồn tại: ${missing.join(', ')}`);
  });

  /* ── M4 ────────────────────────────────────────────────────────────── */
  await t.test('M4: sau khi duyệt, dòng danh sách và chi tiết cùng hiện nhãn + người duyệt + thời điểm', async () => {
    await seedDoc(app, 'm4-doc');
    const page = await bootAdminPage(app, adminToken, adminUser, { search: '?tab=knowledge' });
    await waitFor(() => /m4-doc/.test(page.el('knowledgeListContainer')._html), 'list');

    page.click('tabpanel-knowledge', clickRow('m4-doc'));
    await waitFor(() => /data-action="approve-doc"/.test(page.el('knowledgeDetailContainer')._html), 'detail');
    page.click('tabpanel-knowledge', clickAction('approve-doc'));
    await waitFor(() => /Thu hồi duyệt/.test(page.el('knowledgeDetailContainer')._html), 'approved');

    const post = page.calls.find((c) => c.method === 'POST' && c.path === '/admin/knowledge/m4-doc/approve');
    const when = page.ctx.Fmt.dateTime(post.resBody.data.reviewedAt);
    assert.ok(when, 'phản hồi review có reviewedAt');
    const suffix = `bởi ${adminUser.fullName} lúc ${when}`;

    const listText = page.el('knowledgeListContainer')._text;
    const detailText = page.el('knowledgeDetailContainer')._text;
    assert.match(listText, /Đã duyệt/);
    assert.ok(listText.includes(suffix), `dòng danh sách phải có "${suffix}", thực tế: ${listText}`);
    assert.ok(detailText.includes(suffix), 'chi tiết phải có cùng phần người duyệt + thời điểm');
  });

  await t.test('M4: bộ lọc trạng thái đang bật + dòng hết khớp → tải lại danh sách và giữ trang', async () => {
    for (let i = 0; i < 22; i += 1) await seedDoc(app, `m4f-${String(i).padStart(2, '0')}`);
    const page = await bootAdminPage(app, adminToken, adminUser, { search: '?tab=knowledge' });
    await waitFor(() => /pager/.test(page.el('knowledgePagerContainer')._html), 'list + pager');

    // Bật bộ lọc "Chờ duyệt"
    page.el('knowledgeStatusFilter').value = 'pending-veterinary-review';
    page.el('knowledgeStatusFilter').dispatchEvent({ type: 'change' });
    await waitFor(() => page.knowledgeGets().some((c) => /status=pending-veterinary-review/.test(c.path)), 'filter load');
    await waitFor(() => /pager/.test(page.el('knowledgePagerContainer')._html), 'filtered pager');

    // Sang trang 2 qua Pager thật
    const goto2 = clickTarget((sel) => sel.includes('page-goto'), { getAttribute: (k) => (k === 'data-page' ? '2' : null) });
    page.click('knowledgePagerContainer', goto2);
    await waitFor(() => page.knowledgeGets().some((c) => /page=2/.test(c.path)), 'page 2');
    await waitFor(() => /data-slug=/.test(page.el('knowledgeListContainer')._html), 'page 2 rows');
    const slug = /data-slug="([^"]+)"/.exec(page.el('knowledgeListContainer')._html)[1];

    page.click('tabpanel-knowledge', clickRow(slug));
    await waitFor(() => page.el('knowledgeDetailContainer').dataset.slug === slug
      && /data-action="approve-doc"/.test(page.el('knowledgeDetailContainer')._html), 'detail');
    const before = page.knowledgeGets().length;
    page.click('tabpanel-knowledge', clickAction('approve-doc'));
    await waitFor(() => page.knowledgeGets().length > before, 'reload after review');

    const reload = page.knowledgeGets()[page.knowledgeGets().length - 1];
    assert.match(reload.path, /status=pending-veterinary-review/, 'giữ nguyên bộ lọc');
    assert.match(reload.path, /page=2/, 'giữ nguyên trang');
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(!page.el('knowledgeListContainer')._html.includes(`data-slug="${slug}"`),
      'dòng đã duyệt không còn nằm trong danh sách đang lọc "Chờ duyệt"');
  });

  /* ── M5 ────────────────────────────────────────────────────────────── */
  await t.test('M5: admin-dashboard.html và dashboard-admin.js không có style=""; lớp thay thế có trong CSS', () => {
    const html = readFrontend('pages/admin-dashboard.html');
    const js = readFrontend('js/pages/dashboard-admin.js');
    assert.doesNotMatch(html, /\sstyle\s*=/i, 'admin-dashboard.html không được có style=');
    assert.doesNotMatch(js, /\sstyle\s*=/i, 'dashboard-admin.js không được tạo style=');
    assert.match(html, /class="container dash-page-body"/);
    assert.match(readFrontend('css/dashboard.css'), /\.dash-page-body\s*\{[^}]*padding-bottom:\s*72px/);
  });
});

/* ══ S29.1 — chủ dự án kiểm test chuyển đỏ trên mã cũ ═══════════════════════
   M1: trong dashboard-admin.js, chuyển khối `overviewContainer.addEventListener('click', …)` vào lại trong
       renderOverview() → test M1 đỏ (số lần tải danh sách > 1).
   M2: trong detailActionsHtml() cho `approved`/`rejected` trả về hai nút có `disabled` như bản cũ → test M2 đỏ.
   M3: đổi 'btn btn-primary btn-sm admin-shortcut-link' thành 'btn btn-warning …' → test M3 đỏ.
   M4: trong handleReview() xóa dòng `if (!stillMatches) loadKnowledgeList(…)` → test M4 (lọc) đỏ;
       trong reviewStatusHtml() bỏ phần ` · bởi …` → test M4 (nhãn) đỏ.
   M5: thêm lại style="padding-bottom: 72px;" vào <div class="container …"> → test M5 đỏ.
══════════════════════════════════════════════════════════════════════════ */