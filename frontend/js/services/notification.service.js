/**
 * PetCare AI Hub - Thông báo trong ứng dụng (chuông trên header).
 * Chỉ gọi Api.notifications.*; Api trả thẳng payload.data. Không dùng WebSocket/SSE: đếm chưa đọc bằng polling.
 *
 *  - Đếm chưa đọc mỗi 60 giây; dừng khi tab ẩn; hiện lại thì đếm ngay.
 *  - Lỗi (mạng, 429, ...) giãn dần 60 -> 120 -> 300 giây; thành công thì về 60 giây.
 *  - `stop()` (đăng xuất / đổi tài khoản) xóa sạch trạng thái và bỏ mọi phản hồi đang bay (không lộ dữ liệu người trước).
 *  - Nhiều tab: không đồng bộ, chấp nhận trễ tối đa một chu kỳ polling (60 giây).
 *
 * Exposed as window.NotificationService
 */
(function () {
  'use strict';
  const Api = window.Api;

  const PAGE_SIZE = 20;
  const POLL_STEPS_MS = [60000, 120000, 300000];
  const LOAD_ERROR = 'Không tải được thông báo. Vui lòng thử lại.';
  const ACTION_ERROR = 'Không cập nhật được thông báo. Vui lòng thử lại.';

  const MINUTE = 60 * 1000;
  const HOUR = 60 * MINUTE;
  const DAY = 24 * HOUR;

  function emptyState() {
    return { count: 0, items: [], nextCursor: null, loading: false, error: null, loaded: false, actionError: null };
  }

  let state = emptyState();
  const subscribers = new Set();

  let running = false;
  let generation = 0; // tăng mỗi lần start()/stop(): phản hồi của phiên cũ bị bỏ
  let listToken = 0; // tăng mỗi lần nạp danh sách: phản hồi cũ của cùng phiên bị bỏ
  let pollTimer = null;
  let failures = 0;
  let countInFlight = null;
  let visibilityBound = false;
  const pendingReads = new Set();

  /* ---------- Quan sát trạng thái ---------- */
  function snapshot() {
    return {
      count: state.count,
      items: state.items.map((it) => Object.assign({}, it)),
      nextCursor: state.nextCursor,
      loading: state.loading,
      error: state.error,
      loaded: state.loaded,
      actionError: state.actionError
    };
  }

  function emit() {
    const snap = snapshot();
    subscribers.forEach((fn) => {
      try { fn(snap); } catch (_) { /* một người nghe lỗi không được làm hỏng các người còn lại */ }
    });
  }

  function subscribe(fn) {
    if (typeof fn !== 'function') return function noop() {};
    subscribers.add(fn);
    return function unsubscribe() { subscribers.delete(fn); };
  }

  /* ---------- Tiện ích ---------- */
  function isHidden() {
    return document.visibilityState === 'hidden' || document.hidden === true;
  }

  function messageOf(err, fallback) {
    return err && typeof err.message === 'string' && err.message ? err.message : fallback;
  }

  function pollDelay() {
    return POLL_STEPS_MS[Math.min(failures, POLL_STEPS_MS.length - 1)];
  }

  function toCount(value) {
    const n = Number(value);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  }

  /**
   * Thời gian tương đối: "Vừa xong", "5 phút trước", "3 giờ trước", "2 ngày trước"; quá 7 ngày -> dd/MM/yyyy.
   * Giá trị không đọc được -> chuỗi rỗng (không bịa thời gian).
   */
  function formatRelative(iso, now) {
    const t = new Date(iso).getTime();
    if (!iso || Number.isNaN(t)) return '';
    const ref = now instanceof Date ? now.getTime() : (typeof now === 'number' ? now : Date.now());
    const diff = ref - t;
    if (diff < MINUTE) return 'Vừa xong';
    if (diff < HOUR) return `${Math.floor(diff / MINUTE)} phút trước`;
    if (diff < DAY) return `${Math.floor(diff / HOUR)} giờ trước`;
    if (diff <= 7 * DAY) return `${Math.floor(diff / DAY)} ngày trước`;
    return Fmt.dateOnly(iso);
  }

  /**
   * Chỉ cho phép điều hướng tới đường dẫn NỘI BỘ: không có "://", không bắt đầu "//" hoặc "\",
   * không có scheme (kiểu "tên:" như script hay data), không có ký tự điều khiển/khoảng trắng.
   */
  function isInternalLink(link) {
    if (typeof link !== 'string' || !link) return false;
    /* eslint-disable-next-line no-control-regex */
    if (/[\u0000- \u007f-\u009f\\]/.test(link)) return false;
    if (link.includes('://') || link.startsWith('//')) return false;
    if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(link)) return false;
    return true;
  }

  /* ---------- Polling ---------- */
  function clearTimer() {
    if (pollTimer !== null) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
  }

  function schedule() {
    clearTimer();
    if (!running || isHidden()) return;
    pollTimer = setTimeout(function tick() {
      pollTimer = null;
      refreshCount().then(schedule);
    }, pollDelay());
    // Trình duyệt trả số (không có unref). Ở Node (test), hẹn giờ polling không được giữ tiến trình sống.
    if (pollTimer && typeof pollTimer.unref === 'function') pollTimer.unref();
  }

  /** Đếm chưa đọc một lần. Không ném lỗi; lỗi chỉ làm giãn chu kỳ. Gọi trùng khi đang bay dùng chung một lượt. */
  function refreshCount() {
    if (!running) return Promise.resolve(state.count);
    if (countInFlight) return countInFlight;
    const gen = generation;
    const run = (async function () {
      try {
        const data = await Api.notifications.unreadCount();
        if (gen !== generation) return state.count;
        failures = 0;
        const next = toCount(data && data.count);
        if (next !== state.count) {
          state.count = next;
          emit();
        }
      } catch (_) {
        if (gen === generation) failures += 1;
      }
      return state.count;
    })();
    countInFlight = run;
    const release = function () { if (countInFlight === run) countInFlight = null; };
    run.then(release, release);
    return run;
  }

  function onVisibilityChange() {
    if (!running) return;
    if (isHidden()) {
      clearTimer();
      return;
    }
    refreshCount().then(schedule);
  }

  function start() {
    if (running) return;
    running = true;
    generation += 1;
    failures = 0;
    if (!visibilityBound) {
      visibilityBound = true;
      document.addEventListener('visibilitychange', onVisibilityChange);
    }
    if (isHidden()) return; // tab ẩn: đợi tới khi hiện (onVisibilityChange sẽ đếm ngay)
    refreshCount().then(schedule);
  }

  function stop() {
    running = false;
    generation += 1;
    listToken += 1;
    clearTimer();
    failures = 0;
    countInFlight = null;
    pendingReads.clear();
    state = emptyState();
    emit();
  }

  /* ---------- Danh sách ---------- */
  /**
   * reset = true: nạp lại từ đầu (mở bảng, Thử lại). reset = false: nạp trang kế bằng con trỏ keyset `before`.
   */
  async function loadPage(reset) {
    if (!running) return;
    const isReset = reset !== false;
    if (!isReset && (state.loading || !state.nextCursor)) return;
    const gen = generation;
    const token = ++listToken;
    const before = isReset ? undefined : state.nextCursor;
    state.loading = true;
    state.error = null;
    state.actionError = null;
    emit();
    try {
      const data = await Api.notifications.list({ limit: PAGE_SIZE, before });
      if (gen !== generation || token !== listToken) return;
      const incoming = Array.isArray(data && data.items) ? data.items : [];
      if (isReset) {
        state.items = incoming;
      } else {
        const known = new Set(state.items.map((it) => it.id));
        state.items = state.items.concat(incoming.filter((it) => !known.has(it.id)));
      }
      state.nextCursor = (data && data.nextCursor) || null;
      state.loaded = true;
      state.loading = false;
    } catch (err) {
      if (gen !== generation || token !== listToken) return;
      state.error = messageOf(err, LOAD_ERROR);
      state.loading = false;
    }
    emit();
  }

  /* ---------- Đánh dấu đã đọc ---------- */
  /**
   * Lạc quan: đổi giao diện ngay, hoàn tác nếu máy chủ báo lỗi. Trả về true khi mục đã ở trạng thái đã đọc.
   * Không ném lỗi.
   */
  async function markRead(id) {
    if (!running || !id) return false;
    const item = state.items.find((it) => it.id === id);
    if (item && item.isRead) return true;
    if (pendingReads.has(id)) return false;
    const gen = generation;
    pendingReads.add(id);
    const wasUnread = Boolean(item && !item.isRead);
    if (wasUnread) {
      item.isRead = true;
      state.count = Math.max(0, state.count - 1);
    }
    state.actionError = null;
    emit();
    try {
      const data = await Api.notifications.markRead(id);
      if (gen !== generation) return true;
      if (data && data.unreadCount !== undefined) state.count = toCount(data.unreadCount);
      emit();
      return true;
    } catch (_) {
      if (gen !== generation) return false;
      const again = state.items.find((it) => it.id === id);
      if (wasUnread && again) {
        again.isRead = false;
        state.count += 1;
      }
      state.actionError = ACTION_ERROR;
      emit();
      return false;
    } finally {
      pendingReads.delete(id);
    }
  }

  async function markAllRead() {
    if (!running) return false;
    if (state.count === 0 && !state.items.some((it) => !it.isRead)) return true;
    const gen = generation;
    const prevCount = state.count;
    const wasUnreadIds = state.items.filter((it) => !it.isRead).map((it) => it.id);
    state.items.forEach((it) => { it.isRead = true; });
    state.count = 0;
    state.actionError = null;
    emit();
    try {
      const data = await Api.notifications.markAllRead();
      if (gen !== generation) return true;
      state.count = toCount(data && data.unreadCount);
      emit();
      return true;
    } catch (_) {
      if (gen !== generation) return false;
      state.items.forEach((it) => { if (wasUnreadIds.includes(it.id)) it.isRead = false; });
      state.count = prevCount;
      state.actionError = ACTION_ERROR;
      emit();
      return false;
    }
  }

  window.NotificationService = {
    PAGE_SIZE,
    start,
    stop,
    refreshCount,
    loadPage,
    markRead,
    markAllRead,
    subscribe,
    getState: snapshot,
    isRunning: () => running,
    formatRelative,
    isInternalLink
  };
})();
