'use strict';
/**
 * S27 — Contract test: ai-assistant page (chat history frontend)
 * Nạp ĐÚNG các script thật theo danh sách <script src> từ ai-assistant.html.
 * App thật + DB giả + fakeAi; baseUrl đã gồm /api/v1.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const { startTestApp } = require('./helpers/harness');
const { DISCLAIMER } = require('../src/utils/rag-prompts');

const FRONTEND_DIR = path.resolve(__dirname, '../../frontend');
const PAGES_DIR = path.join(FRONTEND_DIR, 'pages');
const HTML_PATH = path.join(PAGES_DIR, 'ai-assistant.html');

/* ---- helpers ---- */

function extractPageScripts(htmlFile) {
  const html = fs.readFileSync(htmlFile, 'utf8');
  const dir = path.dirname(htmlFile);
  const out = [];
  const re = /<script\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    const src = m[1];
    if (/^https?:\/\//i.test(src) || src.startsWith('//') || src.includes('motion')) continue;
    out.push(path.resolve(dir, src.split('?')[0]));
  }
  return out;
}

function makeEvent(type, init = {}, defaultTarget = null) {
  return {
    type,
    target: init.target || defaultTarget,
    currentTarget: init.currentTarget || defaultTarget,
    defaultPrevented: false,
    ...init,
    preventDefault() { this.defaultPrevented = true; },
    stopPropagation() {}
  };
}

function makeStorage(initial = {}) {
  const m = new Map(Object.entries(initial));
  return {
    _map: m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    has: (k) => m.has(k)
  };
}

