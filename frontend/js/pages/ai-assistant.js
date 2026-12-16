/**
 * PetCare AI Hub - Dedicated AI assistant page (S27 / S27.1)
 * - Session list from server replaces localStorage "recent questions"
 * - URL ?session=<id> re-opens that conversation; sessionStorage keeps track cross-page
 * - Owners can open, continue, delete conversations; widget shares the same active session
 *
 * S27.1 fixes:
 *  L1 — select correct pet when reopening a session (using sessionMap id→petId)
 *  L2 — removed dead code / duplicate API call; unified session-loading into openSessionFull()
 *  L3 — 404 on send: show alert bubble AFTER goNewChat(); restore input text; also restore on 503/429/network
 *  L4 — loadMessages error on page > 1: keep existing messages, restore "load older" button
 *  L5 — openToken guard: stale responses from a previous openSession() do not paint current view
 *  L6 — single `busy` flag blocks sendMessage AND chips while AI is waiting or session is loading
 *  L8 — aria-label for delete button uses raw string (setAttribute does not need Fmt.esc)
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

  /* ---- L5: openToken — tăng mỗi lần chuyển phiên; luồng cũ kiểm trước khi đụng DOM ---- */
  let openToken = 0;

  /* ---- L6: busy flag — khóa gửi, chip, nút load-older khi đang xử lý ---- */
  let busy = false;

  function setBusy(val) {
    busy = val;
    btnSend.disabled = val;
    // Khóa / mở khóa chip gợi ý
    document.querySelectorAll('.ai-chip').forEach((c) => { c.disabled = val; });
  }

  /* ---- L1: sessionMap id → { petId } giữ tóm tắt phiên từ server ---- */
  const sessionMap = new Map(); // sessionId → { petId }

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

  /* ---- L1: áp dụng thú cưng của phiên vừa mở ---- */
  function applySessionPet(sessionId) {
    const info = sessionMap.get(sessionId);
    if (!info) return; // phiên không có trong map → giữ nguyên lựa chọn
    const { petId } = info;
    if (!petId) {
      // Phiên không có thú cưng → chọn "Không chọn"
      petSelect.value = '';
      currentPet = null;
      return;
    }
    const matched = pets.find((p) => p.id === petId);
    if (matched) {
      petSelect.value = matched.id;
      currentPet = matched;
    } else {
      // Bé đã bị xóa → chọn "Không chọn"
      petSelect.value = '';
      currentPet = null;
    }
  }

  petSelect.disabled = true;
  petSelect.innerHTML = '<option>Đang tải…</option>';

  let petsReady = false;
  let pendingApplySessionId = null; // sessionId cần applySessionPet khi pets về sau

  const petsLoaded = PetService.list()
    .then((list) => {
      pets = list;
      petSelect.disabled = false;
      setupPets();
      petsReady = true;
      // Nếu đã mở phiên nhưng pets về sau → áp dụng ngay
      if (pendingApplySessionId) {
        applySessionPet(pendingApplySessionId);
        pendingApplySessionId = null;
      }
    })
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
        // L1: xây lại sessionMap
        sessionMap.clear();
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
        // L1: ghi vào map
        sessionMap.set(session.id, { petId: session.petId || null });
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
    const subLine = subParts.length ? `<div>${subParts.join(' · ')}</div>` : '';

    const openBtn = document.createElement('button');
    openBtn.type = 'button';
    openBtn.className = 'ai-conv-item';
    openBtn.innerHTML = `<div>${Fmt.esc(session.title || 'Cuộc trò chuyện')}</div>${subLine}`;
    openBtn.addEventListener('click', () => openSession(session.id));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    // L8: setAttribute không cần Fmt.esc — dùng chuỗi thô
    delBtn.setAttribute('aria-label', `Xóa cuộc trò chuyện ${session.title || ''}`);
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
     Mở cuộc trò chuyện — HÀM DÙNG CHUNG (L2)
     Nạp trang 1, dựng bong bóng, nút "Tải tin cũ hơn",
     ghi nhớ phiên, áp dụng thú cưng (L1), xử lý 404/lỗi.
     ============================================================ */
  async function openSession(sessionId) {
    // L5: lấy token mới; mọi await bên dưới kiểm token trước khi đụng DOM
    const myToken = ++openToken;

    // L6: khóa trong khi nạp
    setBusy(true);

    currentSessionId = sessionId;
    rememberSession(sessionId);
    setUrlSession(sessionId);
    markActiveSession(sessionId);
    messages.innerHTML = '<p class="ai-conv-empty">Đang tải tin nhắn…</p>';

    try {
      const { data, meta } = await AIChatService.getMessages(sessionId, { page: 1, limit: 30 });

      // L5: nếu người dùng đã chuyển phiên khác trong khi await → bỏ
      if (myToken !== openToken) return;

      messages.innerHTML = '';
      if (meta.page < meta.totalPages) {
        messages.appendChild(buildLoadOlderBtn(sessionId, meta.page + 1));
      }
      data.forEach((msg) => messages.appendChild(AIChatService.messageHtml(msg)));
      messages.scrollTop = messages.scrollHeight;

      // L1: áp dụng thú cưng
      if (petsReady) {
        applySessionPet(sessionId);
      } else {
        // Pets chưa về → đặt pending, applySessionPet sẽ chạy khi PetService.list xong
        pendingApplySessionId = sessionId;
      }
    } catch (err) {
      if (myToken !== openToken) return; // L5

      if (err && err.status === 404) {
        Toast && Toast.error('Cuộc trò chuyện này không còn nữa. Đang chuyển về cuộc trò chuyện mới.');
        goNewChat();
        removeSessionFromList(sessionId);
      } else {
        messages.innerHTML = `<p class="ai-conv-empty">Không tải được tin nhắn. <button type="button" class="btn btn-outline btn-sm" id="btnRetryMessages">Thử lại</button></p>`;
        const retryBtn = document.getElementById('btnRetryMessages');
        if (retryBtn) retryBtn.addEventListener('click', () => openSession(sessionId));
      }
    } finally {
      if (myToken === openToken) setBusy(false); // L6
    }
  }

  /* ---- loadMessages: chỉ dùng cho "Tải tin cũ hơn" (page > 1) ---- */
  async function loadMessages(sessionId, page) {
    // L6: nếu đang bận → không làm gì
    if (busy) return;
    setBusy(true);

    // Lưu nút "Tải tin cũ hơn" hiện tại để khôi phục nếu lỗi (L4)
    const existingOlderBtn = messages.querySelector('.ai-load-older-btn');
    if (existingOlderBtn) existingOlderBtn.remove();

    try {
      const { data, meta } = await AIChatService.getMessages(sessionId, { page, limit: 30 });

      // Chèn lên đầu — giữ vị trí cuộn
      const prevHeight = messages.scrollHeight;
      const prevScrollTop = messages.scrollTop;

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
    } catch (_) {
      // L4: lỗi khi page > 1 → khôi phục nút, không xóa tin đã có
      Toast && Toast.error('Không tải được tin cũ hơn. Thử lại.');
      // Khôi phục nút "Tải tin cũ hơn"
      messages.insertBefore(buildLoadOlderBtn(sessionId, page), messages.firstChild);
    } finally {
      setBusy(false);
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
    // L5: tăng token để hủy mọi luồng openSession đang chạy
    openToken++;
    currentSessionId = null;
    rememberSession(null);
    setUrlSession(null);
    markActiveSession(null);
    // "Cuộc trò chuyện mới" khôi phục lựa chọn mặc định pets[0]
    if (pets.length) {
      currentPet = pets[0];
      petSelect.value = pets[0].id;
    }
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
    sessionMap.delete(sessionId);
    // Hiển thị trạng thái trống nếu danh sách rỗng
    if (!recentEl.querySelector('.ai-conv-item-wrap')) {
      recentEl.innerHTML = '<p class="ai-conv-empty">Chưa có cuộc trò chuyện nào. Câu hỏi bạn gửi sẽ được lưu ở đây.</p>';
    }
  }

  /* ============================================================
     Gửi tin nhắn
     ============================================================ */
  // L6: chip gợi ý — dùng setBusy thông qua sendMessage
  document.querySelectorAll('.ai-chip').forEach((chip) => {
    chip.addEventListener('click', () => {
      if (busy) return; // L6
      sendMessage(chip.getAttribute('data-query'));
    });
  });

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = input.value.trim();
    if (!text || busy) return; // L6
    sendMessage(text);
    // L3: KHÔNG xóa input.value trước khi biết kết quả
  });

  async function sendMessage(userText) {
    if (busy) return; // L6

    // L5: ghi nhớ token trước khi gửi; câu trả lời về sau token đổi thì bỏ
    const myToken = openToken;

    // L3: ghi nhớ nội dung câu hỏi để khôi phục nếu lỗi
    const savedInputText = input.value;
    input.value = ''; // xóa ngay sau khi ghi nhớ

    setBusy(true);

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

      // L5: nếu người dùng đã mở phiên khác trong khi await → câu trả lời đã lưu, hiện toast
      if (myToken !== openToken) {
        Toast && Toast.info('Câu trả lời đã được lưu trong cuộc trò chuyện trước.');
        setBusy(false);
        return;
      }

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

      // L5: nếu token đổi thì không vẽ vào cuộc đang hiển thị
      if (myToken !== openToken) {
        setBusy(false);
        return;
      }

      if (err && err.status === 404) {
        // L3: goNewChat() trước, sau đó thêm thông báo SAU lời chào
        goNewChat();
        const bot = document.createElement('div');
        bot.className = 'chat-bubble chat-bubble-bot';
        bot.setAttribute('role', 'alert');
        bot.textContent = 'Cuộc trò chuyện này không còn nữa. Hãy bắt đầu cuộc trò chuyện mới.';
        messages.appendChild(bot);
        // L3: khôi phục nội dung câu hỏi vào ô nhập
        input.value = savedInputText;
      } else {
        const bot = document.createElement('div');
        bot.className = 'chat-bubble chat-bubble-bot';
        bot.setAttribute('role', 'alert');
        bot.textContent = AIChatService.errorMessage(err);
        messages.appendChild(bot);
        // L3: khôi phục nội dung câu hỏi khi lỗi 503/429/mạng
        input.value = savedInputText;
        // Không đổi currentSessionId
      }
    }

    messages.scrollTop = messages.scrollHeight;
    setBusy(false);
  }

  /* ---- ?prefill= : tự điền + tự gửi 1 câu hỏi mồi (vd. nút "AI tóm tắt sức khỏe bé") ----
     Xóa param khỏi URL ngay sau khi lấy ra để F5/chia sẻ link không gửi lặp lại. */
  const prefillText = (urlParams.get('prefill') || '').trim();
  if (prefillText) {
    const p = new URLSearchParams(window.location.search);
    p.delete('prefill');
    const qs = p.toString();
    history.replaceState(null, '', window.location.pathname + (qs ? '?' + qs : ''));
  }

  /* ============================================================
     Khởi động
     ============================================================ */
  async function init() {
    showGreeting();
    // Tải danh sách phiên (sẽ điền sessionMap)
    await loadSessions(1);

    if (initialSessionId) {
      // Dùng hàm chung openSession — xử lý nạp, thú cưng, lỗi (L2)
      await openSession(initialSessionId);
    }

    if (prefillText) {
      // Đợi danh sách thú cưng tải xong để currentPet đã đúng trước khi gửi
      await petsLoaded.catch(() => {});
      sendMessage(prefillText);
    }
  }

  /* Khi đổi tài khoản: auth-gate.js xử lý chính; không gọi API chat */
  window.addEventListener('petcare:auth-changed', () => {
    const u = AuthService.currentUser();
    if (!u || u.role !== 'customer') return; // auth-gate sẽ lock trang
  });

  init();
});
