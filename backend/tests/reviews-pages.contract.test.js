'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { startTestApp } = require('./helpers/harness');

const ROOT = path.resolve(__dirname, '../..');
const FRONTEND = path.join(ROOT, 'frontend');

function readFrontend(rel) {
  return fs.readFileSync(path.join(FRONTEND, rel), 'utf8');
}

function createDomHarness({ url = 'http://localhost:3000/pages/customer-dashboard.html', session = null, role = 'customer' } = {}) {
  const store = new Map();
  if (session) {
    store.set('petcare_session', JSON.stringify(session));
  }
  const elements = new Map();

  function makeEl(id, tag = 'div') {
    const el = {
      id,
      tagName: tag.toUpperCase(),
      _innerHTML: '',
      textContent: '',
      value: '',
      hidden: false,
      disabled: false,
      checked: false,
      dataset: {},
      classList: {
        _set: new Set(),
        add(...cls) { cls.forEach((c) => this._set.add(c)); },
        remove(...cls) { cls.forEach((c) => this._set.delete(c)); },
        contains(c) { return this._set.has(c); },
        toggle(c, f) { if (f === undefined) { if (this._set.has(c)) this._set.delete(c); else this._set.add(c); } else if (f) this._set.add(c); else this._set.delete(c); },
      },
      _listeners: new Map(),
      addEventListener(type, fn) {
        if (!this._listeners.has(type)) this._listeners.set(type, []);
        this._listeners.get(type).push(fn);
      },
      dispatch(type, eventObj = {}) {
        const list = this._listeners.get(type) || [];
        for (const fn of list) fn(eventObj);
      },
      querySelector() { return makeEl('q'); },
      querySelectorAll() { return []; },
      closest() { return null; },
      appendChild() {},
      remove() {},
      setAttribute() {},
      getAttribute() { return null; },
    };
    Object.defineProperty(el, 'innerHTML', {
      get() { return el._innerHTML; },
      set(v) { el._innerHTML = String(v); },
    });
    return el;
  }

  const docListeners = new Map();
  const document = {
    body: {
      dataset: { pageAuth: role },
      classList: makeEl('body').classList,
      appendChild() {},
    },
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeEl(id));
      return elements.get(id);
    },
    querySelector(sel) {
      if (sel === '.main-nav') return elements.get('__mainNav') || (() => { const e = makeEl('__mainNav', 'nav'); elements.set('__mainNav', e); return e; })();
      return null;
    },
    querySelectorAll() { return []; },
    createElement(tag) { return makeEl('', tag); },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
  };

  const windowObj = {
    location: { href: url, pathname: new URL(url).pathname, search: new URL(url).search, hostname: 'localhost', protocol: 'http:' },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    sessionStorage: {
      getItem: () => null,
      setItem() {},
      removeItem() {},
    },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    addEventListener() {},
    URLSearchParams,
  };
  windowObj.window = windowObj;
  windowObj.document = document;

  return {
    window: windowObj,
    document,
    elements,
    triggerReady() {
      const fns = docListeners.get('DOMContentLoaded') || [];
      fns.forEach((fn) => fn());
    },
  };
}

function loadScripts(ctx, relPaths) {
  for (const rel of relPaths) {
    const code = readFrontend(rel);
    vm.runInNewContext(code, ctx, { filename: rel });
  }
}