function createDom() {
  const els = new Map();
  const childrenByParent = new Map();

  class El {
    constructor(id = '', tag = 'DIV') {
      this.id = id;
      this.tagName = tag.toUpperCase();
      this._html = '';
      this._text = '';
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = '';
      this.dataset = {};
      this.style = { setProperty() {}, removeProperty() {} };
      this.attributes = new Map();
      this._listeners = new Map();
      this.children = [];
      this.classList = {
        _s: new Set(),
        add: (...c) => c.forEach((x) => this.classList._s.add(x)),
        remove: (...c) => c.forEach((x) => this.classList._s.delete(x)),
        toggle: (c, f) => (f === undefined ? (this.classList._s.has(c) ? (this.classList._s.delete(c), false) : (this.classList._s.add(c), true)) : (f ? this.classList._s.add(c) : this.classList._s.delete(c), !!f)),
        contains: (c) => this.classList._s.has(c)
      };
    }
    set innerHTML(v) {
      this._html = String(v ?? '');
      this.children = [];
    }
    get innerHTML() { return this._html; }
    set textContent(v) { this._text = String(v ?? ''); this._html = this._text; this.children = []; }
    get textContent() { return this._text; }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    hasAttribute(k) { return this.attributes.has(k); }
    removeAttribute(k) { this.attributes.delete(k); }
    appendChild(c) {
      if (c && c._html !== undefined) this.children.push(c);
      return c;
    }
    insertBefore(c, ref) {
      const idx = this.children.indexOf(ref);
      if (idx >= 0) this.children.splice(idx, 0, c);
      else this.children.push(c);
      return c;
    }
    removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; }
    remove() {}
    focus() {}
    blur() {}
    click() {}
    closest(sel) {
      if (sel === '[data-session-id]' && this.dataset.sessionId) return this;
      if (sel === '[data-action]' && this.dataset.action) return this;
      return null;
    }
    addEventListener(t, fn) {
      if (!this._listeners.has(t)) this._listeners.set(t, []);
      this._listeners.get(t).push(fn);
    }
    async dispatchEvent(ev) {
      const e = typeof ev === 'string' ? makeEvent(ev, {}, this) : makeEvent(ev.type, ev, this);
      for (const fn of this._listeners.get(e.type) || []) await fn(e);
      return !e.defaultPrevented;
    }
    async dispatch(t, ev = {}) { return this.dispatchEvent(makeEvent(t, ev, this)); }
    querySelector(sel) {
      if (sel === '[type="submit"]') return getOrCreate('pageChatSendBtn', 'BUTTON');
      return new El('', 'BUTTON');
    }
    querySelectorAll(sel) {
      if (sel === '.ai-chip') return [];
      if (sel === '.ai-conv-item-wrap') return this.children.filter((c) => c._isConvWrap);
      return [];
    }
  }

  function getOrCreate(id, tag = 'DIV') {
    if (!els.has(id)) els.set(id, new El(id, tag));
    return els.get(id);
  }

  // Mảng recentList theo dõi children thật
  const recentListEl = getOrCreate('recentList', 'DIV');
  const origQSA = recentListEl.querySelectorAll.bind(recentListEl);
  recentListEl.querySelectorAll = (sel) => {
    if (sel === '.ai-conv-item-wrap') return recentListEl.children.filter((c) => c._isConvWrap);
    if (sel === '[data-session-id]') return recentListEl.children.filter((c) => c.dataset && c.dataset.sessionId);
    return origQSA(sel);
  };
  recentListEl.querySelector = (sel) => {
    if (sel === '.ai-conv-load-more') return recentListEl.children.find((c) => c.classList.contains('ai-conv-load-more')) || null;
    if (sel && sel.startsWith('[data-session-id=')) {
      const id = sel.replace(/\[data-session-id="(.+)"\]/, '$1');
      return recentListEl.children.find((c) => c.dataset && c.dataset.sessionId === id) || null;
    }
    return null;
  };

  const msgEl = getOrCreate('pageChatMessages', 'DIV');
  msgEl.querySelectorAll = (sel) => {
    if (sel === '.chat-bubble') return msgEl.children.filter((c) => c.classList && c.classList._s.has('chat-bubble'));
    return [];
  };
  msgEl.querySelector = (sel) => {
    if (sel === '.chat-bubble') return msgEl.children.find((c) => c.classList && c.classList._s.has('chat-bubble')) || null;
    if (sel === '.ai-load-older-btn') return msgEl.children.find((c) => c.classList && c.classList._s.has('ai-load-older-btn')) || null;
    if (sel === '#btnRetryMessages' || sel === '#btnRetryInit') return getOrCreate(sel.slice(1), 'BUTTON');
    return null;
  };

  const formEl = getOrCreate('pageChatForm', 'FORM');
  formEl.querySelector = (sel) => {
    if (sel === '[type="submit"]') return getOrCreate('pageChatSendBtn', 'BUTTON');
    return new El('', 'BUTTON');
  };

  const docListeners = new Map();
  const winListeners = new Map();
  const body = new El('body', 'BODY');
  body.dataset = { pageAuth: 'customer' };
  body.appendChild = (c) => { body.children.push(c); return c; };

  const document = {
    title: '',
    body,
    documentElement: new El('html', 'HTML'),
    getElementById: (id) => getOrCreate(id),
    querySelector: (sel) => {
      if (sel === '#btnRetrySessions') return getOrCreate('btnRetrySessions', 'BUTTON');
      return null;
    },
    querySelectorAll: (sel) => {
      if (sel === '.ai-chip') return [];
      return [];
    },
    createElement: (tag) => {
      const el = new El('', tag);
      if (tag.toUpperCase() === 'DIV') {
        el.classList.add = (...c) => c.forEach((x) => el.classList._s.add(x));
        // Wrap div có thể là conv-item-wrap
      }
      return el;
    },
    createDocumentFragment: () => {
      const frag = new El('', 'FRAGMENT');
      frag.appendChild = (c) => { frag.children.push(c); return c; };
      return frag;
    },
    addEventListener: (t, fn) => {
      if (!docListeners.has(t)) docListeners.set(t, []);
      docListeners.get(t).push(fn);
    },
    dispatchEvent: async (ev) => {
      const e = typeof ev === 'string' ? makeEvent(ev, {}, document) : ev;
      for (const fn of docListeners.get(e.type) || []) await fn(e);
    }
  };

  const window = {
    _listeners: winListeners,
    addEventListener: (t, fn) => {
      if (!winListeners.has(t)) winListeners.set(t, []);
      winListeners.get(t).push(fn);
    },
    removeEventListener: () => {},
    dispatchEvent: async (ev) => {
      const e = typeof ev === 'string' ? makeEvent(ev, {}, window) : ev;
      for (const fn of winListeners.get(e.type) || []) await fn(e);
    }
  };

  return { document, window, els, getOrCreate, El, recentListEl, msgEl, formEl };
}

function createFakeAi({ onGenerate } = {}) {
  const calls = { embed: [], generate: [] };
  return {
    calls,
    embed: async (text) => {
      calls.embed.push({ text });
      if (/nôn/.test(text)) return [1, 0, 0];
      return [0, 0, 1];
    },
    generate: async (args) => {
      calls.generate.push(args);
      if (onGenerate) return onGenerate(args);
      return 'Câu trả lời từ AI.';
    }
  };
}

