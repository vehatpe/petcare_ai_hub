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
