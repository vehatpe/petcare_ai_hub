/* Doanh thu toàn hệ thống (trang quản trị): biểu đồ cột theo ngày / tháng / quý. Số liệu thật từ API. */
(function () {
  'use strict';
  const root = document.getElementById('revenuePanel');
  if (!root || !window.Api || !window.Fmt) return;
  const esc = window.Fmt.esc;
  const money = (n) => window.Fmt.vnd(n || 0);
  const now = new Date();
  const state = { period: 'day', year: now.getFullYear(), month: now.getMonth() + 1 };
  const LABELS = { day: 'Theo ngày', month: 'Theo tháng', quarter: 'Theo quý' };
  const option = (value, text, current) => `<option value="${value}"${value === current ? ' selected' : ''}>${text}</option>`;

  root.innerHTML = '<div class="dash-section admin-stat-card rev-section"><div id="adminRevControls"></div><div id="adminRevResult" aria-live="polite"></div></div>';
  const controls = root.querySelector('#adminRevControls');
  const out = root.querySelector('#adminRevResult');
  if (!controls || !out) return;

  function chart(buckets) {
    const W = 760, H = 240, T = 20, B = 30, plot = H - T - B;
    const max = Math.max(1, ...buckets.map((b) => b.total));
    const step = W / buckets.length;
    const every = buckets.length > 16 ? 2 : 1;
    const bars = buckets.map((b, i) => {
      const h = b.total ? Math.max(3, (b.total / max) * plot) : 2;
      const x = i * step + step * 0.15;
      return `<rect class="${b.total ? 'rev-bar' : 'rev-bar-zero'}" x="${x.toFixed(1)}" y="${(T + plot - h).toFixed(1)}" width="${(step * 0.7).toFixed(1)}" height="${h.toFixed(1)}" rx="3"><title>${esc(b.label)}: ${esc(money(b.total))} (${b.count} lượt)</title></rect>`
        + (i % every ? '' : `<text class="rev-tick" x="${(i * step + step / 2).toFixed(1)}" y="${H - 10}" text-anchor="middle">${esc(b.label)}</text>`);
    }).join('');
    return `<div class="rev-chart-wrap"><svg class="rev-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Biểu đồ cột doanh thu"><text class="rev-tick" x="0" y="12">Cao nhất: ${esc(money(Math.max(0, ...buckets.map((b) => b.total))))}</text>${bars}</svg></div>`;
  }

  const list = (title, rows) => (rows.length ? `<h3>${title}</h3><ul class="history-list">${rows.map((r) =>
    `<li class="history-item"><strong>${esc(r.name)}</strong>: ${esc(money(r.total))} (${r.count} lượt)</li>`).join('')}</ul>` : '');

  function renderControls() {
    const years = [0, 1, 2, 3].map((i) => now.getFullYear() - i);
    controls.innerHTML = `<div class="dash-section-head rev-head"><div><h2>Doanh thu dịch vụ hoàn tất</h2>
      <p class="pet-summary">Doanh thu tính theo ngày hẹn và giá đã chốt; tiền thực thu tính riêng.</p></div><div class="rev-controls">
      <div class="rev-period-group" role="group" aria-label="Chọn kỳ thống kê">${Object.keys(LABELS).map((p) =>
        `<button type="button" class="btn btn-sm rev-period-btn${state.period === p ? ' btn-primary is-active' : ' btn-outline'}" data-period="${p}" aria-pressed="${state.period === p}">${LABELS[p]}</button>`).join('')}</div>
      <select class="form-control rev-select" data-field="year" aria-label="Chọn năm">${years.map((y) => option(y, `Năm ${y}`, state.year)).join('')}</select>
      ${state.period === 'day' ? `<select class="form-control rev-select" data-field="month" aria-label="Chọn tháng">${Array.from({ length: 12 }, (_, i) => option(i + 1, `Tháng ${i + 1}`, state.month)).join('')}</select>` : ''}
      </div></div>`;
  }

  let latest = 0;
  async function load() {
    const ticket = ++latest;
    renderControls();
    out.innerHTML = '<p class="text-muted">Đang tải...</p>';
    try {
      const q = new URLSearchParams({ period: state.period, year: state.year, month: state.month });
      const d = await window.Api.get(`/admin/revenue?${q}`);
      if (ticket !== latest) return;
      out.innerHTML = `<div class="rev-summary-grid">
        <div class="rev-kpi"><span class="rev-kpi-label">Doanh thu kỳ đang chọn</span><strong class="rev-kpi-value">${esc(money(d.total))}</strong><span class="rev-kpi-sub">${d.count} lịch hoàn tất</span></div>
        <div class="rev-kpi"><span class="rev-kpi-label">Tiền thực thu trong kỳ</span><strong class="rev-kpi-value">${esc(money(d.collectedVnd))}</strong><span class="rev-kpi-sub">Theo ngày nhận tiền, đã trừ hoàn</span></div>
        <div class="rev-kpi"><span class="rev-kpi-label">Còn phải thu trong kỳ</span><strong class="rev-kpi-value">${esc(money(d.outstandingVnd))}</strong><span class="rev-kpi-sub">Lịch đã hoàn tất chưa thu đủ</span></div>
        </div>${chart(d.buckets)}
        ${d.count ? list('Theo cơ sở', d.byProvider) + list('Theo dịch vụ', d.byService) : '<p class="admin-empty-note">Chưa có lịch hoàn tất trong kỳ này.</p>'}`;
    } catch (err) {
      if (ticket === latest) out.innerHTML = `<p class="text-muted">${esc((err && err.message) || 'Không tải được doanh thu.')}</p>`;
    }
  }

  controls.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-period]');
    if (btn) { state.period = btn.dataset.period; load(); }
  });
  controls.addEventListener('change', (e) => {
    const field = e.target.dataset && e.target.dataset.field;
    if (field) { state[field] = Number(e.target.value); load(); }
  });
  load();
})();
