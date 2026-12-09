'use strict';
/**
 * DOM tối thiểu nhưng có CẤU TRÚC THẬT (phân tích HTML thành cây phần tử) để kiểm hành vi menu:
 * querySelector/All (tag, .class, #id, [attr], [attr="v"], tổ hợp con cháu), closest, thuộc tính `hidden`,
 * classList, focus, sự kiện nổi bọt lên document. Dùng với script thật của frontend (header.js, ...).
 * Không thay thế thành phần cần kiểm: chỉ dựng môi trường chạy.
 */
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const FRONTEND = path.resolve(__dirname, '..', '..', '..', 'frontend');
const VOID = new Set(['img', 'input', 'br', 'hr', 'meta', 'link']);

function decode(text) {
  return text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

class MiniEl {
  constructor(doc, tag) {
    this.ownerDocument = doc;
    this.tagName = String(tag).toUpperCase();
    this.attrs = new Map();
    this.children = [];
    this.parentElement = null;
    this._rawHtml = '';
    this._text = '';
    this._listeners = new Map();
    this.removed = false;
    this.style = { setProperty() {}, removeProperty() {} };
  }

  get id() { return this.attrs.get('id') || ''; }
  set id(v) { this.attrs.set('id', String(v)); }
  get className() { return this.attrs.get('class') || ''; }
  set className(v) { this.attrs.set('class', String(v)); }
  get hidden() { return this.attrs.has('hidden'); }
  set hidden(v) { if (v) this.attrs.set('hidden', ''); else this.attrs.delete('hidden'); }
  get classList() {
    const el = this;
    const read = () => el.className.split(/\s+/).filter(Boolean);
    return {
      contains: (c) => read().includes(c),
      add: (...cs) => { el.className = [...new Set([...read(), ...cs])].join(' '); },
      remove: (...cs) => { el.className = read().filter((c) => !cs.includes(c)).join(' '); },
      toggle: (c, force) => {
        const has = read().includes(c);
        const want = force === undefined ? !has : Boolean(force);
        if (want && !has) el.className = [...read(), c].join(' ');
        if (!want && has) el.className = read().filter((x) => x !== c).join(' ');
        return want;
      }
    };
  }

  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.has(k) ? this.attrs.get(k) : null; }
  hasAttribute(k) { return this.attrs.has(k); }
  removeAttribute(k) { this.attrs.delete(k); }

  get innerHTML() { return this._rawHtml || this.children.map(serialize).join(''); }
  set innerHTML(html) {
    this._rawHtml = String(html ?? '');
    this.children = [];
    this._text = '';
    parseInto(this.ownerDocument, this, this._rawHtml);
  }

  get textContent() {
    return (this._text + this.children.map((c) => c.textContent).join(' ')).replace(/\s+/g, ' ').trim();
  }
  set textContent(v) { this.children = []; this._text = String(v ?? ''); this._rawHtml = this._text; }

  appendChild(child) {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  remove() {
    this.removed = true;
    if (this.parentElement) this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
    this.parentElement = null;
  }

  focus() { this.ownerDocument.activeElement = this; }

  /** `dataset` suy từ các thuộc tính data-* (chỉ đọc, camelCase như trình duyệt). */
  get dataset() {
    const out = {};
    for (const [k, v] of this.attrs) {
      if (k.startsWith('data-')) out[k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase())] = v;
    }
    return out;
  }

  get firstElementChild() { return this.children[0] || null; }
  get parentNode() { return this.parentElement; }
  /** <template>: `content` là một phần tử chứa phần đã phân tích từ innerHTML. */
  get content() { return this; }

  replaceWith(node) {
    const parent = this.parentElement;
    if (!parent) return;
    const i = parent.children.indexOf(this);
    parent.children[i] = node;
    node.parentElement = parent;
    this.parentElement = null;
    this.removed = true;
  }

  insertAdjacentHTML(position, html) {
    if (position !== 'beforeend') throw new Error('mini-dom: chỉ hỗ trợ beforeend');
    const holder = new MiniEl(this.ownerDocument, 'div');
    parseInto(this.ownerDocument, holder, String(html));
    for (const c of holder.children) this.appendChild(c);
    this._rawHtml = '';
  }

  addEventListener(type, fn) {
    if (!this._listeners.has(type)) this._listeners.set(type, []);
    this._listeners.get(type).push(fn);
  }
  removeEventListener() {}

  descendants() {
    const out = [];
    for (const c of this.children) { out.push(c, ...c.descendants()); }
    return out;
  }

  matches(sel) { return sel.split(',').some((part) => matchesCompound(this, part.trim())); }
  closest(sel) {
    for (let el = this; el; el = el.parentElement) if (el.matches(sel)) return el;
    return null;
  }
  querySelectorAll(sel) { return queryAll(this, sel); }
  querySelector(sel) { return queryAll(this, sel)[0] || null; }
}