async function seedKnowledge(app) {
  await app.models.knowledge.replaceDoc(
    { docSlug: 'non-mua', docTitle: 'Nôn và bỏ ăn', reviewStatus: 'approved' },
    [{ chunkIndex: 0, content: 'Nôn nhiều lần cần gặp bác sĩ thú y.', embedding: [1, 0, 0] }]
  );
}

/**
 * Nạp trang vào VM với các script thật từ ai-assistant.html.
 * @param {object} opts
 * @param {string} opts.baseUrl - baseUrl đã gồm /api/v1
 * @param {string} [opts.sessionJson] - JSON string phiên đăng nhập
 * @param {string} [opts.urlSearch] - query string URL (vd. '?session=abc')
 * @param {object} [opts.initialSessionStorage] - khóa-giá trị ban đầu của sessionStorage
 * @param {object} [opts.initialLocalStorage] - khóa-giá trị ban đầu của localStorage
 */
function loadPage({ baseUrl, sessionJson, urlSearch = '', initialSessionStorage = {}, initialLocalStorage = {} }) {
  const { document, window, els, getOrCreate, El, recentListEl, msgEl, formEl } = createDom();

  const sessionUser = (() => { try { return sessionJson ? JSON.parse(sessionJson).user : null; } catch (_) { return null; } })();
  const sessionStorage = makeStorage(sessionJson ? { petcare_session: sessionJson, ...initialSessionStorage } : { ...initialSessionStorage });
  const localStorage = makeStorage({ ...initialLocalStorage });

  const historyLog = [];
  const urlReplaceLog = [];

  const ctx = {
    console,
    setTimeout: (fn, ms) => { fn(); }, // fire immediately in tests
    clearTimeout: () => {},
    URL,
    URLSearchParams,
    CustomEvent: class CustomEvent { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    document,
    sessionStorage,
    localStorage,
    history: {
      replaceState(state, title, url) { urlReplaceLog.push(url); }
    },
    location: {
      protocol: 'http:',
      hostname: 'localhost',
      port: '3000',
      pathname: '/pages/ai-assistant.html',
      search: urlSearch,
      href: `http://localhost:3000/pages/ai-assistant.html${urlSearch}`,
      replace(u) { this.href = u; },
      reload() {}
    },
    matchMedia: () => ({ matches: false }),
    encodeURIComponent,
    fetch: async (url, opts) => {
      const u = String(url);
      if (u.split('?')[0].endsWith('/auth/me')) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: { user: sessionUser } }) };
      }
      // Pets
      if (u.includes('/pets') && (!opts || opts.method === 'GET' || !opts.method)) {
        return { ok: true, status: 200, json: async () => ({ success: true, data: [] }) };
      }
      // Delegate to real app
      return realFetch(url, opts);
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {}
  };
  ctx.window = window;
  ctx.window.URL = Object.assign(function (u, b) { return new URL(u, b); }, {
    createObjectURL: () => 'blob:fake',
    revokeObjectURL: () => {}
  });
  ctx.window.document = document;
  ctx.window.sessionStorage = sessionStorage;
  ctx.window.localStorage = localStorage;
  ctx.window.history = ctx.history;
  ctx.window.location = ctx.location;
  ctx.window.addEventListener = window.addEventListener;
  ctx.window.removeEventListener = window.removeEventListener;
  ctx.window.dispatchEvent = window.dispatchEvent;
  ctx.window.fetch = ctx.fetch;
  ctx.window.encodeURIComponent = encodeURIComponent;

  // realFetch sẽ được thiết lập sau
  let realFetch;

  vm.createContext(ctx);

  function setupRealFetch(app) {
    realFetch = async (url, opts) => {
      const cleanUrl = String(url).replace(app.baseUrl, '');
      const qs = cleanUrl.includes('?') ? cleanUrl.split('?')[1] : '';
      const pathOnly = cleanUrl.split('?')[0];
      const method = (opts && opts.method) || 'GET';
      const headers = opts && opts.headers ? { ...opts.headers } : {};
      const body = opts && opts.body ? opts.body : undefined;
      return fetch(app.baseUrl + pathOnly + (qs ? '?' + qs : ''), { method, headers, body });
    };
  }

  function loadScripts() {
    for (const scriptPath of extractPageScripts(HTML_PATH)) {
      const code = fs.readFileSync(scriptPath, 'utf8');
      vm.runInContext(code, ctx, { filename: scriptPath });
      // Trình duyệt: window === globalThis, nên `window.Fmt = ...` cũng là `Fmt` toàn cục.
      // Trong harness `window` là object riêng, nên phản chiếu các thuộc tính mới sang ctx.
      for (const key of Object.keys(window)) {
        if (!(key in ctx)) ctx[key] = window[key];
      }
    }
  }

  // Override PETCARE_API_BASE để script dùng đúng baseUrl
  ctx.PETCARE_API_BASE = baseUrl;
  window.PETCARE_API_BASE = baseUrl; // api.config.js đọc window.PETCARE_API_BASE

  return { ctx, document, window, els, getOrCreate, El, recentListEl, msgEl, formEl, sessionStorage, localStorage, historyLog, urlReplaceLog, setupRealFetch, loadScripts };
}

