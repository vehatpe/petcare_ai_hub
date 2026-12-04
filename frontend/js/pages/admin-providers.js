/**
 * PetCare AI Hub - Admin: quản trị chuỗi chi nhánh.
 * Admin gán / đổi / gỡ cơ sở khỏi chuỗi. Luật chuỗi do server quyết; trang chỉ hiện đúng thông điệp server.
 */
(function () {
  'use strict';

  const Fmt = window.Fmt;
  const Toast = window.Toast;
  const Dialog = window.Dialog;
  const Panel = window.Panel;
  const Pager = window.Pager;
  const AuthService = window.AuthService;
  const Service = window.AdminProviderService;
  const esc = (v) => Fmt.esc(v);

  const user = AuthService && typeof AuthService.currentUser === 'function' ? AuthService.currentUser() : null;
  if (!user || user.role !== 'admin') return;

  const PAGE_SIZE = 20;
  const OPTIONS_LIMIT = 50; // trần limit của server (cùng listUsers)

  const rootEl = document.getElementById('chainRoot');
  const listEl = document.getElementById('chainList');
  const pagerEl = document.getElementById('chainPager');
  const totalEl = document.getElementById('chainTotal');
  const searchEl = document.getElementById('chainSearch');
  const filterEl = document.getElementById('chainFilter');
  const refreshBtn = document.getElementById('chainRefresh');

  let q = '';
  let chain = 'all';
  let page = 1;
  let items = [];
  let meta = { page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 };
  const expanded = new Map(); // providerId -> { status: 'loading'|'ready'|'error', branches, message }
  let editing = null; // { providerId, mode, search, options, optionsMeta, status, selected, fieldError, formError, saving }
  const busy = new Set();
  let searchTimer = null;
  let editorTimer = null;

  const statusText = (p) => (p.isActive ? 'Đang hoạt động' : 'Tạm khóa');

  function roleText(p) {
    if (p.branchCount > 0) return `Chuỗi — ${p.branchCount} chi nhánh`;
    if (p.parentProviderId) return `Chi nhánh của ${p.parentName || p.parentProviderId}`;
    return 'Độc lập';
  }

  function branchesHtml(p) {
    const st = expanded.get(p.providerId);
    if (!st) return '';
    let inner;
    if (st.status === 'loading') {
      inner = '<p class="panel-loading" role="status">Đang tải chi nhánh…</p>';
    } else if (st.status === 'error') {
      inner = `<div class="panel-error" role="alert"><p>${esc(st.message)}</p><button type="button" class="btn btn-outline btn-sm" data-action="retry-branches" data-provider-id="${esc(p.providerId)}">Thử lại</button></div>`;
    } else if (!st.branches.length) {
      inner = '<p class="chain-note">Chưa có chi nhánh nào.</p>';
    } else {
      inner = `<ul class="chain-branch-list">${st.branches.map((b) => `
        <li class="chain-branch" data-branch-id="${esc(b.providerId)}">
          <span class="chain-branch-name">${esc(b.name)} · ${esc(b.isActive ? 'Đang hoạt động' : 'Tạm khóa')}</span>
          <button type="button" class="btn btn-outline-danger btn-sm" data-action="remove-branch" data-provider-id="${esc(b.providerId)}" data-parent-id="${esc(p.providerId)}">Gỡ</button>
        </li>`).join('')}</ul>`;
    }
    return `<div class="chain-branches" aria-live="polite">${inner}</div>`;
  }

  function editorHtml(p) {
    const ed = editing;
    if (!ed || ed.providerId !== p.providerId) return '';
    let body;
    if (ed.status === 'loading') {
      body = '<p class="panel-loading" role="status">Đang tải danh sách cơ sở…</p>';
    } else if (ed.status === 'error') {
      body = `<div class="panel-error" role="alert"><p>${esc(ed.formError || 'Không tải được danh sách cơ sở.')}</p><button type="button" class="btn btn-outline btn-sm" data-action="retry-options">Thử lại</button></div>`;
    } else {
      const showSearch = ed.search !== '' || (ed.optionsMeta && ed.optionsMeta.totalPages > 1);
      const searchHtml = showSearch
        ? `<input type="search" id="chainEditorSearch" class="form-control" maxlength="100" value="${esc(ed.search)}" placeholder="Lọc cơ sở theo tên hoặc mã…" aria-label="Lọc cơ sở chuỗi cha" data-action="editor-search">`
        : '';
      const opts = ed.options.map((o) => `<option value="${esc(o.providerId)}"${o.providerId === ed.selected ? ' selected' : ''}>${esc(o.name)}${o.area ? ' — ' + esc(o.area) : ''}</option>`).join('');
      const emptyNote = ed.options.length ? '' : '<p class="chain-note">Không có cơ sở nào có thể làm chuỗi cha.</p>';
      const fieldErr = ed.fieldError ? `<p class="chain-field-error" role="alert">${esc(ed.fieldError)}</p>` : '';
      body = `${searchHtml}
        <select id="chainParentSelect" class="form-control" data-action="pick-parent" aria-label="Cơ sở chuỗi cha"${ed.fieldError ? ' aria-invalid="true"' : ''}${ed.saving ? ' disabled' : ''}>
          <option value="">— Chọn cơ sở chuỗi cha —</option>${opts}
        </select>
        ${emptyNote}${fieldErr}`;
    }
    const formErr = ed.status === 'ready' && ed.formError ? `<p class="chain-editor-error" role="alert">${esc(ed.formError)}</p>` : '';
    const canSave = ed.status === 'ready' && !ed.saving;
    return `<div class="chain-editor" role="group" aria-label="${esc(ed.mode === 'change' ? 'Đổi chuỗi' : 'Gán vào chuỗi')}">
      <span class="chain-editor-label">${ed.mode === 'change' ? 'Đổi chuỗi' : 'Gán vào chuỗi'}</span>
      ${body}${formErr}
      <div class="chain-editor-actions">
        <button type="button" class="btn btn-primary btn-sm" data-action="save-parent"${canSave ? '' : ' disabled'}>${ed.saving ? 'Đang lưu…' : 'Lưu'}</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="cancel-edit"${ed.saving ? ' disabled' : ''}>Hủy</button>
      </div>
    </div>`;
  }

  function actionsHtml(p) {
    const id = esc(p.providerId);
    const out = [];
    if (p.isSample) {
      out.push('<span class="chain-note">Cơ sở mẫu không tham gia chuỗi.</span>');
    } else if (p.branchCount > 0) {
      // luật server: cơ sở đã có chi nhánh không thể trở thành chi nhánh
    } else if (p.parentProviderId) {
      out.push(`<button type="button" class="btn btn-outline btn-sm" data-action="change-chain" data-provider-id="${id}">Đổi chuỗi</button>`);
      out.push(`<button type="button" class="btn btn-outline-danger btn-sm" data-action="remove-from-chain" data-provider-id="${id}">Gỡ khỏi chuỗi</button>`);
    } else {
      out.push(`<button type="button" class="btn btn-outline btn-sm" data-action="assign-chain" data-provider-id="${id}">Gán vào chuỗi</button>`);
    }
    if (p.branchCount > 0) {
      const open = expanded.has(p.providerId);
      out.push(`<button type="button" class="btn btn-outline btn-sm" data-action="toggle-branches" data-provider-id="${id}" aria-expanded="${open ? 'true' : 'false'}">${open ? 'Ẩn chi nhánh' : 'Xem chi nhánh'}</button>`);
    }
    return out.join('');
  }

  function rowHtml(p) {
    return `<li class="chain-row" data-provider-id="${esc(p.providerId)}">
      <div class="chain-row-main">
        <div class="chain-info">
          <h3 class="chain-name">${esc(p.name)}</h3>
          <div class="chain-meta">
            <span class="badge ${p.isActive ? 'badge-success' : 'badge-danger'}">${esc(statusText(p))}</span>
            ${p.isSample ? '<span class="badge badge-cream">Cơ sở mẫu</span>' : ''}
            <span class="chain-role">${esc(roleText(p))}</span>
          </div>
        </div>
        <div class="chain-actions">${actionsHtml(p)}</div>
      </div>
      ${editorHtml(p)}
      ${branchesHtml(p)}
    </li>`;
  }

  function filtersActive() { return q !== '' || chain !== 'all'; }

  function render() {
    totalEl.textContent = String(meta.total || 0);
    if (!items.length) {
      listEl.innerHTML = filtersActive()
        ? `<div class="empty-state"><h3>Không tìm thấy cơ sở</h3><p>Không có cơ sở nào phù hợp với bộ lọc hiện tại.</p><button type="button" class="btn btn-outline btn-sm" data-action="clear-filters">Xóa bộ lọc</button></div>`
        : '<div class="empty-state"><h3>Chưa có cơ sở nào</h3><p>Cơ sở sẽ xuất hiện ở đây sau khi đối tác được duyệt.</p></div>';
      pagerEl.innerHTML = '';
      return;
    }
    listEl.innerHTML = `<ul class="chain-list">${items.map(rowHtml).join('')}</ul>`;
    pagerEl.innerHTML = Pager.render(meta);
  }

  async function fetchBranches(id) {
    try {
      const branches = await Service.branches(id);
      if (!expanded.has(id)) return;
      expanded.set(id, { status: 'ready', branches: branches || [] });
    } catch (err) {
      if (!expanded.has(id)) return;
      expanded.set(id, { status: 'error', message: err.message || 'Không tải được chi nhánh.' });
    }
    render();
  }

  async function fetchList() {
    for (;;) {
      const { data, meta: pageMeta } = await Service.list({ q, chain, page, limit: PAGE_SIZE });
      const list = (data && data.items) || [];
      if (page > 1 && list.length === 0) { page -= 1; continue; }
      items = list;
      meta = pageMeta || { page, limit: PAGE_SIZE, total: list.length, totalPages: 1 };
      return list;
    }
  }

  function syncExpanded() {
    for (const id of Array.from(expanded.keys())) {
      const p = items.find((x) => x.providerId === id);
      if (!p || p.branchCount === 0) { expanded.delete(id); continue; }
      expanded.set(id, { status: 'loading' });
      fetchBranches(id);
    }
  }

  function load() {
    return Panel.load(listEl, fetchList, () => { syncExpanded(); render(); }, { loading: 'Đang tải danh sách cơ sở…' });
  }

  // ---------- Hàng soạn thảo ----------
  async function loadOptions() {
    const ed = editing;
    if (!ed) return;
    ed.status = 'loading';
    ed.formError = '';
    render();
    try {
      const { data, meta: optMeta } = await Service.list({ chain: 'root', q: ed.search, limit: OPTIONS_LIMIT });
      if (editing !== ed) return;
      const current = items.find((x) => x.providerId === ed.providerId);
      const currentParent = current ? current.parentProviderId : null;
      ed.options = ((data && data.items) || []).filter((o) => o.providerId !== ed.providerId && !o.isSample && o.providerId !== currentParent);
      ed.optionsMeta = optMeta || null;
      if (ed.selected && !ed.options.some((o) => o.providerId === ed.selected)) ed.selected = '';
      ed.status = 'ready';
    } catch (err) {
      if (editing !== ed) return;
      ed.status = 'error';
      ed.formError = err.message || 'Không tải được danh sách cơ sở.';
    }
    render();
    if (ed.search) {
      const input = document.getElementById('chainEditorSearch');
      if (input && typeof input.focus === 'function') {
        input.focus();
        if (typeof input.setSelectionRange === 'function') input.setSelectionRange(ed.search.length, ed.search.length);
      }
    }
  }

  function openEditor(providerId, mode) {
    if (editing && editing.saving) return;
    editing = { providerId, mode, search: '', options: [], optionsMeta: null, status: 'loading', selected: '', fieldError: '', formError: '', saving: false };
    loadOptions();
  }

  async function reloadAfterChange() {
    await load();
  }

  async function saveParent() {
    const ed = editing;
    if (!ed || ed.saving || ed.status !== 'ready') return;
    if (!ed.selected) {
      ed.fieldError = 'Vui lòng chọn cơ sở chuỗi cha.';
      render();
      return;
    }
    ed.saving = true;
    ed.fieldError = '';
    ed.formError = '';
    render();
    try {
      await Service.setParent(ed.providerId, ed.selected);
      editing = null;
      Toast.success('Đã cập nhật chuỗi', 'Cơ sở đã được gán vào chuỗi.');
      await reloadAfterChange();
    } catch (err) {
      ed.saving = false;
      if (err.status === 404) {
        editing = null;
        Toast.error(err.message || 'Không tìm thấy cơ sở.');
        await reloadAfterChange();
        return;
      }
      const fe = err.errors && err.errors.parentProviderId;
      if (err.status === 422 && fe) ed.fieldError = String(fe);
      else ed.formError = err.message || 'Không thể cập nhật chuỗi.';
      render();
    }
  }

  async function removeFromChain(providerId, name, parentName) {
    if (busy.has(providerId)) return;
    const ok = await Dialog.confirm({
      title: 'Gỡ khỏi chuỗi',
      text: `Gỡ "${name}" khỏi chuỗi${parentName ? ' ' + parentName : ''}? Cơ sở sẽ trở thành cơ sở độc lập.`,
      confirmLabel: 'Gỡ khỏi chuỗi',
      cancelLabel: 'Giữ lại',
      danger: true
    });
    if (!ok) return;
    busy.add(providerId);
    try {
      await Service.setParent(providerId, null);
      if (editing && editing.providerId === providerId) editing = null;
      Toast.success('Đã gỡ khỏi chuỗi', 'Cơ sở đã trở thành cơ sở độc lập.');
      await reloadAfterChange();
    } catch (err) {
      Toast.error(err.message || 'Không thể gỡ khỏi chuỗi.');
      if (err.status === 404) await reloadAfterChange();
    } finally {
      busy.delete(providerId);
    }
  }

  function toggleBranches(id) {
    if (expanded.has(id)) {
      expanded.delete(id);
      render();
      return;
    }
    expanded.set(id, { status: 'loading' });
    render();
    fetchBranches(id);
  }

  // ---------- Sự kiện ----------
  rootEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;
    const action = btn.dataset.action;
    const id = btn.dataset.providerId;
    const row = id ? items.find((x) => x.providerId === id) : null;
    switch (action) {
      case 'assign-chain': openEditor(id, 'assign'); break;
      case 'change-chain': openEditor(id, 'change'); break;
      case 'cancel-edit': if (editing && !editing.saving) { editing = null; render(); } break;
      case 'save-parent': saveParent(); break;
      case 'retry-options': loadOptions(); break;
      case 'toggle-branches': toggleBranches(id); break;
      case 'retry-branches':
        expanded.set(id, { status: 'loading' });
        render();
        fetchBranches(id);
        break;
      case 'remove-from-chain':
        if (row) removeFromChain(id, row.name, row.parentName);
        break;
      case 'remove-branch': {
        const parent = items.find((x) => x.providerId === btn.dataset.parentId);
        const st = expanded.get(btn.dataset.parentId);
        const b = st && st.branches ? st.branches.find((x) => x.providerId === id) : null;
        if (b) removeFromChain(id, b.name, parent ? parent.name : '');
        break;
      }
      case 'clear-filters':
        q = '';
        chain = 'all';
        page = 1;
        searchEl.value = '';
        filterEl.value = 'all';
        editing = null;
        load();
        break;
      default: break;
    }
  });

  rootEl.addEventListener('change', (e) => {
    const sel = e.target.closest('[data-action="pick-parent"]');
    if (!sel || !editing) return;
    editing.selected = String(sel.value || '');
    editing.fieldError = '';
  });

  rootEl.addEventListener('input', (e) => {
    const inp = e.target.closest('[data-action="editor-search"]');
    if (!inp || !editing) return;
    const ed = editing;
    ed.search = String(inp.value || '').trim();
    clearTimeout(editorTimer);
    editorTimer = setTimeout(() => { if (editing === ed) loadOptions(); }, 300);
  });

  searchEl.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      q = String(searchEl.value || '').trim();
      page = 1;
      editing = null;
      load();
    }, 300);
  });

  filterEl.addEventListener('change', () => {
    chain = filterEl.value || 'all';
    page = 1;
    editing = null;
    load();
  });

  refreshBtn.addEventListener('click', () => load());

  Pager.bind(pagerEl, (next) => {
    page = next;
    editing = null;
    load();
  });

  load();
})();