function escText(t) { return t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
function serialize(el) {
  const attrs = [...el.attrs].map(([k, v]) => (v === '' ? ` ${k}` : ` ${k}="${v.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"`)).join('');
  const tag = el.tagName.toLowerCase();
  if (VOID.has(tag)) return `<${tag}${attrs}>`;
  return `<${tag}${attrs}>${escText(el._text)}${el.children.map(serialize).join('')}</${tag}>`;
}

/* ---------- selectors ---------- */
function splitCompound(sel) {
  const parts = [];
  const re = /([#.]?[A-Za-z][\w-]*)|\[([\w:-]+)(?:([*^$]?=)(?:"([^"]*)"|([^\]]*)))?\]|\*/g;
  let m;
  let used = 0;
  while ((m = re.exec(sel))) {
    used += m[0].length;
    if (m[1]) {
      if (m[1][0] === '#') parts.push({ k: 'id', v: m[1].slice(1) });
      else if (m[1][0] === '.') parts.push({ k: 'class', v: m[1].slice(1) });
      else parts.push({ k: 'tag', v: m[1].toUpperCase() });
    } else if (m[2]) {
      parts.push({ k: 'attr', name: m[2], op: m[3], v: m[4] !== undefined ? m[4] : m[5] });
    }
  }
  if (used !== sel.length) throw new Error(`mini-dom: selector không hỗ trợ: ${sel}`);
  return parts;
}

function matchesCompound(el, sel) {
  return splitCompound(sel).every((p) => {
    if (p.k === 'tag') return el.tagName === p.v;
    if (p.k === 'id') return el.id === p.v;
    if (p.k === 'class') return el.classList.contains(p.v);
    if (!el.hasAttribute(p.name)) return false;
    if (p.v === undefined) return true;
    const have = el.getAttribute(p.name);
    if (p.op === '*=') return have.includes(p.v);
    if (p.op === '^=') return have.startsWith(p.v);
    if (p.op === '$=') return have.endsWith(p.v);
    return have === p.v;
  });
}

function queryAll(root, selector) {
  if (selector.includes(',')) {
    const parts = selector.split(',').map((x) => x.trim());
    return root.descendants().filter((el) => parts.some((p) => queryAll(root, p).includes(el)));
  }
  const chain = selector.trim().split(/\s+/);
  const last = chain[chain.length - 1];
  return root.descendants().filter((el) => {
    if (!matchesCompound(el, last)) return false;
    let cur = el.parentElement;
    for (let i = chain.length - 2; i >= 0; i -= 1) {
      while (cur && cur !== root && !matchesCompound(cur, chain[i])) cur = cur.parentElement;
      if (!cur || cur === root) return false;
      cur = cur.parentElement;
    }
    return true;
  });
}

/* ---------- HTML parser ---------- */
function parseInto(doc, parent, html) {
  const tokenRe = /<!--[\s\S]*?-->|<\/([A-Za-z][\w-]*)\s*>|<([A-Za-z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?)*)\s*(\/?)>|([^<]+)/g;
  const stack = [parent];
  let m;
  while ((m = tokenRe.exec(html))) {
    const top = stack[stack.length - 1];
    if (m[1]) {
      const idx = stack.map((e) => e.tagName).lastIndexOf(m[1].toUpperCase());
      if (idx > 0) stack.length = idx;
    } else if (m[2]) {
      const el = new MiniEl(doc, m[2]);
      const attrRe = /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
      let a;
      while ((a = attrRe.exec(m[3] || ''))) {
        const value = a[2] !== undefined ? a[2] : (a[3] !== undefined ? a[3] : (a[4] !== undefined ? a[4] : ''));
        el.attrs.set(a[1], decode(value));
      }
      top.appendChild(el);
      if (!m[4] && !VOID.has(m[2].toLowerCase())) stack.push(el);
    } else if (m[5] !== undefined) {
      top._text += decode(m[5]);
    }
  }
}

/* ---------- document + window ---------- */
const SHELL = `
  <header class="site-header">
    <a class="brand-logo" href="../index.html">PetCare AI Hub</a>
    <nav class="main-nav" aria-label="Điều hướng chính">
      <a href="../index.html" class="nav-link">Trang chủ</a>
      <a href="services.html" class="nav-link">Dịch vụ Thú cưng</a>
      <a href="providers.html" class="nav-link">Cơ sở &amp; Phòng khám</a>
      <a href="booking.html" class="nav-link">Đặt lịch hẹn</a>
      <a href="ai-assistant.html" class="nav-link">Trợ lý AI</a>
    </nav>
    <div class="header-actions">
      <div class="header-account" data-auth-slot="header"></div>
      <button type="button" class="mobile-menu-toggle" id="mobileMenuToggle"></button>
    </div>
  </header>
  <main><button type="button" id="outside">ngoài</button></main>
  <footer><ul data-auth-slot="footer-account"></ul></footer>`;

/**
 * Mở một "trang" giả với script thật. opts: { file: 'provider-dashboard.html', session: {token,user}|null,
 * scripts: [đường dẫn tương đối frontend], shell: html thay cho SHELL }.
 * Ngữ cảnh vm CHÍNH LÀ window (giống trình duyệt), nên script dùng được biến toàn cục Fmt/Api/AuthService.
 */
function openHeaderPage({ file = 'booking.html', session = null, scripts, shell = SHELL, fireEvents = true, fetchImpl, timers } = {}) {
  const store = new Map();
  if (session) store.set('petcare_session', JSON.stringify(session));
  const makeStorage = () => ({
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  });

  const docListeners = new Map();
  const doc = {
    activeElement: null,
    visibilityState: 'visible',
    hidden: false,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, []);
      docListeners.get(type).push(fn);
    },
    removeEventListener() {},
    createElement: (tag) => new MiniEl(doc, tag),
    getElementById: (id) => body.descendants().find((e) => e.id === id) || null,
    querySelector: (sel) => body.querySelector(sel),
    querySelectorAll: (sel) => body.querySelectorAll(sel),
    documentElement: new MiniEl(null, 'html')
  };
  const body = new MiniEl(doc, 'body');
  doc.body = body;
  body.innerHTML = shell;
  doc.documentElement.ownerDocument = doc;

  const winListeners = new Map();
  const win = {
    document: doc,
    location: { pathname: `/pages/${file}`, search: '', protocol: 'http:', port: '3000', hostname: '127.0.0.1', href: `http://127.0.0.1:3000/pages/${file}` },
    localStorage: makeStorage(),
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, []);
      winListeners.get(type).push(fn);
    },
    dispatchEvent(ev) { for (const fn of winListeners.get(ev.type) || []) fn(ev); },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init && init.detail; } },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    MutationObserver: class { observe() {} disconnect() {} },
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    // `fetchImpl` / `timers` (tùy chọn): test chuông thông báo nối fetch tới app thật và điều khiển đồng hồ polling.
    fetch: fetchImpl || (async () => { throw new TypeError('offline'); }),
    URL, URLSearchParams, Intl, Date, JSON, Promise, Set, Map,
    setTimeout: timers ? timers.setTimeout : setTimeout,
    clearTimeout: timers ? timers.clearTimeout : clearTimeout,
    console
  };
  win.window = win;
  vm.createContext(win);
  for (const rel of scripts) {
    vm.runInContext(fs.readFileSync(path.join(FRONTEND, rel), 'utf8'), win, { filename: rel });
  }

  /** Phát sự kiện: listener của chính phần tử, rồi nổi bọt lên các cha, cuối cùng document. */
  function fire(target, type, init = {}) {
    const ev = {
      type, target, relatedTarget: init.relatedTarget || null, key: init.key, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}
    };
    for (let el = target; el; el = el.parentElement) {
      for (const fn of el._listeners.get(type) || []) fn(ev);
    }
    for (const fn of docListeners.get(type) || []) fn(ev);
    return ev;
  }

  return {
    win,
    doc,
    body,
    fire,
    click: (el) => fire(el, 'click'),
    key: (el, key) => fire(el, 'keydown', { key }),
    $: (sel) => body.querySelector(sel),
    $$: (sel) => body.querySelectorAll(sel),
    authChanged: () => win.dispatchEvent({ type: 'petcare:auth-changed' }),
    docListeners
  };
}

const HEADER_SCRIPTS = [
  'js/utils/format.js',
  'js/config/api.config.js',
  'js/services/auth.service.js',
  'js/components/header.js'
];

module.exports = { MiniEl, openHeaderPage, HEADER_SCRIPTS, FRONTEND };
