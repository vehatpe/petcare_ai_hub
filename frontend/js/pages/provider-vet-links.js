(function () {
  'use strict';

  const Fmt = window.Fmt;
  const Toast = window.Toast;
  const Dialog = window.Dialog;
  const Panel = window.Panel;
  const Pager = window.Pager;
  const AuthService = window.AuthService;
  const ProviderVetLinkService = window.ProviderVetLinkService;
  const VetDocumentService = window.VetDocumentService;
  const esc = (v) => Fmt.esc(v);

  const PAGE_SIZE = 20;
  // Thứ tự tab: việc đang diễn ra trước; yêu cầu chờ duyệt luôn có số đếm + kiểu nhấn khi > 0.
  const TABS = [
    { status: 'active', label: 'Đang làm việc' },
    { status: 'pending', label: 'Chờ duyệt' },
    { status: 'rejected', label: 'Từ chối' },
    { status: 'removed', label: 'Đã gỡ' }
  ];
  const DEFAULT_STATUS = 'active';
  const ABSENCE_MODE_LABEL = { closed: 'Nghỉ cả ngày', custom: 'Vắng một số khung giờ' };
  const NOT_PROVIDED = 'Chưa cung cấp';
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

  // `?status=pending` mở thẳng tab đó (trang khác có thể trỏ tới); giá trị lạ → tab mặc định.
  function initialStatus() {
    try {
      const q = new URLSearchParams(window.location.search || '').get('status');
      return TABS.some((t) => t.status === q) ? q : DEFAULT_STATUS;
    } catch (_) {
      return DEFAULT_STATUS;
    }
  }

  let status = initialStatus();
  let page = 1;
  let items = [];
  let meta = { page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 };
  let pendingCount = null;
  let loadToken = 0;
  let countToken = 0;
  let scheduleToken = 0;
  const busy = new Set();

  function setNotice(message) {
    noticeEl.innerHTML = message
      ? `<div class="form-alert form-alert-error" role="alert">${esc(message)}</div>`
      : '';
  }

  function renderTabs() {
    tabsEl.innerHTML = TABS.map((t) => {
      const active = t.status === status;
      const isPending = t.status === 'pending';
      const count = isPending && pendingCount !== null ? ` (${pendingCount})` : '';
      // Có yêu cầu chờ duyệt mà đang ở tab khác → tab nổi bật để không bị bỏ sót.
      const attention = isPending && pendingCount > 0 && !active ? ' vlink-tab-attention' : '';
      return `<button type="button" class="btn btn-sm ${active ? 'btn-primary' : 'btn-outline'}${attention}" role="tab" aria-selected="${active ? 'true' : 'false'}" data-action="set-status" data-status="${esc(t.status)}">${esc(t.label)}${esc(count)}</button>`;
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

  const LICENSE_VIEW = {
    valid: { label: 'Còn hạn', badge: 'badge-success' },
    expiring: { label: 'Sắp hết hạn', badge: 'badge-warning' },
    expired: { label: 'Đã hết hạn', badge: 'badge-danger' },
    unknown: { label: 'Chưa khai báo', badge: 'badge-muted' }
  };

  const modeChoice = new Map(); // vetId -> hình thức cơ sở chọn khi duyệt (mặc định theo nguyện vọng bác sĩ)
  const WORK_MODE_LABEL = { full_time: 'Toàn thời gian', shift: 'Theo ca' };

  function modeBadgeHtml(link) {
    const mode = link.status === 'active' ? link.workMode : (link.status === 'pending' ? link.requestedWorkMode : null);
    if (!mode || !WORK_MODE_LABEL[mode]) return '';
    const prefix = link.status === 'pending' ? 'Bác sĩ đề nghị: ' : '';
    return `<span class="badge badge-mint vlink-mode" data-work-mode="${esc(mode)}">${esc(prefix + WORK_MODE_LABEL[mode])}</span>`;
  }

  function modeSelectHtml(link, id) {
    const want = link.requestedWorkMode === 'full_time' ? 'full_time' : 'shift';
    return `<label class="vlink-mode-pick"><span class="form-hint">Hình thức làm việc</span>
      <select class="form-control" data-role="work-mode-select" data-vet-id="${id}" aria-label="Hình thức làm việc khi duyệt">
        <option value="shift"${want === 'shift' ? ' selected' : ''}>Theo ca</option>
        <option value="full_time"${want === 'full_time' ? ' selected' : ''}>Toàn thời gian</option>
      </select></label>`;
  }

  function actionsOf(link) {
    const id = esc(link.vetId);
    const isExpired = link.licenseStatus === 'expired';
    const disabled = busy.has(link.vetId) ? ' disabled' : '';
    if (link.status === 'pending') {
      return `
        ${modeSelectHtml(link, id)}
        <button type="button" class="btn btn-primary btn-sm" data-action="approve-link" data-vet-id="${id}"${(busy.has(link.vetId) || isExpired) ? ' disabled' : ''}>Duyệt</button>
        <button type="button" class="btn btn-outline btn-sm" data-action="reject-link" data-vet-id="${id}"${disabled}>Từ chối</button>
        ${isExpired ? '<p class="form-hint vprof-expired-hint">CCHN đã hết hạn — không thể duyệt.</p>' : ''}`;
    }
    if (link.status === 'active') {
      const schedule = `<button type="button" class="btn btn-outline btn-sm" data-action="view-schedule" data-vet-id="${id}">Xem giờ làm</button>`;
      const switchTo = link.workMode === 'full_time' ? 'shift' : 'full_time';
      const switchBtn = link.workMode
        ? `<button type="button" class="btn btn-outline btn-sm" data-action="change-work-mode" data-vet-id="${id}" data-work-mode="${switchTo}"${disabled}>Đổi sang ${esc(WORK_MODE_LABEL[switchTo].toLowerCase())}</button>`
        : '';
      if (link.isPrimary) {
        return `${schedule}${switchBtn}<p class="form-hint vfac-note">Bác sĩ của cơ sở (cơ sở chính của bác sĩ) — không gỡ liên kết ở đây.</p>`;
      }
      return `${schedule}${switchBtn}<button type="button" class="btn btn-outline btn-sm" data-action="remove-link" data-vet-id="${id}"${disabled}>Gỡ liên kết</button>`;
    }
    return '';
  }

  function textOrNotProvided(value) {
    const v = typeof value === 'string' ? value.trim() : '';
    return v ? esc(v) : `<span class="vlink-muted">${NOT_PROVIDED}</span>`;
  }

  function contactLine(link) {
    // Liên hệ chỉ có khi liên kết đã active (server trả null ở trạng thái khác).
    if (link.status !== 'active') return '';
    const parts = [];
    if (link.email) parts.push(`<span><strong>Email:</strong> <a href="mailto:${esc(link.email)}">${esc(link.email)}</a></span>`);
    if (link.phone) parts.push(`<span><strong>SĐT:</strong> <a class="tel-link" href="tel:${esc(link.phone)}">${esc(link.phone)}</a></span>`);
    return parts.length ? `<p class="vlink-line vlink-contact">${parts.join('')}</p>` : '';
  }

  function bioBlock(link) {
    const raw = typeof link.bio === 'string' ? link.bio.trim() : '';
    if (!raw) return `<p class="vlink-line"><strong>Giới thiệu:</strong> <span class="vlink-muted">${NOT_PROVIDED}</span></p>`;
    if (raw.length <= 200) {
      return `<p class="vlink-line vprof-preline"><strong>Giới thiệu:</strong> ${esc(raw)}</p>`;
    }
    const shortText = raw.slice(0, 200) + '…';
    return `
      <div class="vlink-line vprof-bio-wrap">
        <strong>Giới thiệu:</strong>
        <span class="vprof-bio-short vprof-preline">${esc(shortText)}</span>
        <span class="vprof-bio-full vprof-preline" hidden>${esc(raw)}</span>
        <button type="button" class="btn btn-link btn-sm vprof-toggle-bio" data-action="toggle-bio" aria-expanded="false">Xem thêm</button>
      </div>`;
  }

  // Giấy tờ bác sĩ (DOC-FE): chỉ liên kết pending|active; nhãn đủ/thiếu TÍNH TỪ `documents` (không bịa số liệu).
  function docsBlock(link) {
    if (!VetDocumentService || (link.status !== 'pending' && link.status !== 'active')) return '';
    const docs = Array.isArray(link.documents) ? link.documents : [];
    const missing = VetDocumentService.REQUIRED_TYPES.filter((t) => !VetDocumentService.hasDoc(docs, t));
    const summary = missing.length
      ? `<span class="badge badge-warning">Thiếu: ${esc(missing.map((t) => VetDocumentService.labelOf(t)).join(', '))}</span>`
      : '<span class="badge badge-success">Đủ giấy tờ bắt buộc</span>';
    const decided = link.decidedAt ? Date.parse(link.decidedAt) : NaN;
    const items = VetDocumentService.FACILITY_TYPES
      .filter((t) => VetDocumentService.hasDoc(docs, t))
      .map((t) => {
        const d = VetDocumentService.docOf(docs, t);
        const updated = Fmt.dateOnly(d.updatedAt);
        const late = !Number.isNaN(decided) && Date.parse(d.updatedAt) > decided
          ? '<span class="badge badge-info">Cập nhật sau khi duyệt liên kết</span>'
          : '';
        return `
          <div class="vdoc-fac-item" role="listitem">
            <strong>${esc(VetDocumentService.labelOf(t))}</strong>
            ${updated ? `<span class="vdoc-fac-date">Cập nhật ${esc(updated)}</span>` : ''}
            ${late}
            <button type="button" class="btn btn-outline btn-sm" data-action="view-vet-doc" data-vet-id="${esc(link.vetId)}" data-doc-type="${esc(t)}">Xem ${esc(VetDocumentService.shortLabelOf(t))}</button>
          </div>`;
      }).join('');
    return `
      <div class="vdoc-fac">
        <p class="vlink-line"><strong>Giấy tờ:</strong> ${summary}</p>
        ${items ? `<div class="vdoc-fac-list" role="list" aria-label="Giấy tờ đã tải">${items}</div>` : ''}
      </div>`;
  }

  function rowHtml(link) {
    const view = STATUS_VIEW[link.status] || { label: String(link.status || ''), badge: 'badge-mint' };
    const licView = LICENSE_VIEW[link.licenseStatus] || LICENSE_VIEW.unknown;
    const expiryText = link.licenseExpiresOn ? Fmt.dateOnly(link.licenseExpiresOn) : NOT_PROVIDED;
    const expText = link.experienceYears != null ? `${esc(String(link.experienceYears))} năm` : `<span class="vlink-muted">${NOT_PROVIDED}</span>`;
    const qualText = typeof link.qualifications === 'string' && link.qualifications.trim()
      ? `<span class="vprof-preline">${esc(link.qualifications.trim())}</span>`
      : `<span class="vlink-muted">${NOT_PROVIDED}</span>`;
    const actions = actionsOf(link);
    return `
      <li class="vfac-card" data-vet-id="${esc(link.vetId)}">
        <div class="vfac-card-main">
          <h3 class="vfac-name">${esc(link.vetName)}</h3>
          <div class="vfac-tags">
            <span class="badge ${view.badge}">${esc(view.label)}</span>
            ${link.isPrimary ? '<span class="badge badge-lime">Cơ sở chính của bác sĩ</span>' : ''}
            ${modeBadgeHtml(link)}
            ${link.status === 'pending' && link.licenseStatus === 'expired' ? '<span class="badge badge-danger">CCHN hết hạn</span>' : ''}
          </div>
          <p class="vlink-line"><strong>Số CCHN:</strong> ${textOrNotProvided(link.licenseNo)}</p>
          <p class="vlink-line"><strong>Hạn CCHN:</strong> ${esc(expiryText)} <span class="badge ${licView.badge}">${esc(licView.label)}</span></p>
          <p class="vlink-line"><strong>Khu vực:</strong> ${textOrNotProvided(link.area)}</p>
          <p class="vlink-line"><strong>Chuyên khoa:</strong> ${textOrNotProvided(link.specialty)}</p>
          <p class="vlink-line"><strong>Kinh nghiệm:</strong> ${expText}</p>
          <p class="vlink-line"><strong>Bằng cấp:</strong> ${qualText}</p>
          ${bioBlock(link)}
          ${docsBlock(link)}
          ${contactLine(link)}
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
    const myToken = ++loadToken;
    renderTabs();
    pagerEl.innerHTML = '';
    return Panel.load(listEl, async () => {
      let { data, meta: got } = await ProviderVetLinkService.list({ status, page, limit: PAGE_SIZE });
      let rows = Array.isArray(data) ? data : [];
      while (rows.length === 0 && page > 1 && myToken === loadToken) {
        page -= 1;
        ({ data, meta: got } = await ProviderVetLinkService.list({ status, page, limit: PAGE_SIZE }));
        rows = Array.isArray(data) ? data : [];
      }
      // Kết quả muộn của lần tải cũ (đổi tab/trang nhanh) không được ghi đè trạng thái mới.
      if (myToken !== loadToken) return null;
      items = rows;
      meta = got || { page, limit: PAGE_SIZE, total: rows.length, totalPages: 1 };
      if (status === 'pending') {
        // Tab đang xem chính là danh sách chờ duyệt → số đếm lấy luôn từ meta, khỏi gọi thêm.
        countToken += 1;
        pendingCount = Number(meta.total) || 0;
      }
      return items;
    }, (rows) => { if (myToken === loadToken && rows) renderList(); }, { loading: 'Đang tải danh sách liên kết…' });
  }

  /** Số yêu cầu chờ duyệt luôn đúng ở mọi tab: một yêu cầu status=pending&limit=1, đọc meta.total. */
  async function refreshPendingCount() {
    const myToken = ++countToken;
    try {
      const { meta: m } = await ProviderVetLinkService.list({ status: 'pending', page: 1, limit: 1 });
      if (myToken !== countToken) return;
      if (m && Number.isFinite(Number(m.total))) {
        pendingCount = Number(m.total);
        renderTabs();
      }
    } catch (_) {
      // Không lấy được số đếm: giữ nguyên (không bịa số); danh sách chính vẫn hoạt động.
    }
  }

  function nameOf(vetId) {
    const link = items.find((l) => l.vetId === vetId);
    return link ? link.vetName : '';
  }

  async function act(vetId, run, successTitle, successText, affectsPending = false) {
    if (busy.has(vetId)) return;
    busy.add(vetId);
    setNotice('');
    try {
      await run(vetId);
      Toast.show({ title: successTitle, message: successText, type: 'success' });
    } catch (err) {
      const found = err && err.data && Array.isArray(err.data.conflicts) ? err.data.conflicts : null;
      if (found && found.length) {
        // 409 trùng lịch: liệt kê các ô vướng (thứ · giờ · cơ sở), dữ liệu đi qua Dialog nên được escape.
        const total = Number(err.data.conflictTotal) || found.length;
        await Dialog.confirm({
          title: 'Chưa thể chuyển sang toàn thời gian',
          text: err.message || 'Giờ mở cửa của cơ sở trùng với lịch theo ca của bác sĩ ở cơ sở khác.',
          items: found.map((c) => `${c.label || `Ngày ${c.weekday}`} ${c.time} · ${c.providerName || 'cơ sở khác'}`),
          moreText: total > found.length ? `và còn ${total - found.length} ô khác` : undefined,
          note: 'Bác sĩ cần bỏ các khung giờ trùng trong trang Lịch làm việc của mình trước.',
          confirmLabel: 'Đã hiểu',
          hideCancel: true
        });
      } else {
        setNotice((err && err.message) || 'Không thực hiện được thao tác.');
      }
    } finally {
      busy.delete(vetId);
    }
    await load();
    // Duyệt/từ chối làm đổi số chờ duyệt; nếu không đứng ở tab Chờ duyệt thì lấy lại số đếm.
    if (affectsPending && status !== 'pending') await refreshPendingCount();
  }

  async function handle(action, vetId, extra) {
    const name = nameOf(vetId);
    if (action === 'approve-link') {
      const chosen = modeChoice.get(vetId) || (items.find((l) => l.vetId === vetId) || {}).requestedWorkMode;
      const mode = chosen === 'full_time' ? 'full_time' : 'shift';
      await act(vetId, (id) => ProviderVetLinkService.approve(id, mode), 'Đã duyệt', `Đã duyệt liên kết bác sĩ ${name}.`, true);
      return;
    }
    if (action === 'change-work-mode') {
      const target = extra === 'full_time' ? 'full_time' : 'shift';
      const toFull = target === 'full_time';
      const ok = await Dialog.confirm({
        title: `Đổi sang ${WORK_MODE_LABEL[target].toLowerCase()}`,
        text: toFull
          ? `Chuyển bác sĩ "${name}" sang toàn thời gian? Bác sĩ sẽ theo giờ mở cửa của cơ sở và cơ sở này trở thành cơ sở chính của bác sĩ.`
          : `Chuyển bác sĩ "${name}" sang theo ca? Lịch hiện tại được giữ nguyên để bác sĩ tự điều chỉnh; cơ sở không còn là cơ sở chính của bác sĩ.`,
        confirmLabel: 'Đổi hình thức',
        cancelLabel: 'Giữ nguyên'
      });
      if (!ok) return;
      await act(vetId, (id) => ProviderVetLinkService.changeWorkMode(id, target), 'Đã đổi', `Đã đổi hình thức làm việc của bác sĩ ${name}.`);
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
      await act(vetId, (id) => ProviderVetLinkService.reject(id), 'Đã từ chối', `Đã từ chối yêu cầu của bác sĩ ${name}.`, true);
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

  // ---------- Xem giờ làm (chỉ đọc, chỉ tại cơ sở của người gọi) ----------
  function weeklyHtml(weekly) {
    const days = Array.isArray(weekly) ? weekly : [];
    return `<ul class="vlink-week">${days.map((d) => {
      const slots = Array.isArray(d.slots) ? d.slots : [];
      const body = slots.length
        ? slots.map((t) => `<span class="vlink-slot">${esc(t)}</span>`).join('')
        : '<span class="vlink-muted">Nghỉ</span>';
      return `<li class="vlink-week-row"><span class="vlink-week-day">${esc(d.label || `Ngày ${d.weekday}`)}</span><span class="vlink-week-slots">${body}</span></li>`;
    }).join('')}</ul>`;
  }

  function absencesHtml(absences) {
    const list = Array.isArray(absences) ? absences : [];
    if (!list.length) return '<p class="vlink-muted">Không có lịch vắng sắp tới.</p>';
    return `<ul class="vlink-absences">${list.map((a) => {
      const from = Fmt.dateOnly(a.fromDate);
      const to = Fmt.dateOnly(a.toDate);
      const range = from && to && from !== to ? `${from} – ${to}` : (from || to || '');
      return `<li>${esc(range)} · ${esc(ABSENCE_MODE_LABEL[a.mode] || 'Vắng')}</li>`;
    }).join('')}</ul>`;
  }

  function scheduleDialogHtml(name, state) {
    let body;
    if (state.kind === 'loading') {
      body = '<p class="panel-loading" role="status">Đang tải giờ làm…</p>';
    } else if (state.kind === 'gone') {
      body = '<p role="alert">Liên kết không còn hoạt động.</p>';
    } else if (state.kind === 'error') {
      body = `<div class="panel-error" role="alert"><p>${esc(state.message || 'Không tải được giờ làm.')}</p><button type="button" class="btn btn-outline btn-sm" data-act="retry">Thử lại</button></div>`;
    } else {
      const d = state.data;
      body = `
        <p class="vlink-schedule-mode">${d.custom ? 'Lịch riêng của bác sĩ' : 'Theo lịch của cơ sở'}</p>
        ${weeklyHtml(d.weekly)}
        <h3 class="vlink-sub">Lịch vắng sắp tới</h3>
        ${absencesHtml(d.absences)}`;
    }
    return `
      <div class="pc-dialog-body vlink-dialog-body">
        <h2 id="vlinkDlgTitle">Giờ làm của ${esc(name)}</h2>
        <p class="form-hint">Chỉ hiển thị giờ làm tại cơ sở của bạn.</p>
        ${body}
        <div class="pc-dialog-actions">
          <button type="button" class="btn btn-outline" data-act="cancel">Đóng</button>
        </div>
      </div>`;
  }

  function openScheduleDialog(vetId, opener) {
    const myToken = ++scheduleToken;
    const name = nameOf(vetId);
    const dlg = document.createElement('dialog');
    dlg.className = 'pc-dialog vlink-dialog';
    dlg.setAttribute('aria-labelledby', 'vlinkDlgTitle');
    let closing = false;

    const paint = (state) => {
      if (myToken !== scheduleToken || closing) return;
      dlg.innerHTML = scheduleDialogHtml(name, state);
      const first = dlg.querySelector('[data-act="retry"]') || dlg.querySelector('[data-act="cancel"]');
      if (first && typeof first.focus === 'function') first.focus();
    };

    const fetchSchedule = async () => {
      paint({ kind: 'loading' });
      try {
        const data = await ProviderVetLinkService.schedule(vetId);
        paint({ kind: 'ok', data });
      } catch (err) {
        if (err && err.status === 404) paint({ kind: 'gone' });
        else paint({ kind: 'error', message: err && err.message });
      }
    };

    const requestClose = () => {
      if (closing) return;
      closing = true;
      dlg.classList.add('is-closing');
      const finish = () => { if (dlg.open) dlg.close(); };
      dlg.addEventListener('animationend', (e) => { if (e.target === dlg) finish(); }, { once: true });
      setTimeout(finish, 320);
    };

    dlg.addEventListener('click', (e) => {
      const act = e.target && e.target.getAttribute && e.target.getAttribute('data-act');
      if (act === 'retry') fetchSchedule();
      else if (act === 'cancel' || e.target === dlg) requestClose();
    });
    dlg.addEventListener('cancel', (e) => { e.preventDefault(); requestClose(); });
    dlg.addEventListener('close', () => {
      scheduleToken += 1; // kết quả đến muộn sau khi đóng bị bỏ
      dlg.remove();
      const target = opener && opener.isConnected !== false ? opener : null;
      if (target && typeof target.focus === 'function') target.focus();
    });

    document.body.appendChild(dlg);
    if (typeof dlg.showModal === 'function') dlg.showModal();
    fetchSchedule();
  }

  async function viewVetDoc(btn) {
    const vetId = btn.dataset.vetId;
    const type = btn.dataset.docType;
    if (!vetId || !type || !VetDocumentService) return;
    btn.disabled = true;
    try {
      await VetDocumentService.openDocument(() => VetDocumentService.facilityView(vetId, type));
    } catch (err) {
      setNotice(err && err.status === 404
        ? 'Không còn quyền hoặc tệp không còn.'
        : VetDocumentService.describeError(err, 'Không tải được tệp giấy tờ.'));
    } finally {
      btn.disabled = false;
    }
  }

  if (rootEl) {
    rootEl.addEventListener('change', (e) => {
      const t = e.target;
      if (t && t.dataset && t.dataset.role === 'work-mode-select') modeChoice.set(t.dataset.vetId, t.value);
    });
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
      if (action === 'toggle-bio') {
        const wrap = btn.closest('.vprof-bio-wrap');
        if (!wrap) return;
        const shortEl = wrap.querySelector('.vprof-bio-short');
        const fullEl = wrap.querySelector('.vprof-bio-full');
        const expanded = btn.getAttribute('aria-expanded') === 'true';
        if (shortEl) shortEl.hidden = !expanded;
        if (fullEl) fullEl.hidden = expanded;
        btn.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        btn.textContent = expanded ? 'Xem thêm' : 'Thu gọn';
        return;
      }
      if (action === 'view-schedule') {
        openScheduleDialog(btn.dataset.vetId, btn);
        return;
      }
      if (action === 'view-vet-doc') {
        viewVetDoc(btn);
        return;
      }
      if (action === 'approve-link' || action === 'reject-link' || action === 'remove-link' || action === 'change-work-mode') {
        handle(action, btn.dataset.vetId, btn.dataset.workMode);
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
    refreshBtn.addEventListener('click', () => {
      setNotice('');
      load();
      if (status !== 'pending') refreshPendingCount();
    });
  }

  if (AuthService && typeof AuthService.currentUser === 'function') {
    const user = AuthService.currentUser();
    if (!user || user.role !== 'provider') return;
  }

  load();
  if (status !== 'pending') refreshPendingCount();
})();
