(function () {
  'use strict';

  const Fmt = window.Fmt;
  const Toast = window.Toast;
  const Dialog = window.Dialog;
  const Panel = window.Panel;
  const Pager = window.Pager;
  const AuthService = window.AuthService;
  const ProviderVetLinkService = window.ProviderVetLinkService;
  const esc = (v) => Fmt.esc(v);

  const PAGE_SIZE = 20;
  const TABS = [
    { status: 'pending', label: 'Chờ duyệt' },
    { status: 'active', label: 'Đang làm việc' },
    { status: 'rejected', label: 'Từ chối' },
    { status: 'removed', label: 'Đã gỡ' }
  ];
  const STATUS_VIEW = {
    pending: { label: 'Chờ duyệt', badge: 'badge-warning' },
    active: { label: 'Đang làm việc', badge: 'badge-success' },
    rejected: { label: 'Đã từ chối', badge: 'badge-danger' },
    removed: { label: 'Đã gỡ', badge: 'badge-cream' }
  };
  const EMPTY_TEXT = {
    pending: 'Không có yêu cầu nào đang chờ duyệt.',
    active: 'Chưa có bác sĩ nào liên kết đang làm việc.',
    rejected: 'Chưa có yêu cầu nào bị từ chối.',
    removed: 'Chưa có liên kết nào bị gỡ.'
  };

  const rootEl = document.getElementById('providerVetLinksRoot');
  const tabsEl = document.getElementById('vlinkTabs');
  const listEl = document.getElementById('vlinkList');
  const pagerEl = document.getElementById('vlinkPager');
  const noticeEl = document.getElementById('vlinkNotice');
  const refreshBtn = document.getElementById('refreshVetLinksBtn');

  let status = 'pending';
  let page = 1;
  let items = [];
  let meta = { page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 };
  let pendingCount = null;
  const busy = new Set();

  function setNotice(message) {
    noticeEl.innerHTML = message
      ? `<div class="form-alert form-alert-error" role="alert">${esc(message)}</div>`
      : '';
  }

  function renderTabs() {
    tabsEl.innerHTML = TABS.map((t) => {
      const active = t.status === status;
      const count = t.status === 'pending' && pendingCount !== null ? ` (${pendingCount})` : '';
      return `<button type="button" class="btn btn-sm ${active ? 'btn-primary' : 'btn-outline'}" role="tab" aria-selected="${active ? 'true' : 'false'}" data-action="set-status" data-status="${esc(t.status)}">${esc(t.label)}${esc(count)}</button>`;
    }).join('');
  }

  function dateLine(link) {
    const parts = [];
    const sent = Fmt.dateOnly(link.requestedAt);
    const decided = Fmt.dateOnly(link.decidedAt);
    if (sent) parts.push(`Gửi yêu cầu: ${sent}`);
    if (decided && link.status !== 'pending') parts.push(`Cập nhật: ${decided}`);
    return parts.join(' · ');
  }

  function actionsOf(link) {
    const id = esc(link.vetId);
    const disabled = busy.has(link.vetId) ? ' disabled' : '';
    if (link.status === 'pending') {
      return `
        <button type="button" class="btn btn-primary btn-sm" data-action="approve-link" data-vet-id="${id}"${disabled}>Duyệt</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="reject-link" data-vet-id="${id}"${disabled}>Từ chối</button>`;
    }
    if (link.status === 'active') {
      if (link.isPrimary) {
        return '<p class="form-hint vfac-note">Bác sĩ của cơ sở — quản lý ở trang Bác sĩ. <a href="provider-vets.html">Quản lý bác sĩ</a></p>';
      }
      return `<button type="button" class="btn btn-outline btn-sm" data-action="remove-link" data-vet-id="${id}"${disabled}>Gỡ liên kết</button>`;
    }
    return '';
  }

  function rowHtml(link) {
    const view = STATUS_VIEW[link.status] || { label: String(link.status || ''), badge: 'badge-mint' };
    const actions = actionsOf(link);
    return `
      <li class="vfac-card" data-vet-id="${esc(link.vetId)}">
        <div class="vfac-card-main">
          <h3 class="vfac-name">${esc(link.vetName)}</h3>
          <div class="vfac-tags">
            <span class="badge ${view.badge}">${esc(view.label)}</span>
            ${link.isPrimary ? '<span class="badge badge-lime">Cơ sở chính của bác sĩ</span>' : ''}
          </div>
          <p class="pet-summary">${esc(dateLine(link))}</p>
        </div>
        ${actions ? `<div class="vfac-card-actions">${actions}</div>` : ''}
      </li>`;
  }

  function renderList() {
    renderTabs();
    if (!items.length) {
      listEl.innerHTML = `<div class="empty-state"><h3>${esc(EMPTY_TEXT[status] || 'Không có dữ liệu.')}</h3></div>`;
      pagerEl.innerHTML = '';
      return;
    }
    listEl.innerHTML = `<ul class="vfac-list">${items.map(rowHtml).join('')}</ul>`;
    pagerEl.innerHTML = Pager.render(meta);
  }

  function load() {
    renderTabs();
    pagerEl.innerHTML = '';
    return Panel.load(listEl, async () => {
      let { data, meta: got } = await ProviderVetLinkService.list({ status, page, limit: PAGE_SIZE });
      let rows = Array.isArray(data) ? data : [];
      while (rows.length === 0 && page > 1) {
        page -= 1;
        ({ data, meta: got } = await ProviderVetLinkService.list({ status, page, limit: PAGE_SIZE }));
        rows = Array.isArray(data) ? data : [];
      }
      items = rows;
      meta = got || { page, limit: PAGE_SIZE, total: rows.length, totalPages: 1 };
      if (status === 'pending') pendingCount = Number(meta.total) || 0;
      return items;
    }, renderList, { loading: 'Đang tải danh sách liên kết…' });
  }

  function nameOf(vetId) {
    const link = items.find((l) => l.vetId === vetId);
    return link ? link.vetName : '';
  }

  async function act(vetId, run, successTitle, successText) {
    if (busy.has(vetId)) return;
    busy.add(vetId);
    setNotice('');
    try {
      await run(vetId);
      Toast.show({ title: successTitle, message: successText, type: 'success' });
    } catch (err) {
      setNotice((err && err.message) || 'Không thực hiện được thao tác.');
    } finally {
      busy.delete(vetId);
    }
    await load();
  }

  async function handle(action, vetId) {
    const name = nameOf(vetId);
    if (action === 'approve-link') {
      await act(vetId, (id) => ProviderVetLinkService.approve(id), 'Đã duyệt', `Đã duyệt liên kết bác sĩ ${name}.`);
      return;
    }
    if (action === 'reject-link') {
      const ok = await Dialog.confirm({
        title: 'Từ chối yêu cầu liên kết',
        text: `Từ chối yêu cầu liên kết của bác sĩ "${name}"? Bác sĩ có thể gửi lại yêu cầu sau.`,
        confirmLabel: 'Từ chối',
        cancelLabel: 'Giữ lại',
        danger: true
      });
      if (!ok) return;
      await act(vetId, (id) => ProviderVetLinkService.reject(id), 'Đã từ chối', `Đã từ chối yêu cầu của bác sĩ ${name}.`);
      return;
    }
    if (action === 'remove-link') {
      const ok = await Dialog.confirm({
        title: 'Gỡ liên kết bác sĩ',
        text: `Gỡ bác sĩ "${name}" khỏi cơ sở? Không thể gỡ khi bác sĩ còn lịch hẹn sắp tới tại cơ sở này.`,
        confirmLabel: 'Gỡ liên kết',
        cancelLabel: 'Giữ lại',
        danger: true
      });
      if (!ok) return;
      await act(vetId, (id) => ProviderVetLinkService.remove(id), 'Đã gỡ', `Đã gỡ liên kết bác sĩ ${name}.`);
    }
  }

  if (rootEl) {
    rootEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.action;
      if (action === 'set-status') {
        const next = btn.dataset.status;
        if (!TABS.some((t) => t.status === next) || next === status) return;
        status = next;
        page = 1;
        setNotice('');
        load();
        return;
      }
      if (action === 'approve-link' || action === 'reject-link' || action === 'remove-link') {
        handle(action, btn.dataset.vetId);
      }
    });
  }

  if (pagerEl && Pager) {
    Pager.bind(pagerEl, (nextPage) => {
      page = nextPage;
      load();
    });
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => { setNotice(''); load(); });
  }

  if (AuthService && typeof AuthService.currentUser === 'function') {
    const user = AuthService.currentUser();
    if (!user || user.role !== 'provider') return;
  }

  load();
})();
