/* Thống kê doanh thu dùng chung cho trang cơ sở và trang quản trị. Số liệu thật từ API. */
(function () {
  'use strict';
  const root = document.getElementById('revenuePanel');
  if (!root || !window.Api || !window.Fmt) return;
  const esc = window.Fmt.esc;
  const money = (n) => `${Number(n || 0).toLocaleString('vi-VN')} ₫`;
  const table = (title, rows) => (rows.length ? `<h3>${title}</h3><ul class="history-list">${rows.map((r) =>
    `<li class="history-item"><strong>${esc(r.name)}</strong>: ${money(r.total)} (${r.count} lượt)</li>`).join('')}</ul>` : '');

  root.innerHTML = `<div class="panel"><div class="panel-header"><h2>Doanh thu dịch vụ</h2></div><div class="panel-body">
    <form id="revenueForm">
      <label>Từ ngày <input type="date" name="from" class="form-control"></label>
      <label>Đến ngày <input type="date" name="to" class="form-control"></label>
      <button type="submit" class="btn btn-outline btn-sm">Xem</button>
    </form>
    <p class="text-muted">Tính theo giá đã chốt của lịch đã hoàn tất; chưa phải số tiền thực thu.</p>
    <div id="revenueResult" aria-live="polite"><p class="text-muted">Chọn khoảng ngày rồi bấm Xem (để trống là tháng này).</p></div></div></div>`;
  const form = root.querySelector('#revenueForm');
  const out = root.querySelector('#revenueResult');
  if (!form || !out) return;

  async function load() {
    const q = new URLSearchParams();
    if (form.from.value) q.set('from', form.from.value);
    if (form.to.value) q.set('to', form.to.value);
    out.textContent = 'Đang tải...';
    try {
      const d = await window.Api.get(root.dataset.url + (q.toString() ? `?${q}` : ''));
      form.from.value = d.from;
      form.to.value = d.to;
      out.innerHTML = d.count
        ? `<p><strong>${money(d.total)}</strong> từ ${d.count} lượt hoàn tất</p>${table('Theo cơ sở', d.byProvider)}${table('Theo dịch vụ', d.byService)}${table('Theo ngày', d.byDay)}`
        : '<p class="text-muted">Chưa có lịch hoàn tất trong khoảng này.</p>';
    } catch (err) {
      out.textContent = (err && err.message) || 'Không tải được doanh thu.';
    }
  }
  form.addEventListener('submit', (e) => { e.preventDefault(); load(); });
  // Chỉ tải khi người dùng bấm Xem, không gọi API thừa lúc mở trang.
})();
