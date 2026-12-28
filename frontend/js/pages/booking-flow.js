/**
 * PetCare AI Hub - Interactive 4-step booking wizard
 *
 * Requires a signed-in owner. Pets, services, slots and bookings all come from the API;
 * capacity and clash checks are decided by the server (409 -> shown to the user).
 * Query params: ?pet=<id> ?service=<id> ?provider=<id>
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const gateEl = document.getElementById('bookingGate');
  const appEl = document.getElementById('bookingApp');
  const user = AuthService.currentUser();

  /* ---------- Gate: guests and non-owners cannot book ---------- */
  if (!user || user.role !== 'customer') {
    gateEl.innerHTML = AuthGate.panelHtml(user
      ? { title: 'Chỉ chủ nuôi mới đặt lịch được', text: 'Tài khoản hiện tại không phải tài khoản chủ nuôi. Hãy đăng nhập bằng tài khoản chủ nuôi để đặt lịch cho thú cưng.', next: null, forStaff: true }
      : { title: 'Đăng nhập để đặt lịch', text: 'Lịch hẹn gắn với hồ sơ thú cưng của bạn. Đăng nhập hoặc tạo tài khoản miễn phí, khai báo bé cưng rồi đặt lịch trong 4 bước.', next: AuthService.currentAsNext(), forStaff: false });
    gateEl.hidden = false;
    return;
  }
  appEl.hidden = false;

  const esc = Fmt.esc;
  const params = new URLSearchParams(window.location.search);
  let pets = [];
  let petPhotoFallbackBound = false;
  let services = [];
  let providerFilter = params.get('provider') || null;
  const serviceById = (id) => services.find((x) => x.id === id) || null;
  const petById = (id) => pets.find((x) => x.id === id) || null;
  let slots = [];          // [{time, available}] for state.serviceId + state.date
  let slotsState = 'idle'; // idle | loading | error | ready
  let slotsToken = 0;      // ignore out-of-order responses
  let vets = [];           // [{vetId, fullName, slots:[{time, available, reason}]}] for state.serviceId + state.date
  let vetsState = 'idle';  // idle | ready | error (a failed or empty list simply hides the optional vet choice)
  let vetsToken = 0;       // ignore out-of-order responses
  let healthToken = 0;     // ignore out-of-order vaccination summary responses
  const requiresHealthScreening = (service) => Boolean(service && (service.category === 'grooming' || service.category === 'hotel'));

  const state = { step: 1, petId: null, serviceId: null, vetId: null, date: Fmt.todayIso(), checkoutDate: '', stayHours: 1, time: null, notes: '', healthDeclaration: false, healthNotes: '' };

  const stepperItems = document.querySelectorAll('.stepper-item');
  const panes = document.querySelectorAll('.wizard-step-pane');
  const btnNext = document.getElementById('bookingNextBtn');
  const btnPrev = document.getElementById('bookingPrevBtn');
  const msg = document.getElementById('wizardMessage');
  const card = document.getElementById('bookingWizardCard');

  const NEXT_LABEL = {
    1: 'Tiếp tục: Chọn dịch vụ →',
    2: 'Tiếp tục: Chọn ngày giờ →',
    3: 'Tiếp tục: Xem lại →',
    4: 'Gửi yêu cầu đặt lịch'
  };

  /* ---------- Step 1: pets ---------- */
  function renderPets() {
    const wrap = document.getElementById('petChoices');
    if (!pets.length) {
      wrap.innerHTML = `
        <div class="empty-state">
          <h3>Bạn chưa có hồ sơ thú cưng</h3>
          <p>Hãy khai báo thông tin cơ bản của bé trước khi đặt lịch. Chỉ mất khoảng một phút.</p>
          <a class="btn btn-primary" href="pet-profile.html?next=booking.html">Thêm thú cưng</a>
        </div>`;
      btnNext.hidden = true;
      return;
    }

    const preset = params.get('pet');
    if (pets.some((p) => p.id === preset)) state.petId = preset;
    else if (pets.length === 1) state.petId = pets[0].id;

    wrap.innerHTML = `<div class="selection-cards-grid" role="radiogroup" aria-label="Chọn thú cưng">${pets.map((p) => `
      <label class="selectable-item-card${p.id === state.petId ? ' selected' : ''}">
        <input type="radio" name="pet" value="${esc(p.id)}"${p.id === state.petId ? ' checked' : ''}>
        <span class="pet-pick-head">
          <span class="pet-avatar pet-avatar-sm" data-pet-initial="${esc(p.name.charAt(0).toUpperCase())}" aria-hidden="true">${p.photo ? `<img src="${esc(p.photo)}" alt="">` : esc(p.name.charAt(0).toUpperCase())}</span>
          <span>
            <strong class="pick-title">${esc(p.name)}</strong>
            <span class="pick-sub">${esc(PetService.summary(p))}</span>
          </span>
        </span>
        ${p.conditions ? '<span class="badge badge-warning pick-flag">Có lưu ý sức khỏe</span>' : ''}
      </label>`).join('')}
      <a class="selectable-item-card pet-pick-add" href="pet-profile.html?next=booking.html">+ Thêm thú cưng khác</a>
    </div>`;
    if (!petPhotoFallbackBound) {
      petPhotoFallbackBound = true;
      wrap.addEventListener('error', (e) => {
        const img = e.target;
        if (!img || img.tagName !== 'IMG') return;
        const box = img.closest('.pet-avatar');
        if (box) box.textContent = box.getAttribute('data-pet-initial') || '?';
      }, true);
    }
  }

  /* ---------- Step 2: services ---------- */
  function renderServices() {
    document.getElementById('serviceLead').textContent = Catalog.sampleNotice(services);

    const note = document.getElementById('providerFilterNote');
    let list = services;
    if (providerFilter) {
      list = list.filter((x) => x.providerId === providerFilter);
      if (list.length) {
        note.innerHTML = `Đang hiển thị dịch vụ của <strong>${esc(list[0].providerName)}</strong>. <a href="booking.html">Xem tất cả dịch vụ</a>`;
        note.hidden = false;
      } else {
        providerFilter = null; // unknown provider id: show everything
        list = services;
      }
    }

    const preset = params.get('service');
    if (!state.serviceId && list.some((x) => x.id === preset)) state.serviceId = preset;

    const wrap = document.getElementById('serviceChoices');
    if (!list.length) {
      wrap.innerHTML = '<div class="empty-state"><h3>Chưa có dịch vụ nào</h3><p>Danh mục dịch vụ hiện đang trống. Vui lòng quay lại sau.</p></div>';
      return;
    }
    const badge = { medical: 'badge-lime', grooming: 'badge-mint', hotel: 'badge-cream' };
    wrap.innerHTML = list.map((x) => `
      <label class="selectable-item-card${x.id === state.serviceId ? ' selected' : ''}">
        <input type="radio" name="service" value="${esc(x.id)}"${x.id === state.serviceId ? ' checked' : ''}>
        <span class="badge ${badge[x.category] || 'badge-mint'} pick-badge">${esc(x.categoryLabel)}</span>
        <strong class="pick-title">${esc(x.name)}</strong>
        <span class="pick-sub">${esc(Catalog.providerLabel(x))}</span>
        <span class="pick-price">${esc(Fmt.vnd(x.priceVnd))} <small>/ ${esc(x.unit)}</small></span>
      </label>`).join('');
  }

  /* ---------- Step 3: date & time ---------- */
  const dateInput = document.getElementById('bookingDateInput');
  dateInput.min = Fmt.todayIso();
  dateInput.max = new Date(Date.parse(Fmt.todayIso() + 'T00:00:00Z') + 90 * 86400000).toISOString().slice(0, 10);
  dateInput.value = state.date;
  const checkoutInput = document.getElementById('checkoutDateInput');
  const checkoutWrap = document.getElementById('checkoutDateWrap');
  const stayHoursWrap = document.getElementById('stayHoursWrap');
  const stayHoursInput = document.getElementById('stayHoursInput');
  const stayHoursHint = document.getElementById('stayHoursHint');
  const timeSlotsLegend = document.getElementById('timeSlotsLegend');
  const HOURLY_UNIT_RE = /(?:^|[\s/(-])(?:giờ|gio|hour|hr|h)(?:$|[\s/)-])/i;
  const isAnyHotel = () => serviceById(state.serviceId)?.category === 'hotel';
  const isHourlyHotel = () => isAnyHotel() && HOURLY_UNIT_RE.test(String(serviceById(state.serviceId)?.unit || '').trim());
  const isOvernightHotel = () => isAnyHotel() && !isHourlyHotel();
  const plusDays = (date, n) => date ? new Date(Date.parse(date + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10) : '';
  const nights = () => (Date.parse(state.checkoutDate + 'T00:00:00Z') - Date.parse(state.date + 'T00:00:00Z')) / 86400000;
  const stayValid = () => Number.isInteger(nights()) && nights() >= 1 && nights() <= 30;
  const stayHoursValid = () => Number.isInteger(Number(state.stayHours)) && Number(state.stayHours) >= 1 && Number(state.stayHours) <= 12;
  function hourlyEndTime(time, hours) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time || ''));
    const h = Number(hours);
    if (!m || !Number.isInteger(h) || h < 1 || h > 12) return null;
    const total = Number(m[1]) * 60 + Number(m[2]) + h * 60;
    if (total >= 24 * 60) return null;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }
  function updateCheckout() {
    const anyHotel = isAnyHotel();
    const overnight = isOvernightHotel();
    const hourly = isHourlyHotel();
    if (timeSlotsLegend) timeSlotsLegend.textContent = anyHotel ? 'Khung giờ đến' : 'Khung giờ';
    if (checkoutWrap) checkoutWrap.hidden = !overnight;
    if (stayHoursWrap) stayHoursWrap.hidden = !hourly;
    if (!overnight) state.checkoutDate = '';
    if (overnight && state.date) {
      if (!stayValid()) state.checkoutDate = plusDays(state.date, 1);
      if (checkoutInput) { checkoutInput.min = plusDays(state.date, 1); checkoutInput.max = plusDays(state.date, 30); checkoutInput.value = state.checkoutDate; }
    }
    if (hourly) {
      if (!stayHoursValid()) state.stayHours = 1;
      if (stayHoursInput) stayHoursInput.value = String(state.stayHours);
      const svc = serviceById(state.serviceId);
      const end = state.time ? hourlyEndTime(state.time, state.stayHours) : null;
      if (stayHoursHint) {
        stayHoursHint.textContent = end && svc
          ? `Dự kiến đón lúc ${end} (${state.stayHours} giờ) · Tạm tính: ${Fmt.vnd(svc.priceVnd * state.stayHours)}.`
          : 'Lưu trú theo giờ trong ngày (1–12 giờ). Giá tính theo số giờ gửi.';
      }
    }
  }


  // SLOT-0: nhãn khung = giờ mở khung; nhóm Sáng/Chiều nằm ở tiêu đề nhóm (lưới 6 khung × 90 phút từ config/time-slots.js).
  const TimeSlots = window.TimeSlots;
  const slotLabel = (t) => String(t);
  function groupedSlotsHtml(list, renderChip) {
    let html = '';
    let lastPeriod = '';
    list.forEach((t) => {
      const period = TimeSlots.periodOf(t.time);
      if (period !== lastPeriod) {
        html += `<p class="slot-group-title">${esc(TimeSlots.periodLabel(t.time))}</p>`;
        lastPeriod = period;
      }
      html += renderChip(t);
    });
    return html;
  }

  const slotsEl = document.getElementById('timeSlots');

  const SLOT_REASON_LABELS = {
    past: 'đã qua giờ',
    full: 'Hết chỗ',
    closed: 'cơ sở không nhận lịch',
    day_off: 'cơ sở nghỉ',
    stay_overflow: 'vượt quá cuối ngày'
  };

  // Khi khách chọn một bác sĩ: nhãn theo `reason` do máy chủ trả (không tự suy luật ở client).
  const VET_SLOT_REASON_LABELS = {
    past: 'đã qua giờ',
    full: 'Hết chỗ',
    closed: 'cơ sở không nhận lịch',
    day_off: 'cơ sở nghỉ',
    stay_overflow: 'vượt quá cuối ngày',
    vet_off: 'Bác sĩ không làm việc',
    vet_busy: 'Bác sĩ đã có lịch'
  };

  const selectedVet = () => (state.vetId ? vets.find((v) => v.vetId === state.vetId) || null : null);

  /** Khung giờ đang hiển thị: của bác sĩ đã chọn, hoặc của cơ sở (Để cơ sở sắp xếp). */
  function currentSlots() {
    const v = selectedVet();
    return v ? (v.slots || []) : slots;
  }

  // SLOT-C: thời lượng dịch vụ đang chọn (phút) và số phút còn lại của khung (chỉ khi máy chủ trả; lưu trú không có).
  const isMinutes = (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0;
  function serviceDuration() {
    const s = serviceById(state.serviceId);
    const n = s ? Number(s.durationMinutes) : NaN;
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /**
   * Khung còn nhận được dịch vụ đang chọn? Máy chủ quyết (`available`); phía khách chỉ chặn thêm khi số phút còn lại
   * RÕ RÀNG nhỏ hơn thời lượng dịch vụ (không tự suy diễn khi máy chủ không trả `remainingMinutes`).
   */
  function slotOpen(t) {
    if (!t.available) return false;
    const need = serviceDuration();
    return !(isMinutes(t.remainingMinutes) && need !== null && t.remainingMinutes < need);
  }

  function slotNoteText(t) {
    if (slotOpen(t)) return '';
    if (t.available) return SLOT_REASON_LABELS.full; // còn khung nhưng không đủ phút cho dịch vụ này
    if (selectedVet()) return VET_SLOT_REASON_LABELS[t.reason] || 'kín';
    return SLOT_REASON_LABELS[t.reason] || 'kín';
  }

  /**
   * Không hiện số phút còn lại cho khách: `remainingMinutes` là ngân sách nội bộ của cả làn dịch vụ
   * (số quầy × phút/khung), không phải giờ làm việc riêng của một bác sĩ nên hiện con số thô (vd "Còn
   * ~900 phút") chỉ gây khó hiểu. Khách chỉ cần biết khung còn nhận hay đã kín (`slotNoteText`).
   */
  function slotRemainingText() {
    return '';
  }

  function getSlotsNote() {
    const found = currentSlots().find((t) => t && typeof t.note === 'string' && t.note.trim());
    return found ? found.note.trim() : '';
  }

  function noFreeSlotsMessage() {
    const note = getSlotsNote();
    const list = currentSlots();
    if (selectedVet() && list.some((t) => t.reason === 'vet_off' || t.reason === 'vet_busy')) {
      return 'Bác sĩ này không còn khung giờ trống vào ngày đã chọn. Hãy chọn ngày khác hoặc để cơ sở sắp xếp.';
    }
    if (list.every((t) => t.reason === 'day_off')) {
      return note
        ? `Cơ sở nghỉ vào ngày này (${note}). Vui lòng chọn ngày khác.`
        : 'Cơ sở nghỉ vào ngày này. Vui lòng chọn ngày khác.';
    }
    if (list.every((t) => t.reason === 'closed')) {
      return 'Cơ sở không nhận lịch vào ngày này. Vui lòng chọn ngày khác.';
    }
    return 'Ngày này đã kín chỗ hoặc đã qua giờ. Vui lòng chọn ngày khác.';
  }

  function paintSlots() {
    const vetMode = Boolean(selectedVet());
    if (!vetMode && slotsState === 'loading') { slotsEl.innerHTML = '<p class="panel-loading" role="status">Đang kiểm tra khung giờ còn trống…</p>'; return; }
    if (!vetMode && slotsState === 'error') {
      slotsEl.innerHTML = '<div class="panel-error" role="alert"><p>Không tải được khung giờ.</p><button type="button" class="btn btn-outline btn-sm" data-slots-retry>Thử lại</button></div>';
      return;
    }
    const list = currentSlots();
    if (!list.length) { slotsEl.innerHTML = '<p class="form-hint">Dịch vụ này chưa mở khung giờ cho ngày đã chọn.</p>'; return; }
    if (state.time && !list.some((t) => t.time === state.time && slotOpen(t))) {
      state.time = null;
      showMessage('Khung giờ đã chọn không còn khả dụng. Vui lòng chọn khung giờ khác.');
    }
    const anyFree = list.some((t) => slotOpen(t));
    const note = getSlotsNote();
    const noteBanner = note ? `<p class="form-alert" role="status">Ghi chú của cơ sở: ${esc(note)}</p>` : '';
    slotsEl.innerHTML = noteBanner + groupedSlotsHtml(list, (t) => {
      const open = slotOpen(t);
      const sub = open ? slotRemainingText(t) : slotNoteText(t);
      return `
      <label class="time-slot-chip${t.time === state.time ? ' selected' : ''}${open ? '' : ' is-disabled'}">
        <input type="radio" name="time" value="${esc(t.time)}" class="visually-hidden"${t.time === state.time ? ' checked' : ''}${open ? '' : ' disabled'}>
        ${esc(slotLabel(t.time))}${sub ? ` <span class="slot-note">· ${esc(sub)}</span>` : ''}
      </label>`;
    }) + (anyFree ? '' : `<p class="form-hint">${esc(noFreeSlotsMessage())}</p>`);
  }

  async function loadSlots() {
    if (!state.serviceId || !state.date) return;
    const token = ++slotsToken;
    slotsState = 'loading';
    paintSlots();
    try {
      const data = await Catalog.slots(
        state.serviceId,
        state.date,
        isOvernightHotel() && stayValid() ? state.checkoutDate : null,
        isHourlyHotel() && stayHoursValid() ? state.stayHours : null
      );
      if (token !== slotsToken) return;
      slots = data;
      slotsState = 'ready';
    } catch (err) {
      if (token !== slotsToken) return;
      slots = [];
      slotsState = 'error';
    }
    paintSlots();
  }

  slotsEl.addEventListener('click', (e) => { if (e.target.closest('[data-slots-retry]')) loadSlots(); });

  /* ---------- Step 3: optional vet choice ---------- */
  const vetWrapEl = document.getElementById('vetChoiceWrap');
  const vetBoxEl = document.getElementById('vetChoices');

  const vetChoiceVisible = () => vetsState === 'ready' && vets.length > 0;

  // Dùng chung cho cả pill (Bước 3) lẫn modal "Xem hồ sơ" — phải ở scope ngoài paintVets().
  const vetAvatarHtml = (v, size) => {
    const avatarSrc = v.avatarUrl && Api && typeof Api.assetUrl === 'function' ? Api.assetUrl(v.avatarUrl) : '';
    return avatarSrc
      ? `<img class="vprof-vet-avatar" src="${esc(avatarSrc)}" alt="" width="${size}" height="${size}">`
      : `<span class="vprof-vet-initials" aria-hidden="true">${esc(Fmt.initials(v.fullName))}</span>`;
  };

  function paintVets() {
    if (!vetWrapEl || !vetBoxEl) return;
    if (!vetChoiceVisible()) {
      vetWrapEl.hidden = true;
      vetBoxEl.innerHTML = '';
      return;
    }
    vetWrapEl.hidden = false;
    const anyOption = (checked) => `
      <label class="vet-choice-option${checked ? ' selected' : ''}">
        <input type="radio" name="preferredVet" value=""${checked ? ' checked' : ''}>
        <span>Để cơ sở sắp xếp</span>
      </label>`;
    // Pill chọn nhanh: chỉ dữ liệu có cấu trúc (tên · chuyên môn · số năm) — bio tự khai xem trong "Xem hồ sơ".
    const vetOption = (v, checked) => {
      const metaParts = [];
      if (v.specialty) metaParts.push(esc(v.specialty));
      if (v.experienceYears != null) metaParts.push(`${esc(String(v.experienceYears))} năm kinh nghiệm`);
      const metaLine = metaParts.length ? `<span class="vprof-vet-meta">${metaParts.join(' · ')}</span>` : '';
      return `
      <div class="vet-choice-row">
        <label class="vet-choice-option${checked ? ' selected' : ''}">
          <input type="radio" name="preferredVet" value="${esc(v.vetId)}"${checked ? ' checked' : ''}>
          <span class="vprof-vet-card">
            ${vetAvatarHtml(v, 36)}
            <span class="vprof-vet-info">
              <strong class="vprof-vet-name">${esc(v.fullName)}</strong>
              ${metaLine}
            </span>
          </span>
        </label>
        <button type="button" class="vprof-vet-view" data-action="view-vet" data-vet-id="${esc(v.vetId)}">Xem hồ sơ</button>
      </div>`;
    };
    vetBoxEl.innerHTML = anyOption(!state.vetId)
      + vets.map((v) => vetOption(v, v.vetId === state.vetId)).join('')
      + '<p class="form-hint vet-choice-hint">Bác sĩ bạn chọn chỉ là ưu tiên; cơ sở sẽ xác nhận lại.</p>';
  }

  /** Modal "Xem hồ sơ" (Bước 3): tách rõ dữ liệu khách quan khỏi phần bác sĩ tự khai. */
  function openVetProfileDialog(v) {
    const metaParts = [];
    if (v.specialty) metaParts.push(esc(v.specialty));
    if (v.experienceYears != null) metaParts.push(`${esc(String(v.experienceYears))} năm kinh nghiệm`);
    const metaLine = metaParts.length ? `<p class="vprof-dlg-meta">${metaParts.join(' · ')}</p>` : '';

    const facilities = Array.isArray(v.facilities) ? v.facilities : [];
    const facilitiesLine = facilities.length
      ? `<p class="vprof-dlg-row"><strong>Đang công tác tại:</strong> ${facilities.map((f) => esc(f.name)).join(', ')}</p>`
      : '';
    const completedCount = Number(v.completedCount) || 0;
    const completedLine = `<p class="vprof-dlg-row"><strong>Số ca đã hoàn tất:</strong> ${completedCount > 0 ? `${completedCount} ca` : 'Chưa có dữ liệu'}</p>`;

    const qualifications = typeof v.qualifications === 'string' ? v.qualifications.trim() : '';
    const bio = typeof v.bio === 'string' ? v.bio.trim() : '';
    const selfReported = qualifications || bio
      ? `
        <div class="vprof-dlg-section vprof-dlg-self">
          <h3>Bác sĩ tự giới thiệu</h3>
          ${qualifications ? `<p class="vprof-dlg-row"><strong>Bằng cấp / Chứng chỉ:</strong> ${esc(qualifications)}</p>` : ''}
          ${bio ? `<p class="vprof-dlg-bio">${esc(bio)}</p>` : ''}
        </div>`
      : '';

    const dlg = document.createElement('dialog');
    dlg.className = 'pc-dialog vprof-dlg';
    dlg.setAttribute('aria-labelledby', 'vprofDlgName');
    dlg.innerHTML = `
      <div class="pc-dialog-body">
        <div class="vprof-dlg-head">
          ${vetAvatarHtml(v, 56)}
          <div>
            <h2 id="vprofDlgName" class="vprof-dlg-name">${esc(v.fullName)}</h2>
            <span class="vprof-dlg-badge">Đã được duyệt hành nghề</span>
          </div>
        </div>
        ${metaLine}
        <div class="vprof-dlg-section">
          ${facilitiesLine}
          ${completedLine}
        </div>
        ${selfReported}
        <p class="form-hint vet-choice-hint">Bác sĩ bạn chọn chỉ là ưu tiên; cơ sở sẽ xác nhận lại lịch phân công chính thức.</p>
        <div class="pc-dialog-actions">
          <button type="button" class="btn btn-primary" data-act="close">Đóng</button>
        </div>
      </div>`;
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg || e.target.closest('[data-act="close"]')) dlg.close();
    });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
  }

  vetBoxEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action="view-vet"]');
    if (!btn) return;
    e.preventDefault();
    const v = vets.find((x) => x.vetId === btn.dataset.vetId);
    if (v) openVetProfileDialog(v);
  });

  async function loadVets() {
    const svc = serviceById(state.serviceId);
    if (requiresHealthScreening(svc)) { resetVets(); return; }
    if (!state.serviceId || !state.date) return;
    const token = ++vetsToken;
    let failed = false;
    let data = [];
    try {
      const res = await Catalog.vets(state.serviceId, state.date);
      data = (res && Array.isArray(res.vets)) ? res.vets : [];
    } catch (err) {
      failed = true;
    }
    if (token !== vetsToken) return;
    vets = data;
    vetsState = failed ? 'error' : 'ready';
    if (state.vetId && !selectedVet()) {
      state.vetId = null;
      if (!failed && vets.length) showMessage('Bác sĩ bạn chọn không còn trong danh sách; cơ sở sẽ sắp xếp.');
    }
    paintVets();
    paintSlots();
  }

  function resetVets() {
    vetsToken += 1;
    vets = [];
    vetsState = 'idle';
    state.vetId = null;
    paintVets();
  }

  const hscrBox = document.getElementById('healthScreeningBox');
  const hscrVaccinesEl = document.getElementById('hscrVaccines');
  const hscrOverdueEl = document.getElementById('hscrOverdueWarn');
  const healthNotesInput = document.getElementById('healthNotesInput');
  const healthNotesCount = document.getElementById('healthNotesCount');
  const healthNotesErr = document.getElementById('healthNotesError');
  const healthDeclInput = document.getElementById('healthDeclarationInput');
  const healthDeclErr = document.getElementById('healthDeclarationError');

  function setFieldError(el, msgText) {
    if (!el) return;
    el.textContent = msgText || '';
    el.hidden = !msgText;
  }

  function resetHealthScreeningState() {
    healthToken += 1;
    state.healthDeclaration = false;
    if (healthDeclInput) healthDeclInput.checked = false;
    setFieldError(healthDeclErr, '');
    setFieldError(healthNotesErr, '');
  }

  async function loadPetVaccines(petId) {
    if (!hscrVaccinesEl || !petId || typeof HealthService === 'undefined') return;
    const token = ++healthToken;
    hscrVaccinesEl.innerHTML = '<p class="hscr-muted">Đang tải thông tin tiêm chủng...</p>';
    if (hscrOverdueEl) hscrOverdueEl.hidden = true;
    try {
      const data = await HealthService.get(petId);
      if (token !== healthToken) return;
      const list = (data && Array.isArray(data.vaccinations)) ? data.vaccinations : [];
      if (!list.length) {
        hscrVaccinesEl.innerHTML = '<p class="hscr-empty">Chưa có mũi tiêm nào được ghi nhận</p>';
        return;
      }
      const hasOverdue = list.some((v) => v.status === 'overdue');
      if (hscrOverdueEl) hscrOverdueEl.hidden = !hasOverdue;
      hscrVaccinesEl.innerHTML = `
        <ul class="hscr-vax-list">
          ${list.map((v) => {
            const st = HealthService.VACCINE_STATUS[v.status] || HealthService.VACCINE_STATUS.recorded;
            const due = v.nextDueOn ? Fmt.dateShort(v.nextDueOn) : '—';
            return `<li class="hscr-vax-item">
              <span class="hscr-vax-name">${esc(v.vaccineName)}</span>
              <span class="hscr-vax-dates">Tiêm: ${esc(Fmt.dateShort(v.administeredOn))} · Hạn: ${esc(due)}</span>
              <span class="badge ${esc(st.badge)}">${esc(st.label)}</span>
            </li>`;
          }).join('')}
        </ul>`;
    } catch (_) {
      if (token !== healthToken) return;
      hscrVaccinesEl.innerHTML = '<p class="hscr-muted">Không tải được thông tin tiêm chủng.</p>';
    }
  }

  /* ---------- Step 4: summary ---------- */
  function renderSummary() {
    const pet = petById(state.petId);
    const service = serviceById(state.serviceId);
    document.getElementById('summaryPet').textContent = pet ? `${pet.name} (${PetService.summary(pet)})` : '';
    document.getElementById('summaryService').textContent = service ? service.name : '';
    document.getElementById('summaryProvider').textContent = service ? Catalog.providerLabel(service) : '';
    const vetRow = document.getElementById('summaryVetRow');
    if (vetRow) vetRow.hidden = !vetChoiceVisible();
    const chosen = selectedVet();
    const vetLine = document.getElementById('summaryVet');
    if (vetLine) vetLine.textContent = chosen ? chosen.fullName : 'Cơ sở sắp xếp';
    const vetHint = document.getElementById('summaryVetHint');
    if (vetHint) vetHint.hidden = !(chosen && vetChoiceVisible());
    const endTime = isHourlyHotel() ? hourlyEndTime(state.time, state.stayHours) : null;
    document.getElementById('summaryDateTime').textContent = isOvernightHotel()
      ? `${Fmt.dateLong(state.date)} lúc ${state.time} – trả ${Fmt.dateLong(state.checkoutDate)} (${nights()} đêm)`
      : (isHourlyHotel()
        ? `${Fmt.dateLong(state.date)} đến lúc ${state.time} (${state.stayHours} giờ${endTime ? `, dự kiến đón ${endTime}` : ''})`
        : `${Fmt.dateLong(state.date)} lúc ${state.time}`);
    // SLOT-C: thời lượng dịch vụ (không áp dụng cho lưu trú). Giờ dự kiến có mặt chỉ có SAU khi đặt (máy chủ chưa tính được trước đó).
    const durRow = document.getElementById('summaryDurationRow');
    const durLine = document.getElementById('summaryDuration');
    const dur = service && service.category !== 'hotel' ? serviceDuration() : null;
    if (durRow) durRow.hidden = dur === null;
    if (durLine) durLine.textContent = dur === null ? '' : `${dur} phút`;
    document.getElementById('summaryTotal').textContent = service
      ? (isOvernightHotel()
        ? `${Fmt.vnd(service.priceVnd * nights())} / ${nights()} đêm`
        : (isHourlyHotel()
          ? `${Fmt.vnd(service.priceVnd * state.stayHours)} / ${state.stayHours} giờ`
          : `${Fmt.vnd(service.priceVnd)} / ${service.unit}`))
      : '';
    const needHealth = requiresHealthScreening(service);
    if (hscrBox) hscrBox.hidden = !needHealth;
    if (needHealth) {
      setFieldError(healthDeclErr, '');
      setFieldError(healthNotesErr, '');
      loadPetVaccines(state.petId);
    }
  }

  /* ---------- Navigation ---------- */
  function showMessage(text) {
    msg.textContent = text || '';
    msg.hidden = !text;
  }

  function validate(step) {
    if (step === 1 && !state.petId) return 'Vui lòng chọn thú cưng cần đặt lịch.';
    if (step === 2 && !state.serviceId) return 'Vui lòng chọn một dịch vụ.';
    if (step === 3) {
      if (!state.date || state.date < Fmt.todayIso()) return 'Vui lòng chọn ngày từ hôm nay trở đi.';
      if (isOvernightHotel() && !stayValid()) return 'Vui lòng chọn ngày trả sau ngày nhận từ 1–30 đêm.';
      if (isHourlyHotel() && !stayHoursValid()) return 'Vui lòng chọn số giờ gửi trong ngày (1–12 giờ).';
      if (!state.time) return isAnyHotel() ? 'Vui lòng chọn khung giờ đến.' : 'Vui lòng chọn một khung giờ.';
      if (isHourlyHotel() && !hourlyEndTime(state.time, state.stayHours)) return 'Giờ đón dự kiến vượt quá cuối ngày (23:59). Hãy chọn khung giờ đến sớm hơn hoặc giảm số giờ gửi.';
    }
    return '';
  }

  function goToStep(n, { focus = true } = {}) {
    const previous = state.step;
    state.step = n;
    showMessage('');
    stepperItems.forEach((item, i) => {
      const idx = i + 1;
      item.classList.toggle('completed', idx < n);
      item.classList.toggle('active', idx === n);
      if (idx === n) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
    });
    // Only the entering step animates, sliding in from the side it is coming from
    const slide = n > previous ? 'slide-in-right' : 'slide-in-left';
    panes.forEach((p) => {
      const isTarget = p.id === `stepPane${n}`;
      p.classList.remove('slide-in-right', 'slide-in-left');
      p.classList.toggle('active', isTarget);
      if (isTarget && n !== previous) p.classList.add(slide);
    });

    btnPrev.hidden = n === 1;
    btnNext.textContent = NEXT_LABEL[n];
    if (n === 3) { updateCheckout(); loadSlots(); loadVets(); }
    if (n === 4) renderSummary();

    const heading = document.querySelector(`#stepPane${n} .wizard-title`);
    if (focus && heading) heading.focus();
  }

  async function submitBooking() {
    const service = serviceById(state.serviceId);
    const needHealth = requiresHealthScreening(service);
    setFieldError(healthDeclErr, '');
    setFieldError(healthNotesErr, '');
    if (needHealth && !state.healthDeclaration) {
      setFieldError(healthDeclErr, 'Vui lòng xác nhận tình trạng sức khỏe của thú cưng trước khi đặt lịch này.');
      if (healthDeclInput) healthDeclInput.focus();
      return;
    }
    btnNext.disabled = true;
    btnNext.classList.add('is-loading');
    try {
      const payload = {
        petId: state.petId,
        serviceId: state.serviceId,
        date: state.date,
        time: state.time,
        notes: state.notes,
        preferredVetId: vetChoiceVisible() ? state.vetId : null
      };
      if (isOvernightHotel()) payload.checkoutDate = state.checkoutDate;
      if (isHourlyHotel()) payload.stayHours = Number(state.stayHours);
      if (needHealth) {
        payload.healthDeclaration = true;
        payload.healthNotes = state.healthNotes;
      }
      const booking = await BookingService.create(payload);
      showConfirmation(booking);
    } catch (err) {
      if (err.errors && err.errors.healthDeclaration) {
        setFieldError(healthDeclErr, err.errors.healthDeclaration);
        if (healthDeclInput) healthDeclInput.focus();
      } else if (err.errors && err.errors.healthNotes) {
        setFieldError(healthNotesErr, err.errors.healthNotes);
        if (healthNotesInput) healthNotesInput.focus();
      } else if (err.code === 'vet_not_applicable') {
        state.vetId = null;
        resetVets();
        showMessage(err.message || 'Dịch vụ này không cần bác sĩ thú y.');
      } else if (err.status === 409 && (err.code === 'vet_slot_taken' || err.code === 'vet_unavailable' || err.code === 'no_vet_capacity')) {
        // Bác sĩ vừa kín lịch hoặc vắng: giữ các lựa chọn khác, bỏ giờ, tải lại bác sĩ + khung giờ của ngày đó.
        state.time = null;
        goToStep(3);
        showMessage(err.message);
      } else if (err.errors && err.errors.preferredVetId) {
        state.vetId = null;
        goToStep(3);
        showMessage(err.errors.preferredVetId);
      } else if (err.status === 409 || (err.errors && err.errors.time)) {
        // Someone else took the slot, or this pet already has a booking then: go back to pick another.
        state.time = null;
        goToStep(3);
        showMessage((err.errors && err.errors.time) || err.message);
        loadSlots();
      } else {
        showMessage(err.message || 'Chưa gửi được yêu cầu. Vui lòng thử lại.');
      }
      btnNext.disabled = false;
      btnNext.classList.remove('is-loading');
    }
  }

  const ETA_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

  /** Dòng thời lượng + giờ dự kiến có mặt sau khi đặt (chỉ khi máy chủ trả; luôn ghi rõ "dự kiến" và "(ước tính)"). */
  function scheduleNoteHtml(b) {
    const service = serviceById(state.serviceId);
    const parts = [];
    if (b.checkoutDate) parts.push(`<p>Ngày trả: <strong>${esc(Fmt.dateLong(b.checkoutDate))}</strong> · Tổng tiền: <strong>${esc(Fmt.vnd(b.priceVnd))}</strong>.</p>`);
    if (b.stayHours) {
      const end = hourlyEndTime(b.time, b.stayHours);
      parts.push(`<p>Lưu trú trong ngày: <strong>${esc(String(b.stayHours))} giờ</strong>${end ? ` (dự kiến đón <strong>${esc(end)}</strong>)` : ''} · Tổng tiền: <strong>${esc(Fmt.vnd(b.priceVnd))}</strong>.</p>`);
    }
    const dur = Number(b.durationMinutes);
    if (service && service.depositPercent > 0) parts.push(`<p>Cần đặt cọc <strong>${esc(String(service.depositPercent))}%</strong> để cơ sở xác nhận. Đặt cọc ngay bên dưới, hoặc vào Tổng quan và chọn <strong>Thanh toán</strong> ở lịch này.</p>`);
    if (service && service.category !== 'hotel' && Number.isFinite(dur) && dur > 0) parts.push(`<p>Thời lượng: <strong>${esc(String(dur))} phút</strong>.</p>`);
    const live = b.status === 'pending' || b.status === 'confirmed';
    if (live && typeof b.etaTime === 'string' && ETA_RE.test(b.etaTime)) {
      parts.push(b.etaTime === b.time
        ? '<p>Đến đúng giờ khung.</p>'
        : `<p>Dự kiến có mặt khoảng <strong>${esc(b.etaTime)}</strong> (ước tính). Giờ hẹn chính thức vẫn là khung <strong>${esc(b.time)}</strong>.</p>`);
    }
    return parts.join('');
  }

  function showConfirmation(b) {
    const chosen = serviceById(state.serviceId);
    const needsDeposit = Boolean(chosen && chosen.depositPercent > 0 && window.BookingDocs);
    card.innerHTML = `
      <div class="booking-done" role="status">
        <h2 tabindex="-1" id="doneTitle">Đã ghi nhận yêu cầu đặt lịch</h2>
        <p>Mã lịch hẹn <strong>${esc(b.code || b.id)}</strong> cho <strong>${esc(b.petName)}</strong> tại <strong>${esc(b.providerName)}</strong>, ${esc(Fmt.dateLong(b.date))} lúc <strong>${esc(b.time)}</strong>.</p>
        ${scheduleNoteHtml(b)}
        <p>Trạng thái hiện tại: <strong>${esc(BookingService.STATUS[b.status].label)}</strong>. Cơ sở sẽ xác nhận lại với bạn qua số điện thoại đã đăng ký.</p>
        <div class="booking-done-actions">
          ${needsDeposit ? '<button type="button" class="btn btn-primary" data-deposit-now>Đặt cọc ngay</button>' : ''}
          <a href="customer-dashboard.html" class="btn ${needsDeposit ? 'btn-outline' : 'btn-primary'}">Xem lịch hẹn của tôi</a>
          <a href="booking.html" class="btn btn-outline">Đặt thêm lịch</a>
        </div>
      </div>`;
    document.getElementById('doneTitle').focus();
    if (needsDeposit) {
      const open = () => window.BookingDocs.openPayments(b.id, 'customer');
      card.querySelector('[data-deposit-now]').addEventListener('click', open);
      open();
    }
    Toast.show({ title: 'Đã ghi nhận yêu cầu', message: `Mã lịch hẹn: ${b.code || b.id}`, type: 'success', duration: 5000 });
  }

  btnNext.addEventListener('click', () => {
    const problem = validate(state.step);
    if (problem) { showMessage(problem); return; }
    if (state.step < 4) goToStep(state.step + 1);
    else submitBooking();
  });
  btnPrev.addEventListener('click', () => { if (state.step > 1) goToStep(state.step - 1); });

  /* ---------- Input wiring (delegated; radios are real inputs) ---------- */
  card.addEventListener('change', (e) => {
    const t = e.target;
    let notice = '';
    showMessage('');
    if (t.name === 'pet') { state.petId = t.value; resetHealthScreeningState(); }
    else if (t.name === 'service') { state.serviceId = t.value; state.time = null; state.checkoutDate = ''; state.stayHours = 1; resetVets(); resetHealthScreeningState(); }
    else if (t.name === 'healthDeclaration') {
      state.healthDeclaration = Boolean(t.checked);
      if (state.healthDeclaration) setFieldError(healthDeclErr, '');
    }
    else if (t.name === 'time') { state.time = t.value; updateCheckout(); }
    else if (t.name === 'stayHours') { state.stayHours = Number(t.value) || 1; state.time = null; updateCheckout(); loadSlots(); }
    else if (t.name === 'preferredVet') {
      state.vetId = t.value || null;
      // Chọn bác sĩ: dùng ngay khung giờ của bác sĩ (paintSlots tự bỏ giờ không còn khả dụng và báo).
      // Về "Để cơ sở sắp xếp": tải lại khung giờ của cơ sở từ máy chủ.
      if (state.vetId) paintSlots(); else loadSlots();
    }
    else if (t.name === 'checkoutDate') { state.checkoutDate=t.value; state.time=null; if (stayValid()) loadSlots(); else showMessage('Chọn ngày trả từ 1–30 đêm.'); }
    else if (t.name === 'date') {
      state.date = t.value;
      updateCheckout();
      if (state.time) notice = 'Bạn đã đổi ngày; vui lòng chọn lại khung giờ.';
      state.time = null;
      loadSlots();
      loadVets();
    }
    if (t.type === 'radio') {
      card.querySelectorAll(`input[name="${t.name}"]`).forEach((r) => r.closest('label').classList.toggle('selected', r.checked));
    }
    if (notice) showMessage(notice);
  });
  card.addEventListener('input', (e) => {
    if (e.target.name === 'notes') state.notes = e.target.value;
    else if (e.target.name === 'healthNotes') {
      state.healthNotes = e.target.value;
      if (healthNotesCount) healthNotesCount.textContent = `${e.target.value.length} / 500`;
      setFieldError(healthNotesErr, '');
    }
  });
  card.addEventListener('submit', (e) => e.preventDefault());

  /* ---------- Init ---------- */
  goToStep(1, { focus: false });
  const loadingEl = document.getElementById('petChoices');
  loadingEl.innerHTML = '<p class="panel-loading" role="status">Đang tải dữ liệu…</p>';
  btnNext.disabled = true;

  Promise.all([PetService.list(), Catalog.services()])
    .then(([petList, serviceList]) => {
      pets = petList;
      services = serviceList;
      renderPets();
      renderServices();
      btnNext.disabled = pets.length === 0;
    })
    .catch((err) => {
      loadingEl.innerHTML = `<div class="panel-error" role="alert"><p>${esc(err.message || 'Không tải được dữ liệu.')}</p><button type="button" class="btn btn-outline btn-sm" data-action="reload">Thử lại</button></div>`;
      loadingEl.querySelector('[data-action="reload"]')?.addEventListener('click', () => location.reload());
    });
});
