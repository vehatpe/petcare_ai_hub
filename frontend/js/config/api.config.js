/**
 * PetCare AI Hub - API client
 * Base URL: same-origin `/api/v1` when served over http(s) (the backend serves this folder),
 * otherwise http://localhost:3000/api/v1 (e.g. when index.html is opened from disk).
 * Override with window.PETCARE_API_BASE before this script loads.
 *
 * Exposed as window.Api (request helpers + session store) and window.ApiError.
 */
(function () {
  'use strict';

  const SESSION_KEY = 'petcare_session';
  // Static dev servers (VS Code Live Server 5500/5501) do not host the API: send calls to the backend on :3000.
  const STATIC_DEV_PORTS = ['5500', '5501'];
  function defaultBase() {
    const loc = window.location;
    if (!/^https?:$/.test(loc.protocol)) return 'http://localhost:3000/api/v1';
    if (STATIC_DEV_PORTS.indexOf(String(loc.port)) !== -1) return `${loc.protocol}//${loc.hostname}:3000/api/v1`;
    return '/api/v1';
  }
  const BASE = (window.PETCARE_API_BASE || defaultBase()).replace(/\/$/, '');

  function assetUrl(url) {
    if (!url) return null;
    const s = String(url);
    if (/^(https?:|data:|blob:)/i.test(s)) return s;
    const loc = window.location || {};
    const isDevStatic = loc.protocol === 'file:' || STATIC_DEV_PORTS.indexOf(String(loc.port)) !== -1;
    if (s.startsWith('/uploads/') && isDevStatic) {
      const apiOrigin = BASE.replace(/\/api\/v1$/, '');
      if (apiOrigin) return apiOrigin + s;
    }
    return s;
  }

  class ApiError extends Error {
    constructor(status, code, message, errors, data) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
      this.code = code || 'error';
      this.errors = errors || {};
      // Dữ liệu kèm theo lỗi (vd. 409 schedule_*: danh sách lịch hẹn bị ảnh hưởng); null khi máy chủ không trả.
      this.data = data === undefined ? null : data;
    }
  }

  /* ---------- Session store: { token, user } ---------- */
  function readFrom(store) {
    try {
      const raw = store.getItem(SESSION_KEY);
      const parsed = raw ? JSON.parse(raw) : null;
      return parsed && parsed.token && parsed.user ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  const session = {
    get() {
      return readFrom(sessionStorage) || readFrom(localStorage);
    },
    set(value, remember) {
      this.clear(true);
      try {
        (remember ? localStorage : sessionStorage).setItem(SESSION_KEY, JSON.stringify(value));
      } catch (_) { /* storage blocked: the session lasts for this page only */ }
      notify();
    },
    /** Update the cached user without changing where the session is stored. */
    updateUser(user) {
      const current = this.get();
      if (!current) return;
      if (JSON.stringify(current.user) === JSON.stringify(user)) return;
      const store = readFrom(sessionStorage) ? sessionStorage : localStorage;
      try { store.setItem(SESSION_KEY, JSON.stringify({ token: current.token, user })); } catch (_) { /* ignore */ }
      notify();
    },
    /** Update the cached token without changing where the session is stored. */
    updateToken(token) {
      const current = this.get();
      if (!current || !token) return;
      if (current.token === token) return;
      const store = readFrom(sessionStorage) ? sessionStorage : localStorage;
      try { store.setItem(SESSION_KEY, JSON.stringify({ token, user: current.user })); } catch (_) { /* ignore */ }
      notify();
    },
    clear(silent) {
      try { sessionStorage.removeItem(SESSION_KEY); } catch (_) { /* ignore */ }
      try { localStorage.removeItem(SESSION_KEY); } catch (_) { /* ignore */ }
      if (!silent) notify();
    }
  };

  function notify() {
    window.dispatchEvent(new CustomEvent('petcare:auth-changed'));
  }

  window.addEventListener('storage', (e) => {
    if (e.key === SESSION_KEY) notify(); // login/logout in another tab
  });

  /* ---------- Requests ---------- */
  function buildUrl(path, query) {
    let url = BASE + path;
    if (query) {
      const qs = new URLSearchParams();
      Object.keys(query).forEach((k) => { if (query[k] !== undefined && query[k] !== null && query[k] !== '') qs.set(k, query[k]); });
      const text = qs.toString();
      if (text) url += '?' + text;
    }
    return url;
  }

  function handleErrorResponse(status, err, current) {
    // An expired or revoked token: drop the session so every page falls back to the signed-out state.
    if (status === 401 && (err.code === 'unauthenticated' || err.code === 'token_revoked') && current) session.clear();

    // Mandatory change password gate: redirect to change-password.html when not already on that page.
    if (status === 403 && err.code === 'must_change_password') {
      if (current && current.user && !current.user.mustChangePassword) {
        session.updateUser({ ...current.user, mustChangePassword: true });
      }
      const pathname = (window.location && window.location.pathname) || '';
      const isChangePasswordPage = /(?:^|\/)change-password\.html(?:$|\?)/.test(pathname);
      if (!isChangePasswordPage) {
        const inPagesDir = /\/pages\/[^/]*$/.test(pathname);
        const target = inPagesDir ? 'change-password.html' : 'pages/change-password.html';
        if (window.location && typeof window.location.replace === 'function') {
          window.location.replace(target);
        } else if (window.location) {
          window.location.href = target;
        }
      }
    }
  }

  async function doFetch(url, options) {
    try {
      return await fetch(url, options);
    } catch (_) {
      throw new ApiError(0, 'network', 'Không kết nối được tới máy chủ. Hãy kiểm tra mạng rồi thử lại.');
    }
  }

  async function request(method, path, { body, formData, query, auth = true, withMeta = false } = {}) {
    const url = buildUrl(path, query);
    const headers = { Accept: 'application/json' };
    const current = session.get();
    if (auth && current) headers.Authorization = 'Bearer ' + current.token;
    if (body !== undefined) headers['Content-Type'] = 'application/json';

    const fetchBody = formData !== undefined
      ? formData
      : (body === undefined ? undefined : JSON.stringify(body));

    const res = await doFetch(url, { method, headers, body: fetchBody });

    let payload = null;
    try { payload = await res.json(); } catch (_) { /* handled below */ }

    if (!res.ok || !payload || payload.success === false) {
      const err = new ApiError(
        res.status,
        payload && payload.code,
        (payload && payload.message) || 'Máy chủ phản hồi không hợp lệ. Vui lòng thử lại sau.',
        payload && payload.errors,
        payload ? payload.data : null
      );
      handleErrorResponse(res.status, err, current);
      throw err;
    }
    return withMeta ? { data: payload.data, meta: payload.meta } : payload.data;
  }

  async function download(path, { query, auth = true } = {}) {
    const url = buildUrl(path, query);
    const headers = {};
    const current = session.get();
    if (auth && current) headers.Authorization = 'Bearer ' + current.token;

    const res = await doFetch(url, { method: 'GET', headers });
    if (!res.ok) {
      let payload = null;
      try { payload = await res.json(); } catch (_) { /* handled below */ }
      const err = new ApiError(
        res.status,
        payload && payload.code,
        (payload && payload.message) || 'Không tải được tệp. Vui lòng thử lại.',
        payload && payload.errors
      );
      handleErrorResponse(res.status, err, current);
      throw err;
    }
    return await res.blob();
  }

  function extFromMime(type) {
    const t = String(type || '').toLowerCase().split(';')[0].trim();
    if (t === 'application/pdf') return 'pdf';
    if (t === 'image/png') return 'png';
    if (t === 'image/jpeg' || t === 'image/jpg') return 'jpg';
    return 'bin';
  }

  function openBlob(blob, { tab, filename } = {}) {
    const ext = extFromMime(blob && blob.type);
    const safeName = filename || ('giay-phep.' + ext);
    const url = URL.createObjectURL(blob);
    const targetTab = tab !== undefined ? tab : (typeof window.open === 'function' ? window.open('', '_blank') : null);
    if (targetTab && !targetTab.closed) {
      targetTab.location.href = url;
    } else {
      const a = document.createElement('a');
      a.href = url;
      a.download = safeName;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  window.ApiError = ApiError;
  window.Api = {
    BASE,
    assetUrl,
    session,
    get: (path, query, opts) => request('GET', path, { ...opts, query }),
    post: (path, body, opts) => request('POST', path, { ...opts, body: body === undefined ? {} : body }),
    put: (path, body, opts) => request('PUT', path, { ...opts, body }),
    patch: (path, body, opts) => request('PATCH', path, { ...opts, body: body === undefined ? {} : body }),
    del: (path, opts) => request('DELETE', path, opts),
    remove: (path, opts) => request('DELETE', path, opts),
    upload: (path, formData, opts = {}) => request(opts.method || 'POST', path, { ...opts, formData }),
    download,
    openBlob,
    /**
     * Thông báo trong ứng dụng (F6-D). Mỗi hàm trả thẳng `payload.data`:
     *  list -> { items, nextCursor }, unreadCount -> { count },
     *  markRead -> { id, isRead, unreadCount }, markAllRead -> { updated, unreadCount }.
     */
    notifications: {
      list({ limit, before, unread } = {}) {
        return request('GET', '/notifications', { query: { limit, before, unread: unread ? '1' : undefined } });
      },
      unreadCount() {
        return request('GET', '/notifications/unread-count');
      },
      markRead(id) {
        return request('POST', `/notifications/${encodeURIComponent(String(id))}/read`, { body: {} });
      },
      markAllRead() {
        return request('POST', '/notifications/read-all', { body: {} });
      }
    }
  };
})();
