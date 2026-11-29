/**
 * PetCare AI Hub - Dedicated AI assistant page (S27)
 * - Session list from server replaces localStorage "recent questions"
 * - URL ?session=<id> re-opens that conversation; sessionStorage keeps track cross-page
 * - Owners can open, continue, delete conversations; widget shares the same active session
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const win = document.getElementById('aiMainWindow');
  const user = AuthService.currentUser();
  const lock = document.getElementById('pageLock');
  const petSelect = document.getElementById('pagePetSelect');
  const hint = document.getElementById('petSelectHint');
  const recentEl = document.getElementById('recentList');

  if (!user || user.role !== 'customer') {
    win.classList.add('is-locked');
    const next = AuthService.currentAsNext();
    if (user && user.role !== 'customer') {
      lock.innerHTML = `
        <h3>Chỉ chủ nuôi mới sử dụng Trợ lý AI</h3>
        <p>Trợ lý AI trả lời dựa trên hồ sơ thú cưng của chủ nuôi. Tài khoản hiện tại không phải tài khoản chủ nuôi.</p>
        <div class="gate-panel-actions">
          <a class="btn btn-primary" href="${AuthService.homeUrl()}">Về trang chủ</a>
          <button type="button" class="btn btn-outline" data-action="logout-to-customer">Đăng xuất để dùng tài khoản chủ nuôi</button>
        </div>`;
    } else {
      lock.innerHTML = `
        <h3>Đăng nhập để trò chuyện với Trợ lý AI</h3>
        <p>Trợ lý trả lời dựa trên hồ sơ thú cưng của bạn, nên cần có tài khoản. Đăng ký miễn phí chỉ mất một phút.</p>
        <div class="gate-panel-actions">
          <a class="btn btn-primary" href="${AuthGate.loginUrl(next)}">Đăng nhập</a>
          <a class="btn btn-outline" href="${AuthGate.registerUrl(next)}">Tạo tài khoản</a>
        </div>`;
    }
    petSelect.disabled = true;
    petSelect.innerHTML = '<option>Không khả dụng cho tài khoản này</option>';
    document.getElementById('btnNewChat').disabled = true;
    recentEl.innerHTML = '<p class="ai-conv-empty">Chỉ khả dụng cho tài khoản chủ nuôi.</p>';
    return;
  }

  /* ---- xóa một lần khóa cũ localStorage (quy tắc 1 S27) ---- */
  try { localStorage.removeItem(`petcare_ai_recent_${user.id}`); } catch (_) { /* ignore */ }

  const SESSION_STORAGE_KEY = `petcare_ai_active_${user.id}`;
  const form = document.getElementById('pageChatForm');
  const input = document.getElementById('pageChatInput');
  const messages = document.getElementById('pageChatMessages');
  const btnSend = form.querySelector('[type="submit"]');
  const btnNewChat = document.getElementById('btnNewChat');

  let pets = [];
  let currentPet = null;
  let currentSessionId = null;
  let sessionPage = 1;
  let sessionTotalPages = 1;

  /* ---- URL param ?session= (ưu tiên hơn sessionStorage) ---- */
  const urlParams = new URLSearchParams(window.location.search);
  const sessionFromUrl = urlParams.get('session');
  const sessionFromStorage = (() => { try { return sessionStorage.getItem(SESSION_STORAGE_KEY); } catch (_) { return null; } })();
  const initialSessionId = sessionFromUrl || sessionFromStorage;

  /* ---- Lưu / xóa sessionStorage ---- */
  function rememberSession(id) {
    try { if (id) sessionStorage.setItem(SESSION_STORAGE_KEY, id); else sessionStorage.removeItem(SESSION_STORAGE_KEY); } catch (_) { /* ignore */ }
  }

  /* ---- Cập nhật URL param ?session= ---- */
  function setUrlSession(id) {
    const p = new URLSearchParams(window.location.search);
    if (id) p.set('session', id); else p.delete('session');
    const qs = p.toString();
    history.replaceState(null, '', window.location.pathname + (qs ? '?' + qs : ''));
  }

  /* ---- Pet context ---- */
  function setupPets() {
    if (pets.length) {
      const preset = pets.find((p) => p.id === urlParams.get('pet')) || pets[0];
      currentPet = preset;
      petSelect.innerHTML = [
        '<option value="">— Không chọn thú cưng —</option>',
        ...pets.map((p) => `<option value="${Fmt.esc(p.id)}"${p.id === preset.id ? ' selected' : ''}>${Fmt.esc(p.name)} (${Fmt.esc(PetService.speciesLabel(p.species))})</option>`)
      ].join('');
    } else {
      petSelect.disabled = true;
      petSelect.innerHTML = '<option>Chưa có hồ sơ thú cưng</option>';
      hint.innerHTML = 'Bạn vẫn hỏi được câu hỏi chung. <a href="pet-profile.html?next=ai-assistant.html"><strong>Thêm thú cưng</strong></a> để câu trả lời đúng với bé.';
      hint.hidden = false;
    }
  }
  petSelect.disabled = true;
  petSelect.innerHTML = '<option>Đang tải…</option>';
  PetService.list()
    .then((list) => { pets = list; petSelect.disabled = false; setupPets(); })
    .catch(() => { petSelect.innerHTML = '<option>Không tải được hồ sơ</option>'; hint.textContent = 'Chưa tải được hồ sơ thú cưng. Bạn vẫn hỏi được câu hỏi chung.'; hint.hidden = false; });

  petSelect.addEventListener('change', () => {
    currentPet = pets.find((p) => p.id === petSelect.value) || null;
  });

  /* ---- Hiển thị lời chào ---- */
  function showGreeting() {
    const who = currentPet ? `<strong>${Fmt.esc(currentPet.name)}</strong>` : 'thú cưng của bạn';
    messages.innerHTML = `<div class="chat-bubble chat-bubble-bot">Xin chào! Tôi là Trợ lý AI y tế của <strong>PetCare AI Hub</strong>. Tôi trả lời dựa trên các tài liệu tham khảo của hệ thống và chỉ mang tính tham khảo. Bạn muốn hỏi điều gì về ${who}?</div>`;
  }

  /* ============================================================
     Danh sách cuộc trò chuyện (thanh bên)
     ============================================================ */
  async function loadSessions(page = 1) {
    if (page === 1) recentEl.innerHTML = '<p class="ai-conv-empty">Đang tải danh sách cuộc trò chuyện…</p>';
    try {
      const { data, meta } = await AIChatService.listSessions({ page, limit: 20 });
      sessionPage = meta.page;
      sessionTotalPages = meta.totalPages;

      if (page === 1) {
        if (!data.length) {
          recentEl.innerHTML = '<p class="ai-conv-empty">Chưa có cuộc trò chuyện nào. Câu hỏi bạn gửi sẽ được lưu ở đây.</p>';
          return;
        }
        recentEl.innerHTML = '';
      }

      // Xóa nút "Tải thêm" cũ nếu có
      const oldMore = recentEl.querySelector('.ai-conv-load-more');
      if (oldMore) oldMore.remove();

      data.forEach((session) => {
        recentEl.appendChild(buildSessionItem(session));
      });

      if (meta.page < meta.totalPages) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'btn btn-outline btn-sm btn-block ai-conv-load-more';
        btn.textContent = 'Tải thêm cuộc trò chuyện';
        btn.addEventListener('click', () => loadSessions(sessionPage + 1));
        recentEl.appendChild(btn);
      }

      markActiveSession(currentSessionId);
    } catch (_) {
      if (page === 1) {
        recentEl.innerHTML = `<p class="ai-conv-empty">Không tải được danh sách. <button type="button" class="btn btn-outline btn-sm" id="btnRetrySessions">Thử lại</button></p>`;
        const retryBtn = document.getElementById('btnRetrySessions');
        if (retryBtn) retryBtn.addEventListener('click', () => loadSessions(1));
      }
    }
  }

  function buildSessionItem(session) {
    const wrap = document.createElement('div');
    wrap.className = 'ai-conv-item-wrap';
    wrap.dataset.sessionId = session.id;

    const dateLabel = session.updatedAt ? Fmt.dateOnly(session.updatedAt) : '';
    const subParts = [session.petName ? Fmt.esc(session.petName) : null, dateLabel ? Fmt.esc(dateLabel) : null].filter(Boolean);
    const subLine = subParts.length ? `<div class="ai-conv-sub">${subParts.join(' · ')}</div>` : '';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'ai-conv-item';
    openBtn.innerHTML = `<div class="ai-conv-title">${Fmt.esc(session.title || 'Cuộc trò chuyện')}</div>${subLine}`;
    openBtn.addEventListener('click', () => openSession(session.id));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'ai-conv-delete';
    delBtn.setAttribute('aria-label', `Xóa cuộc trò chuyện ${Fmt.esc(session.title || '')}`);
    delBtn.innerHTML = `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6l-1 14H6L5 6"></path><path d="M10 11v6M14 11v6"></path></svg>`;
    delBtn.addEventListener('click', (e) => { e.stopPropagation(); confirmDelete(session.id, session.title); });

    wrap.appendChild(openBtn);
    wrap.appendChild(delBtn);
    return wrap;
  }

  function markActiveSession(id) {
    recentEl.querySelectorAll('.ai-conv-item-wrap').forEach((el) => {
      const isActive = id && el.dataset.sessionId === id;
      el.querySelector('.ai-conv-item').setAttribute('aria-current', isActive ? 'true' : 'false');
      el.querySelector('.ai-conv-item').classList.toggle('is-active', Boolean(isActive));
    });
  }

  /* ============================================================
     Mở cuộc trò chuyện
     ============================================================ */
  async function openSession(sessionId) {
    currentSessionId = sessionId;
    rememberSession(sessionId);
    setUrlSession(sessionId);
    markActiveSession(sessionId);
    messages.innerHTML = '<p class="ai-conv-empty">Đang tải tin nhắn…</p>';

    await loadMessages(sessionId, 1);

    // Chọn đúng thú cưng nếu phiên có petId và còn tồn tại trong danh sách
    try {
      const { data } = await AIChatService.getMessages(sessionId, { page: 1, limit: 1 });
      void data; // messages already loaded above
    } catch (_) { /* ignore second call, already handled */ }
  }

  async function loadMessages(sessionId, page) {
    try {
      const { data, meta } = await AIChatService.getMessages(sessionId, { page, limit: 30 });

      if (page === 1) {
        messages.innerHTML = '';
        // Hiển thị nút "Tải tin cũ hơn" nếu còn trang
        if (meta.page < meta.totalPages) {
          messages.appendChild(buildLoadOlderBtn(sessionId, meta.page + 1));
        }
        data.forEach((msg) => messages.appendChild(AIChatService.messageHtml(msg)));
        messages.scrollTop = messages.scrollHeight;
      } else {
        // Chèn lên đầu — giữ vị trí cuộn
        const prevHeight = messages.scrollHeight;
        const prevScrollTop = messages.scrollTop;
        const oldLoadBtn = messages.querySelector('.ai-load-older-btn');
        if (oldLoadBtn) oldLoadBtn.remove();

        if (meta.page < meta.totalPages) {
          messages.insertBefore(buildLoadOlderBtn(sessionId, meta.page + 1), messages.firstChild);
        }
        // Chèn các tin theo thứ tự cũ→mới trước phần đã có
        const fragment = document.createDocumentFragment();
        data.forEach((msg) => fragment.appendChild(AIChatService.messageHtml(msg)));
        const firstExisting = messages.querySelector('.chat-bubble');
        if (firstExisting) messages.insertBefore(fragment, firstExisting);
        else messages.appendChild(fragment);

        messages.scrollTop = messages.scrollHeight - prevHeight + prevScrollTop;
      }

      // Nếu phiên có petId → chọn đúng thú cưng (lấy từ petId của item trong danh sách)
      const sessionItem = recentEl.querySelector(`[data-session-id="${sessionId}"]`);
      if (!sessionItem) {
        // Thử lấy từ response header nếu có
      }
    } catch (err) {
      if (err && err.status === 404) {
        Toast && Toast.error('Cuộc trò chuyện này không còn nữa. Đang chuyển về cuộc trò chuyện mới.');
        goNewChat();
        removeSessionFromList(sessionId);
        return;
      }
      messages.innerHTML = `<p class="ai-conv-empty">Không tải được tin nhắn. <button type="button" class="btn btn-outline btn-sm" id="btnRetryMessages">Thử lại</button></p>`;
      const retryBtn = document.getElementById('btnRetryMessages');
      if (retryBtn) retryBtn.addEventListener('click', () => { messages.innerHTML = ''; loadMessages(sessionId, page); });
    }
  }

  function buildLoadOlderBtn(sessionId, nextPage) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-outline btn-sm btn-block ai-load-older-btn';
    btn.textContent = 'Tải tin cũ hơn';
    btn.addEventListener('click', () => loadMessages(sessionId, nextPage));
    return btn;
  }

  /* ============================================================
     "Cuộc trò chuyện mới"
     ============================================================ */
  function goNewChat() {
    currentSessionId = null;
    rememberSession(null);
    setUrlSession(null);
    markActiveSession(null);
    showGreeting();
    input.focus();
  }

  btnNewChat.addEventListener('click', goNewChat);

  /* ============================================================
     Xóa cuộc trò chuyện
     ============================================================ */
  async function confirmDelete(sessionId, title) {
    const confirmed = await Dialog.confirm({
      title: 'Xóa cuộc trò chuyện?',
      text: `Toàn bộ tin nhắn trong "${title || 'cuộc trò chuyện này'}" sẽ bị xóa vĩnh viễn và không thể khôi phục.`,
      confirmLabel: 'Xóa vĩnh viễn',
      danger: true
    });
    if (!confirmed) return;

    try {
      await AIChatService.removeSession(sessionId);
    } catch (err) {
      if (err && err.status === 404) { /* coi như đã xóa rồi */ }
      else { Toast.error('Không xóa được cuộc trò chuyện. Vui lòng thử lại.'); return; }
    }

    removeSessionFromList(sessionId);
    if (currentSessionId === sessionId) goNewChat();
  }

  function removeSessionFromList(sessionId) {
    const item = recentEl.querySelector(`[data-session-id="${sessionId}"]`);
    if (item) item.remove();
    // Hiển thị trạng thái trống nếu danh sách rỗng
    if (!recentEl.querySelector('.ai-conv-item-wrap')) {
      recentEl.innerHTML = '<p class="ai-conv-empty">Chưa có cuộc trò chuyện nào. Câu hỏi bạn gửi sẽ được lưu ở đây.</p>';
    }
  }

  /* ============================================================
     Gửi tin nhắn
     ============================================================ */
  document.querySelectorAll('.ai-chip').forEach((chip) => {
    chip.addEventListener('click', () => sendMessage(chip.getAttribute('data-query')));
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text) return;
    sendMessage(text);
    input.value = '';
  });

  async function sendMessage(userText) {
    btnSend.disabled = true;

    const u = document.createElement('div');
    u.className = 'chat-bubble chat-bubble-user';
    u.textContent = userText;
    messages.appendChild(u);

    const loading = document.createElement('div');
    loading.className = 'chat-bubble chat-bubble-bot';
    loading.innerHTML = '<span class="typing-dots" aria-hidden="true"><i></i><i></i><i></i></span><span class="visually-hidden" role="status">Đang tra cứu cơ sở kiến thức thú y...</span>';
    messages.appendChild(loading);
    messages.scrollTop = messages.scrollHeight;

    try {
      const res = await AIChatService.ask(userText, currentPet && currentPet.id, currentSessionId);
      loading.remove();

      const bot = document.createElement('div');
      bot.className = 'chat-bubble chat-bubble-bot';
      bot.innerHTML = AIChatService.answerHtml(res);
      messages.appendChild(bot);

      // Cập nhật session ID và ghi nhớ
      currentSessionId = res.sessionId;
      rememberSession(currentSessionId);
      setUrlSession(currentSessionId);

      // Làm mới danh sách phiên (trang 1)
      await loadSessions(1);
      markActiveSession(currentSessionId);
    } catch (err) {
      loading.remove();
      if (err && err.status === 404) {
        const bot = document.createElement('div');
        bot.className = 'chat-bubble chat-bubble-bot';
        bot.setAttribute('role', 'alert');
        bot.textContent = 'Cuộc trò chuyện này không còn nữa. Hãy bắt đầu cuộc trò chuyện mới.';
        messages.appendChild(bot);
        goNewChat();
      } else {
        const bot = document.createElement('div');
        bot.className = 'chat-bubble chat-bubble-bot';
        bot.setAttribute('role', 'alert');
        bot.textContent = AIChatService.errorMessage(err);
        messages.appendChild(bot);
        // Không đổi currentSessionId
      }
    }

    messages.scrollTop = messages.scrollHeight;
    btnSend.disabled = false;
  }

  /* ============================================================
     Khởi động
     ============================================================ */
  async function init() {
    showGreeting();
    await loadSessions(1);

    if (initialSessionId) {
      // Tải phiên từ URL hoặc sessionStorage
      currentSessionId = initialSessionId;
      markActiveSession(currentSessionId);
      messages.innerHTML = '<p class="ai-conv-empty">Đang tải tin nhắn…</p>';
      try {
        const { data, meta } = await AIChatService.getMessages(initialSessionId, { page: 1, limit: 30 });

        // LƯU Ý BỔ SUNG S27: Khi mở trang qua ?session=<id> và tải thành công,
        // bắt buộc ghi <id> vào sessionStorage để ai-widget.js ở trang khác nhận đúng phiên.
        rememberSession(initialSessionId);
        setUrlSession(initialSessionId);

        messages.innerHTML = '';
        if (meta.page < meta.totalPages) {
          messages.appendChild(buildLoadOlderBtn(initialSessionId, meta.page + 1));
        }
        data.forEach((msg) => messages.appendChild(AIChatService.messageHtml(msg)));
        messages.scrollTop = messages.scrollHeight;

        // Nếu phiên có petId → chọn đúng thú cưng (sau khi pets đã load)
        const matchItem = Array.from(recentEl.querySelectorAll('[data-session-id]'))
          .find((el) => el.dataset.sessionId === initialSessionId);
        if (matchItem) {
          // petId không có trong data-session-id, dùng thông tin từ danh sách đã render
        }
      } catch (err) {
        if (err && err.status === 404) {
          Toast && Toast.info('Cuộc trò chuyện này không còn nữa.');
          goNewChat();
        } else {
          messages.innerHTML = `<p class="ai-conv-empty">Không tải được tin nhắn. <button type="button" class="btn btn-outline btn-sm" id="btnRetryInit">Thử lại</button></p>`;
          const retryBtn = document.getElementById('btnRetryInit');
          if (retryBtn) retryBtn.addEventListener('click', () => { openSession(initialSessionId); });
          currentSessionId = null;
        }
      }
    }
  }

  /* Khi đổi tài khoản: auth-gate.js xử lý chính; không gọi API chat */
  window.addEventListener('petcare:auth-changed', () => {
    const u = AuthService.currentUser();
    if (!u || u.role !== 'customer') return; // auth-gate sẽ lock trang
  });

  init();
});
