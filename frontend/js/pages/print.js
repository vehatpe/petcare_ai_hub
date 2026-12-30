/**
 * PetCare AI Hub - Bản in hóa đơn và đơn thuốc (?type=invoice|prescription&booking=id).
 * Quyền xem do API quyết định.
 */
(function () {
  'use strict';

  const root = document.getElementById('printRoot');
  const printBtn = document.getElementById('printBtn');
  const esc = (v) => Fmt.esc(v);
  const params = new URLSearchParams(window.location.search);
  const type = params.get('type');
  const id = params.get('booking');

  document.getElementById('backBtn').addEventListener('click', () => {
    if (window.history.length > 1) window.history.back();
    else window.location.href = '../index.html';
  });
  printBtn.addEventListener('click', () => window.print());

  const message = (text) => { root.innerHTML = `<p role="status">${esc(text)}</p>`; };

  const meta = (pairs) => `<dl class="sheet-meta">${pairs.filter(([, v]) => v).map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl>`;

  /** Khách tự xem thì tên chủ nuôi là tên đang đăng nhập. */
  const ownName = () => {
    const user = Api.session.get()?.user;
    return user && user.role === 'customer' ? user.fullName : '';
  };

  const visit = (b) => `${Fmt.dateLong(b.date)} lúc ${b.time}`;

  function invoice(data) {
    const b = data.booking;
    if (!data.invoice) return message('Cơ sở chưa gửi phiếu thanh toán. Phiếu có sau khi dịch vụ hoàn tất, thu đủ tiền và cơ sở xác nhận.');
    root.innerHTML = `
      <p>PetCare AI Hub</p>
      <h1>Phiếu thanh toán</h1>
      <p>Số ${esc(data.invoice.number)} · ngày ${esc(Fmt.dateLong(String(data.invoice.issuedAt).slice(0, 10)))}</p>
      ${meta([['Cơ sở', b.providerName], ['Khách hàng', b.customerName], ['Thú cưng', b.petName], ['Ngày sử dụng', visit(b)], ['Mã lịch hẹn', b.code]])}
      <div class="sheet-scroll"><table>
        <thead><tr><th>Nội dung</th><th class="num">Thành tiền</th></tr></thead>
        <tbody><tr><td>${esc(b.serviceName)}</td><td class="num">${esc(Fmt.vnd(b.priceVnd))}</td></tr>${(data.charges || []).filter((c) => !c.voidedAt).map((c) => `<tr><td>${c.category === 'discount' ? 'Giảm giá: ' : ''}${esc(c.description)} (${esc(String(c.quantity))} × ${esc(Fmt.vnd(c.unitPriceVnd))})</td><td class="num">${c.category === 'discount' ? '−' : ''}${esc(Fmt.vnd(c.quantity * c.unitPriceVnd))}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="sheet-total">Tổng cộng: ${esc(Fmt.vnd(data.invoice.totalVnd))}</p>
      <div class="sheet-scroll"><table>
        <thead><tr><th>Nơi nhận tiền</th><th class="num">Số tiền</th></tr></thead>
        <tbody>${(data.payments || []).filter((p) => !p.status || p.status === 'confirmed').map((p) => `<tr><td>${p.kind === 'refund' ? 'Hoàn lại: ' : ''}${esc(p.branchName || b.providerName)}</td><td class="num">${p.kind === 'refund' ? '−' : ''}${esc(Fmt.vnd(p.amountVnd))}</td></tr>`).join('')}${data.otherBranchPaidVnd ? `<tr><td>Chi nhánh khác trong chuỗi đã thu</td><td class="num">${esc(Fmt.vnd(data.otherBranchPaidVnd))}</td></tr>` : ''}</tbody>
      </table></div>
      <p class="sheet-note">Chứng từ nội bộ của đồ án, không phải hóa đơn điện tử theo quy định thuế.</p>`;
    printBtn.disabled = false;
  }

  const ROUTE = { oral: 'Uống', topical: 'Bôi ngoài da', drops: 'Nhỏ mắt/tai', injection: 'Tiêm', other: 'Khác' };

  const BLANK = '................................';

  /** Mục chưa có dữ liệu vẫn in nhãn kèm dòng chấm để ghi tay. */
  function rxMeta(b, info) {
    const weight = info.weightKg
      ? `${String(info.weightKg).replace('.', ',')} kg (đo ${Fmt.dateShort(info.weightMeasuredOn)})`
      : BLANK;
    return meta([
      ['Cơ sở', b.providerName], ['Địa chỉ cơ sở', info.providerAddress || BLANK], ['Điện thoại cơ sở', info.providerPhone || BLANK],
      ['Chủ nuôi', b.customerName || ownName() || BLANK], ['Địa chỉ chủ nuôi', BLANK],
      ['Thú cưng', b.petName], ['Loài', info.species ? PetService.speciesLabel(info.species) : BLANK], ['Cân nặng', weight],
      ['Ngày khám', visit(b)], ['Ngày kê đơn', info.prescribedOn ? Fmt.dateShort(info.prescribedOn) : BLANK],
      ['Chẩn đoán', info.diagnosis || BLANK], ['Mã lịch hẹn', b.code]
    ]);
  }

  function prescription(data) {
    const b = data.booking;
    if (!data.prescription.length) return message('Lịch hẹn này chưa có đơn thuốc.');
    root.innerHTML = `
      <p>PetCare AI Hub</p>
      <h1>Đơn thuốc thú y</h1>
      ${rxMeta(b, data.printInfo || {})}
      <div class="sheet-scroll"><table>
        <thead><tr><th>#</th><th>Thuốc</th><th>Liều dùng</th><th>Số lần</th><th>Số ngày</th><th>Dặn dò</th></tr></thead>
        <tbody>${data.prescription.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.drugName)}${r.quantity ? `<br><small>Cấp ${esc(r.quantity)} ${esc(r.unit || '')}</small>` : ''}</td><td>${esc(r.dosage)}${ROUTE[r.route] ? `<br><small>${ROUTE[r.route]}</small>` : ''}</td><td>${esc(r.frequency)}</td><td>${esc(r.days ?? '—')}</td><td>${esc(r.note || '—')}</td></tr>`).join('')}</tbody>
      </table></div>
      <p class="sheet-note">Chỉ dùng cho thú cưng ghi trên đơn. Không tự ý đổi liều; hỏi lại bác sĩ nếu có biểu hiện bất thường.</p>
      <div class="sheet-sign"><p>Bác sĩ kê đơn</p><p class="sheet-note">(Ký, ghi rõ họ tên)</p><p class="sheet-sign-name">${esc((data.printInfo || {}).vetName || '')}</p></div>`;
    printBtn.disabled = false;
  }

  async function load() {
    if (!id || (type !== 'invoice' && type !== 'prescription')) return message('Đường dẫn bản in không hợp lệ.');
    if (!Api.session.get()) return message('Bạn cần đăng nhập để xem bản in này.');
    message('Đang tải…');
    const base = `/bookings/${encodeURIComponent(id)}`;
    try {
      if (type === 'invoice') invoice(await Api.get(`${base}/payments`));
      else prescription(await Api.get(`${base}/records`));
    } catch (err) {
      message(err.message || 'Không tải được dữ liệu.');
    }
    return undefined;
  }

  load();
})();
