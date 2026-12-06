'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const landingJsPath = path.resolve(__dirname, '../../frontend/js/pages/landing.js');
const landingJsCode = fs.readFileSync(landingJsPath, 'utf8');

function createSimpleDom() {
  const elements = new Map();

  class MockElement {
    constructor(id = '', tagName = 'div') {
      this.id = id;
      this.tagName = tagName.toUpperCase();
      this._textContent = '';
      this._innerHTML = '';
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.hidden = false;
    }

    addEventListener() {}
    closest() { return null; }

    get textContent() {
      return this._textContent;
    }

    set textContent(val) {
      this._textContent = String(val ?? '');
      this._innerHTML = this._textContent;
    }

    get innerHTML() {
      return this._innerHTML;
    }

    set innerHTML(html) {
      this._innerHTML = String(html ?? '');
      // Very simple parser for testing data-action and text content
      this._textContent = this._innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    }

    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }

    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }

    removeAttribute(k) {
      this.attributes.delete(k);
    }

    querySelector(sel) {
      if (sel === '[data-action="reload-profile"]') {
        if (this._innerHTML.includes('data-action="reload-profile"')) {
          return new MockElement('', 'button');
        }
      }
      return null;
    }
  }

  function getOrCreate(id) {
    if (!elements.has(id)) {
      elements.set(id, new MockElement(id));
    }
    return elements.get(id);
  }

  // Pre-seed known landing page element IDs
  const knownIds = [
    'heroTitle', 'heroSub', 'heroActions', 'pcardContent',
    'pcardTag', 'pcardAvatar', 'pcardName', 'pcardSpecs',
    'pcardFacts', 'pcardWeight', 'pcardVax', 'pcardBooking',
    'pcardCta', 'ctaBannerTitle', 'ctaBannerSub', 'ctaBannerActions',
    'landingLedger', 'landingSampleNote'
  ];
  for (const id of knownIds) {
    getOrCreate(id);
  }

  return {
    getElementById: (id) => getOrCreate(id),
    getOrCreate,
    elements
  };
}

