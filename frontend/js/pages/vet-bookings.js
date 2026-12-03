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
      const out = { status: '', record: '', from: '', to: '', awaitingClose: false, any: false };
      const st = q.get('status');
      if (st && VALID_STATUSES.has(st)) { out.status = st; out.any = true; }
      const rec = q.get('record');
      if (rec && VALID_RECORDS.has(rec)) { out.record = rec; out.any = true; }
      if (q.get('awaitingClose') === '1') { out.awaitingClose = true; out.any = true; }
      const date = q.get('date');
      if (isRealYmd(date)) {
        out.from = date;
        out.to = date;
        out.any = true;
      } else {
        if (isRealYmd(q.get('from'))) { out.from = q.get('from'); out.any = true; }
        if (isRealYmd(q.get('to'))) { out.to = q.get('to'); out.any = true; }
      }
      return out;
    }

    let searchTimer = null;
    let awaitingCloseFilter = false;
    const today = todayVnIso();
    const urlFilters = readUrlFilters();
    if (urlFilters.any) {
      if (statusEl) statusEl.value = urlFilters.status;
      if (recordEl) recordEl.value = urlFilters.record;
      awaitingCloseFilter = Boolean(urlFilters.awaitingClose);
      fromEl.value = urlFilters.from;
      toEl.value = urlFilters.to;
    } else {
      fromEl.value = today;
      toEl.value = today;
    }

    function updateQuickButtons() {
      const t = todayVnIso();
      const isToday = fromEl.value === t && toEl.value === t;
      todayBtn.classList.toggle('btn-primary', isToday);
      todayBtn.classList.toggle('btn-outline', !isToday);
      const isAll = !fromEl.value && !toEl.value;
      allBtn.classList.toggle('btn-primary', isAll);
      allBtn.classList.toggle('btn-ghost', !isAll);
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
      const items = Array.isArray(data) ? data : (Array.isArray(data?.items) ? data.items : []);
      currentMeta = meta || { page: currentPage, limit: 20, total: items.length, totalPages: 1 };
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
        fromEl.value = t;
        toEl.value = t;
        loadBookings();
      } else if (action === 'filter-all') {
        awaitingCloseFilter = false;
        fromEl.value = '';
        toEl.value = '';
        const u = new URL(window.location.href);
        u.searchParams.delete('awaitingClose');
        if (window.history && window.history.replaceState) window.history.replaceState(null, '', u.toString());
        loadBookings();
      }
    });

    loadBookings();
  });
})();
