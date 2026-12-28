/**
 * PetCare AI Hub - Bảng "Chuyển chi nhánh" nội tuyến trong thẻ lịch của khách
 *
 * Khả năng chuyển, danh sách chi nhánh cùng chuỗi, dịch vụ tương đương và khung giờ đều do MÁY CHỦ trả;
 * client không tự suy luật chuỗi/tương đương/khả dụng. Mỗi lúc chỉ MỘT bảng mở.
 *
 * Dùng bởi dashboard-customer.js:
 *   const transfer = BookingTransferPanel.create({ listEl, getItems, replaceItem, rerender, patchItem, reloadList, onTransferred });
 *   transfer.button(b)   -> HTML nút "Chuyển chi nhánh" (chỉ lịch pending/confirmed; ẩn bằng `hidden` khi bảng của lịch này đang mở)
 *   transfer.section(b)  -> HTML bảng đang mở của lịch này ('' nếu không mở)
 *   rerender(ids)        -> trang chỉ vá PHẦN BẢNG của các lịch trong `ids` (không dựng lại thẻ/danh sách)
 *   patchItem(id)        -> trang thay đúng thẻ của lịch `id` (sau khi chuyển thành công)
 *   transfer.isOpenFor(id) / transfer.dismiss(id)
 *
 * Exposed as window.BookingTransferPanel
 */
