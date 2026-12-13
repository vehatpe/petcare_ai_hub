/**
 * PetCare AI Hub - Vet Bookings List Page
 */
(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', () => {
    const user = AuthService.currentUser();
    if (!user || user.role !== 'vet') return;
    if (user.mustChangePassword) {
      window.location.replace('change-password.html');
      return;
    }

    const esc = Fmt.esc;
    const listEl = document.getElementById('vetBookingsList');
    const filterForm = document.getElementById('vetFilterForm');
    const statusEl = document.getElementById('statusFilter');
    const recordEl = document.getElementById('recordFilter');
    const fromEl = document.getElementById('fromDateFilter');
    const toEl = document.getElementById('toDateFilter');
    const searchEl = document.getElementById('searchFilter');
    const todayBtn = document.getElementById('quickTodayBtn');
    const allBtn = document.getElementById('quickAllBtn');
    const upcomingBtn = document.getElementById('quickUpcomingBtn');
    const awaitingBtn = document.getElementById('quickAwaitingCloseBtn');
    const infoEl = document.getElementById('vetListInfo');

    function todayVnIso() {
      return new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Ho_Chi_Minh',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(new Date());
    }

    const VALID_STATUSES = new Set(['pending', 'confirmed', 'completed', 'cancelled', 'no_show']);
    const VALID_RECORDS = new Set(['none', 'done', 'needed']);
    function isRealYmd(s) {
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
      if (!m) return false;
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
      return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
    }
    function readUrlFilters() {
      const q = new URLSearchParams(window.location.search);
      const out = { status: '', record: '', from: '', to: '', awaitingClose: false, any: false, legacyExplicit: false };
      const st = q.get('status');
      if (st && VALID_STATUSES.has(st)) { out.status = st; out.any = true; }
      const rec = q.get('record');
      if (rec && VALID_RECORDS.has(rec)) { out.record = rec; out.any = true; }
      if (q.get('awaitingClose') === '1') { out.awaitingClose = true; out.any = true; }
      const view = q.get('view');
      const date = q.get('date');
      if (view === 'upcoming') {
        out.from = todayVnIso();
        out.any = true;
      } else if (view === 'all') {
        out.any = true;
      } else if (isRealYmd(date)) {
        out.from = date;
        out.to = date;
        out.any = true;
        // Tham số "date" đơn lẻ (link cũ) không được coi là bấm nút "Hôm nay"/"Sắp tới".
        out.legacyExplicit = true;
      } else {
        if (isRealYmd(q.get('from'))) { out.from = q.get('from'); out.any = true; out.legacyExplicit = true; }
        if (isRealYmd(q.get('to'))) { out.to = q.get('to'); out.any = true; out.legacyExplicit = true; }
      }
      return out;
    }

    let searchTimer = null;
    let awaitingCloseFilter = false;
    // true khi bộ lọc hiện tại đến từ tham số URL cũ (from/to/date) chứ không phải
    // từ việc bấm nút nhanh "Hôm nay"/"Sắp tới"/"Tất cả" — trùng ngày với hôm nay
    // chỉ là ngẫu nhiên nên không được tô sáng nút tương ứng.
    let legacyExplicitRange = false;
    const today = todayVnIso();
    const urlFilters = readUrlFilters();
    if (urlFilters.any) {
      legacyExplicitRange = Boolean(urlFilters.legacyExplicit);
      if (statusEl) statusEl.value = urlFilters.status;
      if (recordEl) recordEl.value = urlFilters.record;
      awaitingCloseFilter = Boolean(urlFilters.awaitingClose);
      fromEl.value = urlFilters.from;
      toEl.value = urlFilters.to;
    } else {
      // Mặc định: mọi lịch sắp tới (từ hôm nay, không giới hạn "đến ngày").
      fromEl.value = today;
      toEl.value = '';
    }

    function setPressed(btn, on, offClass) {
      if (!btn) return;
      btn.classList.toggle('btn-primary', on);
      btn.classList.toggle(offClass, !on);
      btn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    function updateQuickButtons() {
      const t = todayVnIso();
      const noDates = !fromEl.value && !toEl.value;
      const isToday = !awaitingCloseFilter && !legacyExplicitRange && fromEl.value === t && toEl.value === t;
      const isUpcoming = !awaitingCloseFilter && !legacyExplicitRange && fromEl.value === t && !toEl.value;
      const isAll = !awaitingCloseFilter && !legacyExplicitRange && noDates;
      setPressed(todayBtn, isToday, 'btn-outline');
      setPressed(upcomingBtn, isUpcoming, 'btn-outline');
      setPressed(allBtn, isAll, 'btn-ghost');
      setPressed(awaitingBtn, awaitingCloseFilter, 'btn-outline');
    }

    function ymdLabel(ymd) {
      return window.Fmt && Fmt.dateShort ? Fmt.dateShort(ymd) : ymd;
    }

    function updateInfo(total) {
      if (!infoEl) return;
      const n = Number(total) || 0;
      const from = fromEl.value;
      const to = toEl.value;
      let range;
      if (from && to && from === to) range = `ngày ${ymdLabel(from)}`;
      else if (from && to) range = `từ ${ymdLabel(from)} đến ${ymdLabel(to)}`;
      else if (from) range = `từ ${ymdLabel(from)}`;
      else if (to) range = `đến ${ymdLabel(to)}`;
      else range = 'ở mọi thời điểm';
      infoEl.textContent = `Đang hiển thị ${n} lịch ${range}`;
      infoEl.hidden = false;
    }

    function buildQuery() {
      const query = {};
      if (statusEl.value) query.status = statusEl.value;
      if (recordEl && recordEl.value) query.record = recordEl.value;
      if (awaitingCloseFilter) query.awaitingClose = '1';
      if (fromEl.value) query.from = fromEl.value;
      if (toEl.value) query.to = toEl.value;
      const q = (searchEl.value || '').trim();
      if (q) query.q = q;
      return query;
    }


    const ETA_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

    /** SLOT-C: "Khung 08:30 · thứ tự #2 · dự kiến ~08:45 (ước tính)"; chỉ hiện phần máy chủ có trả, chỉ cho lịch còn hiệu lực. */
    function slotLine(b) {
      if (!(b.status === 'pending' || b.status === 'confirmed')) return '';
      const parts = [`Khung ${esc(b.time)}`];
      if (Number.isInteger(b.queueOrder) && b.queueOrder > 0) parts.push(`thứ tự #${esc(String(b.queueOrder))}`);
      if (typeof b.etaTime === 'string' && ETA_RE.test(b.etaTime)) parts.push(`dự kiến ~${esc(b.etaTime)} (ước tính)`);
      return parts.length > 1 ? parts.join(' · ') : '';
    }

    const orderKey = (b) => (Number.isInteger(b.queueOrder) && b.queueOrder > 0 ? b.queueOrder : Number.MAX_SAFE_INTEGER);

    /** Cùng khung (cùng ngày + giờ, liền nhau) xếp theo `queueOrder`; giữa các khung giữ thứ tự máy chủ. */
    function sortWithinSlot(list) {
      const out = [];
      let i = 0;
      while (i < list.length) {
        let j = i + 1;
        while (j < list.length && list[j].date === list[i].date && list[j].time === list[i].time) j += 1;
        list.slice(i, j).map((b, k) => ({ b, k }))
          .sort((x, y) => orderKey(x.b) - orderKey(y.b) || x.k - y.k)
          .forEach((x) => out.push(x.b));
        i = j;
      }
      return out;
    }

    function renderItem(b) {
      const st = (window.BookingService && BookingService.STATUS[b.status]) || {
        label: b.status || 'Chờ xử lý',
        badge: 'badge-warning'
      };
      const mrBadge = b.hasMedicalRecord
        ? '<span class="badge badge-success">Đã có bệnh án</span>'
        : '<span class="badge badge-warning">Chưa có bệnh án</span>';

      const speciesText = b.petSpecies && window.PetService && PetService.speciesLabel
        ? PetService.speciesLabel(b.petSpecies)
        : (b.petSpecies || '');
      const petInfo = speciesText ? `${esc(b.petName)} (${esc(speciesText)})` : esc(b.petName || 'Thú cưng');
      const ownerInfo = b.customerName ? `Chủ nuôi: ${esc(b.customerName)}` : '';
      const dateStr = b.date ? Fmt.dateLong(b.date) : '';
      const timeDateParts = [b.time ? esc(b.time) : '', dateStr ? esc(dateStr) : ''].filter(Boolean);
      const timeDateLine = timeDateParts.join(' · ');

      return `
        <li class="booking-item booking-item--flat">
          <div class="booking-flat-body">
            <p class="booking-title">
              <a href="vet-booking.html?id=${encodeURIComponent(b.id)}">${esc(b.serviceName || 'Dịch vụ khám')}</a>
            </p>
            ${timeDateLine ? `<p class="booking-when">${timeDateLine}</p>` : ''}
            ${slotLine(b) ? `<p class="booking-meta">${slotLine(b)}</p>` : ''}
            <p class="booking-meta">${petInfo}${ownerInfo ? ` · ${ownerInfo}` : ''}</p>
            <div class="booking-foot">
              <span class="badge ${st.badge}">${esc(st.label)}</span>
              ${b.awaitingClose ? '<span class="badge badge-warning">Chờ hoàn tất</span>' : ''}
              ${mrBadge}
              <a class="btn btn-outline btn-sm booking-action" href="vet-booking.html?id=${encodeURIComponent(b.id)}">Mở hồ sơ khám</a>
            </div>
          </div>
        </li>
      `;
    }

    let currentPage = 1;
    let currentMeta = { page: 1, limit: 20, total: 0, totalPages: 1 };

    function renderList(payload) {
      const { data, meta } = payload && !Array.isArray(payload) ? payload : { data: payload, meta: null };
      const items = sortWithinSlot(Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []));
      currentMeta = meta || { page: currentPage, limit: 20, total: items.length, totalPages: 1 };
      updateInfo(currentMeta.total);
      if (!items.length) {
        listEl.innerHTML = `
          <div class="empty-state">
            <h3>Chưa có lịch khám</h3>
            <p>Chưa có lịch nào được gán cho bạn — liên hệ quản lý cơ sở</p>
          </div>`;
        return;
      }
      listEl.innerHTML = `<ul class="booking-list">${items.map(renderItem).join('')}</ul>${Pager.render(currentMeta)}`;
      Pager.bind(listEl, (nextPage) => loadBookings(nextPage));
    }

    function loadBookings(page = 1) {
      currentPage = Math.max(1, Number(page) || 1);
      updateQuickButtons();
      return Panel.load(
        listEl,
        () => Api.get('/vet/bookings', { ...buildQuery(), page: currentPage, limit: 20 }, { withMeta: true }),
        renderList,
        { loading: 'Đang tải lịch khám…' }
      );
    }

    filterForm.addEventListener('submit', (e) => {
      e.preventDefault();
      loadBookings(1);
    });

    statusEl.addEventListener('change', () => loadBookings(1));
    if (recordEl) recordEl.addEventListener('change', () => loadBookings(1));
    fromEl.addEventListener('change', () => loadBookings(1));
    toEl.addEventListener('change', () => loadBookings(1));
    searchEl.addEventListener('input', () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => loadBookings(1), 300);
    });

    function clearAwaitingParam() {
      const u = new URL(window.location.href);
      if (!u.searchParams.has('awaitingClose')) return;
      u.searchParams.delete('awaitingClose');
      if (window.history && window.history.replaceState) window.history.replaceState(null, '', u.toString());
    }

    document.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'filter-awaiting-close') {
        awaitingCloseFilter = !awaitingCloseFilter;
        if (awaitingCloseFilter) {
          fromEl.value = '';
          toEl.value = '';
        }
        const u = new URL(window.location.href);
        if (awaitingCloseFilter) u.searchParams.set('awaitingClose', '1');
        else u.searchParams.delete('awaitingClose');
        if (window.history && window.history.replaceState) window.history.replaceState(null, '', u.toString());
        loadBookings(1);
      } else if (action === 'filter-today') {
        const t = todayVnIso();
        awaitingCloseFilter = false;
        legacyExplicitRange = false;
        clearAwaitingParam();
        fromEl.value = t;
        toEl.value = t;
        loadBookings();
      } else if (action === 'filter-upcoming') {
        awaitingCloseFilter = false;
        legacyExplicitRange = false;
        clearAwaitingParam();
        fromEl.value = todayVnIso();
        toEl.value = '';
        loadBookings();
      } else if (action === 'filter-all') {
        awaitingCloseFilter = false;
        legacyExplicitRange = false;
        clearAwaitingParam();
        fromEl.value = '';
        toEl.value = '';
        loadBookings();
      }
    });

    loadBookings();
  });
})();