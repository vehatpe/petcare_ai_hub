/**
 * PetCare AI Hub - Admin: lịch hẹn toàn hệ thống (R5, chỉ đọc)
 * GET /admin/bookings (lọc + phân trang) và GET /admin/bookings/:id (chi tiết, server ghi AuditLog).
 * Không hiển thị email/SĐT khách hay ghi chú tự do (server không trả). Mọi chuỗi vào innerHTML qua Fmt.esc.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const me = AuthService.currentUser();
  if (!me || me.role !== 'admin') return;

  const esc = Fmt.esc;
  const PAGE_SIZE = 20;
  const STATUS = {
    pending: { label: 'Chờ xác nhận', badge: 'badge-warning' },
    confirmed: { label: 'Đã xác nhận', badge: 'badge-info' },
    completed: { label: 'Đã hoàn tất', badge: 'badge-success' },
    cancelled: { label: 'Đã hủy', badge: 'badge-danger' },
    no_show: { label: 'Vắng mặt', badge: 'badge-dark' }
  };
  const CANCELLED_BY = { customer: 'Khách hàng', provider: 'Cơ sở', system: 'Hệ thống' };

  const listEl = document.getElementById('bookingListContainer');
  const pagerEl = document.getElementById('pagerWrap');
  const totalEl = document.getElementById('bookingTotal');
  const form = document.getElementById('filterForm');
  const errorEl = document.getElementById('filterError');
  const searchInput = document.getElementById('searchInput');
  const statusSel = document.getElementById('statusFilter');
  const providerSel = document.getElementById('providerFilter');
  const providerHint = document.getElementById('providerHint');
  const fromInput = document.getElementById('fromDate');
  const toInput = document.getElementById('toDate');
  const backdrop = document.getElementById('detailBackdrop');
  const dialogEl = document.getElementById('detailDialog');
  const detailBody = document.getElementById('detailBody');

  let page = 1;
  let applied = {}; // bộ lọc đang áp dụng (đã kiểm tra)
  let loadSeq = 0;
  let detailSeq = 0;
  let lastTrigger = null;

  const hasFilters = () => Object.keys(applied).length > 0;

  function statusBadge(status) {
    const s = STATUS[status] || { label: String(status || '—'), badge: 'badge-dark' };
    return `<span class="badge ${esc(s.badge)}">${esc(s.label)}</span>`;
  }

  /* ---------- Bộ lọc ---------- */
  function readFilters() {
    const f = {};
    const q = searchInput.value.trim();
    if (q) f.q = q;
    if (statusSel.value) f.status = statusSel.value;
    if (providerSel.value) f.providerId = providerSel.value;
    if (fromInput.value) f.from = fromInput.value;
    if (toInput.value) f.to = toInput.value;
    return f;
  }

  function validateFilters(f) {
    if (f.q && f.q.length > 100) return 'Từ khóa tìm kiếm tối đa 100 ký tự.';
    if (f.from && f.to && f.from > f.to) return 'Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.';
    return '';
  }

  function applyFilters() {
    const f = readFilters();
    const problem = validateFilters(f);
    errorEl.textContent = problem;
    if (problem) return;
    applied = f;
    load(1);
  }

  function resetFilters() {
    searchInput.value = '';
    statusSel.value = '';
    providerSel.value = '';
    fromInput.value = '';
    toInput.value = '';
    errorEl.textContent = '';
    applied = {};
    load(1);
  }

  /* ---------- Danh sách ---------- */
  function renderItem(b) {
    const provider = b.provider || {};
    const closed = provider.isActive === false ? ' <span class="badge badge-dark">Cơ sở đang khóa</span>' : '';
    const vet = b.vet && b.vet.name ? ` · Bác sĩ ${esc(b.vet.name)}` : '';
    return `
      <li class="pet-row pet-row--booking">
        <div class="pet-main">
          <div class="u-flex-title">
            <h3 class="pet-name u-m-0">${esc(b.serviceName)}</h3>
            ${statusBadge(b.status)}
          </div>
          <p class="pet-summary u-mb-1">Mã <strong>${esc(b.code)}</strong> · ${esc(Fmt.dateOnly(b.date))} ${esc(b.time)}</p>
          <p class="pet-summary u-mb-1">${esc(provider.name || 'Cơ sở không xác định')}${closed}${vet}</p>
          <p class="pet-summary u-mb-1">Thú cưng ${esc(b.petName)} · Khách ${esc(b.customerName || 'không rõ')}</p>
        </div>
        <div class="pet-actions">
          <button type="button" class="btn btn-outline btn-sm" data-action="view-booking" data-id="${esc(b.id)}">Xem chi tiết</button>
        </div>
      </li>`;
  }

  function renderEmpty() {
    if (hasFilters()) {
      return `
        <div class="empty-state">
          <p>Không có lịch hẹn nào phù hợp bộ lọc hiện tại.</p>
          <button type="button" class="btn btn-outline btn-sm" data-action="reset-filters">Xóa bộ lọc</button>
        </div>`;
    }
    return '<div class="empty-state"><p>Hệ thống chưa có lịch hẹn nào.</p></div>';
  }

  async function load(nextPage) {
    page = nextPage;
    const seq = ++loadSeq;
    pagerEl.hidden = true;
    pagerEl.innerHTML = '';
    await Panel.load(
      listEl,
      async () => {
        const out = await Api.get('/admin/bookings', { ...applied, page, limit: PAGE_SIZE }, { withMeta: true });
        return seq === loadSeq ? out : null;
      },
      (out) => {
        if (!out) return;
        const items = Array.isArray(out.data && out.data.items) ? out.data.items : [];
        const meta = out.meta || {};
        totalEl.textContent = String(Number(meta.total) || 0);
        listEl.innerHTML = items.length
          ? `<ul class="pet-list u-list-reset">${items.map(renderItem).join('')}</ul>`
          : renderEmpty();
        const pagerHtml = Pager.render(meta);
        pagerEl.innerHTML = pagerHtml;
        pagerEl.hidden = !pagerHtml;
      },
      { loading: 'Đang tải lịch hẹn…' }
    );
  }

  /* ---------- Chi tiết ---------- */
  const row = (label, value) => `<div><dt>${esc(label)}</dt><dd>${value}</dd></div>`;
  const when = (iso) => (iso ? esc(Fmt.dateTime(iso)) : '—');

  function renderDetail(b) {
    const provider = b.provider || {};
    const cancelled = b.status === 'cancelled';
    const cancelRows = cancelled
      ? row('Người hủy', esc(CANCELLED_BY[b.cancelledBy] || 'Không rõ'))
        + row('Lý do hủy', b.cancelReason ? esc(b.cancelReason) : '—')
        + row('Hủy lúc', when(b.cancelledAt))
      : '';
    detailBody.innerHTML = `
      <dl class="detail-grid">
        ${row('Mã lịch', esc(b.code))}
        ${row('Trạng thái', statusBadge(b.status))}
        ${row('Thời điểm hẹn', `${esc(Fmt.dateOnly(b.date))} ${esc(b.time)}`)}
        ${row('Cơ sở', `${esc(provider.name || '—')}${provider.isActive === false ? ' (đang khóa)' : ''}`)}
        ${row('Dịch vụ', esc(b.serviceName))}
        ${row('Giá', esc(Fmt.vnd(b.priceVnd)))}
        ${row('Thú cưng', esc(b.petName))}
        ${row('Khách', esc(b.customerName || 'Không rõ'))}
        ${row('Bác sĩ', b.vet ? esc(b.vet.name || 'Không rõ') : 'Chưa phân công')}
        ${row('Số lần chuyển bác sĩ', esc(String(b.transferCount || 0)))}
        ${row('Tạo lúc', when(b.createdAt))}
        ${row('Xác nhận lúc', when(b.confirmedAt))}
        ${row('Hoàn tất lúc', when(b.completedAt))}
        ${row('Vắng mặt lúc', when(b.noShowAt))}
        ${cancelRows}
      </dl>
      <p><button type="button" class="btn btn-outline btn-sm" data-action="payments" data-id="${esc(b.id)}">Thanh toán và hoàn tiền</button></p>
      <p class="form-hint">Chỉ xem. Liên hệ và ghi chú của khách không hiển thị ở đây; lượt xem này được ghi nhật ký quản trị.</p>`;
  }

  function renderDetailError(id, message) {
    detailBody.innerHTML = `
      <div class="panel-error" role="alert">
        <p>${esc(message || 'Không tải được chi tiết lịch hẹn.')}</p>
        <button type="button" class="btn btn-outline btn-sm" data-action="retry-detail" data-id="${esc(id)}">Thử lại</button>
      </div>`;
  }

  async function openDetail(id) {
    const seq = ++detailSeq;
    backdrop.hidden = false;
    document.body.classList.add('dialog-open');
    detailBody.innerHTML = '<p class="panel-loading" role="status">Đang tải chi tiết…</p>';
    dialogEl.focus();
    try {
      const data = await Api.get(`/admin/bookings/${encodeURIComponent(id)}`);
      if (seq !== detailSeq) return;
      renderDetail(data.booking);
    } catch (err) {
      if (seq !== detailSeq) return;
      renderDetailError(id, err.message);
    }
  }

  function closeDetail() {
    detailSeq += 1;
    backdrop.hidden = true;
    detailBody.innerHTML = '';
    document.body.classList.remove('dialog-open');
    if (lastTrigger && typeof lastTrigger.focus === 'function') lastTrigger.focus();
    lastTrigger = null;
  }

  /* ---------- Danh sách cơ sở cho bộ lọc (không chặn trang nếu lỗi) ---------- */
  async function loadProviders() {
    try {
      const out = await Api.get('/admin/providers', { limit: 50 }, { withMeta: true });
      const items = Array.isArray(out.data && out.data.items) ? out.data.items : [];
      providerSel.innerHTML = '<option value="">Tất cả cơ sở</option>' + items.map((p) => (
        `<option value="${esc(p.providerId)}">${esc(p.name)}${p.area ? ` — ${esc(p.area)}` : ''}</option>`
      )).join('');
      const more = out.meta && Number(out.meta.totalPages) > 1;
      providerHint.textContent = more ? 'Chỉ liệt kê 50 cơ sở đầu theo tên; dùng ô tìm kiếm để tìm cơ sở khác.' : '';
      providerHint.hidden = !more;
    } catch (_) {
      providerHint.textContent = 'Không tải được danh sách cơ sở; vẫn có thể tìm theo tên cơ sở ở ô tìm kiếm.';
      providerHint.hidden = false;
    }
  }

  /* ---------- Sự kiện ---------- */
  form.addEventListener('submit', (e) => { e.preventDefault(); applyFilters(); });
  [statusSel, providerSel, fromInput, toInput].forEach((el) => el.addEventListener('change', applyFilters));
  document.getElementById('resetBtn').addEventListener('click', resetFilters);
  document.getElementById('refreshBtn').addEventListener('click', () => load(page));

  listEl.addEventListener('click', (e) => {
    const view = e.target.closest('[data-action="view-booking"]');
    if (view) {
      lastTrigger = view;
      openDetail(view.getAttribute('data-id'));
      return;
    }
    if (e.target.closest('[data-action="reset-filters"]')) resetFilters();
  });
  detailBody.addEventListener('click', (e) => {
    const money = e.target.closest('[data-action="payments"]');
    if (money) { closeDetail(); window.BookingDocs.openPayments(money.dataset.id, 'admin'); return; }
    const retry = e.target.closest('[data-action="retry-detail"]');
    if (retry) openDetail(retry.getAttribute('data-id'));
  });
  Pager.bind(pagerEl, (nextPage) => load(nextPage));
  document.getElementById('detailCloseX').addEventListener('click', closeDetail);
  document.getElementById('detailCloseBtn').addEventListener('click', closeDetail);
  backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeDetail(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !backdrop.hidden) closeDetail(); });

  loadProviders();
  load(1);
  window.BookingDocs?.mountMoneyTasks?.(document.getElementById('moneyTasks'), 'admin');
});
