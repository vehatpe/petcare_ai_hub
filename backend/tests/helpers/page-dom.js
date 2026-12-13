'use strict';
/**
 * DOM giả tối thiểu để nạp script THẬT của một trang theo <script src> (QUY TẮC 11/13e):
 * không giả Dialog/Panel/Fmt/Toast/Api; `fetch` trỏ về app thật (harness.baseUrl đã gồm /api/v1) + DB giả.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FRONTEND = path.resolve(__dirname, '..', '..', '..', 'frontend');
const SKIPPED = new Set(['auth-gate.js', 'header.js', 'motion-boot.js', 'motion.js']);

function scriptsOf(htmlPath) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  const out = [];
  const re = /<script\s+src="([^"]+)"/g;
  let m;
  while ((m = re.exec(html))) out.push(path.resolve(path.dirname(htmlPath), m[1]));
  return out;
}

const escText = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (v) => escText(v).replace(/"/g, '&quot;');
const VOID_TAGS = new Set(['input', 'br', 'img']);

/** Chuỗi hóa một nút tạo bằng createElement (chỉ dùng cho nút có `_tag`). */
function serializeNode(n) {
  const attrs = Object.keys(n.attributes).map((k) => ` ${k}="${escAttr(n.attributes[k])}"`).join('')
    + (n.hidden ? ' hidden' : '') + (n.disabled ? ' disabled' : '');
  if (VOID_TAGS.has(n._tag)) return `<${n._tag}${attrs}>`;
  const inner = n._tree ? n._kids.map(serializeNode).join('') : escText(n._text);
  return `<${n._tag}${attrs}>${inner}</${n._tag}>`;
}

// Móc do openPage gắn: đăng ký id mới vào getElementById, và theo dõi focus (activeElement).
const hooks = { registry: null, onFocus: null, onBlur: null };

