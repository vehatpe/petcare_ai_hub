/**
 * PetCare AI Hub - Thanh toán và hồ sơ khám của một lịch hẹn
 * BookingDocs.openPayments(bookingId, role)  -> hộp thoại thanh toán (customer | provider)
 * BookingDocs.openRecords(bookingId)         -> hộp thoại hồ sơ khám (chủ nuôi)
 * BookingDocs.mountRecords(el, bookingId)    -> khối hồ sơ khám đặt trong trang (bác sĩ được sửa nếu máy chủ cho phép)
 *
 * Exposed as window.BookingDocs
 */
(function () {
  'use strict';

  const esc = (v) => Fmt.esc(v);
  const base = (id) => `/bookings/${encodeURIComponent(id)}`;
  const PRINT = (type, id) => `print.html?type=${type}&booking=${encodeURIComponent(id)}`;
  const KIND = { deposit: 'Đặt cọc', balance: 'Thanh toán', refund: 'Hoàn tiền' };
  const METHOD = { online: 'Trên web', cash: 'Tiền mặt', transfer: 'Chuyển khoản', card: 'Thẻ' };

  const RX_FIELDS = [
    ['drugName', 'Tên thuốc', 150], ['dosage', 'Liều dùng', 100], ['frequency', 'Số lần dùng', 100],
    ['days', 'Số ngày', 3], ['note', 'Dặn dò', 300]
  ];
  const LAB_FIELDS = [
    ['testName', 'Xét nghiệm', 150], ['indicator', 'Chỉ số', 100], ['value', 'Giá trị', 100],
    ['unit', 'Đơn vị', 40], ['refRange', 'Tham chiếu', 100], ['note', 'Ghi chú', 300]
  ];

  const fail = (err) => Toast.show({ title: 'Không thực hiện được', message: err.message, type: 'danger' });

  function openDialog(title, mount) {
    const dlg = document.createElement('dialog');
    dlg.className = 'pc-dialog bdocs-dialog';
    dlg.setAttribute('aria-label', title);
    dlg.innerHTML = `
      <div class="pc-dialog-body">
        <div class="bdocs-head">
          <h2>${esc(title)}</h2>
          <button type="button" class="btn btn-ghost btn-sm" data-bdocs-close>Đóng</button>
        </div>
        <div data-bdocs-body></div>
      </div>`;
    dlg.addEventListener('click', (e) => {
      if (e.target === dlg || e.target.closest('[data-bdocs-close]')) dlg.close();
    });
    dlg.addEventListener('close', () => dlg.remove());
    document.body.appendChild(dlg);
    dlg.showModal();
    mount(dlg.querySelector('[data-bdocs-body]'));
    return dlg;
  }

  /** Gọi API một lần, khóa nút trong lúc chờ. */
  async function busy(btn, fn) {
    if (btn.disabled) return;
    btn.disabled = true;
    try { await fn(); } catch (err) { fail(err); } finally { btn.disabled = false; }
  }

  /* ---------- Thanh toán ---------- */
  const STATUS = { pending: 'Chờ đối chiếu', confirmed: 'Đã nhận', rejected: 'Chưa nhận được', void: 'Đã hủy phiếu' };
  const CHARGE = { medicine: 'Thuốc', lab: 'Xét nghiệm', vaccine: 'Tiêm chủng', surcharge: 'Phụ thu', discount: 'Giảm giá' };
  const COUNTER = [['cash', 'Tiền mặt'], ['transfer', 'Chuyển khoản'], ['card', 'Quẹt thẻ']];

  const statusText = (p) => (p.kind === 'refund'
    ? (p.status === 'pending' ? 'Chờ hoàn' : 'Đã hoàn')
    : (STATUS[p.status] || STATUS.confirmed));

  const options = (list) => list.map(([v, label]) => `<option value="${v}">${esc(label)}</option>`).join('');
  const field = (label, control) => `<label class="bdocs-cell"><span>${esc(label)}</span>${control}</label>`;
  const input = (name, extra = '') => `<input class="form-control" name="${name}" ${extra}>`;
  const lineTotal = (c) => (c.category === 'discount' ? '−' : '') + Fmt.vnd(c.quantity * c.unitPriceVnd);

  /** Khối thông tin chuyển khoản mẫu (demo): không phải mã QR thật. */
  function transferBox(data) {
    const choices = [];
    if (data.depositDueVnd > 0) choices.push(['deposit', `Đặt cọc ${Fmt.vnd(data.depositDueVnd)}`]);
    if (data.outstandingVnd > data.depositDueVnd) choices.push(['full', `Trả đủ ${Fmt.vnd(data.outstandingVnd)}`]);
    return `<form class="bdocs-transfer" data-claim novalidate>
      <div class="bdocs-qr" role="img" aria-label="Khung mã QR mẫu, không quét được">QR MẪU</div>
      <div>
        ${field('Số tiền chuyển', `<select class="form-control" name="purpose">${options(choices)}</select>`)}
        <p>Nội dung chuyển khoản: <strong>${esc(data.booking.code)}</strong></p>
        <p class="form-hint">Bản demo: không có tài khoản nhận thật, vui lòng không chuyển tiền.</p>
        ${field('Mã giao dịch (không bắt buộc)', input('reference', 'maxlength="100"'))}
        <button type="submit" class="btn btn-primary btn-sm">Tôi đã chuyển khoản</button>
      </div>
    </form>`;
  }

  function paymentActions(role, data, p) {
    // Admin chỉ đối chiếu thay khi cơ sở bị khóa (máy chủ kiểm tra).
    const btn = (action, label) => `<button type="button" class="btn btn-ghost btn-sm" data-row-action="${action}" data-id="${esc(p.id)}">${label}</button>`;
    if (p.kind === 'refund') return p.status === 'pending' && role !== 'customer' ? btn('refunded', 'Đã hoàn cho khách') : '';
    if (role === 'customer') return '';
    if (p.status === 'pending') return btn('confirm', 'Đã nhận') + btn('reject', 'Chưa nhận được');
    if (role !== 'provider' || data.formerBranch) return '';
    if (p.status === 'confirmed' && !data.invoice) return btn('void', 'Hủy phiếu');
    return '';
  }

  function chargesBlock(data) {
    const rows = data.charges.map((c) => `
      <tr${c.voidedAt ? ' class="bdocs-void"' : ''}>
        <td>${esc(CHARGE[c.category] || c.category)}</td>
        <td>${esc(c.description)}${c.voidedAt ? ` <small>(đã hủy: ${esc(c.voidReason || '')})</small>` : ''}</td>
        <td class="bdocs-num">${esc(String(c.quantity))} × ${esc(Fmt.vnd(c.unitPriceVnd))}</td>
        <td class="bdocs-num">${esc(lineTotal(c))}</td>
        <td>${data.canCharge && !c.voidedAt ? `<button type="button" class="btn btn-ghost btn-sm" data-row-action="void-charge" data-id="${esc(c.id)}">Hủy</button>` : ''}</td>
      </tr>`).join('');
    const form = data.canCharge ? `<form class="bdocs-upload" data-charge novalidate>
      ${field('Loại', `<select class="form-control" name="category">${options(Object.entries(CHARGE))}</select>`)}
      ${field('Nội dung', input('description', 'maxlength="150"'))}
      ${field('Số lượng', input('quantity', 'inputmode="numeric" value="1"'))}
      ${field('Đơn giá (đ)', input('unitPriceVnd', 'inputmode="numeric"'))}
      <button type="submit" class="btn btn-outline btn-sm">Thêm phí</button>
    </form>` : '';
    if (!rows && !form) return '';
    return `<section class="bdocs-section"><h3>Phí phát sinh và giảm giá</h3>
      ${rows ? `<div class="bdocs-scroll"><table class="bdocs-table"><tbody>${rows}</tbody></table></div>` : ''}${form}</section>`;
  }

  function renderPayments(el, id, role, data) {
    const b = data.booking;
    const payable = ['pending', 'confirmed', 'completed'].includes(b.status);
    const actions = [];
    if (role === 'provider' && data.canIssueInvoice) actions.push('<button type="button" class="btn btn-primary" data-issue-invoice>Xác nhận và gửi phiếu thanh toán</button>');
    if (data.invoice) actions.push(`<a class="btn btn-outline" href="${PRINT('invoice', id)}">Xem và in phiếu thanh toán</a>`);

    const rows = data.payments.map((p) => `
      <tr>
        <td>${esc(Fmt.dateLong(String(p.createdAt).slice(0, 10)))}</td>
        <td>${esc(KIND[p.kind] || p.kind)}</td>
        <td>${p.kind === 'refund' && p.status === 'pending' ? '—' : esc(METHOD[p.method] || p.method)}${p.reference ? ` <small>${esc(p.reference)}</small>` : ''}</td>
        <td>${esc(statusText(p))}${p.statusReason ? ` <small>${esc(p.statusReason)}</small>` : ''}</td>
        <td class="bdocs-num">${p.kind === 'refund' ? '−' : ''}${esc(Fmt.vnd(p.amountVnd))}</td>
        <td>${paymentActions(role, data, p)}</td>
      </tr>`).join('');

    let pay = '';
    if (role === 'customer' && payable) {
      if (data.pendingClaim) pay = '<p class="form-hint">Đã báo chuyển khoản. Cơ sở đang đối chiếu.</p>';
      else if (data.outstandingVnd > 0) {
        pay = transferBox(data)
          + '<p class="form-hint">Bạn cũng có thể trả tại quầy, cơ sở sẽ ghi nhận.</p>';
      }
    }
    if (role === 'provider' && payable && data.outstandingVnd > 0 && !data.pendingClaim) {
      pay = `<form class="bdocs-upload" data-counter novalidate>
        ${field('Thu tại quầy bằng', `<select class="form-control" name="method">${options(COUNTER)}</select>`)}
        ${field('Số tiền (đ)', input('amountVnd', `inputmode="numeric" value="${data.depositDueVnd > 0 ? data.depositDueVnd : data.outstandingVnd}"`))}
        ${field('Mã giao dịch', input('reference', 'maxlength="100"'))}
        ${field('Ghi chú', input('note', 'maxlength="300"'))}
        <button type="submit" class="btn btn-primary btn-sm">Ghi nhận đã thu</button>
      </form>`;
    }

    if (role === 'provider' && data.pendingClaim && !data.payments.some((p) => p.id === data.pendingClaim)) {
      pay = '<p class="form-hint">Khách đã báo chuyển khoản, đang chờ chi nhánh trước đối chiếu.</p>';
    }
    const summary = data.formerBranch
      ? `<p class="form-hint">Lịch đã chuyển sang chi nhánh khác. Bạn chỉ xử lý khoản chi nhánh mình đã thu.</p>
      <dl class="bdocs-sum"><div><dt>Chi nhánh bạn đã nhận</dt><dd>${esc(Fmt.vnd(data.paidVnd))}</dd></div></dl>`
      : `<dl class="bdocs-sum">
        <div><dt>Giá dịch vụ</dt><dd>${esc(Fmt.vnd(b.priceVnd))}</dd></div>
        <div><dt>Tổng phải trả</dt><dd>${esc(Fmt.vnd(data.totalVnd))}</dd></div>
        <div><dt>Tiền cọc yêu cầu</dt><dd>${b.depositVnd ? esc(Fmt.vnd(b.depositVnd)) : 'Không cần'}</dd></div>
        <div><dt>Đã nhận</dt><dd>${esc(Fmt.vnd(data.paidVnd))}</dd></div>
        ${data.otherBranchPaidVnd ? `<div><dt>Trong đó chi nhánh khác thu</dt><dd>${esc(Fmt.vnd(data.otherBranchPaidVnd))}</dd></div>` : ''}
        <div><dt>Còn lại</dt><dd>${esc(Fmt.vnd(data.outstandingVnd))}</dd></div>
      </dl>`;

    el.innerHTML = `
      <p class="booking-meta">${esc(b.serviceName)} · ${esc(b.petName)} · mã ${esc(b.code)}</p>
      ${summary}
      ${chargesBlock(data)}
      <section class="bdocs-section"><h3>Giao dịch</h3>
      ${rows ? `<div class="bdocs-scroll"><table class="bdocs-table"><thead><tr><th>Ngày</th><th>Loại</th><th>Cách trả</th><th>Trạng thái</th><th class="bdocs-num">Số tiền</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="text-muted">Chưa có giao dịch nào.</p>'}
      <div data-row-form></div>
      ${pay}
      </section>
      ${b.depositVnd ? '<p class="form-hint">Hủy trước giờ hẹn từ 24 giờ được hoàn đủ. Hủy muộn hơn (kể cả sau khi đổi lịch sát giờ) hoặc vắng mặt sẽ mất tiền cọc. Cơ sở hủy hoặc ngừng hoạt động thì hoàn đủ.</p>' : ''}
      ${!data.invoice && !data.canIssueInvoice && data.outstandingVnd === 0 && data.paidVnd > 0 ? `<p class="form-hint">${role === 'provider' ? 'Bấm Hoàn tất lịch rồi quay lại đây để gửi phiếu thanh toán.' : 'Cơ sở sẽ gửi phiếu thanh toán sau khi dịch vụ hoàn tất.'}</p>` : ''}
      ${role === 'customer' && data.canIssueInvoice ? '<p class="form-hint">Đang chờ cơ sở xác nhận và gửi phiếu thanh toán.</p>' : ''}
      <div class="bdocs-actions">${actions.join('')}</div>`;

    const done = (next, message) => {
      Toast.show({ title: 'Thành công', message, type: 'success' });
      renderPayments(el, id, role, next);
    };
    const onSubmit = (selector, fn) => {
      const form = el.querySelector(selector);
      if (form) form.addEventListener('submit', (e) => {
        e.preventDefault();
        busy(form.querySelector('[type="submit"]'), () => fn(form, Object.fromEntries(new FormData(form))));
      });
    };

    onSubmit('[data-claim]', async (form, values) => done(
      await Api.post(`${base(id)}/payments`, { purpose: values.purpose, reference: values.reference }),
      'Đã báo chuyển khoản, chờ cơ sở đối chiếu.'));
    onSubmit('[data-counter]', async (form, values) => done(await Api.post(`${base(id)}/payments/cash`, values), 'Đã ghi nhận khoản thu.'));
    onSubmit('[data-charge]', async (form, values) => done(await Api.post(`${base(id)}/charges`, values), 'Đã thêm phí.'));

    const issue = el.querySelector('[data-issue-invoice]');
    if (issue) issue.addEventListener('click', () => busy(issue, async () => done(await Api.post(`${base(id)}/invoice`), 'Đã gửi phiếu thanh toán cho khách.')));

    /** Thao tác cần thêm thông tin thì mở biểu mẫu nhỏ ngay dưới bảng. */
    function askThen(label, control, submitLabel, fn) {
      const box = el.querySelector('[data-row-form]');
      box.innerHTML = `<form class="bdocs-upload" novalidate>${field(label, control)}<button type="submit" class="btn btn-primary btn-sm">${esc(submitLabel)}</button></form>`;
      onSubmit('[data-row-form] form', (form, values) => fn(values));
      box.querySelector('.form-control').focus();
    }

    el.querySelectorAll('[data-row-action]').forEach((btn) => btn.addEventListener('click', () => {
      const action = btn.dataset.rowAction;
      const url = `${base(id)}/payments/${encodeURIComponent(btn.dataset.id)}`;
      if (action === 'confirm') {
        busy(btn, async () => done(await Api.patch(`${url}/decision`, { decision: 'confirm' }), 'Đã xác nhận nhận tiền.'));
      } else if (action === 'refunded') {
        askThen('Đã hoàn bằng', `<select class="form-control" name="method">${options(COUNTER)}</select>`, 'Xác nhận đã hoàn',
          async (v) => done(await Api.patch(`${url}/refunded`, v), 'Đã ghi nhận hoàn tiền.'));
      } else {
        askThen('Lý do', input('reason', 'maxlength="300"'), 'Xác nhận', async (v) => {
          if (action === 'reject') return done(await Api.patch(`${url}/decision`, { decision: 'reject', reason: v.reason }), 'Đã báo khách là chưa nhận được.');
          if (action === 'void') return done(await Api.post(`${url}/void`, v), 'Đã hủy phiếu thu.');
          return done(await Api.post(`${base(id)}/charges/${encodeURIComponent(btn.dataset.id)}/void`, v), 'Đã hủy dòng phí.');
        });
      }
    }));
  }

  function openPayments(id, role, onClose) {
    const dlg = openDialog('Thanh toán', (el) => Panel.load(el, () => Api.get(`${base(id)}/payments`), (data) => renderPayments(el, id, role, data)));
    if (onClose) dlg.addEventListener('close', onClose);
  }

  /** Danh sách khoản chờ xử lý (cơ sở: khoản mình thu; admin: cơ sở bị khóa). Không có thì ẩn. */
  async function mountMoneyTasks(el, role) {
    if (!el) return;
    let items = [];
    try { items = (await Api.get(`/${role}/money-tasks`)).items; } catch (_) { el.hidden = true; return; }
    el.hidden = !items.length;
    el.innerHTML = items.length ? `<h2>Khoản tiền chờ xử lý (${items.length})</h2><ul class="bdocs-files">${items.map((t) => `
      <li class="bdocs-file">
        <span>${t.kind === 'refund' ? 'Chờ hoàn' : 'Chờ đối chiếu'} <strong>${esc(Fmt.vnd(t.amountVnd))}</strong> · ${esc(t.serviceName)} · ${esc(t.petName)} · mã ${esc(t.code)}</span>
        <button type="button" class="btn btn-outline btn-sm" data-task="${esc(t.bookingId)}">Xử lý</button>
      </li>`).join('')}</ul>` : '';
    el.querySelectorAll('[data-task]').forEach((btn) => btn.addEventListener('click',
      () => openPayments(btn.dataset.task, role, () => mountMoneyTasks(el, role))));
  }

  /* ---------- Hồ sơ khám ---------- */
  function readTable(fields, rows) {
    if (!rows.length) return '';
    return `<div class="bdocs-scroll"><table class="bdocs-table">
      <thead><tr>${fields.map(([, label]) => `<th>${esc(label)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${fields.map(([k]) => `<td>${esc(r[k] ?? '—')}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  }

  function editRow(fields, row = {}) {
    return `<div class="bdocs-row" data-row>
      ${fields.map(([k, label, max]) => `
        <label class="bdocs-cell"><span>${esc(label)}</span>
          <input class="form-control" name="${k}" maxlength="${max}" value="${esc(row[k] ?? '')}"${k === 'days' ? ' inputmode="numeric"' : ''}>
        </label>`).join('')}
      <button type="button" class="btn btn-ghost btn-sm" data-remove-row>Xóa dòng</button>
    </div>`;
  }

  function editor(key, fields, rows, saveLabel) {
    return `<form data-editor="${key}" novalidate>
      <div data-rows>${(rows.length ? rows : [{}]).map((r) => editRow(fields, r)).join('')}</div>
      <div class="bdocs-actions">
        <button type="button" class="btn btn-outline btn-sm" data-add-row>Thêm dòng</button>
        <button type="submit" class="btn btn-primary btn-sm">${esc(saveLabel)}</button>
      </div>
    </form>`;
  }

  /** Dòng để trống hoàn toàn thì bỏ qua. */
  function collect(form) {
    return Array.from(form.querySelectorAll('[data-row]')).map((row) => {
      const out = {};
      row.querySelectorAll('input').forEach((i) => { out[i.name] = i.value.trim(); });
      return out;
    }).filter((r) => Object.values(r).some(Boolean));
  }

  function renderRecords(el, id, data) {
    const edit = data.canEdit;
    const files = data.attachments.map((f) => `
      <li class="bdocs-file">
        <span>${esc(f.title)} <small class="text-muted">${Math.max(1, Math.round(f.size / 1024))} KB</small></span>
        <span>
          <button type="button" class="btn btn-outline btn-sm" data-open-file="${esc(f.id)}">Mở</button>
          ${edit ? `<button type="button" class="btn btn-ghost btn-sm" data-delete-file="${esc(f.id)}">Xóa</button>` : ''}
        </span>
      </li>`).join('');

    const history = (data.history || []).map((h) => `
      <details><summary>${h.kind === 'lab' ? 'Kết quả xét nghiệm' : 'Đơn thuốc'} trước ${esc(Fmt.dateTime(h.replacedAt))}</summary>
        ${readTable(h.kind === 'lab' ? LAB_FIELDS : RX_FIELDS, h.rows)}</details>`).join('');

    el.innerHTML = `
      <section class="bdocs-section">
        <h3>Đơn thuốc</h3>
        ${edit ? editor('items', RX_FIELDS, data.prescription, 'Lưu đơn thuốc')
          : (readTable(RX_FIELDS, data.prescription) || '<p class="text-muted">Chưa có đơn thuốc.</p>')}
        ${data.prescription.length ? `<p><a class="btn btn-outline btn-sm" href="${PRINT('prescription', id)}">Xem và in đơn thuốc</a></p>` : ''}
      </section>
      <section class="bdocs-section">
        <h3>Kết quả xét nghiệm</h3>
        ${edit ? editor('results', LAB_FIELDS, data.labResults, 'Lưu kết quả')
          : (readTable(LAB_FIELDS, data.labResults) || '<p class="text-muted">Chưa có kết quả xét nghiệm.</p>')}
      </section>
      <section class="bdocs-section">
        <h3>Tệp đính kèm</h3>
        ${files ? `<ul class="bdocs-files">${files}</ul>` : '<p class="text-muted">Chưa có tệp nào.</p>'}
        ${edit ? `<form data-upload novalidate class="bdocs-upload">
          <label class="bdocs-cell"><span>Tên tệp</span><input class="form-control" name="title" maxlength="150" placeholder="Ví dụ: Phim X-quang chân trước"></label>
          <label class="bdocs-cell"><span>Tệp PDF, PNG hoặc JPEG</span><input class="form-control" type="file" name="document" accept="application/pdf,image/png,image/jpeg"></label>
          <button type="submit" class="btn btn-primary btn-sm">Tải lên</button>
        </form>` : ''}
      </section>
      ${history ? `<section class="bdocs-section"><h3>Bản đã sửa trước đây</h3>${history}</section>` : ''}`;

    const saved = (next, message) => {
      Toast.show({ title: 'Thành công', message, type: 'success' });
      renderRecords(el, id, next);
    };

    el.querySelectorAll('[data-editor]').forEach((form) => {
      const key = form.dataset.editor;
      const fields = key === 'items' ? RX_FIELDS : LAB_FIELDS;
      form.addEventListener('click', (e) => {
        if (e.target.closest('[data-add-row]')) form.querySelector('[data-rows]').insertAdjacentHTML('beforeend', editRow(fields));
        const remove = e.target.closest('[data-remove-row]');
        if (remove) remove.closest('[data-row]').remove();
      });
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        busy(form.querySelector('[type="submit"]'), async () => {
          const path = key === 'items' ? 'prescription' : 'lab-results';
          saved(await Api.put(`${base(id)}/records/${path}`, { [key]: collect(form) }),
            key === 'items' ? 'Đã lưu đơn thuốc.' : 'Đã lưu kết quả xét nghiệm.');
        });
      });
    });

    const upload = el.querySelector('[data-upload]');
    if (upload) {
      upload.addEventListener('submit', (e) => {
        e.preventDefault();
        busy(upload.querySelector('[type="submit"]'), async () => {
          const file = upload.elements.document.files[0];
          if (!file) throw new Error('Chưa chọn tệp.');
          const fd = new FormData();
          fd.append('title', upload.elements.title.value.trim() || file.name.slice(0, 150));
          fd.append('document', file);
          saved(await Api.upload(`${base(id)}/records/attachments`, fd), 'Đã tải tệp lên.');
        });
      });
    }

    el.querySelectorAll('[data-open-file]').forEach((btn) => btn.addEventListener('click', () => busy(btn, async () => {
      const blob = await Api.download(`${base(id)}/records/attachments/${encodeURIComponent(btn.dataset.openFile)}`);
      Api.openBlob(blob, { tab: null, filename: `ho-so-kham.${blob.type === 'application/pdf' ? 'pdf' : blob.type === 'image/png' ? 'png' : 'jpg'}` });
    })));

    el.querySelectorAll('[data-delete-file]').forEach((btn) => btn.addEventListener('click', () => busy(btn, async () => {
      const sure = await Dialog.confirm({ title: 'Xóa tệp này?', text: 'Chủ nuôi sẽ không còn xem được tệp.', confirmLabel: 'Xóa tệp', danger: true });
      if (!sure) return;
      saved(await Api.del(`${base(id)}/records/attachments/${encodeURIComponent(btn.dataset.deleteFile)}`), 'Đã xóa tệp.');
    })));
  }

  function mountRecords(el, id) {
    return Panel.load(el, () => Api.get(`${base(id)}/records`), (data) => renderRecords(el, id, data));
  }

  function openRecords(id) {
    openDialog('Hồ sơ khám', (el) => mountRecords(el, id));
  }

  window.BookingDocs = { openPayments, openRecords, mountRecords, mountMoneyTasks };
})();