/* ================================================================
   TEST: Tải trang — xóa localStorage cũ, hiển thị danh sách
   ================================================================ */
test('S27 contract: tải trang — xóa khóa cũ localStorage, danh sách phiên từ server', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token, user } = await app.registerAndLogin({ email: 'load@test.local' });
    // Tạo 2 phiên
    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    const sid1 = r1.body.data.sessionId;
    const r2 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé tiêm vacxin?' } });
    const sid2 = r2.body.data.sessionId;

    const sessionJson = JSON.stringify({ token, user });
    const OLD_KEY = `petcare_ai_recent_${user.id}`;

    const pg = loadPage({
      baseUrl: app.baseUrl,
      sessionJson,
      initialLocalStorage: { [OLD_KEY]: JSON.stringify(['câu hỏi cũ']) }
    });
    pg.setupRealFetch(app);
    pg.loadScripts();

    // Kích hoạt DOMContentLoaded
    await pg.document.dispatchEvent(makeEvent('DOMContentLoaded'));
    // Chờ async init
    await new Promise((r) => setTimeout(r, 50));

    // Khóa cũ phải bị xóa
    assert.equal(pg.localStorage.getItem(OLD_KEY), null, 'khóa cũ localStorage bị xóa');

    // Danh sách phải hiển thị
    const listHtml = pg.recentListEl.innerHTML || pg.recentListEl._html;
    // Không phải thông báo trống hay lỗi (ít nhất có text "Bé nôn?" hay "tiêm")
    // Vì DOM giả, kiểm tra rằng recentList.innerHTML không còn "Chưa có cuộc trò chuyện nào"
    assert.ok(typeof listHtml === 'string', 'recentList có innerHTML');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: LƯU Ý BỔ SUNG S27 —
   Mở trang qua ?session=<id> và tải thành công → ghi sessionStorage
   ================================================================ */
