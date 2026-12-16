(function () {
  'use strict';

  const Fmt = window.Fmt;
  const Toast = window.Toast;
  const Dialog = window.Dialog;
  const Panel = window.Panel;
  const AuthService = window.AuthService;
  const Catalog = window.Catalog;
  const VetLinkService = window.VetLinkService;
  const VetDocumentService = window.VetDocumentService;
  const esc = (v) => Fmt.esc(v);

  const RESULT_LIMIT = 20;
  const STATUS_VIEW = {
    active: { label: 'Đang làm việc', badge: 'badge-success' },
    pending: { label: 'Chờ cơ sở duyệt', badge: 'badge-warning' },
    rejected: { label: 'Bị từ chối', badge: 'badge-danger' },
    removed: { label: 'Đã rời/Đã gỡ', badge: 'badge-cream' }
  };
  const GROUPS = [
    { title: 'Đang làm việc', statuses: ['active'] },
    { title: 'Chờ cơ sở duyệt', statuses: ['pending'] },
    { title: 'Đã kết thúc hoặc bị từ chối', statuses: ['rejected', 'removed'] }
  ];

  const rootEl = document.getElementById('vetFacilitiesRoot');
  const listEl = document.getElementById('myFacilitiesList');
  const resultsEl = document.getElementById('facilityResults');
  const searchEl = document.getElementById('facilitySearch');
  const noticeEl = document.getElementById('vfacNotice');
  const profileNoticeEl = document.getElementById('vfacProfileNotice');
  const refreshBtn = document.getElementById('refreshVetFacilitiesBtn');

  let links = [];
  let providers = null;
  let vetProfile = null;
  let linksLoaded = false;
  // Khóa hồ sơ còn thiếu do SERVER báo (422 profile_incomplete); null = server chưa báo thiếu.
  let serverMissing = null;
  let query = '';
  const busy = new Set();

  function isSameArea(providerArea, vetArea) {
    const a = fold(providerArea || '').trim();
    const b = fold(vetArea || '').trim();
    if (!a || !b) return false;
    return a === b || a.includes(b) || b.includes(a);
  }

  function isLicenseExpired() {
    return Boolean(vetProfile && vetProfile.licenseStatus === 'expired');
  }

  // Hồ sơ chưa đủ (theo hồ sơ đã biết hoặc theo lần từ chối gần nhất của server): khóa nút xin liên kết MỚI.
  function isProfileIncomplete() {
    return serverMissing !== null || Boolean(vetProfile && vetProfile.profileComplete === false);
  }

  function missingKeys() {
    if (serverMissing !== null) return serverMissing;
    return vetProfile && Array.isArray(vetProfile.missing) ? vetProfile.missing : [];
  }

  function renderProfileNotice() {
    if (!profileNoticeEl) return;
    if (!isProfileIncomplete()) {
      profileNoticeEl.innerHTML = '';
      return;
    }
    const labels = missingKeys().map((k) => (VetDocumentService ? VetDocumentService.missingLabel(k) : String(k)));
    const detail = labels.length ? `: ${labels.join(', ')}` : '';
    profileNoticeEl.innerHTML = `<div class="form-alert form-alert-warning" id="vfacProfileAlert" role="alert">Hồ sơ chưa đầy đủ${esc(detail)}. <a href="account.html#vetDocsCard">Bổ sung hồ sơ</a></div>`;
  }

  function fold(text) {
    return String(text || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/đ/g, 'd').toLowerCase();
  }

  function setNotice(message) {
    if (!noticeEl) return;
    if (message) {
      noticeEl.innerHTML = `<div class="form-alert form-alert-error" role="alert">${esc(message)}</div>`;
    } else {
      noticeEl.innerHTML = '';
    }
  }

  function linkName(providerId) {
    const link = links.find((l) => l.providerId === providerId);
    if (link) return link.providerName;
    const prov = (providers || []).find((p) => p.id === providerId);
    return prov ? prov.name : '';
  }

  // ---------- Danh sách "Cơ sở của tôi" ----------

  function dateLine(link) {
    const parts = [];
    const sent = Fmt.dateOnly(link.requestedAt);
    const decided = Fmt.dateOnly(link.decidedAt);
    if (sent) parts.push(`Gửi yêu cầu: ${sent}`);
    if (decided && link.status !== 'pending') parts.push(`Cập nhật: ${decided}`);
    return parts.join(' · ');
  }

  const WORK_MODE_LABEL = { full_time: 'Toàn thời gian', shift: 'Theo ca' };
  let chosenMode = 'shift';
  const workModeEl = document.getElementById('vfacWorkMode');

  /** Server là nguồn quyết định; client chỉ đọc liên kết đã tải để vô hiệu hóa lựa chọn không thể thành công. */
  function hasFullTimeLink() {
    return links.some((l) => (l.status === 'active' && l.workMode === 'full_time')
      || (l.status === 'pending' && l.requestedWorkMode === 'full_time'));
  }

  function renderWorkModePicker() {
    if (!workModeEl) return;
    const blocked = hasFullTimeLink();
    if (blocked && chosenMode === 'full_time') chosenMode = 'shift';
    workModeEl.innerHTML = `
      <fieldset class="vfac-workmode">
        <legend class="form-label">Hình thức làm việc muốn đăng ký</legend>
        <label class="vfac-workmode-opt"><input type="radio" name="vfacWorkMode" value="shift"${chosenMode === 'shift' ? ' checked' : ''}> Theo ca <span class="form-hint">Tự chọn khung giờ; có thể làm ở nhiều cơ sở.</span></label>
        <label class="vfac-workmode-opt"><input type="radio" name="vfacWorkMode" value="full_time"${chosenMode === 'full_time' ? ' checked' : ''}${blocked ? ' disabled' : ''}> Toàn thời gian <span class="form-hint">Theo giờ mở cửa của cơ sở; mỗi bác sĩ chỉ làm toàn thời gian tại một cơ sở.</span></label>
        ${blocked ? '<p class="form-hint" id="vfacFullTimeNote">Bạn đã có liên kết toàn thời gian (đang hoạt động hoặc chờ duyệt) nên chỉ có thể đăng ký theo ca ở cơ sở khác.</p>' : ''}
      </fieldset>`;
  }

  function modeBadge(link) {
    const mode = link.status === 'active' ? link.workMode : (link.status === 'pending' ? link.requestedWorkMode : null);
    if (!mode || !WORK_MODE_LABEL[mode]) return '';
    const prefix = link.status === 'pending' ? 'Đề nghị: ' : '';
    return `<span class="badge badge-mint vfac-mode">${esc(prefix + WORK_MODE_LABEL[mode])}</span>`;
  }

  function actionsOf(link) {
    const id = esc(link.providerId);
    if (link.status === 'active') {
      if (link.isPrimary) return '<p class="form-hint vfac-note">Cơ sở chính do cơ sở của bạn quản lý</p>';
      return `<button type="button" class="btn btn-outline btn-sm" data-action="leave-facility" data-provider-id="${id}">Rời cơ sở</button>`;
    }
    if (link.status === 'pending') return '<p class="form-hint vfac-note">Đang chờ cơ sở duyệt</p>';
    const disabled = (busy.has(link.providerId) || isProfileIncomplete()) ? ' disabled' : '';
    return `<button type="button" class="btn btn-secondary btn-sm" data-action="resend-request" data-provider-id="${id}"${disabled}>Gửi lại yêu cầu</button>`;
  }

  function cardHtml(link) {
    const view = STATUS_VIEW[link.status] || { label: String(link.status || ''), badge: 'badge-mint' };
    return `
      <li class="vfac-card" data-provider-id="${esc(link.providerId)}">
        <div class="vfac-card-main">
          <h3 class="vfac-name">${esc(link.providerName)}</h3>
          <div class="vfac-tags">
            <span class="badge ${view.badge}">${esc(view.label)}</span>
            ${link.isPrimary ? '<span class="badge badge-lime">Cơ sở chính</span>' : ''}
            ${modeBadge(link)}
          </div>
          <p class="pet-summary">${esc(dateLine(link))}</p>
        </div>
        <div class="vfac-card-actions">${actionsOf(link)}</div>
      </li>`;
  }

  function sortLinks(a, b) {
    return Number(Boolean(b.isPrimary)) - Number(Boolean(a.isPrimary))
      || String(a.providerName || '').localeCompare(String(b.providerName || ''), 'vi');
  }

  function independentNote() {
    if (links.some((l) => l.isPrimary)) return '';
    return '<p class="form-hint vfac-note">Bạn là bác sĩ độc lập: làm việc tại các cơ sở đã duyệt liên kết.</p>';
  }

  function renderList() {
    renderProfileNotice();
    renderWorkModePicker();
    if (!links.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>Bạn chưa liên kết với cơ sở nào</h3>
          <p>Tìm cơ sở bạn làm việc ở khối bên dưới và gửi yêu cầu liên kết để được cơ sở duyệt.</p>
        </div>${independentNote()}`;
    } else {
      listEl.innerHTML = independentNote() + GROUPS.map((group) => {
        const rows = links.filter((l) => group.statuses.includes(l.status)).sort(sortLinks);
        if (!rows.length) return '';
        return `
          <section class="vfac-group">
            <h3 class="vfac-group-title">${esc(group.title)} (${rows.length})</h3>
            <ul class="vfac-list">${rows.map(cardHtml).join('')}</ul>
          </section>`;
      }).join('');
    }
    paintResults();
  }

  function loadLinks() {
    return Panel.load(listEl, async () => {
      const data = await VetLinkService.list();
      links = Array.isArray(data) ? data : [];
      return links;
    }, () => { linksLoaded = true; renderList(); }, { loading: 'Đang tải danh sách cơ sở…' });
  }

  // ---------- Khối "Gửi yêu cầu liên kết" ----------

  function paintResults() {
    renderWorkModePicker();
    if (!providers) return;
    const taken = new Set(links.filter((l) => l.status === 'active' || l.status === 'pending').map((l) => l.providerId));
    const needle = fold(query.trim());
    const matches = providers.filter((p) => !p.isSample && !taken.has(p.id)
      && (!needle || fold(`${p.name} ${p.area || ''}`).includes(needle)));
    const vetArea = vetProfile && vetProfile.area ? vetProfile.area : '';
    const sorted = vetArea
      ? matches.slice().sort((a, b) => Number(isSameArea(b.area, vetArea)) - Number(isSameArea(a.area, vetArea)))
      : matches;
    const shown = sorted.slice(0, RESULT_LIMIT);
    const expired = isLicenseExpired();

    if (!sorted.length) {
      resultsEl.innerHTML = `
        <div class="empty-state">
          <h3>${needle ? 'Không tìm thấy cơ sở phù hợp' : 'Không còn cơ sở nào để gửi yêu cầu'}</h3>
          <p>Cơ sở bạn đã liên kết hoặc đã gửi yêu cầu không hiện ở đây.</p>
        </div>`;
      return;
    }
    const expiredBanner = expired
      ? '<div class="form-alert form-alert-danger" id="vetLicExpiredAlert">CCHN đã hết hạn — bạn không thể gửi yêu cầu liên kết mới. <a href="account.html">Cập nhật gia hạn tại Tài khoản</a>.</div>'
      : '';
    resultsEl.innerHTML = `
      ${expiredBanner}
      <p class="form-hint" role="status">Hiển thị ${shown.length}/${sorted.length} cơ sở${sorted.length > shown.length ? '. Nhập tên hoặc khu vực để thu hẹp.' : '.'}</p>
      <ul class="vfac-list">
        ${shown.map((p) => {
          const sameArea = vetArea && isSameArea(p.area, vetArea);
          return `
          <li class="vfac-result" data-provider-id="${esc(p.id)}">
            <div class="vfac-card-main">
              <strong class="vfac-name">${esc(p.name)}</strong>
              ${sameArea ? '<span class="badge badge-info lic-same-area">Cùng khu vực</span>' : ''}
              ${p.area ? `<span class="pet-summary">${esc(p.area)}</span>` : ''}
            </div>
            <button type="button" class="btn btn-primary btn-sm" data-action="request-link" data-provider-id="${esc(p.id)}"${(busy.has(p.id) || expired || isProfileIncomplete()) ? ' disabled' : ''}>Gửi yêu cầu</button>
          </li>`;
        }).join('')}
      </ul>`;
  }

  function loadProviders(refresh) {
    return Panel.load(resultsEl, async () => {
      providers = await (refresh ? Catalog.refreshProviders() : Catalog.providers());
      providers = Array.isArray(providers) ? providers : [];
      return providers;
    }, paintResults, { loading: 'Đang tải danh sách cơ sở…' });
  }

  // ---------- Hành động ----------

  async function sendRequest(providerId) {
    if (busy.has(providerId)) return;
    const name = linkName(providerId);
    busy.add(providerId);
    setNotice('');
    paintResults();
    let reloadProviders = false;
    try {
      await VetLinkService.request(providerId, chosenMode);
      Toast.show({ title: 'Đã gửi yêu cầu', message: `Đã gửi yêu cầu liên kết tới ${name || 'cơ sở'}.`, type: 'success' });
    } catch (err) {
      if (err && err.code === 'profile_incomplete') {
        // Server là nguồn cuối: hiện khối nhắc từ `data.missing` và dừng trạng thái chờ của nút.
        serverMissing = err.data && Array.isArray(err.data.missing) ? err.data.missing : [];
        renderProfileNotice();
      } else if (err && err.code === 'license_expired' && noticeEl) {
        noticeEl.innerHTML = `${esc(err.message || 'CCHN đã hết hạn.')} <a href="account.html">Cập nhật gia hạn tại Tài khoản</a>.`;
        noticeEl.hidden = false;
      } else {
        setNotice((err && err.message) || 'Không gửi được yêu cầu liên kết.');
      }
      reloadProviders = Boolean(err && err.status === 404);
    } finally {
      busy.delete(providerId);
    }
    await loadLinks();
    if (reloadProviders) await loadProviders(true);
  }

  async function leaveFacility(providerId) {
    const name = linkName(providerId);
    const confirmed = await Dialog.confirm({
      title: 'Rời cơ sở',
      text: `Bạn muốn rời cơ sở "${name}"? Bạn sẽ không còn nhận lịch hẹn mới tại đây. Không thể rời khi còn lịch hẹn sắp tới tại cơ sở này.`,
      confirmLabel: 'Rời cơ sở',
      cancelLabel: 'Giữ lại',
      danger: true
    });
    if (!confirmed || busy.has(providerId)) return;
    busy.add(providerId);
    setNotice('');
    try {
      await VetLinkService.leave(providerId);
      Toast.show({ title: 'Đã rời cơ sở', message: `Bạn đã rời cơ sở ${name}.`, type: 'success' });
    } catch (err) {
      setNotice((err && err.message) || 'Không rời được cơ sở.');
    } finally {
      busy.delete(providerId);
    }
    await loadLinks();
  }

  if (rootEl) {
    rootEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn || btn.disabled) return;
      const action = btn.dataset.action;
      const providerId = btn.dataset.providerId;
      if (action === 'request-link' || action === 'resend-request') { sendRequest(providerId); return; }
      if (action === 'leave-facility') leaveFacility(providerId);
    });
  }

  if (workModeEl) {
    workModeEl.addEventListener('change', (e) => {
      const t = e.target;
      if (t && t.name === 'vfacWorkMode') chosenMode = t.value === 'full_time' ? 'full_time' : 'shift';
    });
  }

  if (searchEl) {
    searchEl.addEventListener('input', (e) => {
      query = String((e.target && e.target.value) || '');
      paintResults();
    });
  }

  function reloadAll() {
    setNotice('');
    loadLinks();
    loadProviders(true);
    refreshProfile();
  }
  if (refreshBtn) refreshBtn.addEventListener('click', reloadAll);

  // Làm mới hồ sơ từ server (CCHN hết hạn, hồ sơ đủ/thiếu); lỗi mạng giữ hồ sơ trong phiên.
  function refreshProfile() {
    if (!AuthService || typeof AuthService.refresh !== 'function') return Promise.resolve();
    return Promise.resolve(AuthService.refresh()).then((me) => {
      if (me && me.vetProfile) {
        vetProfile = me.vetProfile;
        if (vetProfile.profileComplete === true) serverMissing = null;
        renderProfileNotice();
        if (linksLoaded) renderList(); else paintResults();
      }
    }).catch(() => {});
  }

  if (AuthService && typeof AuthService.currentUser === 'function') {
    const user = AuthService.currentUser();
    if (!user || user.role !== 'vet') return;
    vetProfile = user.vetProfile || null;
  }
  renderProfileNotice();

  loadLinks();
  loadProviders(false);
  refreshProfile();
})();