function makeEl(id) {
  const listeners = new Map();
  const subs = new Map();
  let disabled = false;
  const el = {
    id, hidden: false, open: false, dataset: {}, className: '', value: '', checked: false, attributes: {},
    removed: false, _html: '', _text: '', _subs: subs, _isEl: true, _kids: [], _tree: false, parentNode: null,
    get disabled() { return disabled; },
    set disabled(v) { disabled = Boolean(v); if (disabled && hooks.onBlur) hooks.onBlur(el); },
    style: { setProperty() {} },
    get innerHTML() { return this._tree ? this._kids.map(serializeNode).join('') : this._html; },
    set innerHTML(v) {
      this._kids.forEach((k) => { k.parentNode = null; });
      this._kids = []; this._tree = false;
      this._html = String(v ?? ''); this._text = this._html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    },
    get textContent() { return this._tree ? this._kids.map((k) => k.textContent).join('') : this._text; },
    set textContent(v) {
      this._kids.forEach((k) => { k.parentNode = null; });
      this._kids = []; this._tree = false;
      this._text = String(v ?? ''); this._html = this._text;
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
      if (k === 'id') { this.id = String(v); if (hooks.registry) hooks.registry.set(String(v), this); }
    },
    getAttribute(k) {
      if (this.attributes[k] !== undefined) return this.attributes[k];
      if (k.startsWith('data-')) {
        const key = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        if (this.dataset && this.dataset[key] !== undefined) return String(this.dataset[key]);
      }
      return null;
    },
    removeAttribute(k) { delete this.attributes[k]; },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener(t, fn) { if (!listeners.has(t)) listeners.set(t, []); listeners.get(t).push(fn); },
    fire(t, ev = {}) {
      const event = { type: t, target: ev.target || el, preventDefault() {}, ...ev };
      for (const fn of listeners.get(t) || []) fn(event);
    },
    showModal() { this.open = true; },
    close() { this.open = false; this.fire('close'); },
    querySelector(sel) {
      if (sel === '[data-panel-retry]') {
        if (!this._html.includes('data-panel-retry')) return null;
        if (!this._retry) this._retry = makeEl('retry');
        return this._retry;
      }
      if (id === 'dialog' && ['#confirmTitle', '#confirmText', '[data-act="cancel"]', '[data-act="ok"]'].includes(sel)) {
        if (!subs.has(sel)) {
          const sub = makeEl(sel);
          if (sel === '[data-act="ok"]') sub.setAttribute('data-act', 'ok');
          if (sel === '[data-act="cancel"]') sub.setAttribute('data-act', 'cancel');
          subs.set(sel, sub);
        }
        return subs.get(sel);
      }
      let present = true;
      if (sel.startsWith('#')) present = this._html.includes(`id="${sel.slice(1)}"`);
      else if (sel.startsWith('[')) present = this._html.includes(sel.slice(1, -1).split('=')[0]);
      else if (!(sel.startsWith('.toast-') || sel === 'button')) present = false;
      if (!present) return null;
      if (!subs.has(sel)) subs.set(sel, makeEl(sel));
      return subs.get(sel);
    },
    querySelectorAll() { return []; },
    matches() { return false; },
    closest(sel) {
      if (!el.dataset || !el.dataset.action) return null;
      if (sel === '[data-action]') return el;
      const wanted = [...sel.matchAll(/\[data-action="([^"]+)"\]/g)].map((m) => m[1]);
      return wanted.includes(el.dataset.action) ? el : null;
    },
    focus() { if (hooks.onFocus) hooks.onFocus(el); },
    click() { this.clicks = (this.clicks || 0) + 1; },
    remove() {
      this.removed = true;
      if (this.parentNode) {
        const i = this.parentNode._kids.indexOf(this);
        if (i !== -1) this.parentNode._kids.splice(i, 1);
        this.parentNode = null;
      }
    },
    appendChild(c) { return this.insertBefore(c, null); },
    insertBefore(c, ref) {
      if (!c || !c._isEl) return c;
      if (c.parentNode) { const j = c.parentNode._kids.indexOf(c); if (j !== -1) c.parentNode._kids.splice(j, 1); }
      if (!this._tree) { this._kids = []; this._tree = true; }
      const at = ref ? this._kids.indexOf(ref) : -1;
      if (at === -1) this._kids.push(c); else this._kids.splice(at, 0, c);
      c.parentNode = this;
      return c;
    }
  };
  return el;
}

/**
 * @param app      kết quả startTestApp
 * @param opts.html tên tệp trong frontend/pages (vd 'vet-schedule.html')
 * @param opts.session {token,user} hoặc null
 * @param opts.search  chuỗi query (vd '?service=abc')
 * @param opts.now     Date cố định cho `new Date()` trong trang
 * @param opts.hash    chuỗi fragment ban đầu (vd. '#token=abc'); mặc định ''
 * @param opts.clipboard true → có `navigator.clipboard.writeText` ghi vào `clipboardWrites` (mặc định: không có `navigator`)
 * @param opts.unrefTimers true → mọi hẹn giờ không giữ tiến trình sống (trang có đếm ngược/chuyển trang trễ)
 * @param opts.fetchOverride (method,url,init) => Response|null|throw
 */
async function openPage(app, { html, session, search = '', hash = '', now, fetchOverride, settleMs = 250, withOpen = false, clipboard = false, unrefTimers = false }) {
  const htmlPath = path.join(FRONTEND, 'pages', html);
  const elements = new Map();
  const created = [];
  const kids = [];
  const dialogs = [];
  const docListeners = new Map();
  const store = new Map();
  const calls = [];
  const openedTabs = [];
  const navigations = []; // đối số các lần location.replace/assign
  const historyCalls = []; // đối số url của history.replaceState
  const clipboardWrites = [];
  if (session) store.set('petcare_session', JSON.stringify(session));

  const document = {
    title: '',
    activeElement: null,
    documentElement: { classList: { add() {}, remove() {} }, dataset: {}, style: { setProperty() {} } },
    body: {
      dataset: {},
      classList: { add() {}, remove() {} },
      appendChild(c) { kids.push(c); if (c && c.id === 'dialog') dialogs.push(c); return c; }
    },
    getElementById(id) { if (!elements.has(id)) elements.set(id, makeEl(id)); return elements.get(id); },
    createElement(tag) { const e = makeEl(tag); e._tag = tag; created.push(e); return e; },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    addEventListener(t, fn) { if (!docListeners.has(t)) docListeners.set(t, []); docListeners.get(t).push(fn); },
    removeEventListener() {}
  };

  const port = new URL(app.baseUrl).port || '3000';
  const origin = new URL(app.baseUrl).origin;
  const FixedDate = now
    ? class extends Date {
      constructor(...a) { if (a.length) super(...a); else super(now.getTime()); }
      static now() { return now.getTime(); }
    }
    : Date;

  const scrollCalls = [];
  hooks.registry = elements;
  hooks.onFocus = (e) => { document.activeElement = e; };
  hooks.onBlur = (e) => { if (document.activeElement === e) document.activeElement = null; };

  const windowObj = {
    scrollY: 0,
    scrollTo: (...a) => { scrollCalls.push(a); },
    location: {
      hostname: '127.0.0.1', port, protocol: 'http:', origin, pathname: `/pages/${html}`, search, hash, href: `${origin}/pages/${html}${search}${hash}`,
      replace(u) { navigations.push(String(u)); },
      assign(u) { navigations.push(String(u)); }
    },
    history: {
      replaceState(_state, _title, url) {
        historyCalls.push(url === undefined ? undefined : String(url));
        if (url === undefined || url === null) return;
        const u = new URL(String(url), `${origin}/pages/${html}`);
        windowObj.location.search = u.search;
        windowObj.location.hash = u.hash;
        windowObj.location.href = u.href;
      }
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document,
    addEventListener() {},
    dispatchEvent() {},
    CustomEvent: class { constructor(t) { this.type = t; } },
    FormData: globalThis.FormData,
    // Hẹn giờ dài (vd. thu hồi blob URL sau 60 giây) không được giữ tiến trình test sống.
    setTimeout: (fn, ms, ...a) => { const h = setTimeout(fn, ms, ...a); if ((unrefTimers || ms >= 10000) && h && h.unref) h.unref(); return h; },
    clearTimeout, URL, URLSearchParams,
    fetch: async (url, init = {}) => {
      const method = (init.method || 'GET').toUpperCase();
      const fullUrl = String(url).startsWith('/') ? `${origin}${url}` : String(url);
      const isForm = typeof FormData !== 'undefined' && init.body instanceof FormData;
      calls.push({
        method,
        url: fullUrl,
        body: init.body && !isForm ? JSON.parse(init.body) : null,
        // multipart: chỉ ghi tên trường + đặc điểm tệp (không giữ nội dung)
        form: isForm ? [...init.body.entries()].map(([name, v]) => ({ name, isFile: typeof v !== 'string', size: v && v.size, type: v && v.type })) : null
      });
      if (fetchOverride) {
        const res = await fetchOverride(method, fullUrl, init);
        if (res) return res;
      }
      return globalThis.fetch(fullUrl, init);
    }
  };
  if (clipboard) {
    windowObj.navigator = { clipboard: { writeText: async (text) => { clipboardWrites.push(String(text)); } } };
  }
  if (withOpen) {
    windowObj.open = () => {
      const tab = { closed: false, location: { href: '' }, close() { this.closed = true; } };
      openedTabs.push(tab);
      return tab;
    };
  }
  windowObj.window = windowObj;
  windowObj.globalThis = windowObj;
  Object.assign(windowObj, {
    AbortController: globalThis.AbortController,
    Intl, Date: FixedDate, Number, String, Boolean, Array, Object, JSON, Math, Promise, Error, RegExp, Set, Map,
    encodeURIComponent, decodeURIComponent
  });

  const ctx = vm.createContext(windowObj);
  for (const file of scriptsOf(htmlPath)) {
    if (SKIPPED.has(path.basename(file))) continue;
    vm.runInContext(fs.readFileSync(file, 'utf8'), ctx, { filename: file });
  }
  for (const fn of docListeners.get('DOMContentLoaded') || []) fn({ type: 'DOMContentLoaded' });

  const settle = (ms = settleMs) => new Promise((r) => setTimeout(r, ms));
  await settle();

  const el = (id) => document.getElementById(id);
  const fire = (id, type, props = {}) => {
    const t = makeEl(props.id || 'input');
    Object.assign(t, props);
    el(id).fire(type, { target: t });
  };
  const click = (rootId, action, dataset = {}) => {
    const btn = makeEl(`btn-${action}`);
    btn.dataset = { action, ...dataset };
    el(rootId).fire('click', { target: btn });
  };
  const toastTitles = () => created
    .map((e) => e._subs.get('.toast-title'))
    .filter(Boolean)
    .map((e) => e.textContent);
  const toastMessages = () => created
    .map((e) => e._subs.get('.toast-message'))
    .filter(Boolean)
    .map((e) => e.textContent);
  const modals = () => kids.filter((k) => !k.removed && k._html.includes('data-modal-confirm'));

  return {
    el, fire, click, settle, calls, openedTabs, navigations, historyCalls, clipboardWrites, scrollCalls, win: windowObj, document, store, dialogs, toastTitles, toastMessages, modals,
    bodyKids: () => kids.filter((k) => !k.removed),
    getCalls: (method, part) => calls.filter((c) => (!method || c.method === method) && (!part || c.url.includes(part)))
  };
}

module.exports = { openPage, makeEl, FRONTEND };
