/**
 * PetCare AI Hub - Admin Partner Approval Page
 * Allows administrators to list pending providers, approve (with area input if missing),
 * or reject (mandatory reason <= 200 chars).
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'admin') return;

  const esc = Fmt.esc;
  const listEl = document.getElementById('partnerListContainer');
  const loadMoreWrap = document.getElementById('loadMoreWrap');
  const loadMoreBtn = document.getElementById('loadMoreBtn');
  const partnerTotalEl = document.getElementById('partnerTotal');
  const refreshBtn = document.getElementById('refreshBtn');
  const roleTabs = document.getElementById('roleTabs');
  const headingLabelEl = document.getElementById('partnerHeadingLabel');

  // Tab hiện tại: 'provider' (mặc định) hoặc 'vet'. loadSeq hủy kết quả cũ khi đổi tab/trang.
  let currentRole = 'provider';
  let loadSeq = 0;
  const NOUN = { provider: 'đối tác', vet: 'bác sĩ' };

  const PAGE_SIZE = 20;
  let partners = [];
  let currentPage = 1;
  let currentTotal = 0;
  let currentMeta = { page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 };

  const TYPE_LABEL = {
    clinic: 'Phòng khám',
    spa: 'Spa & Grooming',
    hotel: 'Khách sạn thú cưng',
    emergency: 'Cấp cứu thú y'
  };

  /**
   * Prompts admin for area when missing, or rejection reason.
   * Returns a promise resolving to the user string, or null if cancelled.
   */
  function promptInput({ title, text, inputLabel, placeholder, defaultValue = '', maxLength = 100, isTextarea = false, confirmLabel = 'Xác nhận', danger = false }) {
    return new Promise((resolve) => {
      const dlg = document.createElement('dialog');
      dlg.className = 'pc-dialog';
      dlg.setAttribute('aria-labelledby', 'promptDlgTitle');

      const inputHtml = isTextarea
        ? `<textarea id="promptDlgInput" class="form-control u-textarea-full" rows="3" maxlength="${maxLength}" placeholder="${esc(placeholder)}"></textarea>`
        : `<input type="text" id="promptDlgInput" class="form-control u-input-full" maxlength="${maxLength}" value="${esc(defaultValue)}" placeholder="${esc(placeholder)}">`;

      dlg.innerHTML = `
        <div class="pc-dialog-body">
          <h2 id="promptDlgTitle"></h2>
          <p id="promptDlgText"></p>
          <div class="u-my-4">
            <label class="u-label-strong" for="promptDlgInput">${esc(inputLabel)}</label>
            ${inputHtml}
            <p id="promptDlgError" class="field-error apart-dlg-error" hidden></p>
          </div>
          <div class="pc-dialog-actions pc-dialog-actions-row">
            <button type="button" class="btn btn-outline" data-prompt-act="cancel">Hủy</button>
            <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-prompt-act="ok"></button>
          </div>
        </div>`;

      dlg.querySelector('#promptDlgTitle').textContent = title;
      dlg.querySelector('#promptDlgText').textContent = text;
      dlg.querySelector('[data-prompt-act="ok"]').textContent = confirmLabel;

      let result = null;
      let closing = false;

      const requestClose = () => {
        if (closing) return;
        closing = true;
        dlg.classList.add('is-closing');
        const finish = () => { if (dlg.open) dlg.close(); };
        dlg.addEventListener('animationend', (e) => { if (e.target === dlg) finish(); }, { once: true });
        setTimeout(finish, 320);
      };

      dlg.addEventListener('click', (e) => {
        const act = e.target.getAttribute && e.target.getAttribute('data-prompt-act');
        if (act === 'ok') {
          const val = (dlg.querySelector('#promptDlgInput').value || '').trim();
          const errEl = dlg.querySelector('#promptDlgError');
          if (!val) {
            errEl.textContent = 'Vui lòng không để trống ô này.';
            errEl.hidden = false;
            return;
          }
          if (maxLength && val.length > maxLength) {
            errEl.textContent = `Tối đa ${maxLength} ký tự.`;
            errEl.hidden = false;
            return;
          }
          result = val;
          requestClose();
        } else if (act === 'cancel' || e.target === dlg) {
          requestClose();
        }
      });

      dlg.addEventListener('cancel', (e) => { e.preventDefault(); requestClose(); });
      dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });

      document.body.appendChild(dlg);
      dlg.showModal();
      const inputEl = dlg.querySelector('#promptDlgInput');
      inputEl.focus();
    });
  }

  const LICENSE_VIEW = {
    valid: { label: 'Còn hạn', badge: 'badge-success' },
    expiring: { label: 'Sắp hết hạn', badge: 'badge-warning' },
    expired: { label: 'Đã hết hạn', badge: 'badge-danger' },
    unknown: { label: 'Chưa khai báo', badge: 'badge-muted' }
  };

  function vetCard(p) {
    const areaText = p.orgArea || 'Chưa cập nhật khu vực';
    const licenseText = p.licenseNo || 'Chưa cung cấp';
    const regDate = p.createdAt ? Fmt.dateShort(p.createdAt.slice(0, 10)) : 'Chưa rõ';
    const licView = LICENSE_VIEW[p.licenseStatus] || LICENSE_VIEW.unknown;
    const expiryText = p.licenseExpiresOn ? Fmt.dateOnly(p.licenseExpiresOn) : 'Chưa khai báo';
    const isExpired = p.licenseStatus === 'expired';
    return `
      <li class="pet-row" data-partner-id="${esc(p.id)}">
        <div class="pet-avatar" aria-hidden="true">${esc(Fmt.initials(p.fullName))}</div>
        <div class="pet-main">
          <h3 class="pet-name">${esc(p.fullName)}</h3>
          <p class="pet-summary">
            <strong>Khu vực:</strong> ${esc(areaText)} ·
            <strong>Số chứng chỉ:</strong> ${esc(licenseText)}
          </p>
          <p class="pet-summary">
            <strong>Hạn CCHN:</strong> ${esc(expiryText)} <span class="badge ${licView.badge}">${esc(licView.label)}</span>
          </p>
          ${isExpired ? '<p class="form-hint vprof-expired-hint">CCHN đã hết hạn — hãy từ chối hồ sơ.</p>' : ''}
          <p class="pet-summary">
            <strong>Email:</strong> ${esc(p.email)} ·
            <strong>SĐT:</strong> ${esc(p.phone)} ·
            <strong>Ngày đăng ký:</strong> ${esc(regDate)}
          </p>
        </div>
        <div class="pet-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="approve" data-id="${esc(p.id)}" data-has-area="1" data-name="${esc(p.fullName)}"${isExpired ? ' disabled' : ''}>Duyệt</button>
          <button type="button" class="btn btn-danger btn-sm" data-action="reject" data-id="${esc(p.id)}" data-name="${esc(p.fullName)}">Từ chối</button>
        </div>
      </li>`;
  }

  function partnerCard(p) {
    const typeText = TYPE_LABEL[p.orgType] || p.orgType || 'Chưa phân loại';
    const areaText = p.orgArea || 'Chưa cập nhật khu vực';
    const regDate = p.createdAt ? Fmt.dateShort(p.createdAt.slice(0, 10)) : 'Chưa rõ';

    let legalHtml = '';
    if (p.licenseNo || p.taxCode) {
      const parts = [];
      if (p.licenseNo) parts.push(`<strong>Số GP:</strong> ${esc(p.licenseNo)}`);
      if (p.taxCode) parts.push(`<strong>MST:</strong> ${esc(p.taxCode)}`);
      legalHtml = `<p class="pet-summary apart-legal">
        <span class="badge apart-badge-legal">Pháp lý</span> ${parts.join(' · ')}
      </p>`;
    } else {
      legalHtml = `<p class="pet-summary apart-legal-none">
        <span class="badge apart-badge-none">Chưa cung cấp thông tin pháp lý</span>
      </p>`;
    }

    return `
      <li class="pet-row" data-partner-id="${esc(p.id)}">
        <div class="pet-avatar u-avatar-mint" aria-hidden="true">
          ${esc(Fmt.initials(p.orgName || p.fullName))}
        </div>
        <div class="pet-main">
          <h3 class="pet-name u-mb-1">${esc(p.orgName || 'Chưa đặt tên cơ sở')}</h3>
          <p class="pet-summary apart-mb-6">
            <strong>Người đại diện:</strong> ${esc(p.fullName)} ·
            <strong>Loại:</strong> <span class="badge badge-mint">${esc(typeText)}</span> ·
            <strong>Khu vực:</strong> ${esc(areaText)}
          </p>
          ${legalHtml}
          <p class="pet-summary u-hint">
            <strong>Email:</strong> ${esc(p.email)} ·
            <strong>SĐT:</strong> ${esc(p.phone)} ·
            <strong>Ngày đăng ký:</strong> ${esc(regDate)}
          </p>
        </div>
        <div class="pet-actions u-items-center">
          <button type="button" class="btn btn-primary btn-sm" data-action="approve" data-id="${esc(p.id)}" data-has-area="${p.orgArea ? '1' : '0'}" data-name="${esc(p.orgName || p.fullName)}">Duyệt</button>
          <button type="button" class="btn btn-danger btn-sm" data-action="reject" data-id="${esc(p.id)}" data-name="${esc(p.orgName || p.fullName)}">Từ chối</button>
        </div>
      </li>`;
  }

  function renderList() {
    partnerTotalEl.textContent = String(currentTotal);

    if (partners.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>Không có ${NOUN[currentRole]} nào đang chờ duyệt</h3>
          <p>Tất cả hồ sơ đăng ký đã được phê duyệt hoặc từ chối.</p>
        </div>`;
      loadMoreWrap.hidden = true;
      return;
    }

    listEl.innerHTML = `
      <ul class="pet-list u-list-reset">
        ${partners.map(currentRole === 'vet' ? vetCard : partnerCard).join('')}
      </ul>`;

    const pagerHtml = Pager.render(currentMeta);
    loadMoreWrap.innerHTML = pagerHtml;
    loadMoreWrap.hidden = !pagerHtml;
  }

  async function loadPage(page = 1) {
    currentPage = Math.max(1, Number(page) || 1);
    const seq = ++loadSeq;
    const role = currentRole;
    return Panel.load(listEl, async () => {
      const { data, meta } = await Api.get('/admin/users', { status: 'pending', role, limit: PAGE_SIZE, page: currentPage }, { withMeta: true });
      const list = (data && data.users) || [];
      // Đã đổi tab/trang: yêu cầu cũ không được chạm vào danh sách (Panel sẽ xóa nội dung nếu để nó kết thúc).
      if (seq !== loadSeq) await new Promise(() => {});
      if (currentPage > 1 && list.length === 0) {
        return loadPage(currentPage - 1);
      }
      partners = list;
      currentMeta = meta || { page: currentPage, limit: PAGE_SIZE, total: partners.length, totalPages: 1 };
      currentTotal = currentMeta.total ?? partners.length;
      return data;
    }, () => { if (seq === loadSeq) renderList(); }, { loading: `Đang tải danh sách ${NOUN[role]} chờ duyệt…` });
  }

  function loadInitial() {
    return loadPage(1);
  }

  /* Delegated actions: Approve / Reject / Retry / Refresh */
  document.addEventListener('click', async (e) => {
    // 1. Thử lại khi Panel.load lỗi qua data-action="retry-partners"
    const retryBtn = e.target.closest('[data-action="retry-partners"]');
    if (retryBtn) {
      loadInitial();
      return;
    }

    // 2. Nút Duyệt
    const approveBtn = e.target.closest('[data-action="approve"]');
    if (approveBtn) {
      const id = approveBtn.getAttribute('data-id');
      const hasArea = approveBtn.getAttribute('data-has-area') === '1';
      const name = approveBtn.getAttribute('data-name');

      const noun = NOUN[currentRole];
      let area = null;
      if (!hasArea && currentRole === 'provider') {
        area = await promptInput({
          title: 'Nhập khu vực cơ sở',
          text: `Cơ sở "${name}" chưa có thông tin khu vực/quận huyện. Vui lòng nhập trước khi phê duyệt:`,
          inputLabel: 'Khu vực hoạt động (quận/huyện, tỉnh/thành phố)',
          placeholder: 'Ví dụ: Quận 1, TP. Hồ Chí Minh',
          maxLength: 100,
          confirmLabel: 'Xác nhận & Duyệt'
        });
        if (!area) return; // Người dùng bấm Hủy
      } else {
        const confirmed = await Dialog.confirm({
          title: currentRole === 'vet' ? 'Phê duyệt bác sĩ' : 'Phê duyệt đối tác',
          text: currentRole === 'vet'
            ? `Bạn có chắc chắn muốn phê duyệt tài khoản bác sĩ "${name}"?`
            : `Bạn có chắc chắn muốn phê duyệt cho cơ sở "${name}" tham gia hệ thống?`,
          confirmLabel: 'Phê duyệt',
          cancelLabel: 'Hủy'
        });
        if (!confirmed) return;
      }

      // Khóa nút trong lúc gửi để tránh bấm đôi
      approveBtn.disabled = true;
      const rejectBtn = approveBtn.parentElement.querySelector('[data-action="reject"]');
      if (rejectBtn) rejectBtn.disabled = true;

      try {
        const payload = area ? { area } : {};
        await Api.post(`/admin/users/${encodeURIComponent(id)}/approve`, payload);
        Toast.show({ title: 'Thành công', message: `Đã phê duyệt ${noun} "${name}".`, type: 'success' });
        await loadInitial();
      } catch (err) {
        if (err.code === 'license_duplicate' || err.code === 'license_expired') {
          Toast.show({ title: 'Không thể duyệt', message: err.message || 'Hồ sơ không hợp lệ.', type: 'danger' });
          await loadInitial();
        } else if (err.status === 409) {
          Toast.show({ title: 'Thông báo', message: 'Hồ sơ này đã được xử lý bởi quản trị viên khác.', type: 'warning' });
          await loadInitial();
        } else {
          Toast.show({ title: 'Lỗi duyệt đối tác', message: err.message || 'Không thể duyệt hồ sơ.', type: 'danger' });
          approveBtn.disabled = false;
          if (rejectBtn) rejectBtn.disabled = false;
        }
      }
      return;
    }

    // 3. Nút Từ chối
    const rejectBtn = e.target.closest('[data-action="reject"]');
    if (rejectBtn) {
      const id = rejectBtn.getAttribute('data-id');
      const name = rejectBtn.getAttribute('data-name');
      const noun = NOUN[currentRole];

      const reason = await promptInput({
        title: currentRole === 'vet' ? 'Từ chối bác sĩ' : 'Từ chối đối tác',
        text: `Vui lòng nhập lý do từ chối hồ sơ của ${currentRole === 'vet' ? 'bác sĩ' : 'cơ sở'} "${name}" (tối đa 200 ký tự):`,
        inputLabel: 'Lý do từ chối',
        placeholder: 'Ví dụ: Thiếu giấy phép kinh doanh thú y hợp lệ',
        maxLength: 200,
        isTextarea: true,
        confirmLabel: currentRole === 'vet' ? 'Từ chối bác sĩ' : 'Từ chối đối tác',
        danger: true
      });
      if (!reason) return; // Người dùng bấm Hủy

      rejectBtn.disabled = true;
      const approveBtn = rejectBtn.parentElement.querySelector('[data-action="approve"]');
      if (approveBtn) approveBtn.disabled = true;

      try {
        await Api.post(`/admin/users/${encodeURIComponent(id)}/reject`, { reason });
        Toast.show({ title: 'Đã từ chối', message: `Đã từ chối ${noun} "${name}".`, type: 'info' });
        await loadInitial();
      } catch (err) {
        if (err.code === 'license_duplicate' || err.code === 'license_expired') {
          Toast.show({ title: 'Không thể duyệt', message: err.message || 'Hồ sơ không hợp lệ.', type: 'danger' });
          await loadInitial();
        } else if (err.status === 409) {
          Toast.show({ title: 'Thông báo', message: 'Hồ sơ này đã được xử lý bởi quản trị viên khác.', type: 'warning' });
          await loadInitial();
        } else {
          Toast.show({ title: 'Lỗi từ chối đối tác', message: err.message || 'Không thể từ chối hồ sơ.', type: 'danger' });
          rejectBtn.disabled = false;
          if (approveBtn) approveBtn.disabled = false;
        }
      }
      return;
    }
  });

  if (roleTabs) {
    roleTabs.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-role]');
      if (!btn) return;
      const role = btn.getAttribute('data-role');
      if (role !== 'provider' && role !== 'vet') return;
      if (role === currentRole) return;
      currentRole = role;
      partners = [];
      currentTotal = 0;
      partnerTotalEl.textContent = '0';
      if (headingLabelEl) headingLabelEl.textContent = role === 'vet' ? 'Bác sĩ chờ duyệt' : 'Đối tác chờ duyệt';
      roleTabs.querySelectorAll('[data-role]').forEach((b) => {
        const on = b.getAttribute('data-role') === role;
        b.setAttribute('aria-selected', on ? 'true' : 'false');
        b.className = `btn btn-sm ${on ? 'btn-primary' : 'btn-outline'}`;
      });
      loadPage(1);
    });
  }

  Pager.bind(loadMoreWrap, (nextPage) => loadPage(nextPage));

  if (refreshBtn) {
    refreshBtn.addEventListener('click', loadInitial);
  }

  loadInitial();
});