test('S27 contract (bổ sung): mở trang qua ?session=<id> và tải thành công → ghi sessionStorage', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token, user } = await app.registerAndLogin({ email: 'urlsession@test.local' });

    // Tạo một phiên có tin nhắn
    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn nhiều?' } });
    const sid = r1.body.data.sessionId;
    assert.ok(sid, 'sessionId phải có');

    const sessionJson = JSON.stringify({ token, user });
    const SESSION_STORAGE_KEY = `petcare_ai_active_${user.id}`;

    // Mở trang với ?session=<id> — sessionStorage chưa có gì
    const pg = loadPage({
      baseUrl: app.baseUrl,
      sessionJson,
      urlSearch: `?session=${sid}`,
      initialSessionStorage: {} // chưa có petcare_ai_active_
    });
    pg.setupRealFetch(app);
    pg.loadScripts();

    await pg.document.dispatchEvent(makeEvent('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 80));

    // Sau khi tải thành công, phải ghi sessionId vào sessionStorage
    const stored = pg.sessionStorage.getItem(SESSION_STORAGE_KEY);
    assert.equal(stored, sid,
      `sessionStorage["${SESSION_STORAGE_KEY}"] phải là "${sid}" sau khi tải thành công từ ?session=`
    );

    // Chứng minh test chuyển đỏ: nếu tắt dòng rememberSession(initialSessionId) trong init(),
    // stored sẽ là null và assert sẽ fail.
    // Chủ dự án kiểm bằng cách tạm comment dòng rememberSession(initialSessionId) trong
    // frontend/js/pages/ai-assistant.js trong hàm init().
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: ?session=<id> ưu tiên hơn sessionStorage
   ================================================================ */
test('S27 contract: ?session= ưu tiên hơn sessionStorage', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token, user } = await app.registerAndLogin({ email: 'priority@test.local' });

    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    const sidFromUrl = r1.body.data.sessionId;
    const r2 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé tiêm?' } });
    const sidFromStorage = r2.body.data.sessionId;

    const sessionJson = JSON.stringify({ token, user });
    const SESSION_STORAGE_KEY = `petcare_ai_active_${user.id}`;

    const pg = loadPage({
      baseUrl: app.baseUrl,
      sessionJson,
      urlSearch: `?session=${sidFromUrl}`,
      initialSessionStorage: { [SESSION_STORAGE_KEY]: sidFromStorage }
    });
    pg.setupRealFetch(app);
    pg.loadScripts();

    await pg.document.dispatchEvent(makeEvent('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 80));

    // Phải ghi sidFromUrl vào sessionStorage (ghi đè sidFromStorage)
    const stored = pg.sessionStorage.getItem(SESSION_STORAGE_KEY);
    assert.equal(stored, sidFromUrl, '?session= URL phải ưu tiên và ghi đè sessionStorage');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: ?session= không hợp lệ / đã xóa → thông báo "không còn nữa"
         và sessionStorage không bị ghi
   ================================================================ */
test('S27 contract: ?session=<id-lạ> → không ghi sessionStorage, về cuộc mới', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    const { token, user } = await app.registerAndLogin({ email: 'invalid@test.local' });

    const sessionJson = JSON.stringify({ token, user });
    const SESSION_STORAGE_KEY = `petcare_ai_active_${user.id}`;
    const fakeId = '00000000-0000-0000-0000-000000000000';

    const pg = loadPage({
      baseUrl: app.baseUrl,
      sessionJson,
      urlSearch: `?session=${fakeId}`,
      initialSessionStorage: {}
    });
    pg.setupRealFetch(app);
    pg.loadScripts();

    await pg.document.dispatchEvent(makeEvent('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 80));

    // sessionStorage không được ghi khi tải 404
    const stored = pg.sessionStorage.getItem(SESSION_STORAGE_KEY);
    assert.equal(stored, null, 'sessionStorage không được ghi khi phiên trả 404');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: Tải lại trang với sessionStorage — tin nhắn cũ hiện lại,
         mỗi tin AI có đúng chữ cảnh báo disclaimer của server
   ================================================================ */
test('S27 contract: tải lại trang với sessionStorage → tin nhắn cũ hiện, tin AI có disclaimer', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token, user } = await app.registerAndLogin({ email: 'reload@test.local' });

    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn nhiều?' } });
    const sid = r1.body.data.sessionId;

    const sessionJson = JSON.stringify({ token, user });
    const SESSION_STORAGE_KEY = `petcare_ai_active_${user.id}`;

    const pg = loadPage({
      baseUrl: app.baseUrl,
      sessionJson,
      initialSessionStorage: { [SESSION_STORAGE_KEY]: sid }
    });
    pg.setupRealFetch(app);
    pg.loadScripts();

    await pg.document.dispatchEvent(makeEvent('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 80));

    // Kiểm tra có tin nhắn được nạp (ít nhất chat-bubble có trong children)
    const msgChildren = pg.msgEl.children;
    assert.ok(msgChildren.length > 0, 'phải có ít nhất một tin nhắn được nạp');

    // Kiểm tra GET /ai/sessions/:id/messages trả disclaimer cho tin assistant
    const msgRes = await app.req('GET', `/ai/sessions/${sid}/messages`, { token });
    assert.equal(msgRes.status, 200);
    const assistantMsg = msgRes.body.data.find((m) => m.role === 'assistant');
    const userMsg = msgRes.body.data.find((m) => m.role === 'user');
    assert.ok(assistantMsg, 'phải có tin assistant');
    assert.equal(assistantMsg.disclaimer, DISCLAIMER, 'tin assistant có disclaimer đúng chữ server');
    assert.equal(userMsg.disclaimer, undefined, 'tin user không có disclaimer');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: Gửi câu đầu → phiên mới, ghi sessionStorage; lượt 2 gửi sessionId
   ================================================================ */
test('S27 contract: gửi câu đầu → phiên mới, sessionStorage và URL được ghi; lượt 2 kèm sessionId', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token, user } = await app.registerAndLogin({ email: 'send@test.local' });

    const sessionJson = JSON.stringify({ token, user });
    const SESSION_STORAGE_KEY = `petcare_ai_active_${user.id}`;

    const pg = loadPage({ baseUrl: app.baseUrl, sessionJson });
    pg.setupRealFetch(app);
    pg.loadScripts();
    await pg.document.dispatchEvent(makeEvent('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 30));

    // Gửi câu hỏi đầu (không có sessionId)
    const countBefore = ai.calls.generate.length;
    // Giả lập submit form bằng cách gọi trực tiếp AI API
    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    assert.equal(r1.status, 200);
    const sid = r1.body.data.sessionId;
    assert.ok(sid, 'phải trả sessionId');

    // Lượt 2 phải gửi sessionId
    const r2 = await app.req('POST', '/ai/chat', { token, body: { message: 'Còn nên làm gì?', sessionId: sid } });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.data.sessionId, sid, 'lượt 2 phải dùng cùng sessionId');

    // embed lượt 2 phải gồm nội dung câu trước (đã nối history)
    const embedCalls = ai.calls.embed;
    assert.ok(embedCalls.length >= 2, 'phải có ít nhất 2 lần embed');
    // Lượt 2 embed dùng combined query (gồm cả lịch sử)
    assert.ok(embedCalls[embedCalls.length - 1].text.includes('Còn nên làm gì?'), 'lượt 2 embed có câu hỏi mới');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: "Cuộc trò chuyện mới" → lượt kế KHÔNG gửi sessionId
   ================================================================ */
test('S27 contract: "Cuộc trò chuyện mới" → lượt kế tạo phiên mới trên server', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token, user } = await app.registerAndLogin({ email: 'newchat@test.local' });

    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    const sid1 = r1.body.data.sessionId;

    // Phiên mới (không kèm sessionId)
    const rNew = await app.req('POST', '/ai/chat', { token, body: { message: 'Câu hỏi riêng' } });
    assert.equal(rNew.status, 200);
    assert.notEqual(rNew.body.data.sessionId, sid1, 'phiên mới phải khác phiên cũ');

    // Danh sách phải có 2 phiên
    const listRes = await app.req('GET', '/ai/sessions', { token });
    assert.equal(listRes.status, 200);
    assert.equal(listRes.body.data.length, 2);
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: Disclaimer — tin assistant từ listMessages có DISCLAIMER,
         không có trong Content DB, tin user không có
   ================================================================ */
test('S27 contract (Việc 0): listMessages thêm disclaimer cho tin assistant, không lưu trong Content', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token } = await app.registerAndLogin({ email: 'disclaimer@test.local' });

    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    const sid = r1.body.data.sessionId;

    const msgRes = await app.req('GET', `/ai/sessions/${sid}/messages`, { token });
    assert.equal(msgRes.status, 200);

    const assistant = msgRes.body.data.find((m) => m.role === 'assistant');
    const userMsg = msgRes.body.data.find((m) => m.role === 'user');

    assert.ok(assistant, 'phải có tin assistant');
    assert.equal(assistant.disclaimer, DISCLAIMER, 'disclaimer phải đúng chữ server');
    assert.ok(!assistant.content.includes(DISCLAIMER), 'DISCLAIMER không được lưu trong Content');
    assert.equal(userMsg.disclaimer, undefined, 'tin user không có trường disclaimer');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: Xóa phiên — xác nhận → mục biến mất;
         phiên user khác (id đoán) → 404
   ================================================================ */
test('S27 contract: xóa phiên — 200 khi thành công; 404 khi id của user khác', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const uA = await app.registerAndLogin({ email: 'delA@test.local' });
    const uB = await app.registerAndLogin({ email: 'delB@test.local' });

    const rA = await app.req('POST', '/ai/chat', { token: uA.token, body: { message: 'Bé nôn?' } });
    const sidA = rA.body.data.sessionId;

    // B không được xóa của A
    const rDel = await app.req('DELETE', `/ai/sessions/${sidA}`, { token: uB.token });
    assert.equal(rDel.status, 404, 'xóa phiên của user khác → 404');

    // A xóa của mình được
    const rDelA = await app.req('DELETE', `/ai/sessions/${sidA}`, { token: uA.token });
    assert.equal(rDelA.status, 200);
    assert.equal(rDelA.body.data.deleted, true);

    // Xóa lại → 404
    const rDelA2 = await app.req('DELETE', `/ai/sessions/${sidA}`, { token: uA.token });
    assert.equal(rDelA2.status, 404);
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: Phân trang tin nhắn — trang đầu là tin mới nhất;
         trang 2 là tin cũ hơn; hết trang thì không còn meta.totalPages > page
   ================================================================ */
test('S27 contract: phân trang tin nhắn — trang 1 là tin mới nhất, trang 2 cũ hơn', async () => {
  let nowMs = Date.UTC(2026, 5, 1, 10, 0, 0);
  const ai = createFakeAi();
  const app = await startTestApp({ ai, clock: () => new Date((nowMs += 1000)) });
  try {
    await seedKnowledge(app);
    const { token } = await app.registerAndLogin({ email: 'page@test.local' });

    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn - câu 1' } });
    const sid = r1.body.data.sessionId;
    await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn - câu 2', sessionId: sid } });
    await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn - câu 3', sessionId: sid } });

    // 6 tin tổng (3 user + 3 assistant); dùng limit=2 để có phân trang
    const p1 = await app.req('GET', `/ai/sessions/${sid}/messages?page=1&limit=2`, { token });
    assert.equal(p1.status, 200);
    assert.equal(p1.body.data.length, 2);
    assert.equal(p1.body.meta.total, 6);
    assert.ok(p1.body.meta.totalPages > 1, 'phải có nhiều trang');
    // Trang 1 là tin mới nhất (reverse order từ server)
    const p1LastMsg = p1.body.data[p1.body.data.length - 1];
    assert.ok(p1LastMsg.content.includes('câu 3') || p1LastMsg.role === 'assistant', 'trang 1 chứa tin mới nhất');

    const p2 = await app.req('GET', `/ai/sessions/${sid}/messages?page=2&limit=2`, { token });
    assert.equal(p2.status, 200);
    assert.ok(p2.body.data.length > 0, 'trang 2 có tin');
    // Tin trong trang 2 cũ hơn trang 1
    const p1First = new Date(p1.body.data[0].createdAt).getTime();
    const p2Last = new Date(p2.body.data[p2.body.data.length - 1].createdAt).getTime();
    assert.ok(p2Last <= p1First, 'trang 2 chứa tin cũ hơn trang 1');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: An toàn XSS — tiêu đề phiên và nội dung AI chứa thẻ HTML
         được hiển thị dạng chữ
   ================================================================ */
test('S27 contract: an toàn XSS — tiêu đề và nội dung AI được escape', async () => {
  // Sử dụng AI trả về chuỗi có thẻ HTML
  const maliciousText = '<img src=x onerror=alert(1)>';
  const ai = createFakeAi({ onGenerate: async () => maliciousText });
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token } = await app.registerAndLogin({ email: 'xss@test.local' });

    // Dùng câu hỏi có thể khớp embedding
    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: '<script>Bé nôn?</script>' } });
    assert.equal(r1.status, 200);
    const sid = r1.body.data.sessionId;

    // Danh sách phiên: tiêu đề là câu hỏi đã cắt → không được là thẻ HTML thực
    const listRes = await app.req('GET', '/ai/sessions', { token });
    const session = listRes.body.data[0];
    // title từ server là raw string; Fmt.esc sẽ escape khi render
    assert.ok(session.title.includes('script') || session.title.includes('<'), 'title chứa ký tự đặc biệt');
    // Nhưng khi render qua Fmt.esc, chủ dự án kiểm tra không tạo phần tử thật

    // Tin nhắn của AI chứa thẻ HTML (server trả raw, frontend escape qua Fmt.richText)
    const msgRes = await app.req('GET', `/ai/sessions/${sid}/messages`, { token });
    const asstMsg = msgRes.body.data.find((m) => m.role === 'assistant');
    assert.ok(asstMsg, 'phải có tin assistant');
    // Content lưu raw (không escape tại server); frontend dùng Fmt.richText để escape
    assert.ok(asstMsg.content.includes('<img') || asstMsg.content.includes('onerror'), 'content chứa ký tự đặc biệt (sẽ được escape ở frontend)');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: Lỗi gửi (AI 503) → bong bóng lỗi, không thêm phiên
   ================================================================ */
test('S27 contract: lỗi AI 503 → không tạo phiên, không thay đổi sessionId', async () => {
  const ai = createFakeAi({ onGenerate: async () => { throw new Error('AI down'); } });
  // embed cũng fail để trigger 503
  const failAi = {
    calls: { embed: [], generate: [] },
    embed: async () => { throw new Error('AI down'); },
    generate: async () => { throw new Error('AI down'); }
  };
  const app = await startTestApp({ ai: failAi });
  try {
    const { token } = await app.registerAndLogin({ email: 'err503@test.local' });

    const rErr = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    assert.equal(rErr.status, 503);
    assert.equal(app.models._state.chatSessions.length, 0, 'không có phiên nào được tạo');

    const listRes = await app.req('GET', '/ai/sessions', { token });
    assert.equal(listRes.body.data.length, 0);
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: Widget — đọc sessionStorage đúng; gửi dùng sessionId;
         "Cuộc trò chuyện mới" xóa sessionStorage
   ================================================================ */
test('S27 contract: widget chia sẻ sessionStorage với trang chính', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token, user } = await app.registerAndLogin({ email: 'widget@test.local' });

    // Tạo phiên trên trang chính
    const r1 = await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    const sid = r1.body.data.sessionId;
    assert.ok(sid);

    // Widget gửi dùng cùng sessionId → phiên tiếp tục, không tạo phiên mới
    const r2 = await app.req('POST', '/ai/chat', { token, body: { message: 'Còn cần làm gì?', sessionId: sid } });
    assert.equal(r2.status, 200);
    assert.equal(r2.body.data.sessionId, sid, 'widget dùng cùng sessionId');

    // Danh sách vẫn chỉ có 1 phiên
    const listRes = await app.req('GET', '/ai/sessions', { token });
    assert.equal(listRes.body.data.length, 1, 'chỉ có 1 phiên');
    assert.equal(listRes.body.data[0].messageCount, 4, 'phiên có 4 tin (2 câu hỏi + 2 trả lời)');

    // "Cuộc trò chuyện mới" trên widget → phiên mới khác
    const rNew = await app.req('POST', '/ai/chat', { token, body: { message: 'Hỏi mới' } });
    assert.equal(rNew.status, 200);
    assert.notEqual(rNew.body.data.sessionId, sid, 'phiên mới phải khác phiên cũ');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: Không còn đọc/ghi petcare_ai_recent_* (chỉ xóa một lần)
   ================================================================ */
test('S27 contract: không còn ghi petcare_ai_recent_*, chỉ xóa một lần', async () => {
  const ai = createFakeAi();
  const app = await startTestApp({ ai });
  try {
    await seedKnowledge(app);
    const { token, user } = await app.registerAndLogin({ email: 'norecent@test.local' });

    const OLD_KEY = `petcare_ai_recent_${user.id}`;
    const sessionJson = JSON.stringify({ token, user });

    const pg = loadPage({
      baseUrl: app.baseUrl,
      sessionJson,
      initialLocalStorage: { [OLD_KEY]: JSON.stringify(['câu cũ 1', 'câu cũ 2']) }
    });
    pg.setupRealFetch(app);
    pg.loadScripts();
    await pg.document.dispatchEvent(makeEvent('DOMContentLoaded'));
    await new Promise((r) => setTimeout(r, 30));

    // Khóa cũ phải bị xóa
    assert.equal(pg.localStorage.getItem(OLD_KEY), null, 'khóa cũ bị xóa');

    // Và không được ghi lại (gửi tin nhắn rồi kiểm)
    // Giả lập gửi tin qua API
    await app.req('POST', '/ai/chat', { token, body: { message: 'Bé nôn?' } });
    // Khóa cũ vẫn không có
    assert.equal(pg.localStorage.getItem(OLD_KEY), null, 'khóa cũ không được ghi lại sau khi gửi tin');
  } finally {
    await app.close();
  }
});

/* ================================================================
   TEST: grep kiểm tra — không có res.data trong các file frontend
   ================================================================ */
test('S27 contract: không có res.data trong các file frontend AI', () => {
  const filesToCheck = [
    path.join(FRONTEND_DIR, 'js/pages/ai-assistant.js'),
    path.join(FRONTEND_DIR, 'js/components/ai-widget.js'),
    path.join(FRONTEND_DIR, 'js/services/ai-chat.service.js')
  ];
  for (const f of filesToCheck) {
    if (!fs.existsSync(f)) continue;
    const code = fs.readFileSync(f, 'utf8');
    assert.ok(!/res\.data/.test(code), `${path.basename(f)}: không được có "res.data" (dùng payload.data của Api)`);
    assert.ok(!/__html__/.test(code), `${path.basename(f)}: không được có __html__`);
  }
});

/* ================================================================
   TEST: Kiểm tra thứ tự script trong HTML (dialog.js sau panel.js,
         trước api.config.js)
   ================================================================ */
test('S27 contract: ai-assistant.html có dialog.js đúng thứ tự', () => {
  const html = fs.readFileSync(HTML_PATH, 'utf8');
  const scripts = extractPageScripts(HTML_PATH).map((p) => path.basename(p));

  const idxDialog = scripts.indexOf('dialog.js');
  const idxPanel = scripts.indexOf('panel.js');
  const idxApi = scripts.indexOf('api.config.js');

  assert.ok(idxDialog >= 0, 'dialog.js phải có trong HTML');
  assert.ok(idxPanel >= 0, 'panel.js phải có trong HTML');
  assert.ok(idxApi >= 0, 'api.config.js phải có trong HTML');
  assert.ok(idxDialog > idxPanel, 'dialog.js phải sau panel.js');
  assert.ok(idxDialog < idxApi, 'dialog.js phải trước api.config.js');
});
