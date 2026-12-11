/**
 * PetCare AI Hub - Provider Bookings Management Page
 * Manages facility bookings: filter by status, date range, vet, search;
 * confirm, cancel (required reason 3-300 chars), complete, no-show, assign vet.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'provider') return;

  const esc = Fmt.esc;
  const lockBanner = document.getElementById('providerLockBanner');
  const summaryEl = document.getElementById('bookingSummaryStrip');
  const quickNeedsReassignBtn = document.getElementById('quickNeedsReassignBtn');
  const quickAwaitingVetBtn = document.getElementById('quickAwaitingVetBtn');
  const listEl = document.getElementById('providerBookingList');
  const statusTabs = document.getElementById('statusTabs');
  const fromInput = document.getElementById('filterFromDate');
  const toInput = document.getElementById('filterToDate');
  const vetSelect = document.getElementById('filterVet');
  const searchInput = document.getElementById('filterSearch');
  const refreshBtn = document.getElementById('refreshBookingsBtn');

  const today = Fmt.todayIso();

  /* Bộ lọc từ URL (link từ Tổng quan): ?status=&date=&from=&to=. Giá trị lạ bị bỏ qua im lặng.
     Có ít nhất một tham số hợp lệ → khoảng ngày chỉ gồm các ngày được nêu (không mặc định "hôm nay");
     ?date= tương đương from=to=date (trang này luôn gửi from/to cho API). */
  function isRealYmd(v) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || '');
    if (!m) return false;
    const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
    return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
  }
  function readUrlFilters() {
    const q = new URLSearchParams(window.location.search);
    const out = { status: '', from: '', to: '', awaitingClose: false, needsReassign: false, awaitingVet: false, any: false };
    const st = q.get('status');
    if (st && statusTabs && statusTabs.querySelector(`[data-status="${st}"]`)) { out.status = st; out.any = true; }
    if (q.get('awaitingClose') === '1') { out.awaitingClose = true; out.any = true; }
    if (q.get('needsReassign') === '1') { out.needsReassign = true; out.any = true; }
    if (q.get('awaitingVet') === '1') { out.awaitingVet = true; out.any = true; }
    const date = q.get('date');
    if (isRealYmd(date)) { out.from = date; out.to = date; out.any = true; return out; }
    if (isRealYmd(q.get('from'))) { out.from = q.get('from'); out.any = true; }
    if (isRealYmd(q.get('to'))) { out.to = q.get('to'); out.any = true; }
    return out;
  }
  const urlFilters = readUrlFilters();
  if (urlFilters.any) {
    if (fromInput) fromInput.value = urlFilters.from;
    if (toInput) toInput.value = urlFilters.to;
  } else {
    if (fromInput && !fromInput.value) fromInput.value = today;
    if (toInput && !toInput.value) toInput.value = today;
  }

  let isLocked = false;
  let activeStatus = urlFilters.status;
  let awaitingCloseFilter = Boolean(urlFilters.awaitingClose);
  let needsReassignFilter = Boolean(urlFilters.needsReassign);
  let awaitingVetFilter = Boolean(urlFilters.awaitingVet);
  let screeningToken = 0;
  let activeVets = [];
  let bookings = [];
  let searchTimer = null;

  function setLockState(locked, reason = '') {
    isLocked = locked;
    if (!lockBanner) return;
    if (locked) {
      lockBanner.hidden = false;
      lockBanner.innerHTML = `<strong>Cơ sở đang ở chế độ chỉ đọc:</strong> ${esc(reason || 'Cơ sở đang bị tạm khóa. Các thao tác cập nhật lịch hẹn tạm thời bị vô hiệu.')}`;
    } else {
      lockBanner.hidden = true;
      lockBanner.innerHTML = '';
    }
  }

  function renderSummary(summary) {
    if (!summaryEl) return;
    const s = summary || {};
    const pending = s.pending || 0;
    const confirmed = s.confirmed || 0;
    const completed = s.completed || 0;
    const cancelled = s.cancelled || 0;
    const noShow = s.no_show || 0;
    const total = pending + confirmed + completed + cancelled + noShow;
    summaryEl.innerHTML = `
      <div class="today-fact"><span class="today-label">Tổng lịch</span><strong>${esc(total)}</strong></div>
      <div class="today-fact"><span class="today-label">Chờ xác nhận</span><strong>${esc(pending)}</strong></div>
      <div class="today-fact"><span class="today-label">Đã xác nhận</span><strong>${esc(confirmed)}</strong></div>
      <div class="today-fact"><span class="today-label">Đã hoàn tất</span><strong>${esc(completed)}</strong></div>
      <div class="today-fact"><span class="today-label">Đã hủy</span><strong>${esc(cancelled)}</strong></div>
      <div class="today-fact"><span class="today-label">Vắng mặt</span><strong>${esc(noShow)}</strong></div>`;
    if (quickNeedsReassignBtn) {
      const cnt = Number(s.needsReassign || 0);
      quickNeedsReassignBtn.textContent = `Cần điều phối (${cnt})`;
      quickNeedsReassignBtn.classList.toggle('is-active', needsReassignFilter);
      quickNeedsReassignBtn.setAttribute('aria-pressed', String(needsReassignFilter));
    }
    if (quickAwaitingVetBtn) {
      // Số thật từ máy chủ (summary.awaitingVet): lịch đã xác nhận, dịch vụ y tế, chưa gắn bác sĩ.
      quickAwaitingVetBtn.textContent = `Chưa có bác sĩ (${Number(s.awaitingVet || 0)})`;
      quickAwaitingVetBtn.classList.toggle('is-active', awaitingVetFilter);
      quickAwaitingVetBtn.setAttribute('aria-pressed', String(awaitingVetFilter));
    }
  }

  function renderVetOptions() {
    if (!vetSelect) return;
    const current = vetSelect.value;
    vetSelect.innerHTML = `<option value="">Tất cả bác sĩ</option>` +
      activeVets.map((v) => `<option value="${esc(v.id)}">${esc(v.fullName)}</option>`).join('');
    if (current) vetSelect.value = current;
  }

  function buildActions(b) {
    if (isLocked) return '<span class="booking-meta">Chỉ đọc</span>';
    const btns = [];
    const assignLabel = b.needsReassign ? 'Đổi bác sĩ' : 'Gán bác sĩ';
    const isHealthGroup = b.serviceCategory === 'grooming' || b.serviceCategory === 'hotel';
    if (b.status === 'pending') {
      btns.push(`<button type="button" class="btn btn-primary btn-sm" data-action="confirm" data-id="${esc(b.id)}">Xác nhận</button>`);
      if (isHealthGroup) btns.push(`<button type="button" class="btn btn-outline btn-sm" data-action="health-screening" data-id="${esc(b.id)}">Xem sức khỏe</button>`);
      btns.push(`<button type="button" class="btn btn-outline btn-sm" data-action="assign-vet" data-id="${esc(b.id)}">${assignLabel}</button>`);
      btns.push(`<button type="button" class="btn btn-danger btn-sm" data-action="cancel" data-id="${esc(b.id)}">Từ chối</button>`);
    } else if (b.status === 'confirmed') {
      btns.push(`<button type="button" class="btn btn-primary btn-sm" data-action="complete" data-id="${esc(b.id)}">Hoàn tất</button>`);
      if (isHealthGroup) btns.push(`<button type="button" class="btn btn-outline btn-sm" data-action="health-screening" data-id="${esc(b.id)}">Xem sức khỏe</button>`);
      btns.push(`<button type="button" class="btn btn-outline btn-sm" data-action="assign-vet" data-id="${esc(b.id)}">${assignLabel}</button>`);
      btns.push(`<button type="button" class="btn btn-outline btn-sm" data-action="no-show" data-id="${esc(b.id)}">Vắng mặt</button>`);
      btns.push(`<button type="button" class="btn btn-danger btn-sm" data-action="cancel" data-id="${esc(b.id)}">Hủy lịch</button>`);
    }
    return btns.join(' ');
  }

  function bookingRow(b) {
    const st = (window.BookingService && BookingService.STATUS[b.status]) || { label: b.status, badge: 'badge-mint' };
    const vetText = b.vet && b.vet.name ? esc(b.vet.name) : 'Chưa gán';
    const pref = b.preferredVet || null;
    const open = b.status === 'pending' || b.status === 'confirmed';
    const needsVet = Boolean(pref) && !b.vet && open;
    const otherVet = Boolean(pref) && Boolean(b.vet) && b.vet.id !== pref.id;
    const prefHtml = pref
      ? `<p class="pet-summary"><strong>Khách chọn bác sĩ:</strong> ${esc(pref.fullName || 'Không rõ tên')}</p>`
      : '';
    const prefNote = otherVet
      ? '<p class="booking-meta">Đã gán bác sĩ khác với bác sĩ khách đề nghị.</p>'
      : '';
    const from = b.transferredFrom || null;
    const needsReconfirm = Boolean(from) && b.status === 'pending';
    const fromWhen = from && from.at ? Fmt.dateTime(from.at) : '';
    const transferHtml = from
      ? `<p class="pet-summary"><strong>Chuyển từ</strong> ${esc(from.providerName || 'cơ sở khác')}${fromWhen ? ` lúc ${esc(fromWhen)}` : ''}</p>`
      : '';
    // R3: hạn cơ sở phải xác nhận (máy chủ tính); hủy hệ thống hiện nhãn riêng thay vì lý do.
    const expiresText = b.status === 'pending' && b.expiresAt ? Fmt.dateTime(b.expiresAt).replace(/\/\d{4}/, '') : '';
    const expiryHtml = expiresText
      ? `<p class="pet-summary"><strong>Cơ sở cần xác nhận trước</strong> ${esc(expiresText)}</p>`
      : '';
    const cancelHtml = b.cancelledBy === 'system'
      ? '<p class="pet-summary"><strong>Tự hủy:</strong> quá hạn xác nhận</p>'
      : (b.cancelReason ? `<p class="pet-summary"><strong>Lý do hủy:</strong> ${esc(b.cancelReason)}</p>` : '');
    const customerParts = [];
    if (b.customerName) customerParts.push(esc(b.customerName));
    if (b.customerPhone) customerParts.push(`<a href="tel:${esc(b.customerPhone)}" class="tel-link">${esc(b.customerPhone)}</a>`);
    const customerHtml = customerParts.length ? customerParts.join(' · ') : 'Khách';
    const speciesText = b.petSpecies && window.PetService && PetService.speciesLabel
      ? PetService.speciesLabel(b.petSpecies)
      : (b.petSpecies || '');
    const petLabel = speciesText ? `${esc(b.petName)} (${esc(speciesText)})` : esc(b.petName);

    return `
      <li class="pet-row pet-row--booking" data-booking-id="${esc(b.id)}">
        <div class="pet-main">
          <div class="booking-foot">
            <strong>${esc(b.time)}</strong> · <span>${esc(Fmt.dateShort(b.date))}</span>
            <span class="badge ${st.badge}">${esc(st.label)}</span>
            ${from ? '<span class="badge badge-cream">Chuyển từ chi nhánh khác</span>' : ''}
            ${needsReconfirm ? '<span class="badge badge-warning">Cần xác nhận lại</span>' : ''}
            ${b.awaitingClose ? '<span class="badge badge-warning">Chờ hoàn tất</span>' : ''}
            ${b.awaitingVet ? '<span class="badge badge-warning">Chưa có bác sĩ</span>' : ''}
            ${b.needsReassign ? `<span class="badge badge-danger reas-badge ${b.reassignReason === 'license_expired' ? 'reas-badge--license-expired' : 'reas-badge--absence'}">${b.reassignReason === 'license_expired' ? 'CCHN bác sĩ hết hạn' : 'Cần điều phối lại bác sĩ'}</span>` : ''}
            ${b.healthDeclaration ? '<span class="badge badge-mint">Đã cam kết sức khỏe</span>' : ''}
            ${needsVet ? '<span class="badge badge-warning">Cần gán bác sĩ</span>' : ''}
            <span class="booking-code">Mã ${esc(b.code || b.id)}</span>
          </div>
          <h3 class="pet-name">${esc(b.serviceName)} — ${esc(Fmt.vnd(b.priceVnd))}</h3>
          <p class="pet-summary"><strong>Thú cưng:</strong> ${petLabel} · <strong>Bác sĩ:</strong> ${vetText}</p>
          ${b.needsReassign ? `<p class="pet-summary reas-note ${b.reassignReason === 'license_expired' ? 'reas-note--license-expired' : 'reas-note--absence'}">${esc(b.reassignNote || (b.reassignReason === 'license_expired' ? 'Chứng chỉ hành nghề của bác sĩ đã hết hạn' : 'Bác sĩ đã báo vắng vào thời gian này'))}</p>` : ''}
          ${transferHtml}
          ${prefHtml}
          ${prefNote}
          <p class="pet-summary"><strong>Khách hàng:</strong> ${customerHtml}</p>
          ${expiryHtml}
          ${cancelHtml}
        </div>
        <div class="pet-actions">
          ${buildActions(b)}
        </div>
      </li>`;
  }

  function renderList() {
    if (!bookings.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>Không có lịch hẹn phù hợp</h3>
          <p>Thử đổi bộ lọc ngày, trạng thái hoặc từ khóa tìm kiếm để xem các lịch hẹn khác.</p>
        </div>`;
      return;
    }
    listEl.innerHTML = `<ul class="pet-list">${bookings.map(bookingRow).join('')}</ul>${Pager.render(currentMeta)}`;
    Pager.bind(listEl, (nextPage) => loadBookings(nextPage));
  }

  if (quickAwaitingVetBtn) {
    quickAwaitingVetBtn.addEventListener('click', () => {
      awaitingVetFilter = !awaitingVetFilter;
      if (awaitingVetFilter) {
        if (fromInput) fromInput.value = '';
        if (toInput) toInput.value = '';
      }
      const u = new URL(window.location.href);
      if (awaitingVetFilter) u.searchParams.set('awaitingVet', '1');
      else u.searchParams.delete('awaitingVet');
      if (window.history && window.history.replaceState) window.history.replaceState(null, '', u.toString());
      loadBookings(1);
    });
  }

  if (quickNeedsReassignBtn) {
    quickNeedsReassignBtn.addEventListener('click', () => {
      needsReassignFilter = !needsReassignFilter;
      if (needsReassignFilter) {
        if (fromInput) fromInput.value = '';
        if (toInput) toInput.value = '';
      }
      const u = new URL(window.location.href);
      if (needsReassignFilter) u.searchParams.set('needsReassign', '1');
      else u.searchParams.delete('needsReassign');
      if (window.history && window.history.replaceState) window.history.replaceState(null, '', u.toString());
      loadBookings(1);
    });
  }

  const quickAwaitingCloseBtn = document.getElementById('quickAwaitingCloseBtn');
  if (quickAwaitingCloseBtn) {
    quickAwaitingCloseBtn.addEventListener('click', () => {
      awaitingCloseFilter = !awaitingCloseFilter;
      if (awaitingCloseFilter) {
        if (fromInput) fromInput.value = '';
        if (toInput) toInput.value = '';
      }
      const u = new URL(window.location.href);
      if (awaitingCloseFilter) u.searchParams.set('awaitingClose', '1');
      else u.searchParams.delete('awaitingClose');
      if (window.history && window.history.replaceState) window.history.replaceState(null, '', u.toString());
      loadBookings(1);
    });
  }

  let currentPage = 1;
  let currentMeta = { page: 1, limit: 20, total: 0, totalPages: 1 };

  async function loadBookings(page = currentPage) {
    currentPage = Math.max(1, Number(page) || 1);
    const params = new URLSearchParams();
    if (activeStatus) params.set('status', activeStatus);
    if (awaitingCloseFilter) params.set('awaitingClose', '1');
    if (needsReassignFilter) params.set('needsReassign', '1');
    if (awaitingVetFilter) params.set('awaitingVet', '1');
    if (fromInput && fromInput.value) params.set('from', fromInput.value);
    if (toInput && toInput.value) params.set('to', toInput.value);
    if (vetSelect && vetSelect.value) params.set('vetId', vetSelect.value);
    if (searchInput && searchInput.value.trim()) params.set('q', searchInput.value.trim());
    params.set('page', String(currentPage));
    params.set('limit', '20');

    const qs = params.toString();
    await Panel.load(
      listEl,
      () => Api.get(`/provider/bookings?${qs}`, undefined, { withMeta: true }),
      ({ data, meta }) => {
        bookings = Array.isArray(data?.bookings) ? data.bookings : (Array.isArray(data?.items) ? data.items : []);
        currentMeta = meta || { page: currentPage, limit: 20, total: bookings.length, totalPages: 1 };
        renderSummary(data?.summary);
        renderList();
      },
      { loading: 'Đang tải danh sách lịch hẹn…' }
    );
  }

  async function loadInitial() {
    try {
      const profile = await Api.get('/provider/profile');
      if (profile && profile.isActive === false) {
        setLockState(true, 'Cơ sở đang bị tạm khóa bởi quản trị viên.');
      }
    } catch (_) { /* ignore profile check error */ }

    try {
      const vetsRes = await Api.get('/provider/vets/options');
      activeVets = Array.isArray(vetsRes?.vets) ? vetsRes.vets : [];
      renderVetOptions();
    } catch (_) {
      activeVets = [];
    }

    await loadBookings();
  }

  function openReasonModal(title, confirmLabel) {
    return new Promise((resolve) => {
      const prevFocus = document.activeElement;
      const backdrop = document.createElement('div');
      backdrop.className = 'dialog-backdrop';
      backdrop.innerHTML = `
        <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="provCancelTitle">
          <div class="dialog-header">
            <h3 id="provCancelTitle">${esc(title)}</h3>
            <button type="button" class="dialog-close" aria-label="Đóng hộp thoại" data-modal-close>&times;</button>
          </div>
          <p>Vui lòng nhập lý do hủy (3–300 ký tự) để thông báo cho khách hàng.</p>
          <div class="form-group">
            <label for="provCancelReason">Lý do hủy <span aria-hidden="true">*</span></label>
            <textarea id="provCancelReason" class="form-control" rows="3" maxlength="300" required></textarea>
            <div class="form-hint" id="provCancelErr"></div>
          </div>
          <div class="dialog-actions">
            <button type="button" class="btn btn-outline" data-modal-cancel>Đóng</button>
            <button type="button" class="btn btn-danger" data-modal-confirm>${esc(confirmLabel)}</button>
          </div>
        </div>`;
      document.body.classList.add('dialog-open');
      document.body.appendChild(backdrop);

      const input = backdrop.querySelector('#provCancelReason');
      const errEl = backdrop.querySelector('#provCancelErr');
      const closeBtn = backdrop.querySelector('[data-modal-close]');
      const cancelBtn = backdrop.querySelector('[data-modal-cancel]');
      const confirmBtn = backdrop.querySelector('[data-modal-confirm]');
      input.focus();

      const close = (val) => {
        document.removeEventListener('keydown', onKey);
        document.body.classList.remove('dialog-open');
        backdrop.remove();
        if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
        resolve(val);
      };

      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close(null);
        }
      };
      document.addEventListener('keydown', onKey);
      if (closeBtn) closeBtn.addEventListener('click', () => close(null));
      cancelBtn.addEventListener('click', () => close(null));
      backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(null); });
      confirmBtn.addEventListener('click', () => {
        const val = input.value.trim();
        if (val.length < 3 || val.length > 300) {
          errEl.textContent = 'Lý do hủy phải từ 3 đến 300 ký tự.';
          input.focus();
          return;
        }
        confirmBtn.disabled = true;
        cancelBtn.disabled = true;
        close(val);
      });
    });
  }

  /**
   * Hộp "Gán bác sĩ". `submit(vetId)` gọi API; thành công -> đóng hộp, resolve(true);
   * 409 vet_unavailable / vet_slot_taken -> hiện thông điệp server TRONG hộp, không đóng, giữ danh sách;
   * lỗi khác -> đóng hộp và reject để màn hình xử lý như trước. Đóng/Hủy -> resolve(null).
   */
  function openAssignVetModal(booking, submit) {
    return new Promise((resolve, reject) => {
      const prevFocus = document.activeElement;
      const backdrop = document.createElement('div');
      backdrop.className = 'dialog-backdrop';
      const prefId = booking.preferredVet && booking.preferredVet.id ? booking.preferredVet.id : '';
      const prefListed = Boolean(prefId) && activeVets.some((v) => v.id === prefId);
      const currentVetId = booking.vet && booking.vet.id ? booking.vet.id : (prefListed ? prefId : '');
      const prefHint = booking.preferredVet
        ? `<p class="form-hint">Khách chọn bác sĩ: <strong>${esc(booking.preferredVet.fullName || 'Không rõ tên')}</strong>${prefListed ? '' : ' (hiện không có trong danh sách bác sĩ của cơ sở)'}.</p>`
        : '';
      const bodyHtml = activeVets.length
        ? `${prefHint}<div class="form-group">
             <label for="assignVetSelect">Chọn bác sĩ phụ trách</label>
             <select id="assignVetSelect" class="form-control">
               ${activeVets.map((v) => `<option value="${esc(v.id)}"${v.id === currentVetId ? ' selected' : ''}>${esc(v.fullName)}</option>`).join('')}
             </select>
           </div>`
        : `<p>Cơ sở chưa có bác sĩ đang hoạt động. <a href="provider-vet-links.html">Xem liên kết bác sĩ</a>.</p>`;

      backdrop.innerHTML = `
        <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="assignVetTitle">
          <div class="dialog-header">
            <h3 id="assignVetTitle">Gán bác sĩ cho lịch hẹn</h3>
            <button type="button" class="dialog-close" aria-label="Đóng hộp thoại" data-modal-close>&times;</button>
          </div>
          ${bodyHtml}
          <div class="form-alert form-alert-error" role="alert" data-modal-error hidden></div>
          <div class="dialog-actions">
            <button type="button" class="btn btn-outline" data-modal-cancel>Đóng</button>
            ${activeVets.length ? '<button type="button" class="btn btn-primary" data-modal-confirm>Lưu</button>' : ''}
          </div>
        </div>`;
      document.body.classList.add('dialog-open');
      document.body.appendChild(backdrop);

      const closeBtn = backdrop.querySelector('[data-modal-close]');
      const cancelBtn = backdrop.querySelector('[data-modal-cancel]');
      const confirmBtn = backdrop.querySelector('[data-modal-confirm]');
      const selectEl = backdrop.querySelector('#assignVetSelect');
      const errorEl = backdrop.querySelector('[data-modal-error]');
      (selectEl || cancelBtn).focus();

      const close = (val, err) => {
        document.removeEventListener('keydown', onKey);
        document.body.classList.remove('dialog-open');
        backdrop.remove();
        if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
        if (err) reject(err); else resolve(val);
      };

      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close(null);
        }
      };
      document.addEventListener('keydown', onKey);
      if (closeBtn) closeBtn.addEventListener('click', () => close(null));
      cancelBtn.addEventListener('click', () => close(null));
      backdrop.addEventListener('click', (e) => { if (e.target === backdrop) close(null); });
      if (confirmBtn && selectEl) {
        confirmBtn.addEventListener('click', async () => {
          if (confirmBtn.disabled) return;
          confirmBtn.disabled = true;
          cancelBtn.disabled = true;
          if (errorEl) { errorEl.hidden = true; errorEl.textContent = ''; }
          try {
            await submit(selectEl.value);
            close(true);
          } catch (err) {
            if (err && err.status === 409 && (err.code === 'vet_unavailable' || err.code === 'vet_slot_taken')) {
              if (errorEl) {
                errorEl.textContent = err.message || (err.code === 'vet_slot_taken'
                  ? 'Bác sĩ đã có lịch cùng giờ.'
                  : 'Bác sĩ không làm việc hoặc đang vắng vào giờ này.');
                errorEl.hidden = false;
              }
              confirmBtn.disabled = false;
              cancelBtn.disabled = false;
              selectEl.focus();
              return;
            }
            close(null, err);
          }
        });
      }
    });
  }

  async function runAction(btn, fn) {
    btn.disabled = true;
    try {
      await fn();
      await loadBookings();
    } catch (err) {
      if (err && err.code === 'facility_inactive') {
        setLockState(true, err.message);
      }
      Toast.show({ title: 'Không thể cập nhật lịch hẹn', message: err.message || 'Vui lòng thử lại.', type: 'danger' });
      await loadBookings();
    } finally {
      btn.disabled = false;
    }
  }

  listEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn || isLocked) return;
    const id = btn.dataset.id;
    const action = btn.dataset.action;
    const booking = bookings.find((b) => b.id === id);

    if (action === 'confirm') {
      await runAction(btn, async () => {
        const confirmed = await Api.patch(`/bookings/${encodeURIComponent(id)}/confirm`, {});
        const autoVet = confirmed && confirmed.vet && confirmed.vet.name && !(booking && booking.vet) ? confirmed.vet.name : '';
        const vetAuto = confirmed && confirmed.vetAutoAssign;
        if (vetAuto === 'unavailable' || vetAuto === 'failed') {
          // R1: có đề nghị bác sĩ nhưng không gán được — cơ sở phải gán tay, không để lịch lặng lẽ thiếu bác sĩ.
          Toast.show({ title: 'Đã xác nhận', message: 'Đã xác nhận nhưng chưa gán được bác sĩ khách đề nghị — hãy gán bác sĩ cho lịch này.', type: 'warning' });
        } else if (autoVet) {
          Toast.show({ title: `Đã xác nhận và gán bác sĩ ${autoVet}`, message: 'Đã gán đúng bác sĩ khách đề nghị cho lịch hẹn.', type: 'success' });
        } else {
          Toast.show({ title: 'Đã xác nhận', message: 'Lịch hẹn đã được xác nhận.', type: 'success' });
        }
      });
    } else if (action === 'complete') {
      await runAction(btn, async () => {
        await Api.patch(`/bookings/${encodeURIComponent(id)}/complete`, {});
        Toast.show({ title: 'Đã hoàn tất', message: 'Lịch hẹn đã chuyển sang hoàn tất.', type: 'success' });
      });
    } else if (action === 'no-show') {
      const ok = await Dialog.confirm({
        title: 'Đánh dấu khách vắng mặt?',
        text: 'Trạng thái vắng mặt không thể hoàn tác sau khi lưu.',
        confirmLabel: 'Xác nhận vắng mặt',
        cancelLabel: 'Quay lại',
        danger: true
      });
      if (!ok) return;
      await runAction(btn, async () => {
        await Api.patch(`/bookings/${encodeURIComponent(id)}/no-show`, {});
        Toast.show({ title: 'Đã cập nhật', message: 'Đã đánh dấu khách vắng mặt.', type: 'success' });
      });
    } else if (action === 'cancel') {
      const reason = await openReasonModal('Hủy / từ chối lịch hẹn', 'Xác nhận hủy');
      if (!reason) return;
      await runAction(btn, async () => {
        await Api.patch(`/bookings/${encodeURIComponent(id)}/cancel`, { reason });
        Toast.show({ title: 'Đã hủy lịch hẹn', message: 'Khách hàng sẽ thấy lý do hủy.', type: 'success' });
      });
    } else if (action === 'assign-vet' && booking) {
      let assigned = null;
      try {
        assigned = await openAssignVetModal(booking, (vetId) => Api.patch(`/bookings/${encodeURIComponent(id)}/vet`, { vetId }));
      } catch (err) {
        if (err && err.code === 'facility_inactive') setLockState(true, err.message);
        Toast.show({ title: 'Không thể cập nhật lịch hẹn', message: (err && err.message) || 'Vui lòng thử lại.', type: 'danger' });
        await loadBookings();
        return;
      }
      if (!assigned) return;
      Toast.show({ title: 'Đã gán bác sĩ', message: 'Đã cập nhật bác sĩ phụ trách.', type: 'success' });
      await loadBookings();
    } else if (action === 'health-screening' && booking) {
      await openHealthScreeningDialog(id, btn);
    }
  });

  const VAX_STATUS_LABEL = {
    ok: { label: 'Còn hạn', badge: 'badge-success' },
    'due-soon': { label: 'Sắp đến hạn', badge: 'badge-warning' },
    overdue: { label: 'Quá hạn', badge: 'badge-danger' },
    recorded: { label: 'Đã ghi nhận', badge: 'badge-mint' }
  };

  async function openHealthScreeningDialog(bookingId, triggerBtn) {
    const token = ++screeningToken;
    let res = null;
    try {
      res = await Api.get(`/provider/bookings/${encodeURIComponent(bookingId)}/health-screening`);
    } catch (err) {
      if (token !== screeningToken) return;
      if (err && (err.status === 404 || err.status === 409)) {
        Toast.show({ title: 'Không khả dụng', message: 'Lịch hẹn không còn ở trạng thái cần thẩm định', type: 'warning' });
        await loadBookings();
        return;
      }
      Toast.show({ title: 'Không thể tải thông tin sức khỏe', message: (err && err.message) || 'Vui lòng thử lại.', type: 'danger' });
      return;
    }
    if (token !== screeningToken || !res) return;

    const declaredAt = res.healthDeclaredAt ? Fmt.dateLong(res.healthDeclaredAt) : '';
    const declText = res.healthDeclaration ? `Đã cam kết${declaredAt ? ` (${declaredAt})` : ''}` : 'Chưa cam kết';
    const notesText = res.healthNotes ? esc(res.healthNotes) : 'Không có ghi chú';
    const petName = res.pet && res.pet.name ? esc(res.pet.name) : 'Thú cưng';
    const vax = Array.isArray(res.vaccinations) ? res.vaccinations.slice(0, 10) : [];

    const backdrop = document.createElement('div');
    backdrop.className = 'dialog-backdrop';
    backdrop.innerHTML = `
      <div class="dialog hscr-dialog" role="dialog" aria-modal="true" aria-labelledby="hscrDialogTitle">
        <div class="dialog-header">
          <h3 id="hscrDialogTitle">Thẩm định sức khỏe — ${petName}</h3>
          <button type="button" class="dialog-close" aria-label="Đóng hộp thoại" data-modal-close>&times;</button>
        </div>
        <div class="hscr-dialog-body">
          <p><strong>Cam kết sức khỏe:</strong> ${esc(declText)}</p>
          <p><strong>Ghi chú của khách:</strong> ${notesText}</p>
          ${res.hasOverdueVaccine ? '<p class="hscr-overdue-alert" role="alert">Cảnh báo: Thú cưng có mũi tiêm đã quá hạn.</p>' : ''}
          <div class="hscr-table-wrap">
            ${vax.length ? `
              <table class="hscr-table">
                <thead><tr><th>Vắc-xin</th><th>Ngày tiêm</th><th>Hạn</th><th>Trạng thái</th><th>Nguồn</th></tr></thead>
                <tbody>
                  ${vax.map((v) => {
                    const st = VAX_STATUS_LABEL[v.status] || VAX_STATUS_LABEL.recorded;
                    const src = v.source === 'clinic' ? 'Phòng khám' : 'Chủ nuôi';
                    return `<tr>
                      <td>${esc(v.vaccineName)}</td>
                      <td>${esc(Fmt.dateShort(v.administeredOn))}</td>
                      <td>${v.nextDueOn ? esc(Fmt.dateShort(v.nextDueOn)) : '—'}</td>
                      <td><span class="badge ${esc(st.badge)}">${esc(st.label)}</span></td>
                      <td>${esc(src)}</td>
                    </tr>`;
                  }).join('')}
                </tbody>
              </table>
            ` : '<p class="hscr-empty">Chưa có mũi tiêm nào được ghi nhận.</p>'}
          </div>
        </div>
        <div class="dialog-actions">
          <button type="button" class="btn btn-primary" data-modal-close>Đóng</button>
        </div>
      </div>`;

    document.body.appendChild(backdrop);
    document.body.classList.add('dialog-open');
    const closeBtn = backdrop.querySelector('.dialog-close');
    if (closeBtn) closeBtn.focus();

    function close() {
      document.removeEventListener('keydown', onKey);
      backdrop.remove();
      document.body.classList.remove('dialog-open');
      if (triggerBtn && typeof triggerBtn.focus === 'function') triggerBtn.focus();
    }
    function onKey(e) { if (e.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop || e.target.closest('[data-modal-close]')) close();
    });
  }

  if (statusTabs && activeStatus) {
    statusTabs.querySelectorAll('[data-status]').forEach((t) => {
      const on = (t.dataset.status || '') === activeStatus;
      t.setAttribute('aria-selected', String(on));
      t.className = `btn btn-sm ${on ? 'btn-primary' : 'btn-outline'}`;
    });
  }

  if (statusTabs) {
    statusTabs.addEventListener('click', (e) => {
      const tab = e.target.closest('[data-status]');
      if (!tab) return;
      activeStatus = tab.dataset.status || '';
      statusTabs.querySelectorAll('[data-status]').forEach((t) => {
        const on = t === tab;
        t.setAttribute('aria-selected', String(on));
        t.className = `btn btn-sm ${on ? 'btn-primary' : 'btn-outline'}`;
      });
      loadBookings();
    });
  }

  [fromInput, toInput, vetSelect].forEach((el) => {
    if (el) el.addEventListener('change', loadBookings);
  });

  if (searchInput) {
    searchInput.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(loadBookings, 300);
    });
  }

  if (refreshBtn) refreshBtn.addEventListener('click', loadBookings);

  loadInitial();
});
