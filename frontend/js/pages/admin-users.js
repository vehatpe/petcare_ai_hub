/**
 * PetCare AI Hub - Admin User Management Page
 * Allows administrators to list, filter, search, disable and enable system users.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'admin') return;

  const esc = Fmt.esc;
  const listEl = document.getElementById('userListContainer');
  const loadMoreWrap = document.getElementById('loadMoreWrap');
  const loadMoreBtn = document.getElementById('loadMoreBtn');
  const userTotalEl = document.getElementById('userTotal');
  const refreshBtn = document.getElementById('refreshBtn');
  const searchInput = document.getElementById('searchInput');
  const roleFilter = document.getElementById('roleFilter');
  const statusFilter = document.getElementById('statusFilter');

  const PAGE_SIZE = 20;
  let users = [];
  let currentPage = 1;
  let currentTotal = 0;
  let currentMeta = { page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 };
  let searchTimeout = null;

  const LICENSE_VIEW = {
    valid: { label: 'Còn hạn', badge: 'badge-success' },
    expiring: { label: 'Sắp hết hạn', badge: 'badge-warning' },
    expired: { label: 'Đã hết hạn', badge: 'badge-danger' },
    unknown: { label: 'Chưa khai báo', badge: 'badge-muted' }
  };

  let renewalPendingOnly = false;
  const renewalChip = document.getElementById('renewalPendingChip');
  const renewalCountEl = document.getElementById('renewalPendingCount');

  async function loadRenewalCount() {
    if (!renewalCountEl) return;
    try {
      const { meta } = await Api.get('/admin/users', { role: 'vet', licenseRenewal: 'pending', limit: 1 }, { withMeta: true });
      renewalCountEl.textContent = String((meta && meta.total) ?? 0);
    } catch (_) {
      // non-blocking
    }
  }

  const ROLE_LABEL = {
    customer: 'Chủ nuôi',
    provider: 'Đối tác',
    vet: 'Bác sĩ',
    admin: 'Quản trị'
  };

  const STATUS_LABEL = {
    active: 'Hoạt động',
    pending: 'Chờ duyệt',
    disabled: 'Đã khóa',
    rejected: 'Bị từ chối'
  };

  const STATUS_BADGE = {
    active: 'badge-success',
    pending: 'badge-warning',
    disabled: 'badge-danger',
    rejected: 'badge-dark'
  };

  function promptDisableUser(targetUser) {
    return new Promise((resolve) => {
      const isProvider = targetUser.role === 'provider';
      const warningText = isProvider
        ? 'Cảnh báo: Khóa tài khoản đối tác sẽ đồng thời khóa tất cả các bác sĩ trực thuộc cơ sở này và tạm dừng cơ sở trên hệ thống.'
        : 'Bạn có chắc chắn muốn khóa tài khoản này? Người dùng sẽ không thể tiếp tục đăng nhập.';

      const dlg = document.createElement('dialog');
      dlg.className = 'pc-dialog';
      dlg.setAttribute('aria-labelledby', 'disableDlgTitle');

      dlg.innerHTML = `
        <div class="pc-dialog-body">
          <h2 id="disableDlgTitle">Khóa tài khoản</h2>
          <p id="disableDlgText"></p>
          <div class="u-my-4">
            <label class="u-label-strong" for="disableDlgReason">Lý do khóa (tùy chọn):</label>
            <textarea id="disableDlgReason" class="form-control u-textarea-full" rows="3" maxlength="200" placeholder="Nhập lý do khóa tài khoản…"></textarea>
          </div>
          <div class="pc-dialog-actions pc-dialog-actions-row">
            <button type="button" class="btn btn-outline" data-act="cancel">Hủy</button>
            <button type="button" class="btn btn-danger" data-act="confirm">Xác nhận khóa</button>
          </div>
        </div>`;

      dlg.querySelector('#disableDlgText').textContent = warningText;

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
        const act = e.target.getAttribute && e.target.getAttribute('data-act');
        if (act === 'confirm') {
          const reason = (dlg.querySelector('#disableDlgReason').value || '').trim();
          requestClose();
          dlg.addEventListener('close', () => {
            dlg.remove();
            resolve({ confirmed: true, reason });
          }, { once: true });
        } else if (act === 'cancel' || e.target === dlg) {
          requestClose();
          dlg.addEventListener('close', () => {
            dlg.remove();
            resolve({ confirmed: false });
          }, { once: true });
        }
      });

      dlg.addEventListener('cancel', (e) => {
        e.preventDefault();
        requestClose();
        dlg.addEventListener('close', () => {
          dlg.remove();
          resolve({ confirmed: false });
        }, { once: true });
      });

      document.body.appendChild(dlg);
      if (typeof dlg.showModal === 'function') {
        dlg.showModal();
      } else {
        dlg.setAttribute('open', '');
      }
    });
  }

  /**
   * R2B: hiển thị mật khẩu tạm MỘT lần. Mật khẩu chỉ nằm trong ô chỉ-đọc của hộp thoại (đọc từ `data` rồi xóa khỏi `data`),
   * không vào storage/log/Toast; mọi cách đóng (nút, Esc) đều xóa ô nhập và gỡ hộp thoại khỏi DOM.
   */
  function showTempPasswordDialog(fullName, data) {
    const dlg = document.createElement('dialog');
    dlg.className = 'pc-dialog';
    dlg.setAttribute('aria-labelledby', 'tempPwTitle');
    dlg.setAttribute('aria-describedby', 'tempPwWarn');
    dlg.innerHTML = `
      <div class="pc-dialog-body">
        <h2 id="tempPwTitle">Mật khẩu tạm đã được đặt</h2>
        <p id="tempPwFor"></p>
        <label class="u-label-strong" for="tempPwValue">Mật khẩu tạm:</label>
        <input class="form-control" id="tempPwValue" type="text" readonly autocomplete="off" spellcheck="false">
        <p class="vnote-hint" id="tempPwWarn">Chỉ hiển thị một lần; hãy gửi cho người dùng qua kênh an toàn.</p>
        <p class="form-hint" id="tempPwCopyStatus" role="status" aria-live="polite"></p>
        <div class="pc-dialog-actions pc-dialog-actions-row">
          <button type="button" class="btn btn-outline" data-act="copy">Sao chép</button>
          <button type="button" class="btn btn-primary" data-act="close">Đóng</button>
        </div>
      </div>`;
    dlg.querySelector('#tempPwFor').textContent = `Tài khoản: ${fullName}. Người dùng phải đổi mật khẩu ở lần đăng nhập kế tiếp.`;
    const input = dlg.querySelector('#tempPwValue');
    const status = dlg.querySelector('#tempPwCopyStatus');
    input.value = data.temporaryPassword;
    data.temporaryPassword = ''; // không giữ thêm bản nào ngoài ô chỉ-đọc

    async function copyPassword() {
      const text = input.value;
      if (!text) return;
      try {
        if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
          await navigator.clipboard.writeText(text);
          status.textContent = 'Đã sao chép mật khẩu tạm.';
          return;
        }
      } catch (_) { /* bị từ chối quyền: dùng cách chọn văn bản bên dưới */ }
      let copied = false;
      try {
        input.focus();
        if (typeof input.select === 'function') input.select();
        copied = typeof document.execCommand === 'function' && document.execCommand('copy');
      } catch (_) { copied = false; }
      status.textContent = copied
        ? 'Đã sao chép mật khẩu tạm.'
        : 'Không sao chép tự động được. Mật khẩu đã được chọn, hãy nhấn Ctrl+C.';
    }

    dlg.addEventListener('click', (e) => {
      const act = e.target.getAttribute && e.target.getAttribute('data-act');
      if (act === 'copy') copyPassword();
      else if (act === 'close') dlg.close();
      // Bấm ra nền KHÔNG đóng: tránh mất mật khẩu (chỉ hiện một lần) do thao tác nhầm.
    });
    dlg.addEventListener('close', () => {
      input.value = '';
      status.textContent = '';
      dlg.innerHTML = '';
      dlg.remove();
    });

    document.body.appendChild(dlg);
    if (typeof dlg.showModal === 'function') dlg.showModal();
    else dlg.setAttribute('open', '');
    input.focus();
    if (typeof input.select === 'function') input.select();
  }

  // Giấy tờ bác sĩ (DOC-FE): nút xem theo loại đang có; thiếu loại bắt buộc → nhãn "Chưa có …".
  function vetDocsHtml(u) {
    const svc = window.VetDocumentService;
    if (!svc) return '';
    const docs = Array.isArray(u.documents) ? u.documents : [];
    const parts = [];
    ['practice_license', 'degree', 'other'].forEach((type) => {
      if (svc.hasDoc(docs, type)) {
        const d = svc.docOf(docs, type);
        const when = Fmt.dateTime(d.updatedAt);
        const title = when ? ` title="Cập nhật ${esc(when)}"` : '';
        parts.push(`<button type="button" class="btn btn-outline btn-sm" data-action="view-vet-doc" data-user-id="${esc(u.id)}" data-doc-type="${esc(type)}"${title}>Xem ${esc(svc.shortLabelOf(type))}</button>`);
      } else if (type === 'practice_license') {
        parts.push('<span class="badge badge-muted">Chưa có CCHN</span>');
      } else if (type === 'degree') {
        parts.push('<span class="badge badge-muted">Chưa có bằng</span>');
      }
    });
    return `<div class="vdoc-admin"><p class="pet-summary"><strong>Giấy tờ:</strong></p><div class="vdoc-btn-row">${parts.join('')}</div></div>`;
  }

  function renderUserCard(u) {
    const isSelf = String(u.id).toLowerCase() === String(user.id).toLowerCase();
    const roleText = ROLE_LABEL[u.role] || u.role;
    const statusText = STATUS_LABEL[u.status] || u.status;
    const badgeClass = STATUS_BADGE[u.status] || 'badge-warning';
    const createdAtText = Fmt.dateOnly(u.createdAt) || '—';

    let facilityInfo = '';
    if (u.role === 'provider' && u.orgName) {
      facilityInfo = `<p class="pet-summary"><strong>Cơ sở:</strong> ${esc(u.orgName)} (${esc(u.orgArea || 'Chưa có khu vực')})</p>`;
    } else if (u.role === 'vet' && u.providerId) {
      facilityInfo = `<p class="pet-summary"><strong>Mã cơ sở:</strong> ${esc(u.providerId)}</p>`;
    } else if (u.role === 'vet') {
      facilityInfo = '<p class="pet-summary"><strong>Cơ sở:</strong> Bác sĩ độc lập</p>';
    }

    // Bác sĩ: số CCHN, hạn CCHN, hồ sơ chuyên môn và yêu cầu gia hạn chờ xác nhận.
    let vetProfile = '';
    if (u.role === 'vet') {
      const unset = '<span class="admin-facility-empty">Chưa cung cấp</span>';
      const licView = LICENSE_VIEW[u.licenseStatus] || LICENSE_VIEW.unknown;
      const expiryText = u.licenseExpiresOn ? esc(Fmt.dateOnly(u.licenseExpiresOn)) : 'Chưa khai báo';
      const expYears = u.experienceYears != null ? `${esc(String(u.experienceYears))} năm` : unset;
      const qual = u.qualifications ? `<span class="vprof-preline">${esc(u.qualifications)}</span>` : unset;
      const bio = u.bio ? `<span class="vprof-preline">${esc(u.bio)}</span>` : unset;
      vetProfile = `<p class="pet-summary"><strong>Số CCHN:</strong> ${u.licenseNo ? esc(u.licenseNo) : unset}</p>`
        + `<p class="pet-summary"><strong>Hạn CCHN:</strong> ${expiryText} <span class="badge ${licView.badge}">${esc(licView.label)}</span></p>`
        + `<p class="pet-summary"><strong>Khu vực:</strong> ${u.orgArea ? esc(u.orgArea) : unset}</p>`
        + `<p class="pet-summary"><strong>Chuyên khoa:</strong> ${u.specialty ? esc(u.specialty) : unset}</p>`
        + `<p class="pet-summary"><strong>Kinh nghiệm:</strong> ${expYears}</p>`
        + `<p class="pet-summary"><strong>Bằng cấp:</strong> ${qual}</p>`
        + `<p class="pet-summary"><strong>Giới thiệu:</strong> ${bio}</p>`
        + vetDocsHtml(u);
      if (u.pendingLicenseExpiresOn) {
        const newDate = esc(Fmt.dateOnly(u.pendingLicenseExpiresOn));
        const curDate = u.licenseExpiresOn ? esc(Fmt.dateOnly(u.licenseExpiresOn)) : 'Chưa khai báo';
        const hasRenewalFile = window.VetDocumentService && window.VetDocumentService.hasDoc(u.documents, 'license_renewal');
        // Yêu cầu tạo trước quy định "kèm tệp" không có tệp gia hạn: ghi chú rõ để admin quyết định.
        const renewalFileUi = hasRenewalFile
          ? `<button type="button" class="btn btn-outline btn-sm" data-action="view-vet-doc" data-user-id="${esc(u.id)}" data-doc-type="license_renewal">Xem tệp CCHN gia hạn</button>`
          : '<p class="form-hint vdoc-legacy-note">Yêu cầu tạo trước khi bắt buộc kèm tệp</p>';
        vetProfile += `
          <div class="lic-renewal-box">
            <p class="pet-summary"><strong>Gia hạn chờ xác nhận:</strong> ${newDate} (hiện hành: ${curDate})</p>
            <div class="lic-renewal-actions">
              <button type="button" class="btn btn-primary btn-sm" data-action="approve-renewal" data-user-id="${esc(u.id)}">Xác nhận</button>
              <button type="button" class="btn btn-outline btn-sm" data-action="reject-renewal" data-user-id="${esc(u.id)}">Từ chối</button>
              ${hasRenewalFile ? renewalFileUi : ''}
            </div>
            ${hasRenewalFile ? '' : renewalFileUi}
          </div>`;
      }
    }

    let licenseInfo = '';
    if (u.role === 'provider' && u.providerId) {
      if (u.hasLicenseDocument) {
        const updatedDate = Fmt.dateOnly(u.licenseDocumentUpdatedAt);
        const updatedText = updatedDate ? ` Cập nhật ${esc(updatedDate)}` : '';
        const updatedTitle = Fmt.dateTime(u.licenseDocumentUpdatedAt);
        const titleAttr = updatedTitle
          ? ` title="Xem giấy phép (cập nhật ${esc(updatedTitle)})" aria-label="Xem giấy phép (cập nhật ${esc(updatedTitle)})"`
          : ' title="Xem giấy phép" aria-label="Xem giấy phép"';
        licenseInfo = `<p class="pet-summary"><strong>Giấy phép:</strong> <button type="button" class="btn btn-outline btn-sm" data-action="view-license" data-provider-id="${esc(u.providerId)}"${titleAttr}>Xem giấy phép</button>${updatedText}</p>`;
      } else {
        licenseInfo = `<p class="pet-summary"><strong>Giấy phép:</strong> Chưa có tệp giấy phép</p>`;
      }
    }

    // Hồ sơ cơ sở hiện hành (chỉ provider đã duyệt có u.facility). SĐT cơ sở khác SĐT tài khoản.
    let facilityBlock = '';
    if (u.role === 'provider' && u.facility) {
      const f = u.facility;
      const empty = '<span class="admin-facility-empty">Chưa cập nhật</span>';
      const val = (v) => (v ? esc(v) : empty);
      const updated = f.updatedAt ? esc(Fmt.dateTime(f.updatedAt)) : empty;
      const desc = f.description
        ? `<span class="admin-facility-desc" title="${esc(f.description)}">${esc(f.description)}</span>`
        : empty;
      facilityBlock = `<div class="admin-facility">
        <p><strong>Địa chỉ:</strong> ${val(f.address)}</p>
        <p><strong>SĐT cơ sở:</strong> ${val(f.phone)}</p>
        <p><strong>Số GP:</strong> ${val(f.licenseNo)}</p>
        <p><strong>MST:</strong> ${val(f.taxCode)}</p>
        <p><strong>Cập nhật hồ sơ:</strong> ${updated}</p>
        <p><strong>Mô tả:</strong> ${desc}</p>
      </div>`;
    }
    const phoneLabel = u.role === 'provider' && u.facility ? 'SĐT tài khoản' : 'SĐT';

    let actionButtons = '';
    if (!isSelf) {
      if (u.status === 'active') {
        // R2B: chỉ tài khoản không phải quản trị viên và đang hoạt động mới được đặt mật khẩu tạm (máy chủ cũng chặn).
        const tempPasswordBtn = u.role !== 'admin'
          ? `<button type="button" class="btn btn-outline btn-sm" data-action="set-temp-password" data-user-id="${esc(u.id)}">Đặt mật khẩu tạm</button>`
          : '';
        actionButtons = `${tempPasswordBtn}<button type="button" class="btn btn-outline-danger btn-sm" data-action="disable" data-user-id="${esc(u.id)}" data-user-role="${esc(u.role)}">Khóa</button>`;
      } else if (u.status === 'disabled') {
        actionButtons = `<button type="button" class="btn btn-outline btn-sm" data-action="enable" data-user-id="${esc(u.id)}" data-user-role="${esc(u.role)}">Mở khóa</button>`;
      } else if (u.status === 'pending') {
        actionButtons = `<a href="admin-partners.html" class="btn btn-outline btn-sm">Xử lý ở Duyệt đối tác</a>`;
      } else if (u.status === 'rejected') {
        actionButtons = `<span class="pet-summary">${u.rejectReason ? 'Lý do: ' + esc(u.rejectReason) : 'Đã bị từ chối'}</span>`;
      }
    } else {
      actionButtons = `<span class="badge badge-dark">Tài khoản của bạn</span>`;
    }

    return `
      <li class="pet-row" data-id="${esc(u.id)}">
        <div class="pet-avatar u-avatar-mint" aria-hidden="true">
          ${esc(Fmt.initials(u.fullName))}
        </div>
        <div class="pet-main">
          <div class="u-flex-title">
            <h3 class="pet-name u-m-0">${esc(u.fullName)}</h3>
            <span class="badge badge-mint">${esc(roleText)}</span>
            <span class="badge ${badgeClass}">${esc(statusText)}</span>
          </div>
          <p class="pet-summary u-mb-1">
            <strong>Email:</strong> ${esc(u.email)} ·
            <strong>${phoneLabel}:</strong> ${esc(u.phone)} ·
            <strong>Tạo ngày:</strong> ${esc(createdAtText)}
          </p>
          ${facilityInfo}
          ${vetProfile}
          ${licenseInfo}
          ${facilityBlock}
        </div>
        <div class="pet-actions u-items-center">
          ${u.role === 'vet' ? `<button type="button" class="btn btn-outline btn-sm" data-action="edit-vet-license" data-user-id="${esc(u.id)}">Sửa số CCHN</button>` : ''}
          ${actionButtons}
        </div>
      </li>`;
  }

  function getFilterQuery() {
    const q = (searchInput.value || '').trim();
    const role = renewalPendingOnly ? 'vet' : (roleFilter.value || undefined);
    const status = statusFilter.value || undefined;
    return {
      ...(q ? { q } : {}),
      ...(role ? { role } : {}),
      ...(status ? { status } : {}),
      ...(renewalPendingOnly ? { licenseRenewal: 'pending' } : {})
    };
  }

  function updateUiState() {
    userTotalEl.textContent = String(currentTotal);
    if (!users.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>Không tìm thấy người dùng</h3>
          <p>Không có tài khoản nào phù hợp với bộ lọc hiện tại.</p>
        </div>`;
      loadMoreWrap.hidden = true;
      return;
    }

    listEl.innerHTML = `
      <ul class="pet-list u-list-reset">
        ${users.map(renderUserCard).join('')}
      </ul>`;
    const pagerHtml = Pager.render(currentMeta);
    loadMoreWrap.innerHTML = pagerHtml;
    loadMoreWrap.hidden = !pagerHtml;
  }

  async function loadPage(page = 1) {
    currentPage = Math.max(1, Number(page) || 1);
    return Panel.load(
      listEl,
      async () => {
        const query = {
          limit: PAGE_SIZE,
          page: currentPage,
          ...getFilterQuery()
        };
        const { data, meta } = await Api.get('/admin/users', query, { withMeta: true });
        const list = (data && data.users) || [];
        if (currentPage > 1 && list.length === 0) {
          return loadPage(currentPage - 1);
        }
        users = list;
        currentMeta = meta || { page: currentPage, limit: PAGE_SIZE, total: users.length, totalPages: 1 };
        currentTotal = currentMeta.total ?? users.length;
        return data;
      },
      () => {
        updateUiState();
      },
      { loading: 'Đang tải danh sách tài khoản…' }
    );
  }

  function loadInitial() {
    loadRenewalCount();
    return loadPage(1);
  }

  // Action delegation
  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || btn.disabled) return;

    const action = btn.getAttribute('data-action');
    if (action === 'view-license') {
      const providerId = btn.getAttribute('data-provider-id');
      if (!providerId) return;
      const tab = typeof window.open === 'function' ? window.open('', '_blank') : null;
      btn.disabled = true;
      try {
        const blob = await Api.download('/admin/providers/' + encodeURIComponent(providerId) + '/license-document');
        Api.openBlob(blob, { tab });
      } catch (err) {
        if (tab && !tab.closed) tab.close();
        Toast.error(err.message || 'Không tải được tệp giấy phép.');
      } finally {
        btn.disabled = false;
      }
      return;
    }
    if (action === 'view-vet-doc') {
      const docUserId = btn.getAttribute('data-user-id');
      const docType = btn.getAttribute('data-doc-type');
      if (!docUserId || !docType) return;
      btn.disabled = true;
      try {
        await VetDocumentService.openDocument(() => VetDocumentService.adminView(docUserId, docType));
      } catch (err) {
        Toast.error(err && err.status === 404
          ? 'Bác sĩ chưa tải tệp hoặc tệp không còn.'
          : VetDocumentService.describeError(err, 'Không tải được tệp giấy tờ.'));
      } finally {
        btn.disabled = false;
      }
      return;
    }
    const targetUserId = btn.getAttribute('data-user-id');
    const targetUserRole = btn.getAttribute('data-user-role');
    const targetUser = users.find((u) => u.id === targetUserId);
    if (!targetUser) return;

    if (action === 'disable') {
      const confirmResult = await promptDisableUser(targetUser);
      if (!confirmResult.confirmed) return;

      btn.disabled = true;
      try {
        await Api.post(`/admin/users/${targetUserId}/disable`, {
          reason: confirmResult.reason || undefined
        });
        Toast.show(`Đã khóa tài khoản ${targetUser.fullName}.`, 'success');
        loadInitial();
      } catch (err) {
        Toast.show(err.message || 'Khóa tài khoản thất bại.', 'error');
        btn.disabled = false;
      }
    } else if (action === 'enable') {
      const confirmNotice = targetUserRole === 'provider'
        ? `Mở khóa cơ sở đối tác ${targetUser.fullName}? Lưu ý: Các bác sĩ trực thuộc phải được mở khóa riêng.`
        : `Mở khóa tài khoản ${targetUser.fullName}?`;

      const ok = await Dialog.confirm({
        title: 'Mở khóa tài khoản',
        text: confirmNotice,
        confirmLabel: 'Mở khóa',
        danger: false
      });
      if (!ok) return;

      btn.disabled = true;
      try {
        await Api.post(`/admin/users/${targetUserId}/enable`);
        Toast.show(`Đã mở khóa tài khoản ${targetUser.fullName}.`, 'success');
        loadInitial();
      } catch (err) {
        Toast.show(err.message || 'Mở khóa tài khoản thất bại.', 'error');
        btn.disabled = false;
      }
    } else if (action === 'approve-renewal') {
      const expiresOn = targetUser.pendingLicenseExpiresOn;
      if (!expiresOn) return;
      const ok = await Dialog.confirm({
        title: 'Xác nhận gia hạn CCHN',
        text: `Xác nhận ngày hết hạn mới ${Fmt.dateOnly(expiresOn)} cho bác sĩ ${targetUser.fullName}?`,
        confirmLabel: 'Xác nhận',
        danger: false
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        await Api.post(`/admin/users/${targetUserId}/license-renewal/approve`, { expiresOn });
        Toast.show(`Đã xác nhận gia hạn CCHN cho ${targetUser.fullName}.`, 'success');
        loadInitial();
      } catch (err) {
        if (err.code === 'renewal_changed') {
          Toast.show('Yêu cầu đã thay đổi.', 'warning');
          loadInitial();
        } else if (err.code === 'no_pending_renewal') {
          Toast.show('Yêu cầu đã được xử lý.', 'info');
          loadInitial();
        } else {
          Toast.show(err.message || 'Không thể xác nhận gia hạn.', 'error');
          btn.disabled = false;
        }
      }
    } else if (action === 'reject-renewal') {
      const ok = await Dialog.confirm({
        title: 'Từ chối gia hạn CCHN',
        text: `Từ chối yêu cầu gia hạn CCHN của bác sĩ ${targetUser.fullName}?`,
        confirmLabel: 'Từ chối',
        danger: true
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        await Api.post(`/admin/users/${targetUserId}/license-renewal/reject`, {});
        Toast.show(`Đã từ chối gia hạn CCHN của ${targetUser.fullName}.`, 'success');
        loadInitial();
      } catch (err) {
        if (err.code === 'no_pending_renewal') {
          Toast.show('Yêu cầu đã được xử lý.', 'info');
          loadInitial();
        } else {
          Toast.show(err.message || 'Không thể từ chối gia hạn.', 'error');
          btn.disabled = false;
        }
      }
    } else if (action === 'edit-vet-license') {
      openEditVetLicenseDialog(targetUser, btn);
    } else if (action === 'set-temp-password') {
      if (targetUser.role === 'admin' || targetUser.status !== 'active') return;
      const ok = await Dialog.confirm({
        title: 'Đặt mật khẩu tạm',
        text: `Đặt mật khẩu tạm cho ${targetUser.fullName}? Người dùng sẽ bị đăng xuất khỏi mọi thiết bị và phải đổi mật khẩu ở lần đăng nhập kế tiếp. Các liên kết đặt lại mật khẩu đang chờ cũng sẽ mất hiệu lực.`,
        confirmLabel: 'Đặt mật khẩu tạm',
        danger: true
      });
      if (!ok) return;
      btn.disabled = true;
      try {
        const data = await Api.post(`/admin/users/${encodeURIComponent(targetUserId)}/temp-password`);
        if (!data || typeof data.temporaryPassword !== 'string' || !data.temporaryPassword) {
          Toast.error('Không đặt được mật khẩu tạm', 'Máy chủ không trả về mật khẩu tạm. Vui lòng thử lại.');
        } else {
          Toast.success('Đã đặt mật khẩu tạm', `Tài khoản: ${targetUser.fullName}.`);
          showTempPasswordDialog(targetUser.fullName, data);
        }
      } catch (err) {
        Toast.error('Không đặt được mật khẩu tạm', err.message || 'Vui lòng thử lại sau.');
        // Tài khoản đã đổi trạng thái/không còn: làm mới danh sách để nút phản ánh đúng.
        if (err.code === 'not_active' || err.status === 404) loadInitial();
      } finally {
        btn.disabled = false;
      }
    }
  });

  const editLicDialog = document.getElementById('editVetLicenseDialog');
  const editLicForm = document.getElementById('editVetLicenseForm');
  const editLicNo = document.getElementById('editVetLicNo');
  const editLicExpires = document.getElementById('editVetLicExpires');
  const editLicSub = document.getElementById('editVetLicSub');
  const editLicSaveBtn = document.getElementById('editVetLicSaveBtn');
  const editLicCancelBtn = document.getElementById('editVetLicCancelBtn');
  const editLicFormErr = document.getElementById('editVetLicForm-error');
  let editLicTargetUser = null;
  let editLicReturnFocus = null;
  let editLicBusy = false;

  function clearEditLicErrors() {
    [editLicNo, editLicExpires].forEach((input) => {
      if (!input) return;
      input.classList.remove('is-invalid');
      const errEl = document.getElementById(input.id + '-error');
      if (errEl) { errEl.textContent = ''; errEl.hidden = true; }
    });
    if (editLicFormErr) { editLicFormErr.textContent = ''; editLicFormErr.hidden = true; }
  }

  function closeEditVetLicenseDialog() {
    if (editLicDialog && typeof editLicDialog.close === 'function') editLicDialog.close();
    else if (editLicDialog) editLicDialog.removeAttribute('open');
    if (editLicReturnFocus && typeof editLicReturnFocus.focus === 'function') {
      editLicReturnFocus.focus();
    }
    editLicReturnFocus = null;
    editLicTargetUser = null;
  }

  function openEditVetLicenseDialog(user, triggerBtn) {
    if (!editLicDialog) return;
    editLicTargetUser = user;
    editLicReturnFocus = triggerBtn || document.activeElement;
    clearEditLicErrors();
    if (editLicSub) editLicSub.textContent = `Bác sĩ: ${user.fullName}`;
    if (editLicNo) editLicNo.value = user.licenseNo || '';
    if (editLicExpires) editLicExpires.value = user.licenseExpiresOn ? String(user.licenseExpiresOn).slice(0, 10) : '';
    if (typeof editLicDialog.showModal === 'function') editLicDialog.showModal();
    else editLicDialog.setAttribute('open', '');
    if (editLicNo) editLicNo.focus();
  }

  if (editLicCancelBtn) {
    editLicCancelBtn.addEventListener('click', closeEditVetLicenseDialog);
  }
  if (editLicDialog) {
    editLicDialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      closeEditVetLicenseDialog();
    });
  }
  if (editLicForm) {
    editLicForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (editLicBusy || !editLicTargetUser) return;
      clearEditLicErrors();
      const body = {};
      const noVal = editLicNo ? editLicNo.value.trim() : '';
      const expVal = editLicExpires ? editLicExpires.value.trim() : '';
      if (noVal !== (editLicTargetUser.licenseNo || '')) body.licenseNo = noVal;
      const curExp = editLicTargetUser.licenseExpiresOn ? String(editLicTargetUser.licenseExpiresOn).slice(0, 10) : '';
      if (expVal && expVal !== curExp) body.licenseExpiresOn = expVal;
      if (!Object.keys(body).length) {
        closeEditVetLicenseDialog();
        return;
      }
      editLicBusy = true;
      if (editLicSaveBtn) editLicSaveBtn.disabled = true;
      try {
        await Api.patch(`/admin/users/${editLicTargetUser.id}/vet-license`, body);
        Toast.show('Đã cập nhật thông tin CCHN.', 'success');
        closeEditVetLicenseDialog();
        loadInitial();
      } catch (err) {
        if (err.code === 'license_duplicate') {
          if (editLicNo) {
            editLicNo.classList.add('is-invalid');
            const errEl = document.getElementById('editVetLicNo-error');
            if (errEl) { errEl.textContent = err.message || 'Số CCHN đã tồn tại.'; errEl.hidden = false; }
            editLicNo.focus();
          }
        } else if (err.errors && Object.keys(err.errors).length) {
          const map = { licenseNo: editLicNo, licenseExpiresOn: editLicExpires };
          Object.entries(err.errors).forEach(([k, msg]) => {
            const input = map[k];
            if (!input) return;
            input.classList.add('is-invalid');
            const errEl = document.getElementById(input.id + '-error');
            if (errEl) { errEl.textContent = msg; errEl.hidden = false; }
          });
        } else if (editLicFormErr) {
          editLicFormErr.textContent = err.message || 'Không thể cập nhật CCHN.';
          editLicFormErr.hidden = false;
        }
      } finally {
        editLicBusy = false;
        if (editLicSaveBtn) editLicSaveBtn.disabled = false;
      }
    });
  }

  if (renewalChip) {
    renewalChip.addEventListener('click', () => {
      renewalPendingOnly = !renewalPendingOnly;
      renewalChip.setAttribute('aria-pressed', renewalPendingOnly ? 'true' : 'false');
      renewalChip.classList.toggle('is-active', renewalPendingOnly);
      if (renewalPendingOnly) roleFilter.value = 'vet';
      loadInitial();
    });
  }

  // Filter events
  roleFilter.addEventListener('change', () => loadInitial());
  statusFilter.addEventListener('change', () => loadInitial());
  searchInput.addEventListener('input', () => {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(() => {
      loadInitial();
    }, 300);
  });

  refreshBtn.addEventListener('click', () => loadInitial());
  Pager.bind(loadMoreWrap, (nextPage) => loadPage(nextPage));

  loadInitial();
});