function setupTestEnvironment({ currentUser = null, petListImpl = async () => [] } = {}) {
  const dom = createSimpleDom();
  const listeners = new Map();
  const docListeners = new Map();

  let activeUser = currentUser;

  const AuthService = {
    currentUser: () => activeUser,
    isLoggedIn: () => Boolean(activeUser)
  };

  const Fmt = {
    esc: (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
    firstName: (fullName) => {
      const parts = String(fullName || '').trim().split(/\s+/).filter(Boolean);
      return parts.length ? parts[parts.length - 1] : '';
    },
    todayIso: () => '2026-11-17',
    dateShort: (d) => d,
    vnd: (n) => `${n} đ`,
    kg: (k) => `${k} kg`
  };

  let listCallCount = 0;
  const PetService = {
    summary: (p) => `${p.species || 'Chó'} · ${p.breed || 'Poodle'}`,
    list: async () => {
      listCallCount++;
      return petListImpl();
    }
  };

  const HealthService = {
    get: async () => ({ vaccineSummary: { total: 0, upToDate: 0, overdue: 0, dueSoon: 0 } })
  };

  const BookingService = {
    list: async () => []
  };

  const Catalog = {
    services: async () => [],
    sampleNotice: () => ''
  };

  const Panel = {
    load: async (el, loader, render) => {
      try {
        const d = await loader();
        render(d);
      } catch (_) {}
    }
  };

  const windowObj = {
    addEventListener: (type, cb) => {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(cb);
    },
    dispatchEvent: (ev) => {
      const handlers = listeners.get(ev.type) || [];
      for (const h of handlers) h(ev);
    }
  };

  const documentElement = {
    dataset: {}
  };

  const documentObj = {
    documentElement,
    getElementById: (id) => dom.getElementById(id),
    addEventListener: (type, cb) => {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(cb);
    },
    dispatchEvent: (ev) => {
      const handlers = docListeners.get(ev.type) || [];
      for (const h of handlers) h(ev);
    }
  };

  const context = {
    window: windowObj,
    document: documentObj,
    AuthService,
    PetService,
    HealthService,
    BookingService,
    Catalog,
    Panel,
    Fmt,
    console
  };

  vm.createContext(context);
  vm.runInContext(landingJsCode, context);

  return {
    dom,
    documentElement,
    context,
    docListeners,
    AuthService,
    PetService,
    getListCallCount: () => listCallCount,
    setUser: (u) => { activeUser = u; },
    triggerDomContentLoaded: () => {
      const dclHandlers = docListeners.get('DOMContentLoaded') || [];
      for (const h of dclHandlers) h();
    },
    triggerAuthChanged: () => {
      const authHandlers = listeners.get('petcare:auth-changed') || [];
      for (const h of authHandlers) h();
    },
    clickReloadProfile: () => {
      const clickHandlers = docListeners.get('click') || [];
      let defaultPrevented = false;
      const fakeEvent = {
        target: {
          closest: (sel) => (sel === '[data-action="reload-profile"]' ? {} : null)
        },
        preventDefault: () => { defaultPrevented = true; }
      };
      for (const h of clickHandlers) h(fakeEvent);
      return defaultPrevented;
    }
  };
}

test('Landing page states: loading, error, empty, with pets', async (t) => {
  await t.test('Guest sees guest hero and guest profile card structure', () => {
    const env = setupTestEnvironment({ currentUser: null });
    env.triggerDomContentLoaded();

    const heroTitle = env.dom.getElementById('heroTitle').textContent;
    assert.match(heroTitle, /Hồ sơ sức khỏe, lịch hẹn và Trợ lý AI cho từng bé/);
    const pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
    assert.match(pcardHtml, /Cấu trúc hồ sơ, chưa có dữ liệu/);
  });

  await t.test('Customer loading state: shows skeleton/loading, does NOT show guest content', async () => {
    let resolveList;
    const pendingPromise = new Promise((resolve) => {
      resolveList = resolve;
    });

    const user = { fullName: 'Nguyễn Văn An', role: 'customer' };
    const env = setupTestEnvironment({
      currentUser: user,
      petListImpl: () => pendingPromise
    });

    env.triggerDomContentLoaded();

    // While awaiting petListImpl:
    const heroTitle = env.dom.getElementById('heroTitle').textContent;
    assert.equal(heroTitle, 'Xin chào, An.');
    const heroSub = env.dom.getElementById('heroSub').textContent;
    assert.match(heroSub, /Đang tải thông tin/);
    const heroActions = env.dom.getElementById('heroActions').innerHTML;
    assert.doesNotMatch(heroActions, /Tạo hồ sơ cho bé/);
    assert.match(heroActions, /Mở bảng điều khiển/);

    const pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
    assert.doesNotMatch(pcardHtml, /Cấu trúc hồ sơ, chưa có dữ liệu/);
    assert.match(pcardHtml, /Đang tải/);

    // Resolve promise to clean up
    resolveList([]);
    await pendingPromise;
  });

  await t.test('Customer error state: shows reload button, does NOT say "chưa có hồ sơ"', async () => {
    const user = { fullName: 'Nguyễn Văn An', role: 'customer' };
    const env = setupTestEnvironment({
      currentUser: user,
      petListImpl: async () => {
        throw new Error('Network error');
      }
    });

    env.triggerDomContentLoaded();
    await new Promise((r) => setImmediate(r));

    const pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
    assert.match(pcardHtml, /data-action="reload-profile"/);
    assert.match(pcardHtml, /Không tải được hồ sơ/);
    assert.doesNotMatch(pcardHtml, /chưa có hồ sơ/i);

    const heroTitle = env.dom.getElementById('heroTitle').textContent;
    assert.equal(heroTitle, 'Xin chào, An.');
    const heroActions = env.dom.getElementById('heroActions').innerHTML;
    assert.match(heroActions, /Mở bảng điều khiển/);
  });

  await t.test('"Thử lại" button calls PetService.list again', async () => {
    let callCount = 0;
    const user = { fullName: 'Trần Thị Bình', role: 'customer' };
    const env = setupTestEnvironment({
      currentUser: user,
      petListImpl: async () => {
        callCount++;
        if (callCount === 1) throw new Error('API down');
        return [{ id: 'p1', name: 'Miu', species: 'cat' }];
      }
    });

    env.triggerDomContentLoaded();
    await new Promise((r) => setImmediate(r));
    assert.equal(callCount, 1);

    // Click retry
    const prevented = env.clickReloadProfile();
    assert.equal(prevented, true);
    await new Promise((r) => setImmediate(r));

    assert.equal(callCount, 2);
    const pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
    assert.match(pcardHtml, /Miu/);
  });

  await t.test('Truly empty state (0 pets): displays "Bạn chưa có hồ sơ thú cưng"', async () => {
    const user = { fullName: 'Lê Văn Cường', role: 'customer' };
    const env = setupTestEnvironment({
      currentUser: user,
      petListImpl: async () => []
    });

    env.triggerDomContentLoaded();
    await new Promise((r) => setImmediate(r));

    const pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
    assert.match(pcardHtml, /Bạn chưa có hồ sơ thú cưng/);
    assert.match(pcardHtml, /Thêm bé đầu tiên/);
  });

  await t.test('With pets: displays pet name and info', async () => {
    const user = { fullName: 'Phạm Minh Đức', role: 'customer' };
    const env = setupTestEnvironment({
      currentUser: user,
      petListImpl: async () => [{ id: 'pet-1', name: 'Bé Lu', species: 'dog', weightKg: 5.2 }]
    });

    env.triggerDomContentLoaded();
    await new Promise((r) => setImmediate(r));

    const pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
    assert.match(pcardHtml, /Bé Lu/);
    assert.match(pcardHtml, /5\.2 kg/);
  });

  await t.test('Stale result dropped if user logs out while loading', async () => {
    let resolveList;
    const pendingPromise = new Promise((resolve) => {
      resolveList = resolve;
    });

    const user = { fullName: 'Hoàng Lan', role: 'customer' };
    const env = setupTestEnvironment({
      currentUser: user,
      petListImpl: () => pendingPromise
    });

    env.triggerDomContentLoaded();

    // User logs out while request is in flight
    env.setUser(null);
    env.triggerAuthChanged();

    // Now resolve the in-flight list with pet data
    resolveList([{ id: 'pet-99', name: 'GhostPet', species: 'cat' }]);
    await pendingPromise;
    await new Promise((r) => setImmediate(r));

    // The card should reflect the guest state, NOT GhostPet
    const pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
    assert.doesNotMatch(pcardHtml, /GhostPet/);
    assert.match(pcardHtml, /Cấu trúc hồ sơ, chưa có dữ liệu/);
  });

  await t.test('Role links: admin and provider see actionable links on landing page', () => {
    // Admin
    const envAdmin = setupTestEnvironment({ currentUser: { fullName: 'Admin User', role: 'admin' } });
    envAdmin.triggerDomContentLoaded();
    const adminHero = envAdmin.dom.getElementById('heroActions').innerHTML;
    assert.match(adminHero, /pages\/admin-partners\.html/);
    assert.match(adminHero, /Duyệt đối tác/);
    assert.match(adminHero, /pages\/admin-dashboard\.html/, 'admin hero must include admin-dashboard.html link');
    assert.match(adminHero, /Tổng quan quản trị/, 'admin hero must include Tổng quan quản trị');
    const adminPcard = envAdmin.dom.getElementById('pcardContent').innerHTML;
    assert.match(adminPcard, /pages\/admin-partners\.html/);
    assert.doesNotMatch(adminPcard, /đang được xây dựng|sẽ sớm ra mắt/);
    assert.doesNotMatch(envAdmin.dom.getElementById('heroSub').textContent, /đang được xây dựng/);

    // Provider
    const envProvider = setupTestEnvironment({ currentUser: { fullName: 'Phòng khám PetCare', role: 'provider' } });
    envProvider.triggerDomContentLoaded();
    const providerHero = envProvider.dom.getElementById('heroActions').innerHTML;
    assert.match(providerHero, /pages\/provider-vet-links\.html/, 'H1: nút trỏ tới Liên kết bác sĩ');
    assert.match(providerHero, /Liên kết bác sĩ/);
    assert.doesNotMatch(providerHero, /provider-vets\.html|Quản lý bác sĩ/, 'H1: trang Quản lý bác sĩ đã bỏ');
    assert.match(providerHero, /pages\/provider-dashboard\.html/, 'provider hero có nút Tổng quan');
    assert.match(providerHero, /btn-primary[^>]*>Tổng quan</, 'Tổng quan là nút chính');
    assert.match(providerHero, /btn-outline[^>]*>Dịch vụ của tôi</, 'Dịch vụ của tôi chuyển sang outline');
    const providerPcard = envProvider.dom.getElementById('pcardContent').innerHTML;
    assert.match(providerPcard, /pages\/provider-vet-links\.html/);
    assert.doesNotMatch(providerPcard, /provider-vets\.html/);
    assert.match(providerPcard, /pages\/provider-dashboard\.html/);
    assert.doesNotMatch(providerPcard, /đang được xây dựng|sẽ sớm ra mắt/);
    assert.doesNotMatch(providerPcard, /vai trò provider/);

    // Vet: has vet-dashboard + vet-bookings, does not have admin/provider links
    const envVet = setupTestEnvironment({ currentUser: { fullName: 'BS. Tiến', role: 'vet' } });
    envVet.triggerDomContentLoaded();
    const vetHero = envVet.dom.getElementById('heroActions').innerHTML;
    assert.match(vetHero, /pages\/vet-dashboard\.html/);
    assert.match(vetHero, /btn-primary[^>]*>Tổng quan</);
    assert.match(vetHero, /pages\/vet-bookings\.html/);
    assert.match(vetHero, /btn-outline[^>]*>Lịch khám của tôi</);
    assert.doesNotMatch(vetHero, /admin-partners\.html/);
    assert.doesNotMatch(vetHero, /provider-vet-links\.html/);
    const vetPcard = envVet.dom.getElementById('pcardContent').innerHTML;
    assert.match(vetPcard, /pages\/vet-dashboard\.html/);
    assert.doesNotMatch(vetPcard, /đang được xây dựng|sẽ sớm ra mắt/);
    for (const [who, env] of [['vet', envVet], ['admin', envAdmin]]) {
      assert.doesNotMatch(env.dom.getElementById('heroActions').innerHTML, /provider-dashboard\.html/, `${who} không thấy nút Tổng quan của provider`);
    }
    for (const [who, env] of [['provider', envProvider], ['admin', envAdmin]]) {
      assert.doesNotMatch(env.dom.getElementById('heroActions').innerHTML, /vet-dashboard\.html/, `${who} không thấy nút Tổng quan của vet`);
    }
    const envCustomer = setupTestEnvironment({ currentUser: { fullName: 'Chủ nuôi', role: 'customer' } });
    envCustomer.triggerDomContentLoaded();
    assert.doesNotMatch(envCustomer.dom.getElementById('heroActions').innerHTML, /provider-dashboard\.html/);
    assert.doesNotMatch(envCustomer.dom.getElementById('heroActions').innerHTML, /vet-dashboard\.html/);
  });

  await t.test('landing.js sets authReady in all branches', async (subTest) => {
    await subTest.test('nhánh khách -> authReady được đặt', () => {
      const env = setupTestEnvironment({ currentUser: null });
      env.triggerDomContentLoaded();
      assert.equal(env.documentElement.dataset.authReady, '1');
    });

    await subTest.test('nhánh vai trò khác -> authReady được đặt', () => {
      const env = setupTestEnvironment({ currentUser: { fullName: 'Dr. John', role: 'vet' } });
      env.triggerDomContentLoaded();
      assert.equal(env.documentElement.dataset.authReady, '1');
    });

    await subTest.test('nhánh đang tải -> authReady được đặt ngay khi render loading', () => {
      const pendingPromise = new Promise(() => {});
      const env = setupTestEnvironment({
        currentUser: { fullName: 'Nguyễn Văn An', role: 'customer' },
        petListImpl: () => pendingPromise
      });
      env.triggerDomContentLoaded();
      assert.equal(env.documentElement.dataset.authReady, '1');
    });

    await subTest.test('nhánh lỗi API -> authReady được đặt', async () => {
      const env = setupTestEnvironment({
        currentUser: { fullName: 'Nguyễn Văn An', role: 'customer' },
        petListImpl: async () => { throw new Error('fail'); }
      });
      env.triggerDomContentLoaded();
      await new Promise((r) => setImmediate(r));
      assert.equal(env.documentElement.dataset.authReady, '1');
    });

    await subTest.test('nhánh trống -> authReady được đặt', async () => {
      const env = setupTestEnvironment({
        currentUser: { fullName: 'Nguyễn Văn An', role: 'customer' },
        petListImpl: async () => []
      });
      env.triggerDomContentLoaded();
      await new Promise((r) => setImmediate(r));
      assert.equal(env.documentElement.dataset.authReady, '1');
    });

    await subTest.test('nhánh có bé -> authReady được đặt', async () => {
      const env = setupTestEnvironment({
        currentUser: { fullName: 'Nguyễn Văn An', role: 'customer' },
        petListImpl: async () => [{ id: 'p1', name: 'Miu', species: 'cat' }]
      });
      env.triggerDomContentLoaded();
      await new Promise((r) => setImmediate(r));
      assert.equal(env.documentElement.dataset.authReady, '1');
    });
  });

  await t.test('header.js: role-aware main-nav dynamic rendering', async (subTest) => {
    const headerJsPath = path.resolve(__dirname, '../../frontend/js/components/header.js');
    const headerJsCode = fs.readFileSync(headerJsPath, 'utf8');

    function createHeaderDom(pathname = '/pages/booking.html') {
      const elements = new Map();

      class MockNode {
        constructor(id = '', tagName = 'div', className = '') {
          this.id = id;
          this.tagName = tagName.toUpperCase();
          this.className = className;
          this._innerHTML = '';
          this.attributes = new Map();
          this.hidden = false;
        }

        get innerHTML() {
          return this._innerHTML;
        }

        set innerHTML(val) {
          this._innerHTML = String(val ?? '');
        }

        get textContent() {
          return this._innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }

        classList = {
          contains: (cls) => this.className.split(/\s+/).includes(cls),
          toggle: (cls, force) => {
            const set = new Set(this.className.split(/\s+/).filter(Boolean));
            if (force === undefined) {
              if (set.has(cls)) set.delete(cls); else set.add(cls);
            } else if (force) {
              set.add(cls);
            } else {
              set.delete(cls);
            }
            this.className = Array.from(set).join(' ');
          }
        };

        setAttribute(k, v) { this.attributes.set(k, String(v)); }
        getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
        removeAttribute(k) { this.attributes.delete(k); }
        addEventListener() {}
        focus() {}

        querySelector(sel) {
          if (sel === '#mobileDrawerClose') return new MockNode('mobileDrawerClose', 'button');
          return null;
        }

        querySelectorAll(sel) {
          if (sel === 'a') {
            const links = [];
            const re = /<a\s+([^>]*?)>(.*?)<\/a>/gi;
            let match;
            while ((match = re.exec(this._innerHTML)) !== null) {
              const node = new MockNode('', 'a');
              const attrs = match[1];
              const hrefMatch = /href="([^"]*)"/.exec(attrs);
              const classMatch = /class="([^"]*)"/.exec(attrs);
              if (hrefMatch) node.setAttribute('href', hrefMatch[1]);
              if (classMatch) node.className = classMatch[1];
              node.innerHTML = match[2];
              links.push(node);
            }
            return links;
          }
          return [];
        }

        remove() {}
      }

      const mainNav = new MockNode('', 'nav', 'main-nav');
      mainNav.innerHTML = `
        <a href="../index.html" class="nav-link">Trang chủ</a>
        <a href="services.html" class="nav-link">Dịch vụ Thú cưng</a>
        <a href="providers.html" class="nav-link">Cơ sở & Phòng khám</a>
        <a href="booking.html" class="nav-link active" aria-current="page">Đặt lịch hẹn</a>
        <a href="ai-assistant.html" class="nav-link">Trợ lý AI</a>
      `;

      const mobileToggle = new MockNode('mobileMenuToggle', 'button', 'mobile-menu-toggle');
      const headerAccount = new MockNode('', 'div', 'header-account');
      headerAccount.setAttribute('data-auth-slot', 'header');

      const body = new MockNode('', 'body');
      body.appendChild = () => {};

      const doc = {
        querySelector(sel) {
          if (sel === '.main-nav') return mainNav;
          if (sel === '#mobileMenuToggle') return mobileToggle;
          if (sel === '[data-drawer-auth]') return new MockNode('', 'div');
          return null;
        },
        querySelectorAll(sel) {
          if (sel === '[data-auth-slot="header"]') return [headerAccount];
          if (sel === '[data-guest-only]' || sel === '[data-user-only]' || sel === '[data-role-only]') return [];
          if (sel === '[data-auth-slot="footer-account"]') return [];
          if (sel === '.bento2-booking') return [];
          if (sel === 'footer a[href*="booking.html"]') return [];
          return [];
        },
        getElementById(id) {
          if (id === 'mobileMenuToggle') return mobileToggle;
          return null;
        },
        createElement(tag) { return new MockNode('', tag); },
        addEventListener() {},
        body
      };

      return { doc, mainNav, pathname };
    }

    function runHeaderInVm(user, pathname = '/pages/booking.html') {
      const { doc, mainNav } = createHeaderDom(pathname);
      const inPages = /\/pages\/[^/]*$/.test(pathname);

      const ctx = vm.createContext({
        window: {
          location: {
            pathname,
            search: '',
            href: pathname
          },
          addEventListener() {},
          matchMedia: () => ({ addEventListener() {}, matches: false })
        },
        document: doc,
        Fmt: {
          esc: (s) => String(s ?? ''),
          initials: (s) => (s ? s.slice(0, 2) : ''),
          firstName: (s) => (s ? s.split(' ').pop() : '')
        },
        AuthService: {
          currentUser: () => user,
          pageUrl: (file) => (inPages ? '' : 'pages/') + file,
          homeUrl: () => (inPages ? '../index.html' : 'index.html'),
          refresh: () => {}
        }
      });

      vm.runInContext(headerJsCode, ctx);
      return mainNav;
    }

    await subTest.test('admin -> có Duyệt đối tác, Quản lý tài khoản, Tổng quan quản trị, không có Đặt lịch hẹn hay Trợ lý AI', () => {
      const nav = runHeaderInVm({ fullName: 'Admin User', role: 'admin' }, '/pages/booking.html');
      const text = nav.textContent;
      assert.ok(text.includes('Tổng quan quản trị'), 'admin nav must include Tổng quan quản trị');
      assert.ok(text.includes('Duyệt đối tác'), 'admin nav must include Duyệt đối tác');
      assert.ok(text.includes('Quản lý tài khoản'), 'admin nav must include Quản lý tài khoản');
      assert.ok(text.includes('Trang chủ'), 'admin nav must include Trang chủ');
      assert.equal(text.includes('Đặt lịch hẹn'), false, 'admin nav must not include Đặt lịch hẹn');
      assert.equal(text.includes('Trợ lý AI'), false, 'admin nav must not include Trợ lý AI');
      assert.equal(text.includes('Dịch vụ Thú cưng'), false, 'admin nav must not include Dịch vụ Thú cưng');
    });

    await subTest.test('provider -> có Liên kết bác sĩ (không còn Quản lý bác sĩ), không có Đặt lịch hẹn', () => {
      const nav = runHeaderInVm({ fullName: 'Clinic Owner', role: 'provider' }, '/pages/booking.html');
      const text = nav.textContent;
      assert.ok(text.includes('Liên kết bác sĩ'), 'provider nav must include Liên kết bác sĩ');
      assert.equal(text.includes('Quản lý bác sĩ'), false, 'H1: provider nav không còn Quản lý bác sĩ');
      assert.ok(text.includes('Trang chủ'), 'provider nav must include Trang chủ');
      assert.equal(text.includes('Đặt lịch hẹn'), false, 'provider nav must not include Đặt lịch hẹn');
      assert.equal(text.includes('Duyệt đối tác'), false, 'provider nav must not include Duyệt đối tác');
    });

    await subTest.test('vet -> Trang chủ, Tổng quan, Lịch khám của tôi; không có Đặt lịch hẹn/Duyệt đối tác/Quản lý bác sĩ', () => {
      const nav = runHeaderInVm({ fullName: 'Dr. Vet', role: 'vet' }, '/pages/booking.html');
      const text = nav.textContent;
      assert.ok(text.includes('Trang chủ'), 'vet nav must include Trang chủ');
      assert.ok(text.includes('Tổng quan'), 'vet nav must include Tổng quan');
      assert.ok(text.includes('Lịch khám của tôi'), 'vet nav must include Lịch khám của tôi');
      assert.ok(text.indexOf('Trang chủ') < text.indexOf('Tổng quan'), 'Trang chủ trước Tổng quan');
      assert.ok(text.indexOf('Tổng quan') < text.indexOf('Lịch khám của tôi'), 'Tổng quan trước Lịch khám của tôi');
      assert.equal(text.includes('Đặt lịch hẹn'), false, 'vet nav must not include Đặt lịch hẹn');
      assert.equal(text.includes('Duyệt đối tác'), false, 'vet nav must not include Duyệt đối tác');
      assert.equal(text.includes('Quản lý bác sĩ'), false, 'vet nav must not include Quản lý bác sĩ');
      assert.ok(text.includes('Lịch làm việc'), 'vet nav must include Lịch làm việc');
      assert.ok(text.indexOf('Lịch khám của tôi') < text.indexOf('Lịch làm việc'), 'Lịch khám trước Lịch làm việc');
      assert.ok(nav.innerHTML.includes('vet-schedule.html'), 'Lịch làm việc trỏ tới vet-schedule.html');
    });

    await subTest.test('"Lịch làm việc" (bác sĩ) không hiện cho admin/provider/customer/guest', () => {
      for (const user of [null, { fullName: 'A', role: 'admin' }, { fullName: 'P', role: 'provider' }, { fullName: 'C', role: 'customer' }]) {
        const nav = runHeaderInVm(user, '/pages/booking.html');
        assert.equal(nav.textContent.includes('Lịch làm việc'), false, `role ${user ? user.role : 'guest'}`);
        assert.equal(nav.innerHTML.includes('vet-schedule.html'), false);
      }
    });

    await subTest.test('"Cơ sở liên kết" chỉ hiện cho bác sĩ, trỏ tới vet-facilities.html', () => {
      const vet = runHeaderInVm({ fullName: 'Dr. Vet', role: 'vet' }, '/pages/vet-facilities.html');
      assert.ok(vet.textContent.includes('Cơ sở liên kết'));
      assert.ok(vet.innerHTML.includes('vet-facilities.html'));
      assert.ok(vet.textContent.indexOf('Lịch làm việc') < vet.textContent.indexOf('Cơ sở liên kết'), 'Lịch làm việc trước Cơ sở liên kết');
      for (const user of [null, { fullName: 'A', role: 'admin' }, { fullName: 'P', role: 'provider' }, { fullName: 'C', role: 'customer' }]) {
        const nav = runHeaderInVm(user, '/pages/booking.html');
        assert.equal(nav.textContent.includes('Cơ sở liên kết'), false, `role ${user ? user.role : 'guest'}`);
        assert.equal(nav.innerHTML.includes('vet-facilities.html'), false);
      }
    });

    await subTest.test('"Liên kết bác sĩ" chỉ hiện cho provider (không admin/vet/customer/guest), trỏ tới provider-vet-links.html', () => {
      const prov = runHeaderInVm({ fullName: 'P', role: 'provider' }, '/pages/provider-vet-links.html');
      assert.ok(prov.textContent.includes('Liên kết bác sĩ'));
      assert.ok(prov.innerHTML.includes('provider-vet-links.html'));
      assert.ok(prov.textContent.indexOf('Hồ sơ cơ sở') < prov.textContent.indexOf('Liên kết bác sĩ'), 'Hồ sơ cơ sở trước Liên kết bác sĩ (cùng nhóm Cơ sở)');
      for (const user of [null, { fullName: 'A', role: 'admin' }, { fullName: 'V', role: 'vet' }, { fullName: 'C', role: 'customer' }]) {
        const nav = runHeaderInVm(user, '/pages/booking.html');
        assert.equal(nav.textContent.includes('Liên kết bác sĩ'), false, `role ${user ? user.role : 'guest'}`);
        assert.equal(nav.innerHTML.includes('provider-vet-links.html'), false);
      }
    });

    await subTest.test('customer và guest -> giữ nguyên nav mặc định', () => {
      const navGuest = runHeaderInVm(null, '/pages/booking.html');
      assert.ok(navGuest.textContent.includes('Đặt lịch hẹn'), 'guest keeps original nav');
      assert.ok(navGuest.textContent.includes('Trợ lý AI'), 'guest keeps original nav');

      const navCust = runHeaderInVm({ fullName: 'Customer A', role: 'customer' }, '/pages/booking.html');
      assert.ok(navCust.textContent.includes('Đặt lịch hẹn'), 'customer keeps original nav');
      assert.ok(navCust.textContent.includes('Trợ lý AI'), 'customer keeps original nav');
    });

    await subTest.test('mustChangePassword -> không dựng thêm gì ngoài nav tối thiểu', () => {
      const nav = runHeaderInVm({ fullName: 'Vet Temp', role: 'vet', mustChangePassword: true }, '/pages/change-password.html');
      // Không bị đổi thành role nav, giữ nguyên hoặc không thêm nav admin/provider
      assert.equal(nav.textContent.includes('Duyệt đối tác'), false);
      assert.equal(nav.textContent.includes('Quản lý bác sĩ'), false);
    });

    await subTest.test('đánh dấu active đúng theo pathname hiện tại', () => {
      const navAdmin = runHeaderInVm({ fullName: 'Admin User', role: 'admin' }, '/pages/admin-partners.html');
      assert.ok(navAdmin.innerHTML.includes('class="nav-group-item" aria-current="page">Duyệt đối tác</a>'), 'admin-partners.html: mục con có aria-current');
      assert.ok(navAdmin.innerHTML.includes('class="nav-group-btn active"'), 'admin-partners.html: nhóm Đối tác active');

      const navAdminDash = runHeaderInVm({ fullName: 'Admin User', role: 'admin' }, '/pages/admin-dashboard.html');
      assert.ok(navAdminDash.innerHTML.includes('class="nav-link active" aria-current="page">Tổng quan quản trị</a>'), 'admin-dashboard.html is marked active');
    });
  });

  await t.test('services.js and providers.js: hide customer-only booking actions for staff roles', async (subTest) => {
    const servicesJsPath = path.resolve(__dirname, '../../frontend/js/pages/services.js');
    const servicesJsCode = fs.readFileSync(servicesJsPath, 'utf8');

    const providersJsPath = path.resolve(__dirname, '../../frontend/js/pages/providers.js');
    const providersJsCode = fs.readFileSync(providersJsPath, 'utf8');

    const authGateJsPath = path.resolve(__dirname, '../../frontend/js/components/auth-gate.js');
    const authGateJsCode = fs.readFileSync(authGateJsPath, 'utf8');

    const headerJsPath = path.resolve(__dirname, '../../frontend/js/components/header.js');
    const headerJsCode = fs.readFileSync(headerJsPath, 'utf8');

    function createMockServicesDom() {
      const elements = new Map();
      class SimpleNode {
        constructor(id = '', tagName = 'div') {
          this.id = id;
          this.tagName = tagName.toUpperCase();
          this._innerHTML = '';
          this._textContent = '';
          this.hidden = false;
        }
        get innerHTML() { return this._innerHTML; }
        set innerHTML(val) {
          this._innerHTML = String(val ?? '');
          this._textContent = this._innerHTML.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
        }
        get textContent() { return this._textContent; }
        set textContent(val) {
          this._textContent = String(val ?? '');
          this._innerHTML = this._textContent;
        }
        addEventListener() {}
        querySelectorAll() { return []; }
      }

      const ledger = new SimpleNode('servicesLedger');
      const sort = new SimpleNode('sortSelect');
      sort.value = 'default';
      const count = new SimpleNode('servicesCount');
      const note = new SimpleNode('sampleNote');
      const filters = new SimpleNode('categoryFilters');
      const search = new SimpleNode('searchInput', 'input');
      const reset = new SimpleNode('resetFilters', 'button');

      const doc = {
        getElementById(id) {
          if (id === 'servicesLedger') return ledger;
          if (id === 'sortSelect') return sort;
          if (id === 'servicesCount') return count;
          if (id === 'sampleNote') return note;
          if (id === 'categoryFilters') return filters;
          if (id === 'searchInput') return search;
          if (id === 'resetFilters') return reset;
          if (id === 'providersList') return ledger;
          return null;
        },
        querySelectorAll() { return []; },
        addEventListener(event, cb) {
          if (event === 'DOMContentLoaded') {
            this._domCb = cb;
          }
        }
      };
      return { doc, ledger };
    }

    const sampleServices = [
      { id: 's1', category: 'medical', categoryLabel: 'Khám', name: 'Khám tổng quát', priceVnd: 200000, unit: 'lần', providerId: 'p1' }
    ];
    const sampleProviders = [
      { id: 'p1', name: 'Phòng khám Thú Y A', area: 'Quận 1', type: 'clinic' }
    ];

    function runServicesInVm(user) {
      const { doc, ledger } = createMockServicesDom();
      const ctx = vm.createContext({
        window: {
          location: { pathname: '/pages/services.html', search: '' },
          addEventListener() {}
        },
        URLSearchParams,
        document: doc,
        Fmt: {
          esc: (s) => String(s ?? ''),
          vnd: (v) => `${v} đ`
        },
        Rating: {
          summary: () => ''
        },
        Catalog: {
          providerLabel: () => 'Phòng khám A',
          sampleNotice: () => ''
        },
        Panel: {
          load: (target, fetcher, renderer) => {
            renderer(sampleServices);
          }
        },
        AuthService: {
          currentUser: () => user,
          pageUrl: (f) => f,
          homeUrl: () => '../index.html'
        }
      });
      vm.runInContext(servicesJsCode, ctx);
      if (doc._domCb) doc._domCb();
      return ledger;
    }

    function runProvidersInVm(user) {
      const { doc, ledger } = createMockServicesDom();
      const ctx = vm.createContext({
        window: {
          location: { pathname: '/pages/providers.html', search: '' },
          addEventListener() {},
          Rating: { summary: () => '' }
        },
        document: doc,
        Fmt: {
          esc: (s) => String(s ?? ''),
          vnd: (v) => `${v} đ`
        },
        Rating: {
          summary: () => ''
        },
        Catalog: {
          TYPE_LABEL: { clinic: 'Phòng khám' },
          sampleNotice: () => ''
        },
        Panel: {
          load: (target, fetcher, renderer) => {
            renderer([sampleProviders, sampleServices]);
          }
        },
        AuthService: {
          currentUser: () => user,
          pageUrl: (f) => f,
          homeUrl: () => '../index.html'
        }
      });
      vm.runInContext(providersJsCode, ctx);
      if (doc._domCb) doc._domCb();
      return ledger;
    }

    await subTest.test('services: admin/provider/vet KHÔNG có nút Đặt lịch; customer và khách CÓ', () => {
      const adminLedger = runServicesInVm({ role: 'admin' });
      assert.equal(adminLedger.innerHTML.includes('Đặt lịch'), false, 'admin must not see Đặt lịch on services');

      const provLedger = runServicesInVm({ role: 'provider' });
      assert.equal(provLedger.innerHTML.includes('Đặt lịch'), false, 'provider must not see Đặt lịch on services');

      const vetLedger = runServicesInVm({ role: 'vet' });
      assert.equal(vetLedger.innerHTML.includes('Đặt lịch'), false, 'vet must not see Đặt lịch on services');

      const custLedger = runServicesInVm({ role: 'customer' });
      assert.ok(custLedger.innerHTML.includes('Đặt lịch'), 'customer sees Đặt lịch on services');

      const guestLedger = runServicesInVm(null);
      assert.ok(guestLedger.innerHTML.includes('Đặt lịch'), 'guest sees Đặt lịch on services');
    });

    await subTest.test('header.js: hides footer booking links and bento booking for staff, shows for customer and guest', () => {
      class TestEl {
        constructor() {
          this.hidden = false;
          this.attributes = new Map();
        }
        setAttribute(k, v) { this.attributes.set(k, String(v)); }
        getAttribute(k) { return this.attributes.get(k); }
        remove() {}
      }

      const bentoNode = new TestEl();
      const bookingLi = new TestEl();
      const bookingLink = new TestEl();
      bookingLink.setAttribute('href', 'pages/booking.html');
      bookingLink.closest = (sel) => (sel === 'li' ? bookingLi : null);

      function runFooterCheck(userRole) {
        bentoNode.hidden = false;
        bookingLi.hidden = false;
        bookingLink.hidden = false;

        const doc = {
          querySelector(sel) {
            if (sel === '.main-nav') return new TestEl();
            if (sel === '#mobileMenuToggle') return new TestEl();
            return null;
          },
          querySelectorAll(sel) {
            if (sel === '.bento2-booking') return [bentoNode];
            if (sel === 'footer a[href*="booking.html"]') return [bookingLink];
            if (sel === '[data-auth-slot="header"]') return [new TestEl()];
            return [];
          },
          getElementById() { return null; },
          createElement() { return new TestEl(); },
          addEventListener() {},
          body: new TestEl()
        };

        const ctx = vm.createContext({
          window: {
            location: { pathname: '/index.html', search: '', href: '/index.html' },
            addEventListener() {},
            matchMedia: () => ({ addEventListener() {}, matches: false })
          },
          document: doc,
          Fmt: { esc: (s) => String(s ?? ''), initials: () => '', firstName: () => '' },
          AuthService: {
            currentUser: () => (userRole ? { fullName: 'Test User', role: userRole } : null),
            pageUrl: (f) => f,
            homeUrl: () => 'index.html',
            refresh: () => {}
          }
        });

        vm.runInContext(headerJsCode, ctx);
        return { bentoHidden: bentoNode.hidden, linkHidden: bookingLi.hidden };
      }

      // Staff roles: hidden
      const adminRes = runFooterCheck('admin');
      assert.equal(adminRes.bentoHidden, true, 'admin hides bento booking');
      assert.equal(adminRes.linkHidden, true, 'admin hides footer booking link');

      const provRes = runFooterCheck('provider');
      assert.equal(provRes.bentoHidden, true, 'provider hides bento booking');
      assert.equal(provRes.linkHidden, true, 'provider hides footer booking link');

      const vetRes = runFooterCheck('vet');
      assert.equal(vetRes.bentoHidden, true, 'vet hides bento booking');
      assert.equal(vetRes.linkHidden, true, 'vet hides footer booking link');

      // Customer and guest: visible
      const custRes = runFooterCheck('customer');
      assert.equal(custRes.bentoHidden, false, 'customer sees bento booking');
      assert.equal(custRes.linkHidden, false, 'customer sees footer booking link');

      const guestRes = runFooterCheck(null);
      assert.equal(guestRes.bentoHidden, false, 'guest sees bento booking');
      assert.equal(guestRes.linkHidden, false, 'guest sees footer booking link');
    });

    await subTest.test('providers: admin/provider/vet KHÔNG có nút Đặt lịch tại đây; customer và khách CÓ', () => {
      const adminList = runProvidersInVm({ role: 'admin' });
      assert.equal(adminList.innerHTML.includes('Đặt lịch tại đây'), false, 'admin must not see Đặt lịch tại đây');

      const provList = runProvidersInVm({ role: 'provider' });
      assert.equal(provList.innerHTML.includes('Đặt lịch tại đây'), false, 'provider must not see Đặt lịch tại đây');

      const vetList = runProvidersInVm({ role: 'vet' });
      assert.equal(vetList.innerHTML.includes('Đặt lịch tại đây'), false, 'vet must not see Đặt lịch tại đây');

      const custList = runProvidersInVm({ role: 'customer' });
      assert.ok(custList.innerHTML.includes('Đặt lịch tại đây'), 'customer sees Đặt lịch tại đây');

      const guestList = runProvidersInVm(null);
      assert.ok(guestList.innerHTML.includes('Đặt lịch tại đây'), 'guest sees Đặt lịch tại đây');
    });

    await subTest.test('AuthGate.panelHtml: forStaff=true render "Về trang chủ" và "Đăng xuất để dùng tài khoản chủ nuôi"', () => {
      const ctx = vm.createContext({
        window: {
          location: { pathname: '/pages/booking.html', search: '' },
          addEventListener() {}
        },
        document: { addEventListener() {}, body: null },
        Fmt: { esc: (s) => String(s ?? '') },
        AuthService: {
          pageUrl: (f) => f,
          homeUrl: () => '../index.html',
          isLoggedIn: () => true
        }
      });
      vm.runInContext(authGateJsCode, ctx);
      const staffPanel = ctx.window.AuthGate.panelHtml({
        title: 'Chỉ chủ nuôi mới đặt lịch được',
        text: 'Tài khoản hiện tại không phải tài khoản chủ nuôi.',
        forStaff: true
      });
      assert.ok(staffPanel.includes('Về trang chủ'), 'staff panel must have Về trang chủ');
      assert.ok(staffPanel.includes('Đăng xuất để dùng tài khoản chủ nuôi'), 'staff panel must have button to logout to customer');
      assert.equal(staffPanel.includes('Tạo tài khoản miễn phí'), false, 'staff panel must not prompt guest register');

      const guestPanel = ctx.window.AuthGate.panelHtml({
        title: 'Đăng nhập để đặt lịch',
        text: 'Lịch hẹn gắn với hồ sơ thú cưng của bạn.',
        forStaff: false
      });
      assert.ok(guestPanel.includes('Đăng nhập'), 'guest panel has Đăng nhập');
      assert.ok(guestPanel.includes('Tạo tài khoản miễn phí'), 'guest panel has Tạo tài khoản');
    });
  });

  await t.test('landing.css anti-flicker block covers all four hero/pcard elements', () => {
    const landingCssPath = path.resolve(__dirname, '../../frontend/css/landing.css');
    const landingCssContent = fs.readFileSync(landingCssPath, 'utf8');

    // Locate the anti-flicker rule block
    const ruleMatch = landingCssContent.match(/html\[data-auth="user"\]:not\(\[data-auth-ready\]\)[\s\S]*?\{[\s\S]*?visibility:\s*hidden;[\s\S]*?\}/);
    assert.ok(ruleMatch, 'Anti-flicker CSS rule block must exist in landing.css');

    const blockText = ruleMatch[0];
    assert.ok(blockText.includes('#heroTitle'), 'Anti-flicker block must include #heroTitle');
    assert.ok(blockText.includes('#heroSub'), 'Anti-flicker block must include #heroSub');
    assert.ok(blockText.includes('#heroActions'), 'Anti-flicker block must include #heroActions');
    assert.ok(blockText.includes('#pcardContent'), 'Anti-flicker block must include #pcardContent');
  });

  await t.test('pet switcher: hides nav for 1 pet, cycles 2 pets, persists in sessionStorage, and passes static checks', async (subTest) => {
    const twoPets = [
      { id: 'pet-1', name: 'Little Hu', species: 'dog', breed: 'Poodle', ageMonths: 24, weightKg: 4.5, photo: null },
      { id: 'pet-2', name: 'Mochi', species: 'cat', breed: 'British Shorthair', ageMonths: 18, weightKg: 3.8, photo: null },
    ];

    function setupWithStorage({ pets, initialStorage = {} }) {
      const store = new Map(Object.entries(initialStorage));
      const env = setupTestEnvironment({
        currentUser: { id: 'u1', role: 'customer', fullName: 'Nguyễn Minh' },
        petListImpl: async () => pets,
      });
      env.context.window.sessionStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
      };
      return { env, store };
    }

    await subTest.test('1 pet: pcardNav is hidden', async () => {
      const { env } = setupWithStorage({ pets: [twoPets[0]] });
      env.triggerDomContentLoaded();
      await new Promise((r) => setTimeout(r, 20));
      const pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
      assert.ok(pcardHtml.includes('id="pcardNav" hidden'), 'pcardNav must have hidden attribute for 1 pet');
    });

    await subTest.test('2 pets: cycles forward and backward and syncs both columns', async () => {
      const { env } = setupWithStorage({ pets: twoPets });
      env.triggerDomContentLoaded();
      await new Promise((r) => setTimeout(r, 20));

      let pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
      let heroActionsHtml = env.dom.getElementById('heroActions').innerHTML;
      assert.ok(!pcardHtml.includes('id="pcardNav" hidden'), 'pcardNav must be visible for 2 pets');
      assert.ok(pcardHtml.includes('1 / 2'), 'Initial counter is 1 / 2');
      assert.ok(pcardHtml.includes('Little Hu'), 'Initial pet is Little Hu');
      assert.ok(heroActionsHtml.includes('Đặt lịch cho Little Hu'), 'Hero CTA shows Little Hu');

      const clickHandlers = env.docListeners.get('click') || [];
      const click = (action) => {
        for (const fn of clickHandlers) {
          fn({
            target: { closest: (sel) => (sel === `[data-action="${action}"]` ? {} : null) },
            preventDefault: () => {},
          });
        }
      };

      click('next-pet');
      await new Promise((r) => setTimeout(r, 20));
      pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
      heroActionsHtml = env.dom.getElementById('heroActions').innerHTML;
      assert.ok(pcardHtml.includes('2 / 2'), 'Counter updates to 2 / 2');
      assert.ok(pcardHtml.includes('Mochi'), 'Card updates to Mochi');
      assert.ok(heroActionsHtml.includes('Đặt lịch cho Mochi'), 'Hero CTA updates to Mochi');
      assert.ok(pcardHtml.includes('pages/health-records.html?pet=pet-2'), 'Health link updates to pet-2');

      click('next-pet');
      await new Promise((r) => setTimeout(r, 20));
      pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
      assert.ok(pcardHtml.includes('1 / 2') && pcardHtml.includes('Little Hu'), 'Wraps forward to 1 / 2');

      click('prev-pet');
      await new Promise((r) => setTimeout(r, 20));
      pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
      assert.ok(pcardHtml.includes('2 / 2') && pcardHtml.includes('Mochi'), 'Wraps backward to 2 / 2');
    });

    await subTest.test('restores selected pet from sessionStorage on reload', async () => {
      const { env } = setupWithStorage({
        pets: twoPets,
        initialStorage: { petcare_landing_pet_id: 'pet-2' },
      });
      env.triggerDomContentLoaded();
      await new Promise((r) => setTimeout(r, 20));
      const pcardHtml = env.dom.getElementById('pcardContent').innerHTML;
      assert.ok(pcardHtml.includes('2 / 2') && pcardHtml.includes('Mochi'), 'Restores Mochi from sessionStorage');
    });

    await subTest.test('static checks: no res.data, no style="", no onclick, valid CSS vars', () => {
      const indexHtml = fs.readFileSync(path.resolve(__dirname, '../../frontend/index.html'), 'utf8');
      const landingCss = fs.readFileSync(path.resolve(__dirname, '../../frontend/css/landing.css'), 'utf8');
      const styleCss = fs.readFileSync(path.resolve(__dirname, '../../frontend/css/style.css'), 'utf8');

      assert.ok(!/res\.data|\.data\?\./.test(landingJsCode), 'landing.js must not use res.data');
      assert.ok(!/\bonclick\s*=/i.test(landingJsCode) && !/\bonclick\s*=/i.test(indexHtml), 'No inline onclick');
      assert.ok(!/\sstyle\s*=\s*"/i.test(indexHtml), 'index.html must not have inline style=""');

      const definedVars = new Set([...styleCss.matchAll(/--([a-zA-Z0-9-]+)\s*:/g)].map((m) => `--${m[1]}`));
      const usedVars = [...landingCss.matchAll(/var\((--[a-zA-Z0-9-]+)\)/g)].map((m) => m[1]);
      for (const v of usedVars) {
        assert.ok(definedVars.has(v), `CSS variable ${v} in landing.css must be defined in style.css`);
      }
    });
  });
});
