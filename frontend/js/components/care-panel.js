/* Tiếp đón, đề xuất đổi giờ, đổi ca, khiếu nại, đánh giá, đặt lịch tại quầy. Dùng chung nhiều trang. */
(function () {
  'use strict';
  const { esc } = Fmt;
  const role = () => window.AuthService?.currentUser?.()?.role;
  const opt = (list) => list.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  const field = (label, control) => `<label class="bdocs-cell"><span>${label}</span>${control}</label>`;
  const input = (name, extra = '') => `<input class="form-control" name="${name}" ${extra}>`;
  const SLOTS = ['07:00', '08:30', '10:00', '14:00', '15:30', '17:00'].map((t) => [t, t]);
  const COMPLAINT = { open: 'Chờ cơ sở trả lời', answered: 'Cơ sở đã trả lời', escalated: 'Chờ quản trị viên', closed: 'Đã đóng' };
  const KIND = { no_show: 'Ghi vắng mặt', charge: 'Phí phát sinh' };
  const RESULT = { keep: 'Giữ nguyên', partial: 'Hoàn một phần', full: 'Hoàn đủ' };

  const toast = (message, type = 'success') => Toast.show({ title: type === 'success' ? 'Thành công' : 'Không thực hiện được', message, type });
  async function send(button, fn, message, after = () => window.location.reload()) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      const data = await fn();
      toast(typeof message === 'function' ? message(data) : message);
      setTimeout(() => after(data), 700);
    } catch (e) {
      toast(e.message || 'Vui lòng thử lại.', 'error');
      button.disabled = false;
    }
  }

  /** Hộp thoại có một biểu mẫu ngắn. */
  function ask(title, fields, submitLabel, onSubmit) {
    window.BookingDocs.openDialog(title, (el) => {
      el.innerHTML = `<form class="bdocs-upload" novalidate>${fields}<button type="submit" class="btn btn-primary btn-sm">${submitLabel}</button></form>`;
      const form = el.querySelector('form');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        onSubmit(Object.fromEntries(new FormData(form)), form.querySelector('[type="submit"]'));
      });
    });
  }

  const booking = (id) => `/bookings/${encodeURIComponent(id)}`;
  const ACTIONS = {
    'check-in': (id) => ask('Khách đã đến', field('Cân nặng (kg)', input('weightKg', 'inputmode="decimal"')) + field('Đồ gửi kèm', input('items', 'maxlength="500"')) + field('Ghi chú', input('note', 'maxlength="500"')), 'Tiếp nhận',
      (v, btn) => send(btn, () => Api.post(`${booking(id)}/check-in`, v), 'Đã tiếp nhận thú cưng.')),
    'undo-check-in': (id, btn) => send(btn, () => Api.del(`${booking(id)}/check-in`), 'Đã hoàn tác.'),
    propose: (id) => ask('Đề xuất giờ mới', field('Ngày', input('date', 'type="date"')) + field('Khung giờ', `<select class="form-control" name="time">${opt(SLOTS)}</select>`) + field('Lý do', input('reason', 'maxlength="300"')), 'Gửi cho khách',
      (v, btn) => send(btn, () => Api.post(`${booking(id)}/proposals`, v), 'Đã gửi đề xuất cho khách.')),
    'accept-proposal': (id, btn) => send(btn, () => Api.patch(`/proposals/${encodeURIComponent(id)}`, { accept: true }), 'Đã đổi sang giờ mới.'),
    'decline-proposal': (id, btn) => send(btn, () => Api.patch(`/proposals/${encodeURIComponent(id)}`, { accept: false }), 'Đã hủy lịch, tiền đã trả sẽ được hoàn đủ.'),
    swap: (id) => ask('Xin đổi ca', field('Lý do', input('reason', 'maxlength="300"')), 'Gửi',
      (v, btn) => send(btn, () => Api.post(`/vet/bookings/${encodeURIComponent(id)}/swap`, v), (d) => (d.reassigned ? `Đã chuyển lịch cho ${d.vetName}.` : 'Chưa có bác sĩ thay, cơ sở đã được báo.'))),
    'complain-no_show': (id) => complain(id, 'no_show'),
    'complain-charge': (id) => complain(id, 'charge')
  };
  function complain(id, kind) {
    ask(`Khiếu nại: ${KIND[kind]}`, field('Nội dung', input('content', 'maxlength="500"')), 'Gửi khiếu nại',
      (v, btn) => send(btn, () => Api.post(`${booking(id)}/complaints`, { kind, content: v.content }), 'Đã gửi khiếu nại.'));
  }

  /* ---------- Danh sách khiếu nại ---------- */
  async function complaints(el) {
    let items;
    try { items = (await Api.get('/complaints')).items; } catch (_) { return; }
    if (!items.length) return;
    const me = role();
    const button = (c, action, label) => `<button type="button" class="btn btn-outline btn-sm" data-complaint="${action}" data-id="${esc(c.id)}">${label}</button>`;
    const actions = (c) => {
      if (me === 'provider' && c.status === 'open') return button(c, 'reply', 'Trả lời');
      if (me === 'customer' && c.status === 'answered') return button(c, 'accept', 'Đồng ý') + button(c, 'escalate', 'Chuyển quản trị viên');
      if (me === 'admin' && c.status === 'escalated') return button(c, 'resolve', 'Quyết định');
      return '';
    };
    el.innerHTML = `<section class="bdocs-tasks"><h2>Khiếu nại</h2><ul class="bdocs-files">${items.map((c) => `<li class="bdocs-file"><span>${esc(KIND[c.kind])} · ${esc(c.serviceName)} · mã ${esc(c.code)} · <strong>${esc(COMPLAINT[c.status])}</strong><br>Khách: ${esc(c.content)}${c.reply ? `<br>Cơ sở: ${esc(c.reply)}${c.offerVnd ? ` (đề nghị hoàn ${esc(Fmt.vnd(c.offerVnd))})` : ''}` : ''}${c.resolution ? `<br>Kết quả: ${esc(RESULT[c.resolution])} ${c.refundVnd ? esc(Fmt.vnd(c.refundVnd)) : ''}${c.adminNote ? ` · ${esc(c.adminNote)}` : ''}` : ''}</span><span>${actions(c)}</span></li>`).join('')}</ul></section>`;
    const url = (id) => `/complaints/${encodeURIComponent(id)}`;
    el.querySelectorAll('[data-complaint]').forEach((btn) => btn.addEventListener('click', () => {
      const c = items.find((x) => x.id === btn.dataset.id);
      const action = btn.dataset.complaint;
      if (action === 'reply') {
        ask('Trả lời khiếu nại', field('Phản hồi', input('reply', 'maxlength="500"')) + field(`Đề nghị hoàn (tối đa ${esc(Fmt.vnd(c.maxRefundVnd))})`, input('offerVnd', 'inputmode="numeric" value="0"')), 'Gửi',
          (v, s) => send(s, () => Api.patch(url(c.id), { action, ...v }), 'Đã trả lời khiếu nại.'));
      } else if (action === 'resolve') {
        ask('Quyết định khiếu nại', field('Kết quả', `<select class="form-control" name="decision">${opt(Object.entries(RESULT))}</select>`) + field(`Số tiền nếu hoàn một phần (tối đa ${esc(Fmt.vnd(c.maxRefundVnd))})`, input('refundVnd', 'inputmode="numeric"')) + field('Ghi chú', input('note', 'maxlength="500"')), 'Xác nhận',
          (v, s) => send(s, () => Api.patch(url(c.id), { action, ...v }), 'Đã ra quyết định.'));
      } else send(btn, () => Api.patch(url(c.id), { action }), 'Đã cập nhật khiếu nại.');
    }));
  }

  /* ---------- Đánh giá ---------- */
  function reviews(el) {
    const title = role() === 'admin' ? 'Kiểm duyệt đánh giá' : 'Trả lời đánh giá';
    el.innerHTML = `<p><button type="button" class="btn btn-outline btn-sm" data-open-reviews>${title}</button></p>`;
    const open = el.querySelector('[data-open-reviews]');
    if (open) open.addEventListener('click', () => showReviews(el));
  }

  async function showReviews(el) {
    const me = role();
    let items;
    try { items = (await Api.get(me === 'admin' ? '/admin/reviews' : '/provider/review-replies')).items; } catch (_) { return; }
    if (!items.length) { toast('Chưa có đánh giá nào.'); return; }
    el.innerHTML = `<section class="bdocs-tasks"><h2>${me === 'admin' ? 'Kiểm duyệt đánh giá' : 'Trả lời đánh giá'}</h2><ul class="bdocs-files">${items.map((r) => `<li class="bdocs-file"><span>${esc(r.providerName || '')} · ${esc(String(r.rating))}/5 · ${esc(r.comment || 'Không có nhận xét')}${r.reply ? `<br>Phản hồi: ${esc(r.reply)}` : ''}${r.hiddenAt ? `<br><strong>Đã ẩn:</strong> ${esc(r.hiddenReason || '')}` : ''}</span><span>${
      me === 'admin' ? (r.hiddenAt ? '' : `<button type="button" class="btn btn-outline btn-sm" data-review="hide" data-id="${esc(r.id)}">Ẩn</button>`)
        : (r.reply || r.hiddenAt ? '' : `<button type="button" class="btn btn-outline btn-sm" data-review="reply" data-id="${esc(r.id)}">Trả lời</button>`)}</span></li>`).join('')}</ul></section>`;
    el.querySelectorAll('[data-review]').forEach((btn) => btn.addEventListener('click', () => {
      const { review: action, id } = btn.dataset;
      const name = action === 'hide' ? 'reason' : 'reply';
      const url = action === 'hide' ? `/admin/reviews/${encodeURIComponent(id)}/hide` : `/provider/reviews/${encodeURIComponent(id)}/reply`;
      ask(action === 'hide' ? 'Ẩn đánh giá' : 'Trả lời đánh giá', field(action === 'hide' ? 'Lý do' : 'Phản hồi (chỉ một lần)', input(name, 'maxlength="300"')), 'Xác nhận',
        (v, s) => send(s, () => Api.post(url, v), 'Đã cập nhật đánh giá.'));
    }));
  }

  /* ---------- Đặt lịch tại quầy ---------- */
  function counter(el) {
    let services = [];
    el.innerHTML = `<section class="bdocs-tasks"><h2>Đặt lịch tại quầy</h2>
      <form class="bdocs-upload" data-lookup novalidate>${field('Số điện thoại của khách', input('phone', 'inputmode="tel" maxlength="15"'))}<button type="submit" class="btn btn-outline btn-sm">Tra cứu</button></form>
      <div data-counter-body></div></section>`;
    const body = el.querySelector('[data-counter-body]');
    if (!body) return;
    const onSubmit = (form, fn) => form.addEventListener('submit', (e) => { e.preventDefault(); fn(Object.fromEntries(new FormData(form)), form.querySelector('[type="submit"]')); });

    function bookingForm(found, password) {
      body.innerHTML = `<p><strong>${esc(found.customer.fullName)}</strong></p>${password ? `<p class="form-hint">Mật khẩu tạm (chỉ hiện một lần, khách phải đổi khi đăng nhập): <strong>${esc(password)}</strong></p>` : ''}
        <form class="bdocs-upload" data-book novalidate>
          ${field('Thú cưng', `<select class="form-control" name="petId">${opt(found.pets.map((p) => [p.id, p.name]))}</select>`)}
          ${field('Dịch vụ', `<select class="form-control" name="serviceId">${opt(services.filter((s) => s.isActive !== false).map((s) => [s.id || s.serviceId, s.name]))}</select>`)}
          ${field('Ngày', input('date', `type="date" value="${new Date().toLocaleDateString('en-CA')}"`))}
          ${field('Khung giờ', `<select class="form-control" name="time">${opt(SLOTS)}</select>`)}
          ${field('Ngày trả (lưu trú qua đêm)', input('checkoutDate', 'type="date"'))}
          <label class="bdocs-cell"><span>Khách xác nhận khai báo sức khỏe</span><input type="checkbox" name="healthDeclaration"></label>
          <label class="bdocs-cell"><span>Check-in luôn (chỉ khi giờ hẹn còn trong 60 phút)</span><input type="checkbox" name="checkInNow"></label>
          <button type="submit" class="btn btn-primary btn-sm">Đặt lịch</button>
        </form>`;
      const form = body.querySelector('[data-book]');
      // Chỉ đánh sẵn ô check-in khi khung giờ đang chọn còn trong 60 phút (hoặc đang diễn ra).
      const syncCheckIn = () => {
        const box = form.querySelector('[name="checkInNow"]');
        const minutes = (new Date(`${form.querySelector('[name="date"]').value}T${form.querySelector('[name="time"]').value}`) - new Date()) / 60000;
        const near = minutes <= 60 && minutes > -90;
        box.checked = near;
        box.disabled = !near;
      };
      form.addEventListener('change', (e) => { if (e.target.name === 'date' || e.target.name === 'time') syncCheckIn(); });
      syncCheckIn();
      onSubmit(form, (v, btn) => send(btn,
        () => Api.post('/provider/counter/bookings', { ...v, checkoutDate: v.checkoutDate || undefined, customerId: found.customer.id }),
        (d) => (v.checkInNow && !d.checkedIn ? `Đã đặt lịch mã ${d.code}. Chưa check-in được, hãy bấm "Khách đã đến" khi khách tới.` : `Đã đặt lịch mã ${d.code}.`)));
    }

    function newCustomerForm(phone) {
      body.innerHTML = `<p class="text-muted">Chưa có tài khoản với số này. Tạo tài khoản cho khách:</p>
        <form class="bdocs-upload" data-new novalidate>
          ${field('Họ tên', input('fullName', 'maxlength="100"'))}${field('Email', input('email', 'type="email" maxlength="254"'))}
          ${field('Tên thú cưng', input('name', 'maxlength="40"'))}
          ${field('Loài', `<select class="form-control" name="species">${opt([['dog', 'Chó'], ['cat', 'Mèo']])}</select>`)}
          ${field('Giới tính', `<select class="form-control" name="sex">${opt([['male', 'Đực'], ['female', 'Cái']])}</select>`)}
          ${field('Ngày sinh (ước chừng)', input('birthDate', 'type="date"'))}
          <button type="submit" class="btn btn-outline btn-sm">Tạo tài khoản</button></form>`;
      onSubmit(body.querySelector('[data-new]'), async (v, btn) => {
        btn.disabled = true;
        try {
          const made = await Api.post('/provider/counter/customers', { fullName: v.fullName, email: v.email, phone, pet: { name: v.name, species: v.species, sex: v.sex, birthDate: v.birthDate } });
          bookingForm(made, made.temporaryPassword);
        } catch (e) { toast(e.message || 'Vui lòng thử lại.', 'error'); btn.disabled = false; }
      });
    }

    onSubmit(el.querySelector('[data-lookup]'), async (v, btn) => {
      btn.disabled = true;
      try {
        services = (await Api.get('/provider/services', { limit: 50, page: 1 })).services;
        const found = await Api.post('/provider/counter/lookup', v);
        if (found.customer) bookingForm(found); else newCustomerForm(v.phone);
      } catch (e) { toast(e.message || 'Vui lòng thử lại.', 'error'); }
      btn.disabled = false;
    });
  }

  async function sources(el) {
    let d;
    try { d = await Api.get('/provider/source-report'); } catch (_) { return; }
    const row = (key) => d.sources.find((s) => s.source === key) || { count: 0, revenueVnd: 0 };
    el.innerHTML = `<section class="bdocs-tasks"><h2>Nguồn lịch hẹn tháng này</h2><dl class="bdocs-sum">${[['online', 'Đặt online'], ['counter', 'Tại quầy']].map(([k, l]) => `<div><dt>${l}</dt><dd>${row(k).count} lịch · ${esc(Fmt.vnd(row(k).revenueVnd))}</dd></div>`).join('')}</dl></section>`;
  }

  /** Trang chi tiết lịch của bác sĩ: nút xin đổi ca. */
  function vetSwap(el) {
    const id = new URLSearchParams(window.location.search).get('id');
    if (id) el.innerHTML = `<div class="container"><button type="button" class="btn btn-outline btn-sm" data-care="swap" data-id="${esc(id)}">Xin đổi ca</button></div>`;
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-care]');
    if (btn && ACTIONS[btn.dataset.care]) ACTIONS[btn.dataset.care](btn.dataset.id, btn);
  });
  document.addEventListener('DOMContentLoaded', () => {
    if (!role()) return;
    const mount = { careComplaints: role() !== 'vet' && complaints, careReviews: (role() === 'provider' || role() === 'admin') && reviews, careCounter: role() === 'provider' && counter, careSources: role() === 'provider' && sources, careVet: role() === 'vet' && vetSwap };
    for (const [id, fn] of Object.entries(mount)) {
      const el = document.getElementById(id);
      if (el && fn && el.dataset?.careSlot !== undefined) fn(el);
    }
  });
}());