(function () {
  'use strict';

  const esc = Fmt.esc;

  // R4: số điện thoại công khai của cơ sở. Chỉ thành liên kết `tel:` khi KHỚP NGUYÊN VĂN `+?` rồi 8-15 chữ số
  // (không tự "làm sạch" chuỗi lạ); sai định dạng thì chỉ hiện chữ, không bao giờ vào `href`.
  const TEL_RE = /^\+?\d{8,15}$/;
  function callHtml(phone) {
    const raw = typeof phone === 'string' ? phone.trim() : '';
    if (!raw) return '';
    const num = TEL_RE.test(raw) ? `<a href="tel:${esc(raw)}">${esc(raw)}</a>` : esc(raw);
    return `<span class="booking-meta">Gọi cơ sở: ${num}</span>`;
  }

  const TRANSFER_NOTE = 'Lịch sẽ chuyển về trạng thái chờ xác nhận tại chi nhánh mới.';

  /** Thông điệp theo `reason` do máy chủ trả khi transferable = false. */
  function reasonMessage(reason, maxTransfers) {
    switch (reason) {
      case 'status': return 'Lịch này không còn chuyển được.';
      case 'too_late': return 'Lịch sát giờ hẹn nên không thể chuyển chi nhánh.';
      case 'no_branches': return 'Chưa có chi nhánh nào cùng chuỗi có dịch vụ tương đương.';
      case 'limit': return `Mỗi lịch chỉ được chuyển tối đa ${Number(maxTransfers) || 2} lần.`;
      default: return 'Lịch này hiện không chuyển được.';
    }
  }

  /** Nhãn lý do khung giờ không khả dụng (theo `reason` của máy chủ). */
  const SLOT_REASON_LABELS = {
    past: 'đã qua giờ',
    full: 'Hết chỗ',
    closed: 'cơ sở không nhận lịch',
    day_off: 'cơ sở nghỉ',
    stay_overflow: 'vượt quá cuối ngày'
  };
  const VET_SLOT_REASON_LABELS = {
    past: 'đã qua giờ',
    full: 'Hết chỗ',
    closed: 'cơ sở không nhận lịch',
    day_off: 'cơ sở nghỉ',
    stay_overflow: 'vượt quá cuối ngày',
    vet_off: 'Bác sĩ không làm việc',
    vet_busy: 'Bác sĩ đã có lịch'
  };
  const HOURLY_UNIT_RE = /(?:^|[\s/(-])(?:giờ|gio|hour|hr|h)(?:$|[\s/)-])/i;
  function hourlyEndTime(time, hours) {
    const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time || ''));
    const h = Number(hours);
    if (!m || !Number.isInteger(h) || h < 1 || h > 12) return null;
    const total = Number(m[1]) * 60 + Number(m[2]) + h * 60;
    if (total >= 24 * 60) return null;
    return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  }

  const PAGE_STATUSES = ['pending', 'confirmed'];
  const SERVER_STATE_CODES = ['not_transferable', 'transfer_too_late', 'transfer_limit'];

  // SLOT-0: nhãn khung = giờ mở khung; nhóm Sáng/Chiều là tiêu đề nhóm (lưới 6 khung từ config/time-slots.js).
  const TimeSlots = window.TimeSlots;
  const slotLabel = (t) => String(t);
  function groupedXferSlots(list, renderChip) {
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

  const moneyPlain = (n) => `${new Intl.NumberFormat('vi-VN').format(Math.abs(n))}đ`;

  /** Chênh lệch giá dịch vụ mới so với giá của lịch hiện tại (chữ, không chỉ màu). */
  function priceDiffText(newPrice, currentPrice) {
    const a = Number(newPrice);
    const b = Number(currentPrice);
    if (!Number.isFinite(a) || !Number.isFinite(b)) return '';
    const diff = a - b;
    if (diff === 0) return 'Giá không đổi';
    return diff > 0 ? `+${moneyPlain(diff)}` : `−${moneyPlain(diff)}`;
  }

  function create({ listEl, getItems, replaceItem, rerender, patchItem, reloadList, onTransferred }) {
    let st = null;          // trạng thái bảng đang mở (hoặc null)
    let optionsToken = 0;   // chống phản hồi lệch thứ tự
    let slotsToken = 0;
    let vetsToken = 0;
    let submitting = false;

    const findBooking = (id) => (getItems() || []).find((x) => String(x.id) === String(id)) || null;

    /* ---------- Truy xuất theo lựa chọn hiện tại ---------- */
    const branches = () => (st && st.opts && Array.isArray(st.opts.branches) ? st.opts.branches : []);
    const selectedBranch = () => (st && st.branchId ? branches().find((x) => x.providerId === st.branchId) || null : null);
    const selectedService = () => {
      const br = selectedBranch();
      return br && st.serviceId ? (br.services || []).find((s) => s.id === st.serviceId) || null : null;
    };
    const selectedVet = () => (st && st.vetId ? st.vets.find((v) => v.vetId === st.vetId) || null : null);
    const vetChoiceVisible = () => Boolean(st) && st.vetsState === 'ready' && st.vets.length > 0;
    const currentSlots = () => {
      const v = selectedVet();
      return v ? (v.slots || []) : st.slots;
    };
    const isDateValid = () => Boolean(st.date) && st.date >= Fmt.todayIso();
    const isAnyStay = () => selectedService()?.category === 'hotel';
    const isHourlyStay = () => isAnyStay() && HOURLY_UNIT_RE.test(String(selectedService()?.unit || '').trim());
    const isStay = () => isAnyStay() && !isHourlyStay();
    const nights = () => (Date.parse(st.checkoutDate + 'T00:00:00Z') - Date.parse(st.date + 'T00:00:00Z')) / 86400000;
    const stayHoursValid = () => Number.isInteger(Number(st.stayHours)) && Number(st.stayHours) >= 1 && Number(st.stayHours) <= 12;
    const stayValid = () => {
      if (isStay()) return Number.isInteger(nights()) && nights() >= 1 && nights() <= 30;
      if (isHourlyStay()) return stayHoursValid() && (!st.time || Boolean(hourlyEndTime(st.time, st.stayHours)));
      return true;
    };
    const nextDay = () => st.date ? new Date(Date.parse(st.date + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10) : '';
    const isReady = () => stayValid() && Boolean(st && st.opts && st.opts.transferable && selectedService() && isDateValid() && st.time && st.vetsState !== 'loading' && !st.busy);

    /* ---------- Vẽ lại (giữ tiêu điểm bàn phím) ---------- */
    function activeKey() {
      const a = typeof document !== 'undefined' ? document.activeElement : null;
      if (!a || typeof a.getAttribute !== 'function') return null;
      return a.getAttribute('data-xfer-key');
    }

    function restoreFocus(key) {
      if (!key || typeof listEl.querySelectorAll !== 'function') return;
      const nodes = listEl.querySelectorAll('[data-xfer-key]');
      for (const n of nodes) {
        if (n.getAttribute('data-xfer-key') === key && typeof n.focus === 'function' && !n.disabled) { n.focus(); return; }
      }
    }

    /** Vẽ lại CHỈ phần bảng của các lịch `ids` (mặc định: lịch đang mở). */
    function paint(focusKey, ids) {
      const key = focusKey !== undefined ? focusKey : activeKey();
      const targets = ids || (st ? [st.bookingId] : []);
      rerender(targets);
      restoreFocus(key);
    }

    /* ---------- Tải bất đồng bộ (mỗi loại có token riêng) ---------- */
    async function loadOptions({ keepSelection = false } = {}) {
      if (!st) return;
      const cur = st;
      const token = ++optionsToken;
      if (!keepSelection) { cur.phase = 'loading'; cur.error = ''; paint('title', [cur.bookingId]); }
      try {
        const data = await BookingTransferService.options(cur.bookingId, cur.sameFacility);
        if (token !== optionsToken || st !== cur) return;
        cur.opts = data || { transferable: false, reason: 'status', branches: [] };
        cur.phase = 'ready';
        if (cur.sameFacility && cur.opts.transferable && cur.opts.branches.length && !cur.branchId) {
          cur.branchId=cur.opts.branches[0].providerId;
          cur.serviceId=cur.opts.branches[0].services[0].id;
        }
        if (cur.branchId && !selectedBranch()) { cur.branchId = null; cur.serviceId = null; cur.time = null; resetSlots(); resetVets(); }
        else if (cur.serviceId && !selectedService()) { cur.serviceId = null; cur.time = null; resetSlots(); resetVets(); }
      } catch (err) {
        if (token !== optionsToken || st !== cur) return;
        if (err && err.status === 404) { gone(); return; }
        cur.phase = 'error';
        cur.optionsError = (err && err.message) || 'Không tải được thông tin chuyển chi nhánh.';
      }
      paint();
    }

    function resetSlots() { slotsToken += 1; st.slots = []; st.slotsState = 'idle'; }
    function resetVets() { vetsToken += 1; st.vets = []; st.vetsState = 'idle'; st.vetId = null; }

    async function loadSlots() {
      if (!st || !st.serviceId || !isDateValid()) return;
      const cur = st;
      const token = ++slotsToken;
      cur.slotsState = 'loading';
      paint();
      try {
        const checkout = isStay() && stayValid() ? cur.checkoutDate : null;
        const stayHours = isHourlyStay() && stayHoursValid() ? Number(cur.stayHours) : null;
        const data = await (cur.sameFacility
          ? BookingTransferService.slots(cur.bookingId, cur.date, checkout, stayHours)
          : Catalog.slots(cur.serviceId, cur.date, checkout, stayHours));
        if (token !== slotsToken || st !== cur) return;
        cur.slots = Array.isArray(data) ? data : [];
        cur.slotsState = 'ready';
      } catch (err) {
        if (token !== slotsToken || st !== cur) return;
        cur.slots = [];
        cur.slotsState = 'error';
      }
      dropUnavailableTime();
      paint();
    }

    async function loadVets() {
      if (!st || !st.serviceId || !isDateValid()) return;
      const cur = st;
      const token = ++vetsToken;
      cur.vetsState = 'loading';
      let failed = false;
      let data = [];
      try {
        const res=await (cur.sameFacility?BookingTransferService.vets(cur.bookingId,cur.date):Catalog.vets(cur.serviceId,cur.date));
        data = (res && Array.isArray(res.vets)) ? res.vets : [];
      } catch (err) {
        failed = true;
      }
      if (token !== vetsToken || st !== cur) return;
      cur.vets = data;
      cur.vetsState = failed ? 'error' : 'ready';
      if (cur.vetId && !selectedVet()) cur.vetId = null; // bác sĩ không còn trong danh sách: cơ sở sắp xếp
      dropUnavailableTime();
      paint();
    }

    /** Giờ đã chọn không còn khả dụng trong lưới đang hiển thị -> bỏ chọn. */
    function dropUnavailableTime() {
      if (!st || !st.time) return;
      const ready = selectedVet() || st.slotsState === 'ready';
      if (!ready) return;
      if (!currentSlots().some((t) => t.time === st.time && t.available)) {
        st.time = null;
        st.notice = 'Khung giờ đã chọn không còn khả dụng. Vui lòng chọn khung giờ khác.';
      }
    }

    /** Đổi dịch vụ/ngày: tải lại khung giờ + bác sĩ. `keepVet`: giữ bác sĩ đã chọn nếu vẫn còn trong danh sách mới. */
    function refreshAvailability({ keepVet = false } = {}) {
      const vetId = keepVet ? st.vetId : null;
      resetSlots();
      resetVets();
      st.vetId = vetId;
      if (st.serviceId && isDateValid()) { loadSlots(); loadVets(); }
    }

    /* ---------- Mở / đóng ---------- */
    function open(bookingId, sameFacility = false) {
      if (st && st.bookingId === bookingId) return; // đã mở: không gọi lại API
      const prevId = st ? st.bookingId : null;
      st = {
        bookingId, sameFacility, checkoutDate: '', stayHours: Number(findBooking(bookingId)?.stayHours) || 1, phase: 'loading', opts: null, optionsError: '',
        branchId: null, serviceId: null, date: '', time: null, vetId: null,
        slots: [], slotsState: 'idle', vets: [], vetsState: 'idle',
        busy: false, error: '', notice: '', fieldErrors: {}
      };
      slotsToken += 1; vetsToken += 1;
      // Mỗi lúc chỉ MỘT bảng mở: đóng phần bảng của lịch trước (không đụng thẻ khác).
      if (prevId) paint(null, [prevId]);
      loadOptions();
    }

    function close(focusBookingId) {
      const id = focusBookingId || (st && st.bookingId);
      st = null;
      optionsToken += 1; slotsToken += 1; vetsToken += 1;
      paint(id ? `open:${id}` : null, id ? [id] : []);
    }

    /** Lịch `id` đã đổi trạng thái ở nơi khác (vd. vừa hủy): bỏ bảng của nó mà không vẽ gì (trang sẽ vá thẻ). */
    function dismiss(id) {
      if (!st || String(st.bookingId) !== String(id)) return;
      st = null;
      optionsToken += 1; slotsToken += 1; vetsToken += 1;
    }

    /** 404: lịch hoặc dịch vụ không còn -> thông báo, đóng bảng, tải lại danh sách từ trang đầu. */
    function gone() {
      st = null;
      optionsToken += 1; slotsToken += 1; vetsToken += 1;
      Toast.show({ title: 'Không chuyển được lịch', message: 'Lịch hẹn hoặc dịch vụ không còn khả dụng', type: 'danger' });
      reloadList();
    }

    /* ---------- Gửi ---------- */
    function confirmText(b, branch, service, quote) {
      const vet = selectedVet();
      const mult = isStay() ? nights() : (isHourlyStay() ? Number(st.stayHours) : 1);
      const total = service.priceVnd * mult;
      const diff = priceDiffText(total, b.priceVnd);
      const unitLabel = isStay() ? `${nights()} đêm` : (isHourlyStay() ? `${st.stayHours} giờ` : service.unit);
      const end = isHourlyStay() ? hourlyEndTime(st.time, st.stayHours) : null;
      const parts = [
        st.sameFacility ? `Đổi lịch tại ${branch.name}.` : `Chuyển lịch từ ${b.providerName} sang ${branch.name}${branch.area ? ` (${branch.area})` : ''}.`,
        `Dịch vụ: ${service.name}.`,
        `Thời gian: ${Fmt.dateLong(st.date)} lúc ${st.time}${end ? ` (${st.stayHours} giờ, dự kiến đón ${end})` : ''}.`,
        `Giá: ${Fmt.vnd(total)} / ${unitLabel}${diff ? ` (${diff})` : ''}.`
      ];
      if (isStay()) parts.push(`Ngày trả: ${Fmt.dateLong(st.checkoutDate)}.`);
      if (vet) parts.push(`Bác sĩ ưu tiên: ${vet.fullName}.`);
      if (quote) {
        parts.push(`Đã trả: ${Fmt.vnd(quote.paidVnd)}. Còn phải trả: ${Fmt.vnd(quote.remainingVnd)}. Cọc yêu cầu mới: ${Fmt.vnd(quote.depositVnd)}.`);
        if (quote.refundVnd > 0) parts.push(`Bạn được hoàn ${Fmt.vnd(quote.refundVnd)} sau khi dịch vụ hoàn tất và cơ sở gửi phiếu thanh toán; chi nhánh đã nhận tiền sẽ hoàn.`);
      }
      parts.push('Lịch sẽ cần chi nhánh mới xác nhận lại.');
      return parts.join(' ');
    }

    async function submit() {
      if (!st || submitting || !isReady()) return;
      const cur = st;
      const b = findBooking(cur.bookingId);
      const branch = selectedBranch();
      const service = selectedService();
      if (!b || !branch || !service) return;
      submitting = true;
      try {
        let quote = null;
        if (BookingTransferService.quote) {
          const units = isStay() ? nights() : (isHourlyStay() ? Number(cur.stayHours) : 1);
          try { quote = await BookingTransferService.quote(cur.bookingId, cur.serviceId, units); } catch (_) { /* vẫn cho xác nhận, máy chủ kiểm tra lại */ }
          if (st !== cur) return;
        }
        const ok = await Dialog.confirm({
          title: cur.sameFacility ? 'Xác nhận đổi ngày giờ?' : 'Chuyển lịch sang chi nhánh mới?',
          text: confirmText(b, branch, service, quote),
          confirmLabel: 'Xác nhận chuyển',
          cancelLabel: 'Giữ lịch hiện tại',
          danger: false
        });
        if (!ok || st !== cur) return;

        cur.busy = true;
        cur.error = '';
        cur.fieldErrors = {};
        paint();
        const body = { serviceId: cur.serviceId, date: cur.date, time: cur.time };
        if (isStay()) body.checkoutDate = cur.checkoutDate;
        if (isHourlyStay()) body.stayHours = Number(cur.stayHours);
        if (vetChoiceVisible() && cur.vetId) body.preferredVetId = cur.vetId;
        let dto;
        try {
          dto = await BookingTransferService.transfer(cur.bookingId, body, cur.sameFacility);
        } catch (err) {
          cur.busy = false;
          handleError(cur, err);
          return;
        }
        // Thành công: thay item bằng DTO máy chủ trả (giữ vị trí/trang tải), đóng bảng.
        const toName = (dto && dto.transfer && dto.transfer.toProviderName) || branch.name;
        replaceItem(dto);
        st = null;
        optionsToken += 1; slotsToken += 1; vetsToken += 1;
        // Thẻ đã đổi nội dung (cơ sở/dịch vụ/giờ): thay đúng thẻ này, các thẻ khác đứng yên.
        if (typeof patchItem === 'function') patchItem(cur.bookingId);
        else rerender([cur.bookingId]);
        restoreFocus(`open:${cur.bookingId}`);
        Toast.show({
          title: 'Đã chuyển lịch',
          message: cur.sameFacility ? 'Đã đổi ngày giờ. Cơ sở sẽ xác nhận lại.' : `Đã chuyển lịch sang ${toName}. Chi nhánh sẽ xác nhận lại lịch của bạn.`,
          type: 'success'
        });
        if (typeof onTransferred === 'function') onTransferred(dto);
      } finally {
        submitting = false;
      }
    }

    function handleError(cur, err) {
      if (st !== cur) return;
      const status = err && err.status;
      const code = err && err.code;
      const message = (err && err.message) || 'Chưa chuyển được lịch. Vui lòng thử lại.';
      if (status === 404) { gone(); return; }
      if (status === 422 && err.errors && Object.keys(err.errors).length) {
        cur.fieldErrors = { ...err.errors };
        if (cur.fieldErrors.preferredVetId) cur.vetId = null; // bác sĩ không hợp lệ: về "Để cơ sở sắp xếp"
        const known = ['serviceId', 'date', 'time', 'preferredVetId'];
        cur.error = Object.keys(err.errors).some((k) => known.includes(k)) ? '' : message;
        paint();
        return;
      }
      if (status === 409 && SERVER_STATE_CODES.includes(code)) {
        cur.error = message;
        paint();
        loadOptions({ keepSelection: true });
        return;
      }
      if (status === 409) {
        // slot_closed / kín chỗ / vet_unavailable / vet_slot_taken / thú cưng trùng giờ:
        // giữ chi nhánh + dịch vụ + ngày, bỏ giờ, tải lại khung giờ và bác sĩ.
        cur.error = message;
        cur.fieldErrors = {};
        cur.time = null;
        paint();
        if (cur.serviceId && isDateValid()) { loadSlots(); loadVets(); }
        return;
      }
      cur.error = message;
      paint();
    }

    /* ---------- Sự kiện (uỷ quyền trên danh sách lịch) ---------- */
    listEl.addEventListener('click', (e) => {
      const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-action]') : null;
      const action = btn && btn.dataset ? btn.dataset.action : '';
      if (!action || action.indexOf('xfer-') !== 0) return;
      const id = btn.dataset.bookingId;
      if (action === 'xfer-open' || action === 'xfer-reschedule') { if (id) open(id, action==='xfer-reschedule'); return; }
      if (!st) return;
      if (action === 'xfer-close') { close(); return; }
      if (action === 'xfer-retry') { loadOptions(); return; }
      if (action === 'xfer-slots-retry') { loadSlots(); return; }
      if (action === 'xfer-submit') { submit(); }
    });

    listEl.addEventListener('change', (e) => {
      const t = e.target;
      if (!st || !t || typeof t.name !== 'string' || t.name.indexOf('xfer-') !== 0 || st.busy || submitting) return;
      st.error = '';
      st.notice = '';
      if (t.name === 'xfer-branch') {
        st.branchId = t.value || null;
        st.serviceId = null; st.time = null; st.fieldErrors = {};
        resetSlots(); resetVets();
        paint();
      } else if (t.name === 'xfer-service') {
        st.serviceId = t.value || null;
        if (isStay() && !stayValid()) st.checkoutDate=nextDay();
        st.time = null; st.fieldErrors = {};
        refreshAvailability();
        paint();
      } else if (t.name === 'xfer-date') {
        st.date = t.value || '';
        if (isStay() && !stayValid()) st.checkoutDate=nextDay();
        st.time = null; delete st.fieldErrors.date; delete st.fieldErrors.time;
        if (st.date && !isDateValid()) st.fieldErrors.date = 'Vui lòng chọn ngày từ hôm nay trở đi.';
        refreshAvailability({ keepVet: true });
        paint();
      } else if (t.name === 'xfer-checkout') {
        st.checkoutDate = t.value; st.time = null; refreshAvailability(); paint();
      } else if (t.name === 'xfer-stay-hours') {
        st.stayHours = Number(t.value) || 1; st.time = null; delete st.fieldErrors.stayHours; refreshAvailability(); paint();
      } else if (t.name === 'xfer-time') {
        st.time = t.value || null;
        delete st.fieldErrors.time;
        paint();
      } else if (t.name === 'xfer-vet') {
        st.vetId = t.value || null;
        delete st.fieldErrors.preferredVetId;
        if (st.vetId) { dropUnavailableTime(); paint(); } else { loadSlots(); paint(); }
      }
    });

    /* ---------- Giao diện ---------- */
    function button(b) {
      if (!PAGE_STATUSES.includes(b.status)) return '';
      const hidden = st && st.bookingId === b.id ? ' hidden' : '';
      return `<button type="button" class="btn btn-ghost btn-sm xfer-btn" data-action="xfer-open" data-booking-id="${esc(b.id)}" data-xfer-key="open:${esc(b.id)}"${hidden}>Chuyển chi nhánh</button> <button type="button" class="btn btn-ghost btn-sm xfer-btn" data-action="xfer-reschedule" data-booking-id="${esc(b.id)}"${hidden}>Đổi lịch</button>`;
    }

    const fieldError = (msg) => (msg ? `<p class="form-error xfer-error" role="alert">${esc(msg)}</p>` : '');

    function renderBranches(b) {
      const options = branches().map((br) => `
        <label class="xfer-option${br.providerId === st.branchId ? ' selected' : ''}">
          <input type="radio" name="xfer-branch" value="${esc(br.providerId)}" data-xfer-key="branch:${esc(br.providerId)}"${br.providerId === st.branchId ? ' checked' : ''}>
          <span class="xfer-option-text"><strong>${esc(br.name)}</strong>${br.area ? `<span class="xfer-option-sub">${esc(br.area)}</span>` : ''}</span>
        </label>`).join('');
      return `
        <fieldset class="xfer-fieldset">
          <legend class="xfer-legend">Chi nhánh mới</legend>
          <div class="xfer-options">${options}</div>
        </fieldset>`;
    }

    function renderServices(b) {
      const br = selectedBranch();
      if (!br) return '';
      const options = (br.services || []).map((s) => {
        const diff = priceDiffText(s.priceVnd, b.priceVnd);
        return `
        <label class="xfer-option${s.id === st.serviceId ? ' selected' : ''}">
          <input type="radio" name="xfer-service" value="${esc(s.id)}" data-xfer-key="service:${esc(s.id)}"${s.id === st.serviceId ? ' checked' : ''}>
          <span class="xfer-option-text"><strong>${esc(s.name)}</strong>
            <span class="xfer-option-sub">${esc(Fmt.vnd(s.priceVnd))} / ${esc(s.unit)}${diff ? ` · <span class="xfer-diff">${esc(diff)}</span>` : ''}</span>
          </span>
        </label>`;
      }).join('');
      return `
        <fieldset class="xfer-fieldset">
          <legend class="xfer-legend">Dịch vụ tương đương</legend>
          <div class="xfer-options">${options}</div>
          ${fieldError(st.fieldErrors.serviceId)}
        </fieldset>`;
    }

    function slotNoteText(t) {
      const labels = selectedVet() ? VET_SLOT_REASON_LABELS : SLOT_REASON_LABELS;
      return labels[t.reason] || 'kín';
    }

    function renderSlots(b) {
      if (!st.serviceId) return '';
      let inner;
      if (!st.date) {
        inner = '<p class="form-hint">Chọn ngày hẹn mới để xem khung giờ còn trống.</p>';
      } else if (!isDateValid()) {
        inner = '';
      } else if (!selectedVet() && st.slotsState === 'loading') {
        inner = '<p class="panel-loading" role="status">Đang kiểm tra khung giờ còn trống…</p>';
      } else if (!selectedVet() && st.slotsState === 'error') {
        inner = '<div class="panel-error" role="alert"><p>Không tải được khung giờ.</p><button type="button" class="btn btn-outline btn-sm xfer-btn" data-action="xfer-slots-retry" data-xfer-key="slots-retry">Thử lại</button></div>';
      } else {
        const list = currentSlots();
        if (!list.length) {
          inner = '<p class="form-hint">Dịch vụ này chưa mở khung giờ cho ngày đã chọn.</p>';
        } else {
          const anyFree = list.some((t) => t.available);
          const noteFound = list.find((t) => t && typeof t.note === 'string' && t.note.trim());
          const note = noteFound ? `<p class="form-alert form-alert-info" role="status">Ghi chú của cơ sở: ${esc(noteFound.note.trim())}</p>` : '';
          inner = `${note}<div class="xfer-slots" role="radiogroup" aria-label="Khung giờ hẹn mới">${groupedXferSlots(list, (t) => `
            <label class="xfer-slot${t.time === st.time ? ' selected' : ''}${t.available ? '' : ' is-disabled'}">
              <input type="radio" name="xfer-time" value="${esc(t.time)}" class="visually-hidden" data-xfer-key="time:${esc(t.time)}"${t.time === st.time ? ' checked' : ''}${t.available ? '' : ' disabled'}>
              <span>${esc(slotLabel(t.time))}${t.available ? '' : ` <span class="slot-note">· ${esc(slotNoteText(t))}</span>`}</span>
            </label>`)}</div>${anyFree ? '' : '<p class="form-hint">Ngày này không còn khung giờ trống. Vui lòng chọn ngày khác.</p>'}`;
        }
      }
      return `
        <fieldset class="xfer-fieldset">
          <legend class="xfer-legend">${isAnyStay() ? 'Khung giờ đến mới' : 'Giờ hẹn mới'}</legend>
          ${st.notice ? `<p class="form-hint xfer-notice" role="status">${esc(st.notice)}</p>` : ''}
          ${inner}
          ${fieldError(st.fieldErrors.time)}
        </fieldset>`;
    }

    function renderVets() {
      if (!vetChoiceVisible()) return '';
      const opt = (value, label, checked, key) => `
        <label class="xfer-option${checked ? ' selected' : ''}">
          <input type="radio" name="xfer-vet" value="${esc(value)}" data-xfer-key="${esc(key)}"${checked ? ' checked' : ''}>
          <span class="xfer-option-text"><strong>${esc(label)}</strong></span>
        </label>`;
      return `
        <fieldset class="xfer-fieldset">
          <legend class="xfer-legend">Chọn bác sĩ (không bắt buộc)</legend>
          <div class="xfer-options">
            ${opt('', 'Để cơ sở sắp xếp', !st.vetId, 'vet:auto')}
            ${st.vets.map((v) => opt(v.vetId, v.fullName, v.vetId === st.vetId, `vet:${v.vetId}`)).join('')}
          </div>
          <p class="form-hint">Bác sĩ bạn chọn chỉ là ưu tiên; cơ sở sẽ xác nhận lại.</p>
          ${fieldError(st.fieldErrors.preferredVetId)}
        </fieldset>`;
    }

    function section(b) {
      if (!st || st.bookingId !== b.id) return '';
      const id = esc(b.id);
      const head = `<h4 class="xfer-title" id="xferTitle-${id}" tabindex="-1" data-xfer-key="title">${st.sameFacility?'Đổi ngày giờ tại cơ sở hiện tại':'Chuyển sang chi nhánh khác'}</h4>`;
      const closeBtn = `<button type="button" class="btn btn-ghost btn-sm xfer-btn" data-action="xfer-close" data-xfer-key="close"${st.busy ? ' disabled' : ''}>Đóng</button>`;
      const open = `<div class="xfer-panel" role="region" aria-labelledby="xferTitle-${id}" data-xfer-panel="${id}"${st.busy ? ' aria-busy="true"' : ''}>`;

      if (st.phase === 'loading') {
        return `${open}${head}<p class="panel-loading" role="status">Đang kiểm tra khả năng chuyển…</p><div class="xfer-actions">${closeBtn}</div></div>`;
      }
      if (st.phase === 'error') {
        return `${open}${head}<div class="panel-error" role="alert"><p>${esc(st.optionsError)}</p></div>
          <div class="xfer-actions"><button type="button" class="btn btn-outline btn-sm xfer-btn" data-action="xfer-retry" data-xfer-key="retry">Thử lại</button>${closeBtn}</div></div>`;
      }
      const opts = st.opts || {};
      const serverError = st.error ? `<p class="form-alert form-alert-error xfer-alert" role="alert">${esc(st.error)}</p>` : '';
      if (!opts.transferable) {
        return `${open}${head}${serverError}<p class="form-alert form-alert-info xfer-alert" role="status">${esc(reasonMessage(opts.reason, opts.maxTransfers))}</p>
          ${opts.reason === 'too_late' ? callHtml(opts.providerPhone) : ''}
          <div class="xfer-actions">${closeBtn}</div></div>`;
      }

      const stayHoursOptions = Array.from({ length: 12 }, (_, i) => i + 1)
        .map((h) => `<option value="${h}"${Number(st.stayHours) === h ? ' selected' : ''}>${h} giờ</option>`)
        .join('');
      const dateBlock = st.serviceId ? `
        <div class="form-group xfer-date-group">
          <label for="xferDate-${id}">${isAnyStay() ? 'Ngày đến mới' : 'Ngày hẹn mới'}</label>
          <input type="date" id="xferDate-${id}" name="xfer-date" class="form-control xfer-date" min="${esc(Fmt.todayIso())}" max="${esc(new Date(Date.parse(Fmt.todayIso() + 'T00:00:00Z') + 90 * 86400000).toISOString().slice(0, 10))}" value="${esc(st.date)}" data-xfer-key="date"${st.busy ? ' disabled' : ''}>
          ${fieldError(st.fieldErrors.date)}
        </div>${isStay() ? `<div class="form-group"><label for="xferCheckout-${id}">Ngày trả thú cưng (1–30 đêm)</label><input type="date" id="xferCheckout-${id}" name="xfer-checkout" class="form-control" min="${esc(nextDay())}" value="${esc(st.checkoutDate)}"${st.busy ? ' disabled' : ''}>${fieldError(st.fieldErrors.checkoutDate)}</div>` : ''}${isHourlyStay() ? `<div class="form-group"><label for="xferStayHours-${id}">Số giờ gửi trong ngày (1–12 giờ)</label><select id="xferStayHours-${id}" name="xfer-stay-hours" class="form-control"${st.busy ? ' disabled' : ''}>${stayHoursOptions}</select>${fieldError(st.fieldErrors.stayHours)}</div>` : ''}` : '';
      const ready = isReady();
      return `${open}${head}
        <p class="xfer-note">${esc(st.sameFacility?'Lịch sẽ trở về chờ xác nhận tại cơ sở hiện tại.':TRANSFER_NOTE)}</p>
        ${serverError}
        ${st.sameFacility?'':renderBranches(b)}
        ${st.sameFacility?'':renderServices(b)}
        ${dateBlock}
        ${renderSlots(b)}
        ${st.serviceId ? renderVets() : ''}
        ${ready ? '' : '<p class="form-hint xfer-hint">Chọn chi nhánh, dịch vụ, ngày và giờ để tiếp tục.</p>'}
        <div class="xfer-actions">
          <button type="button" class="btn btn-primary btn-sm xfer-btn" data-action="xfer-submit" data-xfer-key="submit"${ready ? '' : ' disabled'}>${st.busy ? 'Đang chuyển…' : 'Xác nhận chuyển'}</button>
          ${closeBtn}
        </div>
      </div>`;
    }

    return { button, section, dismiss, isOpen: () => Boolean(st), isOpenFor: (id) => Boolean(st) && String(st.bookingId) === String(id) };
  }

  window.BookingTransferPanel = { create, reasonMessage, priceDiffText, callHtml };
})();