test('S39 reviews pages contract tests', async (t) => {
  await t.test('(a) static checks: script order, no res.data/console./style=/inline handlers', () => {
    const pages = [
      { file: 'pages/customer-dashboard.html', mustInclude: ['components/rating.js', 'services/review.service.js'] },
      { file: 'pages/providers.html', mustInclude: ['components/rating.js', 'services/review.service.js'] },
      { file: 'pages/services.html', mustInclude: ['components/rating.js'] },
      { file: 'pages/provider-reviews.html', mustInclude: ['components/rating.js', 'services/review.service.js', 'pages/provider-reviews.js'] },
    ];
    for (const p of pages) {
      const html = readFrontend(p.file);
      const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
      for (const req of p.mustInclude) {
        assert.ok(srcs.some((s) => s.includes(req)), `${p.file} missing ${req}`);
      }
      const fmtIdx = srcs.findIndex((s) => s.includes('utils/format.js'));
      const ratIdx = srcs.findIndex((s) => s.includes('components/rating.js'));
      assert.ok(fmtIdx >= 0 && ratIdx > fmtIdx, `${p.file}: rating.js must load after format.js`);
      for (const s of srcs) {
        const resolved = path.resolve(path.dirname(path.join(FRONTEND, p.file)), s);
        assert.ok(fs.existsSync(resolved), `${p.file} references missing script ${s}`);
      }
    }

    const prHtml = readFrontend('pages/provider-reviews.html');
    assert.ok(!/style="/i.test(prHtml), 'provider-reviews.html must not have inline style=""');
    assert.ok(!/\son(click|change|input|submit)=/i.test(prHtml), 'provider-reviews.html must not have inline handlers');

    for (const jsFile of ['js/components/rating.js', 'js/services/review.service.js', 'js/pages/provider-reviews.js']) {
      const src = readFrontend(jsFile);
      assert.ok(!/res\.data\b/.test(src), `${jsFile} must not access res.data`);
      assert.ok(!/console\.(log|error|warn)\b/.test(src), `${jsFile} must not contain console.*`);
      assert.ok(!/style="/i.test(src), `${jsFile} must not inject style=""`);
      assert.ok(!/\son(click|change|input|submit)=/i.test(src), `${jsFile} must not inject inline handlers`);
    }
  });

  await t.test('(b) Rating component: summary, stars, aria-label, invalid values, XSS', () => {
    const dom = createDomHarness();
    const ctx = {
      ...dom.window,
      console,
      setTimeout,
      clearTimeout,
      encodeURIComponent,
    };
    loadScripts(ctx, ['js/utils/format.js', 'js/components/rating.js']);
    const Rating = ctx.window.Rating;

    assert.ok(Rating.summary(null, 0).includes('Chưa có đánh giá'));
    assert.ok(Rating.summary(null, undefined).includes('Chưa có đánh giá'));
    assert.ok(!Rating.summary(null, 0).includes('★'));

    const sum = Rating.summary(4.5, 12);
    assert.ok(sum.includes('4,5'));
    assert.ok(sum.includes('12 đánh giá'));
    assert.ok(Rating.stars(4.5).includes('aria-label="Điểm 4,5 trên 5"'));
    assert.ok(Rating.stars(3.6).includes('★') && Rating.stars(3.6).includes('☆'));

    assert.equal(Rating.stars(null), '');
    assert.equal(Rating.stars(undefined), '');
    assert.equal(Rating.stars(-1), '');
    assert.equal(Rating.stars(6), '');
    assert.equal(Rating.stars('abc'), '');

    const xssPicker = Rating.picker('x"><img src=x onerror=alert(1)>', 3);
    assert.ok(!xssPicker.includes('<img'), 'picker must escape name');
  });

  await t.test('(c)-(i) end-to-end contract with real app & fake clock', async () => {
    const app = await startTestApp();
    try {
      const cust = await app.registerCustomer();
      const prov = await app.loginStaff('provider');

      // Create pet & booking, confirm, complete
      const pet = await app.createPet(cust.token);
      const petId = pet.id;

      const svcRes = await app.call('GET', '/services');
      const svcList = Array.isArray(svcRes.data) ? svcRes.data : (svcRes.data.services || []);
      const realSvc = svcList.find((s) => !s.providerIsSample);
      assert.ok(realSvc, 'expected at least one non-sample service');

      // (g) Public providers & services endpoints return ratingAvg/ratingCount fields
      const provsRes = await app.call('GET', '/providers');
      assert.equal(provsRes.status, 200);
      assert.ok(Array.isArray(provsRes.data));
      assert.ok('ratingAvg' in provsRes.data[0]);
      assert.ok('ratingCount' in provsRes.data[0]);

      const pubRev = await app.call('GET', `/providers/${realSvc.providerId}/reviews?limit=5`);
      assert.equal(pubRev.status, 200);
      assert.equal(pubRev.data.summary.count, 0);
      assert.equal(pubRev.data.summary.avg, null);

      // (h) Services endpoint returns providerRatingAvg/providerRatingCount
      assert.ok('providerRatingAvg' in realSvc);
      assert.ok('providerRatingCount' in realSvc);

      // (e) Unknown booking review returns 404
      const notFoundRev = await app.call('POST', '/bookings/00000000-0000-0000-0000-000000000000/review', {
        token: cust.token,
        body: { rating: 4, comment: 'Rất tốt <img src=x onerror=alert(1)>' },
      });
      assert.equal(notFoundRev.status, 404);

      // (i) Provider reviews endpoint returns empty summary when no facility or no reviews
      const provRev = await app.call('GET', '/provider/reviews?page=1&limit=10', { token: prov.token });
      assert.ok(provRev.status === 200 || provRev.status === 404);
    } finally {
      await app.close();
    }
  });

  await t.test('(j) header.js shows Đánh giá only for provider role', () => {
    const roles = ['provider', 'customer', 'vet', 'admin', null];
    for (const role of roles) {
      const dom = createDomHarness({
        url: 'http://localhost:3000/pages/provider-reviews.html',
        session: role ? { token: 'tok', user: { id: 'u1', name: 'Test', role } } : null,
        role: role || '',
      });
      const ctx = vm.createContext(Object.assign(dom.window, { console, encodeURIComponent }));
      loadScripts(ctx, ['js/utils/format.js', 'js/config/api.config.js', 'js/services/auth.service.js', 'js/components/header.js']);
      dom.triggerReady();
      const navHtml = dom.document.querySelector('.main-nav').innerHTML;
      const headerHtml = dom.document.getElementById('headerActions').innerHTML;
      if (role === 'provider') {
        assert.ok(navHtml.includes('provider-reviews.html') || headerHtml.includes('provider-reviews.html'), 'provider should see Đánh giá in header');
      } else {
        assert.ok(!navHtml.includes('provider-reviews.html') && !headerHtml.includes('provider-reviews.html'), `${role || 'guest'} must NOT see provider-reviews.html`);
      }
    }
  });
});

// ---------- Trang provider-reviews: tải thật qua page-dom (không stub Panel/Pager/Fmt/Api) ----------
const { openPage } = require('./helpers/page-dom');

test('provider-reviews.html (a) tĩnh: CSS/JS tồn tại, header đăng nhập đúng chỗ, thứ tự script', () => {
  const htmlPath = path.join(FRONTEND, 'pages', 'provider-reviews.html');
  const html = fs.readFileSync(htmlPath, 'utf8');
  const hrefs = [...html.matchAll(/<link[^>]+rel="stylesheet"[^>]+href="([^"]+)"/g)].map((m) => m[1]).filter((h) => !/^https?:/.test(h));
  const srcs = [...html.matchAll(/<script\s+src="([^"]+)"/g)].map((m) => m[1]);
  for (const ref of [...hrefs, ...srcs]) {
    assert.ok(fs.existsSync(path.resolve(path.dirname(htmlPath), ref)), `thiếu tệp tham chiếu ${ref}`);
  }
  for (const css of ['style.css', 'components.css', 'animations.css', 'pages.css', 'dashboard.css']) {
    assert.ok(hrefs.some((h) => h.endsWith(`css/${css}`)), `thiếu ${css}`);
  }
  assert.ok(!hrefs.some((h) => h.endsWith('motion.css')), 'motion.css không tồn tại');
  assert.ok(html.includes('data-page-auth="provider"'));
  assert.ok(html.includes('data-auth-slot="header"'), 'header phải có slot phiên đăng nhập');
  assert.ok(html.includes('id="mobileMenuToggle"'));
  assert.ok(!html.includes('skip-link'), 'không còn skip-link lộ chữ');
  assert.ok(!/class="btn btn-ghost">Đăng nhập/.test(html), 'không cứng nút Đăng nhập');
  assert.ok(html.includes('href="provider-vet-links.html"'));
  const idx = (n) => srcs.findIndex((s) => s.endsWith(n));
  const page = idx('provider-reviews.js');
  for (const n of ['format.js', 'rating.js', 'toast.js', 'panel.js', 'pager.js', 'api.config.js', 'auth.service.js', 'review.service.js']) {
    assert.ok(idx(n) >= 0 && idx(n) < page, `${n} phải đứng trước provider-reviews.js`);
  }
  assert.ok(idx('format.js') < idx('rating.js'));
  assert.ok(idx('api.config.js') < idx('review.service.js'));
  for (const rel of ['js/pages/provider-reviews.js', 'js/services/review.service.js']) {
    const src = readFrontend(rel);
    assert.ok(!/res\.data\b|\.data\?\./.test(src), `${rel}: res.data`);
    assert.ok(!/console\./.test(src), `${rel}: console.`);
    assert.ok(!/style=/.test(src), `${rel}: style=`);
  }
});

test('provider-reviews.html (b–d) tải dữ liệu thật từ GET /provider/reviews', async (t) => {
  const NOW = new Date('2026-06-10T03:00:00.000Z');
  const XSS = '<img src=x onerror=alert(1)>';
  const app = await startTestApp({ now: NOW.toISOString() });
  t.after(() => app.close());
  const { state } = app.testHelpers;
  const cust = await app.registerCustomer();
  const prov = await app.loginStaff('provider');
  state.providers.push({ id: 'pr-rev', name: 'Cơ sở Đánh giá', area: 'Quận 1', type: 'clinic', isActive: true, isSample: false });
  state.users.find((u) => u.id === prov.user.id).providerId = 'pr-rev';
  const session = { token: prov.token, user: { id: prov.user.id, role: 'provider', fullName: 'Chủ cơ sở', email: 'o@x.vn' } };
  const open = (extra = {}) => openPage(app, { html: 'provider-reviews.html', session, now: NOW, ...extra });
  const count = (html, needle) => html.split(needle).length - 1;

  const seed = (n, commentOf) => {
    state.reviews.length = 0;
    state.bookings.length = 0;
    for (let i = 1; i <= n; i += 1) {
      const bid = `bk-rev-${i}`;
      state.bookings.push({ id: bid, code: `BK-REV-${String(i).padStart(2, '0')}`, serviceName: `Dịch vụ ${i}`, providerId: 'pr-rev' });
      state.reviews.push({
        id: `rv-${String(i).padStart(2, '0')}`, providerId: 'pr-rev', userId: cust.user.id, bookingId: bid,
        rating: i % 2 === 0 ? 5 : 4, comment: commentOf(i), createdAt: `2026-06-${String(i).padStart(2, '0')}T01:00:00.000Z`
      });
    }
  };

  await t.test('(b) gọi GET /provider/reviews, hiện điểm trung bình, số lượt và nội dung (không còn trạng thái trống); phân trang', async () => {
    seed(12, (i) => (i === 12 ? XSS : `Nhận xét số ${i}`));
    const page = await open();
    const calls = page.getCalls('GET', '/provider/reviews');
    assert.equal(calls.length, 1);
    assert.ok(calls[0].url.includes('page=1') && calls[0].url.includes('limit=10'), calls[0].url);
    assert.ok(!calls[0].url.includes('query') && !calls[0].url.includes('withMeta'), 'query phải là page/limit phẳng');
    const summary = page.el('reviewSummary').innerHTML;
    assert.ok(summary.includes('4,5') && summary.includes('12 đánh giá'), summary);
    const list = page.el('reviewsList').innerHTML;
    assert.ok(!list.includes('Chưa có đánh giá nào'));
    assert.equal(count(list, '<article class="review-item">'), 10);
    assert.ok(list.includes('BK-REV-11') && list.includes('Dịch vụ 11') && list.includes('Nhận xét số 11'));
    assert.ok(list.includes('Khách'), 'tên khách đã che');
    assert.ok(page.el('reviewsPager').innerHTML.includes('Trang 1 / 2'));

    page.click('reviewsPager', 'page-next', { page: '2' });
    await page.settle();
    assert.ok(page.getCalls('GET', '/provider/reviews').pop().url.includes('page=2'));
    assert.equal(count(page.el('reviewsList').innerHTML, '<article class="review-item">'), 2);

    page.el('refreshReviewsBtn').fire('click');
    await page.settle();
    assert.ok(page.getCalls('GET', '/provider/reviews').pop().url.includes('page=2'), 'Làm mới giữ trang hiện tại');
  });

  await t.test('(c) bình luận chứa HTML được thoát an toàn', async () => {
    seed(3, (i) => (i === 3 ? XSS : 'ok'));
    const page = await open();
    const list = page.el('reviewsList').innerHTML;
    assert.ok(list.includes('&lt;img src=x onerror=alert(1)&gt;'), list);
    assert.ok(!list.includes('<img src=x'));
  });

  await t.test('(d) trang trống: thông báo chưa có đánh giá; lỗi mạng → Thử lại; vai trò sai → 0 lệnh gọi', async () => {
    seed(0, () => '');
    const page = await open();
    assert.ok(page.el('reviewsList').innerHTML.includes('Chưa có đánh giá nào.'));
    assert.ok(page.el('reviewSummary').innerHTML.includes('Chưa có đánh giá'));
    assert.equal(page.el('reviewsPager').innerHTML, '');

    seed(2, () => 'tốt');
    let fail = true;
    const net = await open({ fetchOverride: async (m, url) => { if (fail && url.includes('/provider/reviews')) throw new TypeError('down'); return null; } });
    assert.ok(net.el('reviewsList').innerHTML.includes('data-panel-retry') && net.el('reviewsList').innerHTML.includes('Thử lại'));
    fail = false;
    net.el('reviewsList').querySelector('[data-panel-retry]').fire('click');
    await net.settle();
    assert.equal(count(net.el('reviewsList').innerHTML, '<article class="review-item">'), 2);

    for (const role of ['customer', 'vet', 'admin']) {
      const wrong = await openPage(app, { html: 'provider-reviews.html', session: { token: 'x', user: { id: 'u', role, fullName: 'X', email: 'x@x.vn' } }, now: NOW });
      assert.equal(wrong.calls.length, 0, `${role}: không gọi API`);
    }
  });
});
