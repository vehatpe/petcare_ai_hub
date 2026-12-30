/** Bảng giá thuốc của cơ sở (dùng khi thêm thuốc từ đơn vào thanh toán). */
(function () {
  'use strict';
  const root = document.getElementById('drugPanel');
  if (!root || !window.Api || !root.querySelector('form')) return;
  const esc = (v) => Fmt.esc(v);
  const form = root.querySelector('form');
  const list = root.querySelector('[data-drug-list]');
  let items = [];
  let editing = null;

  function render(next) {
    items = next;
    list.innerHTML = items.length ? `<div class="bdocs-scroll"><table class="bdocs-table">
      <thead><tr><th>Tên thuốc</th><th>Đơn vị</th><th class="bdocs-num">Đơn giá</th><th></th></tr></thead>
      <tbody>${items.map((d) => `<tr><td>${esc(d.name)}</td><td>${esc(d.unit)}</td><td class="bdocs-num">${esc(Fmt.vnd(d.priceVnd))}</td>
        <td><button type="button" class="btn btn-ghost btn-sm" data-edit="${esc(d.id)}">Sửa</button>
        <button type="button" class="btn btn-ghost btn-sm" data-remove="${esc(d.id)}">Gỡ</button></td></tr>`).join('')}</tbody></table></div>`
      : '<p class="text-muted">Chưa có thuốc nào trong bảng giá.</p>';
  }

  function reset() {
    editing = null;
    form.reset();
    form.querySelector('[type="submit"]').textContent = 'Thêm thuốc';
  }

  async function run(work, message) {
    try {
      const out = await work();
      render(out.items);
      if (message) Toast.show({ title: 'Thành công', message, type: 'success' });
      return true;
    } catch (err) {
      Toast.show({ title: 'Không thực hiện được', message: err.message, type: 'danger' });
      return false;
    }
  }

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const values = Object.fromEntries(new FormData(form));
    const ok = await run(() => (editing ? Api.put(`/provider/drugs/${editing}`, values) : Api.post('/provider/drugs', values)), 'Đã lưu bảng giá.');
    if (ok) reset();
  });
  list.addEventListener('click', (e) => {
    const edit = e.target.closest('[data-edit]');
    if (edit) {
      const d = items.find((x) => x.id === edit.dataset.edit);
      editing = d.id;
      form.elements.name.value = d.name;
      form.elements.unit.value = d.unit;
      form.elements.priceVnd.value = d.priceVnd;
      form.querySelector('[type="submit"]').textContent = 'Lưu thay đổi';
      form.elements.name.focus();
      return;
    }
    const remove = e.target.closest('[data-remove]');
    if (remove) run(() => Api.del(`/provider/drugs/${remove.dataset.remove}`), 'Đã gỡ khỏi bảng giá.').then(reset);
  });
  run(() => Api.get('/provider/drugs'));
})();
