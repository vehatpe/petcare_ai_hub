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
      ? `<div class="today-fact nvis-fact"><h2 class="today-label">Lịch tái khám</h2><ul class="nvis-list">${nextVisits.map((nv) => `<li><a class="nvis-link" href="booking.html?pet=${encodeURIComponent(nv.petId)}">Tái khám: ${esc(nv.petName)} — ${esc(Fmt.dateShort(nv.date))}</a></li>`).join('')}</ul></div>`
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

  const ETA_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

  /**
   * SLOT-C: giờ dự kiến có mặt (ƯỚC TÍNH, máy chủ tính khi đọc). Giờ hẹn chính thức vẫn là mốc khung.
   * Chỉ hiện khi máy chủ trả `etaTime` hợp lệ và lịch còn hiệu lực (không hiện cho lịch đã hủy/vắng/hoàn tất; lưu trú không có ETA).
   */
  function etaNote(b) {
    if (!(b.status === 'pending' || b.status === 'confirmed')) return '';
    if (typeof b.etaTime !== 'string' || !ETA_RE.test(b.etaTime)) return '';
    return b.etaTime === b.time
      ? '<p class="booking-meta">Đến đúng giờ khung</p>'
      : `<p class="booking-meta">Khung ${esc(b.time)} · dự kiến có mặt ~${esc(b.etaTime)} (ước tính)</p>`;
  }

  function bookingItem(b, noReveal) {
    const skipReveal = noReveal === undefined ? bookingsRevealed : noReveal;
    const d = Fmt.parseDate(b.date);
    const status = BookingService.STATUS[b.status] || BookingService.STATUS.pending;
    const cancelled = b.status === 'cancelled';
    const day = d ? String(d.getDate()).padStart(2, '0') : '--';
    const month = d ? `Th${d.getMonth() + 1}` : '';

    let cancelNote = '';
    if (cancelled) {
      if (b.cancelledBy === 'system' && /xác nhận/.test(b.cancelReason || 'xác nhận')) {
        // R3: hệ thống tự hủy vì cơ sở chưa xác nhận kịp (lý do cố định, không in thêm).
        cancelNote = '<p class="booking-meta">Tự hủy: quá hạn xác nhận</p>';
      } else {
        const byLabel = b.cancelledBy === 'provider' ? 'Cơ sở đã hủy' : b.cancelledBy === 'system' ? 'Hệ thống hủy' : 'Bạn đã hủy';
        cancelNote = `<p class="booking-meta">${esc(byLabel)}${b.cancelReason ? `: ${esc(b.cancelReason)}` : ''}</p>`;
      }
    }

    // R3: hạn cơ sở phải xác nhận (máy chủ tính, chỉ có khi lịch còn `pending`).
    const expiresText = b.status === 'pending' && b.expiresAt ? Fmt.dateTime(b.expiresAt).replace(/\/\d{4}/, '') : '';
    const expiryNote = expiresText
      ? `<p class="booking-meta">Cơ sở cần xác nhận trước ${esc(expiresText)}</p>`
      : '';

    const sampleNote = b.providerIsSample
      ? '<p class="booking-meta">Cơ sở minh họa — lịch chỉ để trải nghiệm, không được xác nhận</p>'
      : '';

    const transferredNote = b.transferredFrom
      ? `<p class="booking-meta">${b.transferredFrom.providerId===b.providerId?'Đã đổi ngày giờ':'Đã chuyển từ '+esc(b.transferredFrom.providerName || 'cơ sở khác')}</p>`
      : '';

    const prefVetNote = b.preferredVet && !b.vet
      ? `<p class="booking-meta">Bác sĩ đề nghị: ${esc(b.preferredVet.fullName || 'Không rõ tên')}</p>`
      : '';

    // R1: chỉ hiện khi máy chủ báo thật sự đang chờ bác sĩ (đã xác nhận + dịch vụ y tế + chưa gắn bác sĩ).
    const awaitingVetNote = b.awaitingVet
      ? '<p class="booking-meta">Cơ sở đang sắp xếp bác sĩ cho lịch này.</p>'
      : '';
    const suspendedNote = b.facilitySuspended && (b.status === 'pending' || b.status === 'confirmed')
      ? '<p class="booking-meta">Cơ sở tạm ngừng hoạt động — bạn có thể hủy lịch này.</p>'
      : '';

    let actionHtml = '';
    if (b.status === 'pending' || (b.status === 'confirmed' && (b.facilitySuspended || (canCancelConfirmed(b) && !b.cancelWindowClosed)))) {
      actionHtml = `<button type="button" class="btn btn-ghost btn-sm" data-cancel-booking="${esc(b.id)}">Hủy lịch</button>`;
    } else if (b.status === 'confirmed') {
      actionHtml = '<span class="booking-meta">Lịch sát giờ hẹn, vui lòng liên hệ cơ sở</span>'
        + window.BookingTransferPanel.callHtml(b.provider && b.provider.phone); // R4: số công khai của cơ sở
    }
    if (b.status === 'pending' || b.status === 'confirmed') {
      actionHtml += transferPanel.button(b); // khả năng chuyển do máy chủ quyết khi khách bấm
    }
    if (b.status === 'completed' && !b.review && b.canReview && reviewFormState.bookingId !== b.id) {
      actionHtml = `<button type="button" class="btn btn-primary btn-sm" data-action="open-review" data-booking-id="${esc(b.id)}">Đánh giá dịch vụ</button>`;
    }

    if (b.checkedInAt && b.status === 'confirmed') actionHtml = '<span class="badge badge-warning">Đã đến · Đang thực hiện</span>';
    if (b.proposal && !b.checkedInAt) {
      actionHtml += `<span class="booking-meta">Cơ sở đề xuất đổi sang ${esc(b.proposal.time)} ngày ${esc(Fmt.dateLong(b.proposal.date))}: ${esc(b.proposal.reason)}</span>
        <button type="button" class="btn btn-primary btn-sm" data-care="accept-proposal" data-id="${esc(b.proposal.id)}">Đồng ý</button>
        <button type="button" class="btn btn-outline btn-sm" data-care="decline-proposal" data-id="${esc(b.proposal.id)}">Từ chối và hủy</button>`;
    }
    if (b.status === 'no_show') actionHtml += `<button type="button" class="btn btn-ghost btn-sm" data-care="complain-no_show" data-id="${esc(b.id)}">Khiếu nại vắng mặt</button>`;
    if (b.status === 'completed') actionHtml += `<button type="button" class="btn btn-ghost btn-sm" data-care="complain-charge" data-id="${esc(b.id)}">Khiếu nại phí</button>`;
    actionHtml += `<button type="button" class="btn btn-outline btn-sm" data-booking-payments="${esc(b.id)}">Thanh toán</button>`;
    if (b.status === 'confirmed' || b.status === 'completed') {
      actionHtml += `<button type="button" class="btn btn-outline btn-sm" data-booking-records="${esc(b.id)}">Hồ sơ khám</button>`;
    }

    return `
      <li class="booking-item${cancelled ? ' is-cancelled' : ''}" data-booking-id="${esc(b.id)}"${skipReveal ? ' data-no-reveal' : ''}>
        <div class="booking-date" aria-hidden="true"><strong>${day}</strong><span>${month}</span></div>
        <div>
          <p class="booking-title">${esc(b.serviceName)}</p>
          <p class="booking-meta">${esc(b.petName)} · ${esc(Fmt.dateLong(b.date))} lúc ${esc(b.time)}</p>
          ${etaNote(b)}
          ${b.checkoutDate?`<p class="booking-meta">Trả thú cưng: ${esc(Fmt.dateLong(b.checkoutDate))} · Tổng: ${esc(Fmt.vnd(b.priceVnd))}</p>`:''}
          ${b.stayHours?`<p class="booking-meta">Lưu trú trong ngày: ${esc(String(b.stayHours))} giờ · Tổng: ${esc(Fmt.vnd(b.priceVnd))}</p>`:''}
          <p class="booking-meta">${esc(b.providerName)}</p>
          ${transferredNote}
          ${prefVetNote}
          ${awaitingVetNote}
          ${suspendedNote}
          ${expiryNote}
          ${sampleNote}
          ${cancelNote}
          <div class="booking-foot">
            <span class="badge ${status.badge}">${esc(status.label)}</span>
            <span class="booking-code">Mã ${esc(b.code || b.id)}</span>
            ${actionHtml}
          </div>
          <div data-xfer-host="${esc(b.id)}">${transferPanel.section(b)}</div>
          ${renderReviewSection(b)}
        </div>
      </li>`;
  }

  let bookingState = { items: [], page: 1, total: 0, loadingMore: false };
  // Hiệu ứng hiện dần (stagger) chỉ chạy ở lần dựng danh sách đầu tiên; mọi lần dựng/vá sau đó gắn data-no-reveal.
  let bookingsRevealed = false;

  /* ---------- Chuyển chi nhánh (bảng nội tuyến; luật do máy chủ quyết) ---------- */
  const transferPanel = window.BookingTransferPanel.create({
    listEl: bookingListEl,
    getItems: () => bookingState.items,
    // Thay item bằng DTO máy chủ trả, giữ nguyên vị trí và số trang đã tải.
    replaceItem: (dto) => {
      const i = bookingState.items.findIndex((x) => x.id === dto.id);
      if (i >= 0) bookingState.items[i] = dto;
    },
    // Mở/đóng/đổi lựa chọn trong bảng: chỉ vá PHẦN BẢNG của thẻ đó (không dựng lại thẻ, không dựng lại danh sách).
    rerender: (ids) => patchTransferPanels(ids),
    // Chuyển thành công: thay đúng thẻ của lịch đó.
    patchItem: (id) => { patchBookingItem(id); },
    reloadList: () => loadBookings(),
    // "Lịch hẹn tiếp theo" ở dải đầu trang có thể vừa đổi cơ sở/dịch vụ/giờ (làm mới êm, giữ nội dung cũ khi tải).
    onTransferred: () => refreshToday()
  });

  /* ---------- Vá từng thẻ lịch (khóa data-booking-id) ---------- */
  function findBookingLi(id) {
    if (typeof bookingListEl.querySelectorAll !== 'function') return null;
    const nodes = bookingListEl.querySelectorAll('li[data-booking-id]');
    for (const n of nodes) if (n.getAttribute('data-booking-id') === String(id)) return n;
    return null;
  }

  const findBookingItem = (id) => bookingState.items.find((x) => String(x.id) === String(id)) || null;

  /** Thay đúng thẻ `id` bằng bản mới; không tìm thấy thẻ trong DOM → dựng lại danh sách (đường lùi an toàn). */
  function patchBookingItem(id) {
    const b = findBookingItem(id);
    const li = findBookingLi(id);
    if (!b || !li) { renderBookings(); return false; }
    const tpl = document.createElement('template');
    tpl.innerHTML = bookingItem(b, true).trim();
    const next = tpl.content && tpl.content.firstElementChild;
    if (!next) { renderBookings(); return false; }
    li.replaceWith(next);
    return true;
  }

  /** Chỉ chạm vào phần bảng chuyển chi nhánh (và nút mở) của các thẻ trong `ids`. */
  function patchTransferPanels(ids) {
    const list = (Array.isArray(ids) ? ids : [ids]).filter(Boolean);
    for (const id of list) {
      const b = findBookingItem(id);
      const li = findBookingLi(id);
      const host = li && typeof li.querySelector === 'function' ? li.querySelector('[data-xfer-host]') : null;
      if (!b || !li || !host) { renderBookings(); return; }
      host.innerHTML = transferPanel.section(b);
      const openBtn = li.querySelector('[data-action="xfer-open"]');
      if (openBtn) openBtn.hidden = transferPanel.isOpenFor(id);
      const rescheduleBtn=li.querySelector('[data-action="xfer-reschedule"]');
      if (rescheduleBtn) rescheduleBtn.hidden=transferPanel.isOpenFor(id);
    }
  }

  /** Trả focus sau khi vá thẻ: tìm lại nút theo selector; không còn thì focus chính thẻ (tabindex -1). */
  function focusCard(id, selector) {
    const li = findBookingLi(id);
    if (!li) return;
    let target = null;
    if (selector && typeof li.querySelector === 'function') target = li.querySelector(selector);
    if (!target) { li.setAttribute('tabindex', '-1'); target = li; }
    if (typeof target.focus === 'function') target.focus({ preventScroll: true });
  }

  /** Giữ nguyên vị trí cuộn quanh một lần cập nhật DOM (CSS bật scroll-behavior: smooth nên dùng 'instant'). */
  function keepScroll(fn) {
    const y = typeof window.scrollY === 'number' ? window.scrollY : null;
    const out = fn();
    if (y !== null && window.scrollY !== y && typeof window.scrollTo === 'function') {
      window.scrollTo({ left: 0, top: y, behavior: 'instant' });
    }
    return out;
  }

  /** Gộp phản hồi của máy chủ (hoặc thay đổi cục bộ) vào item đang giữ. */
  function applyBookingUpdate(id, dto, localFallback) {
    const i = bookingState.items.findIndex((x) => String(x.id) === String(id));
    if (i < 0) return;
    const old = bookingState.items[i];
    bookingState.items[i] = dto && typeof dto === 'object' && String(dto.id) === String(id)
      ? Object.assign({}, old, dto)
      : Object.assign({}, old, localFallback);
  }

  /** Tải lại trang đầu của danh sách mà KHÔNG xóa nội dung đang hiển thị (không chớp), giữ vị trí cuộn. */
  async function refreshBookings() {
    try {
      const res = await BookingService.list({ scope: 'all', page: 1, limit: 20 });
      bookingState = { items: res.items || [], page: 1, total: (res.meta && res.meta.total) ?? 0, loadingMore: false };
      keepScroll(() => renderBookings());
    } catch (err) {
      Toast.show({ title: 'Chưa làm mới được danh sách', message: (err && err.message) || 'Vui lòng thử lại.', type: 'danger' });
    }
  }

  /** "Lịch hẹn tiếp theo": giữ nội dung cũ trong lúc tải lại (không xóa rồi hiện "Đang tổng hợp…"). */
  async function refreshToday() {
    try {
      renderToday(await DashboardService.customer());
    } catch (_) { /* giữ nội dung cũ; lần tải sau sẽ cập nhật */ }
  }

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
    bookingListEl.innerHTML = `<ul class="booking-list" data-reveal-group>${list.map((b) => bookingItem(b)).join('')}</ul><div data-bookings-more>${moreMarkup()}</div>`;
    bookingsRevealed = true;
  }

  function moreMarkup() {
    const list = bookingState.items;
    return list.length < bookingState.total
      ? `<div class="pager"><span class="pager-info">Đã hiển thị ${esc(String(list.length))} / ${esc(String(bookingState.total))}</span><button type="button" class="btn btn-outline btn-sm" data-action="load-more-bookings">Tải thêm lịch hẹn</button></div>`
      : '';
  }

  /** "Tải thêm": nối thêm thẻ mới vào danh sách đang có (các thẻ cũ đứng yên, không chạy lại hiệu ứng). */
  function appendBookings(fresh) {
    const ul = typeof bookingListEl.querySelector === 'function' ? bookingListEl.querySelector('ul.booking-list') : null;
    const more = typeof bookingListEl.querySelector === 'function' ? bookingListEl.querySelector('[data-bookings-more]') : null;
    if (!ul || !more || typeof ul.insertAdjacentHTML !== 'function') { renderBookings(); return; }
    ul.insertAdjacentHTML('beforeend', fresh.map((b) => bookingItem(b, true)).join(''));
    more.innerHTML = moreMarkup();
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
    const payBtn = e.target.closest('[data-booking-payments]');
    if (payBtn) { window.BookingDocs.openPayments(payBtn.dataset.bookingPayments, 'customer'); return; }
    const recordsBtn = e.target.closest('[data-booking-records]');
    if (recordsBtn) { window.BookingDocs.openRecords(recordsBtn.dataset.bookingRecords); return; }
    const moreBtn = e.target.closest('[data-action="load-more-bookings"]');
    if (moreBtn) {
      if (bookingState.loadingMore) return;
      bookingState.loadingMore = true;
      moreBtn.disabled = true;
      moreBtn.textContent = 'Đang tải…';
      try {
        const nextPage = bookingState.page + 1;
        const res = await BookingService.list({ scope: 'all', page: nextPage, limit: 20 });
        const fresh = res.items || [];
        bookingState.items = bookingState.items.concat(fresh);
        bookingState.page = nextPage;
        bookingState.total = (res.meta && res.meta.total) ?? bookingState.total;
        keepScroll(() => appendBookings(fresh));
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
      patchBookingItem(openReviewBtn.dataset.bookingId);
      return;
    }

    const cancelReviewBtn = e.target.closest('[data-action="cancel-review"]');
    if (cancelReviewBtn) {
      const cancelledId = cancelReviewBtn.dataset.bookingId || reviewFormState.bookingId;
      reviewFormState.bookingId = null;
      patchBookingItem(cancelledId);
      focusCard(cancelledId, '[data-action="open-review"]');
      return;
    }

    const submitReviewBtn = e.target.closest('[data-action="submit-review"]');
    if (submitReviewBtn) {
      const bookingId = submitReviewBtn.dataset.bookingId;
      if (reviewFormState.busy || !reviewFormState.rating) return;
      reviewFormState.busy = true;
      reviewFormState.error = '';
      reviewFormState.fieldErrors = {};
      patchBookingItem(bookingId);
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
        patchBookingItem(bookingId);
      } catch (err) {
        reviewFormState.busy = false;
        if (err && err.status === 422) {
          reviewFormState.fieldErrors = err.errors || {};
          reviewFormState.error = err.errors ? '' : (err.message || 'Dữ liệu không hợp lệ.');
          patchBookingItem(bookingId);
        } else if (
          err &&
          ((err.status === 409 && ['already_reviewed', 'review_window_closed', 'not_completed', 'not_reviewable'].includes(err.code)) ||
            err.status === 404)
        ) {
          Toast.error(err.message || 'Không thể đánh giá lịch hẹn này.');
          reviewFormState.bookingId = null;
          refreshBookings();
        } else {
          reviewFormState.error = (err && err.message) || 'Không thể gửi đánh giá.';
          patchBookingItem(bookingId);
        }
      }
      return;
    }

    const btn = e.target.closest('[data-cancel-booking]');
    if (!btn) return;
    const cancelId = btn.dataset.cancelBooking;
    const reason = await openCancelModal(cancelId);
    if (reason === null) return;
    btn.disabled = true;
    try {
      const dto = await BookingService.cancel(cancelId, reason);
      Toast.show({ title: 'Đã hủy lịch hẹn', message: 'Lịch hẹn đã được đánh dấu là đã hủy.', type: 'success' });
      applyBookingUpdate(cancelId, dto, { status: 'cancelled', cancelledBy: 'customer', cancelReason: reason || null });
      transferPanel.dismiss(cancelId);
      patchBookingItem(cancelId);
      focusCard(cancelId, null); // nút "Hủy lịch" không còn: đưa focus về chính thẻ
      refreshToday();
    } catch (err) {
      Toast.show({ title: 'Chưa hủy được lịch', message: err.message, type: 'danger' });
      if (err && err.status === 409 && err.code === 'cancel_window') {
        // R4: máy chủ quyết lịch đã sát giờ: hiện dòng "sát giờ" kèm nút gọi cơ sở trên chính thẻ (số từ envelope lỗi).
        const item = bookingState.items.find((x) => x.id === cancelId);
        if (item) {
          item.cancelWindowClosed = true;
          const phone = err.data && typeof err.data.providerPhone === 'string' ? err.data.providerPhone : null;
          if (phone) item.provider = { ...(item.provider || {}), phone };
          patchBookingItem(cancelId);
        }
        return;
      }
      refreshBookings(); // trạng thái có thể đã đổi ở nơi khác: làm mới êm, không xóa danh sách
    }
  });

  bookingListEl.addEventListener('change', (e) => {
    if (!e.target.matches('.rating-picker-input')) return;
    reviewFormState.rating = Number(e.target.value) || 0;
    if (reviewFormState.fieldErrors && reviewFormState.fieldErrors.rating) {
      delete reviewFormState.fieldErrors.rating;
    }
    if (reviewFormState.bookingId) patchBookingItem(reviewFormState.bookingId);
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
