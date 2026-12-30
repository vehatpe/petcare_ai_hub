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

  const ROUTE = [['oral', 'Uống'], ['topical', 'Bôi ngoài da'], ['drops', 'Nhỏ mắt/tai'], ['injection', 'Tiêm'], ['other', 'Khác']];
  const LAB_KIND = [['measure', 'Có số đo'], ['comment', 'Nhận xét']];
  const LAB_FLAG = [['', '—'], ['normal', 'Bình thường'], ['high', 'Cao'], ['low', 'Thấp'], ['abnormal', 'Bất thường']];
  // [khóa, nhãn, độ dài, lựa chọn (nếu là danh sách), chỉ dùng cho kết quả có số đo]
  const RX_FIELDS = [
    ['drugName', 'Tên thuốc, hàm lượng', 150], ['route', 'Đường dùng', 10, ROUTE], ['dosage', 'Liều dùng', 100],
    ['frequency', 'Số lần dùng', 100], ['days', 'Số ngày', 3], ['quantity', 'Số lượng cấp', 3], ['unit', 'Đơn vị cấp', 20], ['note', 'Dặn dò', 300]
  ];
  const LAB_FIELDS = [
    ['kind', 'Loại', 8, LAB_KIND], ['testName', 'Xét nghiệm', 150], ['indicator', 'Chỉ số', 100, null, true], ['value', 'Giá trị / kết luận', 100],
    ['unit', 'Đơn vị', 40, null, true], ['refRange', 'Tham chiếu', 100, null, true], ['flag', 'Đánh giá', 8, LAB_FLAG], ['note', 'Ghi chú', 300]
  ];
  const shown = (field, value) => (field[3] ? (field[3].find(([v]) => v === value && v) || [])[1] : value);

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

  const ADMIN_REJECT_PREFIX = 'Quản trị viên: ';
  const isDisputed = (p) => p.status === 'pending' && p.kind !== 'refund' && Boolean(p.statusReason);
  const statusText = (p) => (p.kind === 'refund'
    ? (p.status === 'pending' ? (p.statusReason ? 'Khách báo chưa nhận' : 'Chờ hoàn') : 'Đã hoàn')
    : isDisputed(p) ? 'Đang khiếu nại' : (STATUS[p.status] || STATUS.confirmed));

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
    if (p.kind === 'refund') {
      if (role === 'customer') {
        return p.status === 'confirmed' && !String(p.statusReason || '').startsWith(ADMIN_REJECT_PREFIX) ? btn('refund-missing', 'Tôi chưa nhận được') : '';
      }
      return p.status === 'pending' ? btn('refunded', 'Đã hoàn cho khách') : '';
    }
    if (role === 'customer') {
      const canDispute = p.status === 'rejected' && !data.pendingClaim && !String(p.statusReason || '').startsWith(ADMIN_REJECT_PREFIX);
      return canDispute ? btn('dispute', 'Tôi đã chuyển tiền') : '';
    }
    if (isDisputed(p) && role === 'provider') return btn('confirm', 'Đã nhận');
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
      ${field('Khách đồng ý (trừ giảm giá)', `<select class="form-control" name="consent">${options([['in_person', 'Trực tiếp'], ['phone', 'Qua điện thoại']])}</select>`)}
      <button type="submit" class="btn btn-outline btn-sm">Thêm phí</button>
    </form>` : '';
    if (!rows && !form) return '';
    const fromRx = data.canCharge ? '<div class="bdocs-actions"><button type="button" class="btn btn-outline btn-sm" data-load-rx>Lấy từ đơn thuốc</button></div><div data-rx></div>' : '';
    return `<section class="bdocs-section"><h3>Phí phát sinh và giảm giá</h3>
      ${rows ? `<div class="bdocs-scroll"><table class="bdocs-table"><tbody>${rows}</tbody></table></div>` : ''}${fromRx}${form}</section>`;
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
        <td>${p.branchName ? `<small>${esc(p.branchName)}</small> ` : ''}${p.kind === 'refund' && p.status === 'pending' ? '—' : esc(METHOD[p.method] || p.method)}${p.reference ? ` <small>${esc(p.reference)}</small>` : ''}</td>
        <td>${esc(statusText(p))}${p.statusReason ? ` <small>${esc(p.statusReason)}</small>` : ''}</td>
        <td class="bdocs-num">${p.kind === 'refund' ? '−' : ''}${esc(Fmt.vnd(p.amountVnd))}</td>
        <td>${paymentActions(role, data, p)}</td>
      </tr>`).join('');

    let pay = '';
    if (role === 'customer' && payable) {
      if (data.payments.some(isDisputed)) pay = '<p class="form-hint">Đã gửi khiếu nại. Quản trị viên đang kiểm tra, bạn không cần chuyển lại.</p>';
      else if (data.pendingClaim) pay = '<p class="form-hint">Đã báo chuyển khoản. Cơ sở đang đối chiếu.</p>';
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

    // Khoản bị báo "chưa nhận" phải thấy được cách xử lý, kể cả khi lịch đã hủy.
    if (role === 'customer' && data.payments.some((p) => paymentActions(role, data, p).includes('data-row-action="dispute"'))) {
      pay = '<p class="form-hint">Cơ sở báo chưa nhận được tiền. Nếu bạn đã chuyển, bấm "Tôi đã chuyển tiền" và nhập mã giao dịch, đừng chuyển lần nữa.</p>' + pay;
    }

    el.innerHTML = `
      <p class="booking-meta">${esc(b.serviceName)} · ${esc(b.petName)} · mã ${esc(b.code)}</p>
      ${summary}
      ${chargesBlock(data)}
      <section class="bdocs-section"><h3>Giao dịch</h3>
      ${rows ? `<div class="bdocs-scroll"><table class="bdocs-table"><thead><tr><th>Ngày</th><th>Loại</th><th>Nơi nhận và cách trả</th><th>Trạng thái</th><th class="bdocs-num">Số tiền</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>` : '<p class="text-muted">Chưa có giao dịch nào.</p>'}
      <div data-row-form></div>
      ${pay}
      </section>
      ${b.depositVnd ? '<p class="form-hint">Hủy trước giờ hẹn từ 24 giờ được hoàn đủ. Hủy muộn hơn (kể cả sau khi đổi lịch sát giờ) hoặc vắng mặt sẽ mất tiền cọc. Cơ sở hủy hoặc ngừng hoạt động thì hoàn đủ.</p>' : ''}
      ${payable && !data.formerBranch && !data.invoice && !data.canIssueInvoice && data.outstandingVnd === 0 && data.paidVnd > 0 ? `<p class="form-hint">${role === 'provider' ? 'Bấm Hoàn tất lịch rồi quay lại đây để gửi phiếu thanh toán.' : 'Cơ sở sẽ gửi phiếu thanh toán sau khi dịch vụ hoàn tất.'}</p>` : ''}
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

    const loadRx = el.querySelector('[data-load-rx]');
    if (loadRx) loadRx.addEventListener('click', () => busy(loadRx, async () => {
      const { items } = await Api.get(`${base(id)}/dispense`);
      const box = el.querySelector('[data-rx]');
      if (!items.length) { box.innerHTML = '<p class="form-hint">Bác sĩ chưa ghi đơn thuốc cho lịch này.</p>'; return; }
      box.innerHTML = `<form novalidate>
        <p class="form-hint">Chỉ chọn thuốc khách mua tại cơ sở. Đơn giá tự điền theo bảng giá thuốc, sửa được.</p>
        ${items.map((x, i) => `<div class="bdocs-row" data-line="${i}">
          <label class="bdocs-pick"><input type="checkbox" name="pick"${x.added ? ' disabled' : ''}> <span>${esc(x.drugName)}${x.unit ? ` (${esc(x.unit)})` : ''}${x.added ? ' · đã thêm' : ''}</span></label>
          ${field('Số lượng', input('quantity', `inputmode="numeric" value="${esc(x.quantity || 1)}"`))}
          ${field('Đơn giá (đ)', input('unitPriceVnd', `inputmode="numeric" value="${esc(x.unitPriceVnd || '')}"`))}
        </div>`).join('')}
        <div class="bdocs-upload">
          ${field('Khách đồng ý', `<select class="form-control" name="consent">${options([['in_person', 'Trực tiếp'], ['phone', 'Qua điện thoại']])}</select>`)}
          <button type="submit" class="btn btn-primary btn-sm">Thêm thuốc đã chọn</button>
        </div>
      </form>`;
      onSubmit('[data-rx] form', async (form) => {
        const picked = Array.from(form.querySelectorAll('[data-line]')).filter((row) => row.querySelector('[name="pick"]').checked).map((row) => {
          const x = items[Number(row.dataset.line)];
          return { index: x.index, drugName: x.drugName, quantity: row.querySelector('[name="quantity"]').value, unitPriceVnd: row.querySelector('[name="unitPriceVnd"]').value };
        });
        done(await Api.post(`${base(id)}/dispense`, { consent: form.elements.consent.value, items: picked }), 'Đã thêm thuốc vào thanh toán.');
      });
    }));

    const issue = el.querySelector('[data-issue-invoice]');
    if (issue) issue.addEventListener('click', () => busy(issue, async () => done(await Api.post(`${base(id)}/invoice`), 'Đã gửi phiếu thanh toán cho khách.')));

    /** Thao tác cần thêm thông tin thì mở biểu mẫu nhỏ ngay dưới bảng. */
    function askThen(label, control, submitLabel, fn, extra = '') {
      const box = el.querySelector('[data-row-form]');
      box.innerHTML = `<form class="bdocs-upload" novalidate>${field(label, control)}${extra}<button type="submit" class="btn btn-primary btn-sm">${esc(submitLabel)}</button></form>`;
      onSubmit('[data-row-form] form', (form, values) => fn(values));
      box.querySelector('.form-control').focus();
    }

    el.querySelectorAll('[data-row-action]').forEach((btn) => btn.addEventListener('click', () => {
      const action = btn.dataset.rowAction;
      const url = `${base(id)}/payments/${encodeURIComponent(btn.dataset.id)}`;
      if (action === 'confirm') {
        busy(btn, async () => done(await Api.patch(`${url}/decision`, { decision: 'confirm' }), 'Đã xác nhận nhận tiền.'));
      } else if (action === 'dispute') {
        askThen('Mã giao dịch trên sao kê của bạn', input('reference', 'minlength="4" maxlength="100"'), 'Gửi khiếu nại',
          async (v) => done(await Api.post(`${url}/dispute`, v), 'Đã gửi khiếu nại cho quản trị viên.'));
      } else if (action === 'refunded') {
        askThen('Đã hoàn bằng', `<select class="form-control" name="method">${options(COUNTER)}</select>`, 'Xác nhận đã hoàn',
          async (v) => done(await Api.patch(`${url}/refunded`, v), 'Đã ghi nhận hoàn tiền.'),
          field('Mã giao dịch hoặc số phiếu chi', input('reference', 'maxlength="100"')));
      } else if (action === 'refund-missing') {
        askThen('Mô tả ngắn (ví dụ: sao kê không có khoản này)', input('note', 'minlength="3" maxlength="300"'), 'Gửi khiếu nại',
          async (v) => done(await Api.post(`${url}/dispute`, v), 'Đã gửi khiếu nại cho quản trị viên.'));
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
    if (role === 'admin') mountOverdue(el);
    let items = [];
    try { items = (await Api.get(`/${role}/money-tasks`)).items; } catch (_) { el.hidden = true; return; }
    el.hidden = !items.length;
    el.innerHTML = items.length ? `<h2>Khoản tiền chờ xử lý (${items.length})</h2><ul class="bdocs-files">${items.map((t) => `
      <li class="bdocs-file">
        <span>${t.kind === 'refund' ? (t.disputed ? 'Khách chưa nhận tiền hoàn' : 'Chờ hoàn') : t.disputed ? 'Khách khiếu nại' : 'Chờ đối chiếu'} <strong>${esc(Fmt.vnd(t.amountVnd))}</strong> · ${esc(t.serviceName)} · ${esc(t.petName)} · mã ${esc(t.code)}</span>
        <button type="button" class="btn btn-outline btn-sm" data-task="${esc(t.bookingId)}">Xử lý</button>
      </li>`).join('')}</ul>` : '';
    el.querySelectorAll('[data-task]').forEach((btn) => btn.addEventListener('click',
      () => openPayments(btn.dataset.task, role, () => mountMoneyTasks(el, role))));
  }

  /** Admin: lịch bỏ quá 72 giờ đang giữ tiền của khách, đặt ngay sau khối khoản tiền. */
  async function mountOverdue(anchor) {
    if (!anchor.parentNode) return;
    let box = anchor.parentNode.querySelector('[data-overdue]');
    if (!box) {
      box = document.createElement('section');
      box.className = anchor.className;
      box.dataset.overdue = '';
      anchor.after(box);
    }
    let items = [];
    try { items = (await Api.get('/admin/overdue-bookings')).items; } catch (_) { box.hidden = true; return; }
    box.hidden = !items.length;
    box.innerHTML = items.length ? `<h2>Lịch quá hạn chờ quyết định (${items.length})</h2><ul class="bdocs-files">${items.map((t) => `
      <li class="bdocs-file">
        <span><strong>${esc(Fmt.vnd(t.heldVnd))}</strong> · ${esc(t.serviceName)} · ${esc(t.petName)} · mã ${esc(t.code)} · ${esc(t.time)} ${esc(Fmt.dateLong(t.date))}</span>
        <button type="button" class="btn btn-outline btn-sm" data-overdue-id="${esc(t.bookingId)}">Quyết định</button>
      </li>`).join('')}</ul>` : '';
    box.querySelectorAll('[data-overdue-id]').forEach((btn) => btn.addEventListener('click', () => openOverdue(btn.dataset.overdueId, () => mountOverdue(anchor))));
  }

  function openOverdue(id, onDone) {
    const dlg = openDialog('Lịch quá hạn', (el) => {
      el.innerHTML = `<p class="form-hint">Hãy liên hệ cơ sở và khách trước khi quyết định. Không xử lý trong 10 ngày sau giờ hẹn, hệ thống sẽ hoàn đủ.</p>
        <form class="bdocs-upload" novalidate>
          ${field('Căn cứ quyết định', input('note', 'maxlength="300"'))}
          <button type="submit" class="btn btn-outline btn-sm" value="no_show">Khách vắng mặt (mất cọc)</button>
          <button type="submit" class="btn btn-primary btn-sm" value="refund">Cơ sở không phục vụ (hoàn đủ)</button>
        </form>`;
      const form = el.querySelector('form');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const button = e.submitter;
        if (!button) return;
        busy(button, async () => {
          await Api.post(`/admin/overdue-bookings/${encodeURIComponent(id)}/decision`, { decision: button.value, note: form.elements.note.value });
          Toast.show({ title: 'Thành công', message: 'Đã ghi nhận quyết định.', type: 'success' });
          dlg.close();
        });
      });
    });
    dlg.addEventListener('close', onDone);
  }

  /* ---------- Hồ sơ khám ---------- */
  function readTable(fields, rows) {
    if (!rows.length) return '';
    return `<div class="bdocs-scroll"><table class="bdocs-table">
      <thead><tr>${fields.map(([, label]) => `<th>${esc(label)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${fields.map((f) => `<td>${esc(shown(f, r[f[0]]) || '—')}</td>`).join('')}</tr>`).join('')}</tbody>
    </table></div>`;
  }

  function editRow(fields, row = {}) {
    const comment = row.kind === 'comment';
    return `<div class="bdocs-row" data-row>
      ${fields.map(([k, label, max, choices, measureOnly]) => `
        <label class="bdocs-cell"${measureOnly ? ` data-measure${comment ? ' hidden' : ''}` : ''}><span>${esc(label)}</span>
          ${choices
    ? `<select class="form-control" name="${k}">${choices.map(([v, t]) => `<option value="${v}"${v === (row[k] || '') ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`
    : `<input class="form-control" name="${k}" maxlength="${max}" value="${esc(row[k] ?? '')}"${k === 'days' || k === 'quantity' ? ' inputmode="numeric"' : ''}>`}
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

  /* Chỉ cảnh báo khi đọc chắc được số: thuốc đếm theo viên/gói/ống, "1 viên/lần", "2 lần...". */
  const COUNTABLE = /^(viên|gói|ống)$/i;
  function shortfall({ dosage = '', frequency = '', days, quantity, unit = '' }) {
    if (!COUNTABLE.test(unit.trim())) return null;
    const dose = /^\s*(\d+\/\d+|\d+(?:[.,]\d+)?)\s*(viên|gói|ống)?\s*(?:\/\s*lần|mỗi lần)?\s*$/i.exec(dosage.normalize('NFC'));
    const times = /^\s*(\d+)\s*lần(?!\s*\/\s*(?:tuần|tháng))/i.exec(frequency.normalize('NFC'));
    if (!dose || !times || /tuần|tháng|cách/i.test(frequency)) return null;
    if (dose[2] && dose[2].toLowerCase() !== unit.trim().toLowerCase()) return null;
    const [a, b] = dose[1].replace(',', '.').split('/');
    const need = Math.ceil((b ? Number(a) / Number(b) : Number(a)) * Number(times[1]) * Number(days));
    return need > 0 && Number(quantity) > 0 && Number(quantity) < need ? { need, given: Number(quantity), unit: unit.trim() } : null;
  }

  function showShortfalls(form) {
    form.querySelectorAll('[data-row]').forEach((row) => {
      const values = {};
      row.querySelectorAll('input, select').forEach((i) => { values[i.name] = i.value; });
      const s = shortfall(values);
      let note = row.nextElementSibling?.matches('[data-rx-warn]') ? row.nextElementSibling : null;
      if (!s) { if (note) note.remove(); return; }
      if (!note) {
        row.insertAdjacentHTML('afterend', '<p class="form-alert" role="status" data-rx-warn></p>');
        note = row.nextElementSibling;
      }
      note.textContent = `Cần ${s.need} ${s.unit}, đang cấp ${s.given} ${s.unit}. Kiểm tra lại số lượng cấp (vẫn lưu được nếu cố ý).`;
    });
  }

  /** Dòng để trống hoàn toàn thì bỏ qua. */
  function collect(form) {
    return Array.from(form.querySelectorAll('[data-row]')).map((row) => {
      const out = {};
      row.querySelectorAll('input, select').forEach((i) => { out[i.name] = i.value.trim(); });
      return out;
      // Danh sách chọn luôn có sẵn giá trị nên không tính khi xét dòng trống.
    }).filter((r) => Object.entries(r).some(([k, v]) => v && k !== 'route' && k !== 'kind'));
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
        if (remove) {
          const row = remove.closest('[data-row]');
          if (row.nextElementSibling?.matches('[data-rx-warn]')) row.nextElementSibling.remove();
          row.remove();
        }
      });
      form.addEventListener('change', (e) => {
        if (e.target.name !== 'kind') return;
        e.target.closest('[data-row]').querySelectorAll('[data-measure]').forEach((c) => { c.hidden = e.target.value === 'comment'; });
      });
      if (key === 'items') {
        form.addEventListener('input', () => showShortfalls(form));
        showShortfalls(form);
      }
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

    const TRANSFER = { pending: 'Chờ chuyển', sent: 'Đã chuyển, chờ xác nhận', received: 'Đã nhận' };
  const BOOKING_STATUS = { pending: 'Chờ xác nhận', confirmed: 'Đã xác nhận', completed: 'Hoàn tất', cancelled: 'Đã hủy', no_show: 'Vắng mặt' };

  /** Đối soát chi nhánh trong trang doanh thu. `range` = { from, to } của kỳ đang chọn. */
  async function mountSettlements(el, range, filter = '') {
    if (!el) return;
    let d;
    try { d = await Api.get(`/provider/settlements?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`); } catch (_) {
      el.innerHTML = '<p class="text-muted">Chưa tải được số liệu đối soát chi nhánh.</p>';
      return;
    }
    if (!d.items.length && !d.moved.length) { el.innerHTML = ''; return; }
    const reload = (next = filter) => mountSettlements(el, range, next);
    const figure = (label, v) => `<div><dt>${label}</dt><dd>${esc(Fmt.vnd(v))}</dd></div>`;
    const act = (t, action, label) => `<button type="button" class="btn btn-outline btn-sm" data-transfer="${action}" data-id="${esc(t.id)}">${label}</button>`;
    const actions = (t) => {
      if (t.direction === 'out' && t.status === 'pending') return act(t, 'send', 'Đã chuyển');
      if (t.direction === 'in' && t.status === 'sent') return act(t, 'receive', 'Đã nhận') + act(t, 'not-received', 'Chưa nhận được');
      return '';
    };
    const items = d.items.filter((t) => !filter || t.status === filter);
    const rows = items.map((t) => `<li class="bdocs-file">
        <span>${t.direction === 'out' ? `Chuyển cho <strong>${esc(t.toName || '')}</strong>` : `<strong>${esc(t.fromName || '')}</strong> chuyển cho bạn`} · <strong>${esc(Fmt.vnd(t.amountVnd))}</strong> · ${esc(TRANSFER[t.status] || t.status)} · ${esc(t.serviceName)} · mã ${esc(t.code)}${t.reference ? ` · GD ${esc(t.reference)}` : ''}${t.rejectReason ? ` · Chưa nhận được: ${esc(t.rejectReason)}` : ''}</span>
        <span>${actions(t)}<button type="button" class="btn btn-ghost btn-sm" data-open-booking="${esc(t.bookingId)}">Xem giao dịch</button></span>
      </li>`).join('');
    const moved = d.moved.map((m) => `<li class="bdocs-file">
        <span>${esc(m.serviceName)} · mã ${esc(m.code)} · nay ở ${esc(m.branchName || '')} · ${esc(BOOKING_STATUS[m.status] || m.status)} · đang giữ <strong>${esc(Fmt.vnd(m.heldVnd))}</strong></span>
        <button type="button" class="btn btn-ghost btn-sm" data-open-booking="${esc(m.bookingId)}">Xem giao dịch</button>
      </li>`).join('');
    el.innerHTML = `<section class="bdocs-tasks"><h2>Đối soát chi nhánh</h2>
      <dl class="bdocs-sum">
        ${figure('Thu từ khách trong kỳ (đã trừ hoàn)', d.collectedVnd)}${figure('Đã chuyển đi trong kỳ', d.transferredOutVnd)}${figure('Đã nhận về trong kỳ', d.transferredInVnd)}
        ${figure('Chênh lệch dòng tiền trong kỳ', d.heldVnd)}${figure('Số dư đến cuối kỳ', d.balanceVnd)}${figure('Phải chuyển', d.payableVnd)}${figure('Phải nhận', d.receivableVnd)}
      </dl>
      <p class="form-hint">Tiền chuyển giữa chi nhánh không phải doanh thu. Chỉ khoản bên nhận đã xác nhận mới được tính. Chênh lệch trong kỳ có thể âm khi khoản thu từ kỳ trước được chuyển đi trong kỳ này; số dư là lũy kế từ đầu.${d.inTransitOutVnd ? ` Đang chờ bên kia xác nhận: ${esc(Fmt.vnd(d.inTransitOutVnd))}.` : ''}</p>
      <label class="bdocs-cell"><span>Lọc phiếu</span><select class="form-control" data-filter>${[['', 'Tất cả'], ...Object.entries(TRANSFER)].map(([v, l]) => `<option value="${v}"${v === filter ? ' selected' : ''}>${l}</option>`).join('')}</select></label>
      ${rows ? `<ul class="bdocs-files">${rows}</ul>` : '<p class="text-muted">Không có phiếu nào.</p>'}
      <div data-transfer-form></div>
      ${moved ? `<h3>Đã thu cho lịch đã chuyển đi</h3><ul class="bdocs-files">${moved}</ul>` : ''}
    </section>`;
    // Mở từ thông báo phiếu: cuộn tới mục đối soát.
    if (typeof location !== 'undefined' && location.hash === '#revSettlements') el.scrollIntoView?.();

    const url = (id, action) => `/provider/settlements/${encodeURIComponent(id)}/${action}`;
    const run = (btn, fn) => busy(btn, async () => { await fn(); Toast.show({ title: 'Thành công', message: 'Đã cập nhật phiếu.', type: 'success' }); await reload(); });
    el.querySelector('[data-filter]').addEventListener('change', (e) => reload(e.target.value));
    el.querySelectorAll('[data-open-booking]').forEach((btn) => btn.addEventListener('click', () => openPayments(btn.dataset.openBooking, 'provider', () => reload())));
    el.querySelectorAll('[data-transfer]').forEach((btn) => btn.addEventListener('click', () => {
      const t = d.items.find((x) => x.id === btn.dataset.id);
      const action = btn.dataset.transfer;
      if (action === 'receive') { run(btn, () => Api.patch(url(t.id, 'receive'))); return; }
      const box = el.querySelector('[data-transfer-form]');
      box.innerHTML = `<form class="bdocs-upload" novalidate>${action === 'send'
        ? '<label class="bdocs-cell"><span>Hình thức</span><select class="form-control" name="method"><option value="transfer">Chuyển khoản</option><option value="cash">Tiền mặt</option></select></label><label class="bdocs-cell"><span>Mã giao dịch</span><input class="form-control" name="reference" maxlength="100"></label>'
        : '<label class="bdocs-cell"><span>Lý do</span><input class="form-control" name="reason" maxlength="300"></label>'}
        <button type="submit" class="btn btn-primary btn-sm">${action === 'send' ? `Xác nhận đã chuyển ${esc(Fmt.vnd(t.amountVnd))}` : 'Gửi'}</button></form>`;
      const form = box.querySelector('form');
      form.addEventListener('submit', (e) => {
        e.preventDefault();
        const values = Object.fromEntries(new FormData(form));
        if (action === 'send') values.amountVnd = t.amountVnd;
        run(form.querySelector('[type="submit"]'), () => Api.patch(url(t.id, action), values));
      });
    }));
  }

  window.BookingDocs = { openDialog, openPayments, openRecords, mountRecords, mountMoneyTasks, mountSettlements };
})();
