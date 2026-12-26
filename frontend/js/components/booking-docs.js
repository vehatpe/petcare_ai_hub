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
  const METHOD = { online: 'Trên web', cash: 'Tại quầy' };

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
  function renderPayments(el, id, role, data) {
    const b = data.booking;
    const payable = ['pending', 'confirmed', 'completed'].includes(b.status);
    const actions = [];
    if (role === 'customer' && payable) {
      if (data.depositDueVnd > 0) actions.push(`<button type="button" class="btn btn-primary" data-pay="deposit">Đặt cọc ${esc(Fmt.vnd(data.depositDueVnd))}</button>`);
      if (data.outstandingVnd > 0) actions.push(`<button type="button" class="btn ${data.depositDueVnd > 0 ? 'btn-outline' : 'btn-primary'}" data-pay="full">Trả đủ ${esc(Fmt.vnd(data.outstandingVnd))}</button>`);
    }
    if (role === 'provider' && (b.status === 'confirmed' || b.status === 'completed') && data.outstandingVnd > 0) {
      actions.push(`<button type="button" class="btn btn-primary" data-pay="cash">Đã thu tại quầy ${esc(Fmt.vnd(data.outstandingVnd))}</button>`);
    }
    if (role === 'provider' && data.canIssueInvoice) actions.push('<button type="button" class="btn btn-primary" data-issue-invoice>Xác nhận và gửi hóa đơn</button>');
    if (data.invoice) actions.push(`<a class="btn btn-outline" href="${PRINT('invoice', id)}">Xem và in hóa đơn</a>`);

    const rows = data.payments.map((p) => `
      <tr>
        <td>${esc(Fmt.dateLong(String(p.createdAt).slice(0, 10)))}</td>
        <td>${esc(KIND[p.kind] || p.kind)}</td>
        <td>${esc(METHOD[p.method] || p.method)}</td>
        <td class="bdocs-num">${p.kind === 'refund' ? '−' : ''}${esc(Fmt.vnd(p.amountVnd))}</td>
      </tr>`).join('');

    el.innerHTML = `
      <p class="booking-meta">${esc(b.serviceName)} · ${esc(b.petName)} · mã ${esc(b.code)}</p>
      <dl class="bdocs-sum">
        <div><dt>Giá dịch vụ</dt><dd>${esc(Fmt.vnd(b.priceVnd))}</dd></div>
        <div><dt>Tiền cọc yêu cầu</dt><dd>${b.depositVnd ? esc(Fmt.vnd(b.depositVnd)) : 'Không cần'}</dd></div>
        <div><dt>Đã trả</dt><dd>${esc(Fmt.vnd(data.paidVnd))}</dd></div>
        <div><dt>Còn lại</dt><dd>${esc(Fmt.vnd(data.outstandingVnd))}</dd></div>
      </dl>
      ${rows ? `<div class="bdocs-scroll"><table class="bdocs-table"><thead><tr><th>Ngày</th><th>Loại</th><th>Cách trả</th><th class="bdocs-num">Số tiền</th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="text-muted">Chưa có giao dịch nào.</p>'}
      ${b.depositVnd ? '<p class="form-hint">Hủy trước giờ hẹn từ 24 giờ được hoàn đủ. Hủy muộn hơn hoặc vắng mặt sẽ mất tiền cọc. Cơ sở hủy thì hoàn đủ.</p>' : ''}
      ${role === 'customer' && payable && data.outstandingVnd > 0 ? '<p class="form-hint">Thanh toán trên web là mô phỏng, không trừ tiền thật.</p>' : ''}
      ${!data.invoice && !data.canIssueInvoice && data.outstandingVnd === 0 && data.paidVnd > 0 ? `<p class="form-hint">${role === 'provider' ? 'Bấm Hoàn tất lịch rồi quay lại đây để gửi hóa đơn.' : 'Cơ sở sẽ gửi hóa đơn sau khi dịch vụ hoàn tất.'}</p>` : ''}
      ${role === 'customer' && data.canIssueInvoice ? '<p class="form-hint">Đang chờ cơ sở xác nhận và gửi hóa đơn.</p>' : ''}
      <div class="bdocs-actions">${actions.join('')}</div>`;

    const issue = el.querySelector('[data-issue-invoice]');
    if (issue) issue.addEventListener('click', () => busy(issue, async () => {
      const next = await Api.post(`${base(id)}/invoice`);
      Toast.show({ title: 'Thành công', message: 'Đã gửi hóa đơn cho khách.', type: 'success' });
      renderPayments(el, id, role, next);
    }));

    el.querySelectorAll('[data-pay]').forEach((btn) => btn.addEventListener('click', () => busy(btn, async () => {
      const purpose = btn.dataset.pay;
      const sure = await Dialog.confirm({
        title: purpose === 'cash' ? 'Ghi nhận thu tiền mặt?' : 'Xác nhận thanh toán?',
        text: btn.textContent, confirmLabel: 'Xác nhận', cancelLabel: 'Quay lại'
      });
      if (!sure) return;
      const next = purpose === 'cash'
        ? await Api.post(`${base(id)}/payments/cash`)
        : await Api.post(`${base(id)}/payments`, { purpose });
      Toast.show({ title: 'Thành công', message: 'Đã ghi nhận thanh toán.', type: 'success' });
      renderPayments(el, id, role, next);
    })));
  }

  function openPayments(id, role) {
    openDialog('Thanh toán', (el) => Panel.load(el, () => Api.get(`${base(id)}/payments`), (data) => renderPayments(el, id, role, data)));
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
      </section>`;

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

  window.BookingDocs = { openPayments, openRecords, mountRecords };
})();
