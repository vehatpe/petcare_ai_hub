/**
 * PetCare AI Hub - Customer dashboard
 * Every number here is computed by the API from the signed-in owner's own rows
 * (/dashboard/customer, /pets, /bookings). A fresh account sees empty states, never sample data.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'customer') return; // auth-gate.js handles the redirect

  const esc = Fmt.esc;
  const Rating = window.Rating;
  const ReviewService = window.ReviewService;
  const todayEl = document.getElementById('todayStrip');
  const petListEl = document.getElementById('petList');
  const bookingListEl = document.getElementById('bookingList');
  let pets = [];

  /* ---------- One-time flash message from the pet form ---------- */
  try {
    const raw = sessionStorage.getItem('petcare_flash');
    if (raw) {
      sessionStorage.removeItem('petcare_flash');
      const flash = JSON.parse(raw);
      Toast.show({ title: flash.title, message: flash.message, type: 'success' });
    }
  } catch (_) { /* ignore */ }

  document.getElementById('greeting').textContent = `Xin chào, ${Fmt.firstName(user.fullName)}`;
  document.title = 'Bảng điều khiển - PetCare AI Hub';

  /* ---------- Today strip: three facts, all from /dashboard/customer ---------- */
  function renderToday(d) {
    const next = d.bookings.next;
    const v = d.vaccines;

    const bookingFact = next
      ? `<strong>${esc(next.serviceName)}</strong><span>${esc(next.petName)} · ${esc(Fmt.dateLong(next.date))} lúc ${esc(next.time)}</span>`
      : '<strong>Chưa có lịch sắp tới</strong><span><a href="booking.html">Đặt lịch cho bé</a></span>';

    let vaccineFact;
    if (v.nextDue) {
      const overdue = v.overdueCount > 0;
      vaccineFact = `<strong>${esc(v.nextDue.vaccineName)}${overdue ? ' · quá hạn' : ''}</strong>
        <span>${esc(v.nextDue.petName)} · hạn ${esc(Fmt.dateShort(v.nextDue.dueOn))}${v.overdueCount + v.dueSoonCount > 1 ? ` · còn ${v.overdueCount + v.dueSoonCount - 1} mũi khác cần chú ý` : ''}</span>`;
    } else {
      vaccineFact = `<strong>Chưa có lịch nhắc tiêm</strong><span>${d.petCount ? 'Ghi nhận mũi tiêm trong sổ sức khỏe của bé.' : 'Thêm thú cưng để bắt đầu sổ sức khỏe.'}</span>`;
    }

    const nextVisits = Array.isArray(d.nextVisits) ? d.nextVisits : [];
    const nextVisitFact = nextVisits.length
      ? `<div class="today-fact nvis-fact"><h2 class="today-label">Lịch tái khám</h2><ul class="nvis-list">${nextVisits.map((nv) => `<li><a class="nvis-link" href="booking.html?pet=${encodeURIComponent(nv.petId)}">Tái khám: ${esc(nv.petName)} — ${esc(Fmt.date(nv.date))}</a></li>`).join('')}</ul></div>`
      : '';

    todayEl.innerHTML = `
      <div class="today-fact"><h2 class="today-label">Lịch hẹn tiếp theo</h2>${bookingFact}</div>
      <div class="today-fact${v.overdueCount ? ' is-alert' : ''}"><h2 class="today-label">Tiêm chủng</h2>${vaccineFact}</div>
      <div class="today-fact"><h2 class="today-label">Thú cưng</h2><strong>${d.petCount} / ${PetService.MAX_PETS_PER_OWNER} hồ sơ</strong><span>${d.bookings.upcomingCount} lịch hẹn sắp tới · ${d.bookings.total} lịch đã đặt</span></div>
      ${nextVisitFact}`;
  }

  /* ---------- Pets ---------- */
  function petRow(pet) {
    const initial = esc(pet.name.charAt(0).toUpperCase());
    const avatar = pet.photo ? `<img src="${esc(pet.photo)}" alt="">` : initial;
    const extras = [
      pet.sex ? `<span class="badge badge-mint">${esc(PetService.SEX_LABEL[pet.sex])}</span>` : '',
      pet.neutered && pet.neutered !== 'unknown' ? `<span class="badge badge-cream">${esc(PetService.NEUTER_LABEL[pet.neutered])}</span>` : '',
      pet.conditions ? '<span class="badge badge-warning">Có lưu ý sức khỏe</span>' : ''
    ].join('');
    const id = encodeURIComponent(pet.id);

    return `
      <li class="pet-row" data-pet-id="${esc(pet.id)}">
        <div class="pet-avatar" data-pet-initial="${initial}" aria-hidden="true">${avatar}</div>
        <div class="pet-main">
          <h3 class="pet-name">${esc(pet.name)}</h3>
          <p class="pet-summary">${esc(PetService.summary(pet))}</p>
          ${extras ? `<div class="pet-extra">${extras}</div>` : ''}
        </div>
        <div class="pet-actions">
          <a class="btn btn-primary btn-sm" href="health-records.html?pet=${id}">Sổ sức khỏe</a>
          <a class="btn btn-secondary btn-sm" href="booking.html?pet=${id}">Đặt lịch</a>
          <a class="btn btn-secondary btn-sm" href="ai-assistant.html?pet=${id}">Hỏi AI</a>
          <details class="row-menu">
            <summary class="btn btn-ghost btn-sm" aria-label="Thêm tùy chọn cho ${esc(pet.name)}">Khác</summary>
            <div class="row-menu-list">
              <a href="pet-profile.html?id=${id}">Sửa hồ sơ</a>
              <button type="button" class="row-menu-danger" data-delete-pet="${esc(pet.id)}">Xóa hồ sơ</button>
            </div>
          </details>
        </div>
      </li>`;
  }

  function renderPets(list) {
    pets = list;
    const addBtn = document.getElementById('addPetBtn');
    addBtn.hidden = list.length === 0 || list.length >= PetService.MAX_PETS_PER_OWNER;

    if (!list.length) {
      petListEl.innerHTML = `
        <div class="empty-state">
          <h3>Bắt đầu bằng hồ sơ của bé</h3>
          <p>Khai báo tên, loài, giống, ngày sinh và cân nặng. Hồ sơ này dùng để đặt lịch, theo dõi tiêm chủng và để Trợ lý AI trả lời đúng với bé.</p>
          <ol class="empty-steps">
            <li><strong>Thêm thú cưng</strong> (khoảng một phút)</li>
            <li>Đặt lịch hoặc ghi nhận mũi tiêm</li>
            <li>Hỏi Trợ lý AI khi cần tham khảo</li>
          </ol>
          <a class="btn btn-primary" href="pet-profile.html">Thêm thú cưng đầu tiên</a>
        </div>`;
      return;
    }
    petListEl.innerHTML = `<ul class="pet-list" data-reveal-group>${list.map(petRow).join('')}</ul>`;
  }

  petListEl.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-delete-pet]');
    if (!btn) return;
    const pet = pets.find((p) => p.id === btn.dataset.deletePet);
    if (!pet) return;
    const ok = await Dialog.confirm({
      title: `Xóa hồ sơ ${pet.name}?`,
      text: 'Hồ sơ cùng cân nặng, tiêm chủng và bệnh án của bé sẽ bị xóa. Các lịch hẹn đã đặt vẫn được giữ lại.',
      confirmLabel: 'Xóa hồ sơ',
      cancelLabel: 'Giữ lại',
      danger: true
    });
    if (!ok) return;
    try {
      await PetService.remove(pet.id);
      Toast.show({ title: 'Đã xóa hồ sơ', message: `Hồ sơ của ${pet.name} đã được xóa.`, type: 'success' });
      loadAll();
    } catch (err) {
      Toast.show({ title: 'Chưa xóa được hồ sơ', message: err.message, type: 'danger' });
    }
  });

  if (petListEl) {
    petListEl.addEventListener('error', (e) => {
      const img = e.target;
      if (!img || img.tagName !== 'IMG') return;
      const box = img.closest('.pet-avatar');
      if (box) box.textContent = box.getAttribute('data-pet-initial') || '?';
    }, true);
  }

  /* ---------- Bookings ---------- */
  let cancelWindowHours = 2;

  function canCancelConfirmed(b) {
    const slotMs = Date.parse(`${b.date}T${b.time}:00+07:00`);
    if (Number.isNaN(slotMs)) return false;
    const windowMs = (Number(b.cancelWindowHours ?? cancelWindowHours) || 2) * 60 * 60 * 1000;
    return (slotMs - Date.now()) >= windowMs;
  }

  let reviewFormState = {
    bookingId: null,
    rating: 0,
    comment: '',
    busy: false,
    error: '',
    fieldErrors: {},
  };

  function renderReviewSection(b) {
    if (b.status !== 'completed') return '';
    if (b.review) {
      return `
        <div class="review-box">
          <div class="review-box-head">
            <span class="review-box-title">Đánh giá của bạn</span>
            <span class="review-box-date">${esc(Fmt.dateShort(b.review.createdAt))}</span>
          </div>
          ${Rating.stars(b.review.rating)}
          ${b.review.comment ? `<p class="review-box-comment">${esc(b.review.comment)}</p>` : ''}
        </div>`;
    }
    if (!b.canReview || reviewFormState.bookingId !== b.id) return '';
    const fe = reviewFormState.fieldErrors || {};
    return `
      <div class="review-form" data-review-form="${esc(b.id)}">
        <div class="form-group">
          <label>Chọn số sao</label>
          ${Rating.picker(`reviewRating-${b.id}`, reviewFormState.rating)}
          ${fe.rating ? `<p class="form-error" role="alert">${esc(fe.rating)}</p>` : ''}
        </div>
        <div class="form-group">
          <label for="reviewComment-${esc(b.id)}">Nhận xét (không bắt buộc)</label>
          <textarea id="reviewComment-${esc(b.id)}" class="form-control" rows="3" maxlength="500" data-review-comment="${esc(b.id)}" placeholder="Chia sẻ trải nghiệm của bạn…">${esc(reviewFormState.comment)}</textarea>
          <span class="form-hint" id="reviewCommentCount-${esc(b.id)}">${reviewFormState.comment.length}/500</span>
          ${fe.comment ? `<p class="form-error" role="alert">${esc(fe.comment)}</p>` : ''}
        </div>
        ${reviewFormState.error ? `<p class="form-error" role="alert">${esc(reviewFormState.error)}</p>` : ''}
        <p class="review-form-note">Đánh giá sẽ hiển thị công khai với tên rút gọn và <strong>không thể sửa hay xóa sau khi gửi</strong>.</p>
        <div class="review-form-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="submit-review" data-booking-id="${esc(b.id)}"${reviewFormState.busy || !reviewFormState.rating ? ' disabled' : ''}>${reviewFormState.busy ? 'Đang gửi…' : 'Gửi đánh giá'}</button>
          <button type="button" class="btn btn-ghost btn-sm" data-action="cancel-review" data-booking-id="${esc(b.id)}"${reviewFormState.busy ? ' disabled' : ''}>Hủy</button>
        </div>
      </div>`;
  }

  function bookingItem(b) {
    const d = Fmt.parseDate(b.date);
    const status = BookingService.STATUS[b.status] || BookingService.STATUS.pending;
    const cancelled = b.status === 'cancelled';
    const day = d ? String(d.getDate()).padStart(2, '0') : '--';
    const month = d ? `Th${d.getMonth() + 1}` : '';

    let cancelNote = '';
    if (cancelled) {
      const byLabel = b.cancelledBy === 'provider' ? 'Cơ sở đã hủy' : 'Bạn đã hủy';
      cancelNote = `<p class="booking-meta">${esc(byLabel)}${b.cancelReason ? `: ${esc(b.cancelReason)}` : ''}</p>`;
    }

    const sampleNote = b.providerIsSample
      ? '<p class="booking-meta">Cơ sở minh họa — lịch chỉ để trải nghiệm, không được xác nhận</p>'
      : '';

    const transferredNote = b.transferredFrom
      ? `<p class="booking-meta">Đã chuyển từ ${esc(b.transferredFrom.providerName || 'cơ sở khác')}</p>`
      : '';

    const prefVetNote = b.preferredVet && !b.vet
      ? `<p class="booking-meta">Bác sĩ khách chọn: ${esc(b.preferredVet.fullName || 'Không rõ tên')}</p>`
      : '';

    let actionHtml = '';
    if (b.status === 'pending' || (b.status === 'confirmed' && canCancelConfirmed(b))) {
      actionHtml = `<button type="button" class="btn btn-ghost btn-sm" data-cancel-booking="${esc(b.id)}">Hủy lịch</button>`;
    } else if (b.status === 'confirmed') {
      actionHtml = '<span class="booking-meta">Lịch sát giờ hẹn, vui lòng liên hệ cơ sở</span>';
    }
    if (b.status === 'pending' || b.status === 'confirmed') {
      actionHtml += transferPanel.button(b); // khả năng chuyển do máy chủ quyết khi khách bấm
    }
    if (b.status === 'completed' && !b.review && b.canReview && reviewFormState.bookingId !== b.id) {
      actionHtml = `<button type="button" class="btn btn-primary btn-sm" data-action="open-review" data-booking-id="${esc(b.id)}">Đánh giá dịch vụ</button>`;
    }

    return `
      <li class="booking-item${cancelled ? ' is-cancelled' : ''}">
        <div class="booking-date" aria-hidden="true"><strong>${day}</strong><span>${month}</span></div>
        <div>
          <p class="booking-title">${esc(b.serviceName)}</p>
          <p class="booking-meta">${esc(b.petName)} · ${esc(Fmt.dateLong(b.date))} lúc ${esc(b.time)}</p>
          <p class="booking-meta">${esc(b.providerName)}</p>
          ${transferredNote}
          ${prefVetNote}
          ${sampleNote}
          ${cancelNote}
          <div class="booking-foot">
            <span class="badge ${status.badge}">${esc(status.label)}</span>
            <span class="booking-code">Mã ${esc(b.code || b.id)}</span>
            ${actionHtml}
          </div>
          ${transferPanel.section(b)}
          ${renderReviewSection(b)}
        </div>
      </li>`;
  }

  let bookingState = { items: [], page: 1, total: 0, loadingMore: false };

  /* ---------- Chuyển chi nhánh (bảng nội tuyến; luật do máy chủ quyết) ---------- */
  const transferPanel = window.BookingTransferPanel.create({
    listEl: bookingListEl,
    getItems: () => bookingState.items,
    // Thay item bằng DTO máy chủ trả, giữ nguyên vị trí và số trang đã tải.
    replaceItem: (dto) => {
      const i = bookingState.items.findIndex((x) => x.id === dto.id);
      if (i >= 0) bookingState.items[i] = dto;
    },
    rerender: () => renderBookings(),
    reloadList: () => loadBookings(),
    // "Lịch hẹn tiếp theo" ở dải đầu trang có thể vừa đổi cơ sở/dịch vụ/giờ.
    onTransferred: () => loadToday()
  });

  function renderBookings() {
    const list = bookingState.items;
    cancelWindowHours = Number(list[0]?.cancelWindowHours ?? 2) || 2;
    document.getElementById('newBookingBtn').hidden = list.length === 0;
    if (!list.length) {
      const hasPets = pets.length > 0;
      bookingListEl.innerHTML = `
        <div class="empty-state">
          <h3>Chưa có lịch hẹn nào</h3>
          <p>${hasPets ? 'Chọn dịch vụ, ngày và giờ phù hợp cho bé chỉ trong 4 bước.' : 'Bạn cần có ít nhất một hồ sơ thú cưng trước khi đặt lịch.'}</p>
          <a class="btn ${hasPets ? 'btn-primary' : 'btn-outline'}" href="${hasPets ? 'booking.html' : 'pet-profile.html'}">${hasPets ? 'Đặt lịch đầu tiên' : 'Thêm thú cưng trước'}</a>
        </div>`;
      return;
    }
    const hasMore = list.length < bookingState.total;
    const moreHtml = hasMore
      ? `<div class="pager"><span class="pager-info">Đã hiển thị ${esc(String(list.length))} / ${esc(String(bookingState.total))}</span><button type="button" class="btn btn-outline btn-sm" data-action="load-more-bookings">Tải thêm lịch hẹn</button></div>`
      : '';
    bookingListEl.innerHTML = `<ul class="booking-list" data-reveal-group>${list.map(bookingItem).join('')}</ul>${moreHtml}`;
  }

  function openCancelModal(bookingId) {
    return new Promise((resolve) => {
      const prevFocus = document.activeElement;
      const booking = (bookingState.items || []).find((b) => String(b.id) === String(bookingId));
      const serviceName = booking ? booking.serviceName : '';
      const petName = booking ? booking.petName : '';
      const whenText = booking && booking.date
        ? `${Fmt.dateLong(booking.date)}${booking.time ? ` lúc ${booking.time}` : ''}`
        : '';
      const summaryParts = [serviceName, petName ? `cho ${petName}` : '', whenText].filter(Boolean);
      const summaryHtml = summaryParts.length
        ? `<p class="dialog-meta">${esc(summaryParts.join(' • '))}</p>`
        : '';

      const backdrop = document.createElement('div');
      backdrop.className = 'dialog-backdrop';
      backdrop.innerHTML = `
        <div class="dialog" role="dialog" aria-modal="true" aria-labelledby="cancelBookingTitle">
          <div class="dialog-header">
            <h3 id="cancelBookingTitle">Hủy lịch hẹn này?</h3>
            <button type="button" class="dialog-close" aria-label="Đóng hộp thoại" data-modal-close>&times;</button>
          </div>
          ${summaryHtml}
          <p>Lịch hẹn sẽ được đánh dấu là đã hủy. Bạn có thể nhập lý do (không bắt buộc).</p>
          <div class="form-group">
            <label for="cancelReasonInput">Lý do hủy (tùy chọn)</label>
            <textarea id="cancelReasonInput" class="form-control" rows="3" maxlength="300" placeholder="Ví dụ: Đổi kế hoạch, bận việc đột xuất..."></textarea>
            <div class="form-hint" id="cancelReasonCount">0 / 300</div>
          </div>
          <div class="dialog-actions">
            <button type="button" class="btn btn-outline" data-modal-cancel>Giữ lịch</button>
            <button type="button" class="btn btn-danger" data-modal-confirm>Xác nhận hủy</button>
          </div>
        </div>`;
      document.body.classList.add('dialog-open');
      document.body.appendChild(backdrop);

      const input = backdrop.querySelector('#cancelReasonInput');
      const countEl = backdrop.querySelector('#cancelReasonCount');
      const closeBtn = backdrop.querySelector('[data-modal-close]');
      const keepBtn = backdrop.querySelector('[data-modal-cancel]');
      const confirmBtn = backdrop.querySelector('[data-modal-confirm]');
      input.focus();

      const close = (result) => {
        document.removeEventListener('keydown', onKey);
        document.body.classList.remove('dialog-open');
        backdrop.remove();
        if (prevFocus && typeof prevFocus.focus === 'function') prevFocus.focus();
        resolve(result);
      };

      const onKey = (e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          close(null);
        }
      };
      document.addEventListener('keydown', onKey);

      input.addEventListener('input', () => {
        countEl.textContent = `${input.value.length} / 300`;
      });
      if (closeBtn) closeBtn.addEventListener('click', () => close(null));
      keepBtn.addEventListener('click', () => close(null));
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) close(null);
      });
      confirmBtn.addEventListener('click', () => {
        confirmBtn.disabled = true;
        keepBtn.disabled = true;
        close(input.value.trim());
      });
    });
  }

  bookingListEl.addEventListener('click', async (e) => {
    const moreBtn = e.target.closest('[data-action="load-more-bookings"]');
    if (moreBtn) {
      if (bookingState.loadingMore) return;
      bookingState.loadingMore = true;
      moreBtn.disabled = true;
      moreBtn.textContent = 'Đang tải…';
      try {
        const nextPage = bookingState.page + 1;
        const res = await BookingService.list({ scope: 'all', page: nextPage, limit: 20 });
        bookingState.items = bookingState.items.concat(res.items || []);
        bookingState.page = nextPage;
        bookingState.total = (res.meta && res.meta.total) ?? bookingState.total;
        renderBookings();
      } catch (err) {
        Toast.show({ title: 'Chưa tải thêm được', message: err.message || 'Không tải thêm được lịch hẹn.', type: 'danger' });
        moreBtn.disabled = false;
        moreBtn.textContent = 'Tải thêm lịch hẹn';
      } finally {
        bookingState.loadingMore = false;
      }
      return;
    }

    const openReviewBtn = e.target.closest('[data-action="open-review"]');
    if (openReviewBtn) {
      reviewFormState = {
        bookingId: openReviewBtn.dataset.bookingId,
        rating: 0,
        comment: '',
        busy: false,
        error: '',
        fieldErrors: {},
      };
      renderBookings();
      return;
    }

    const cancelReviewBtn = e.target.closest('[data-action="cancel-review"]');
    if (cancelReviewBtn) {
      reviewFormState.bookingId = null;
      renderBookings();
      return;
    }

    const submitReviewBtn = e.target.closest('[data-action="submit-review"]');
    if (submitReviewBtn) {
      const bookingId = submitReviewBtn.dataset.bookingId;
      if (reviewFormState.busy || !reviewFormState.rating) return;
      reviewFormState.busy = true;
      reviewFormState.error = '';
      reviewFormState.fieldErrors = {};
      renderBookings();
      const body = { rating: reviewFormState.rating };
      const trimmed = reviewFormState.comment.trim();
      if (trimmed) body.comment = trimmed;
      try {
        const res = await ReviewService.submit(bookingId, body);
        Toast.success('Đã gửi đánh giá');
        const target = bookingState.items.find((x) => x.id === bookingId);
        if (target && res && res.review) {
          target.review = res.review;
          target.canReview = false;
        }
        reviewFormState.bookingId = null;
        renderBookings();
      } catch (err) {
        reviewFormState.busy = false;
        if (err && err.status === 422) {
          reviewFormState.fieldErrors = err.errors || {};
          reviewFormState.error = err.errors ? '' : (err.message || 'Dữ liệu không hợp lệ.');
          renderBookings();
        } else if (
          err &&
          ((err.status === 409 && ['already_reviewed', 'review_window_closed', 'not_completed', 'not_reviewable'].includes(err.code)) ||
            err.status === 404)
        ) {
          Toast.error(err.message || 'Không thể đánh giá lịch hẹn này.');
          reviewFormState.bookingId = null;
          loadAll();
        } else {
          reviewFormState.error = (err && err.message) || 'Không thể gửi đánh giá.';
          renderBookings();
        }
      }
      return;
    }

    const btn = e.target.closest('[data-cancel-booking]');
    if (!btn) return;
    const reason = await openCancelModal(btn.dataset.cancelBooking);
    if (reason === null) return;
    btn.disabled = true;
    try {
      await BookingService.cancel(btn.dataset.cancelBooking, reason);
      Toast.show({ title: 'Đã hủy lịch hẹn', message: 'Lịch hẹn đã được đánh dấu là đã hủy.', type: 'success' });
      loadAll();
    } catch (err) {
      Toast.show({ title: 'Chưa hủy được lịch', message: err.message, type: 'danger' });
      loadAll();
    }
  });

  bookingListEl.addEventListener('change', (e) => {
    if (!e.target.matches('.rating-picker-input')) return;
    reviewFormState.rating = Number(e.target.value) || 0;
    if (reviewFormState.fieldErrors && reviewFormState.fieldErrors.rating) {
      delete reviewFormState.fieldErrors.rating;
    }
    renderBookings();
  });

  bookingListEl.addEventListener('input', (e) => {
    const id = e.target.dataset && e.target.dataset.reviewComment;
    if (!id) return;
    reviewFormState.comment = e.target.value;
    const countEl = document.getElementById(`reviewCommentCount-${id}`);
    if (countEl) countEl.textContent = `${reviewFormState.comment.length}/500`;
  });

  /* ---------- Load ---------- */
  function loadBookings() {
    return Panel.load(bookingListEl, async () => {
      const res = await BookingService.list({ scope: 'all', page: 1, limit: 20 });
      bookingState = { items: res.items || [], page: 1, total: (res.meta && res.meta.total) ?? 0, loadingMore: false };
      return res;
    }, renderBookings, { loading: 'Đang tải lịch hẹn…' });
  }

  function loadToday() {
    return Panel.load(todayEl, () => DashboardService.customer(), renderToday, { loading: 'Đang tổng hợp…' });
  }

  function loadAll() {
    // Pets load first so the bookings empty state knows whether the owner has any.
    Panel.load(petListEl, () => PetService.list(), renderPets, { loading: 'Đang tải hồ sơ thú cưng…' })
      .then(() => loadBookings());
    loadToday();
  }

  loadAll();
});
