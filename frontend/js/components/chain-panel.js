/* Chuỗi chi nhánh trên trang tổng quan cơ sở: chi nhánh xin liên kết, cơ sở cha duyệt, xem số liệu cả chuỗi. */
(function () {
  'use strict';
  const { esc } = Fmt;
  const STATUS = { pending: 'Chờ chuyển', sent: 'Đã chuyển, chờ xác nhận', received: 'Đã nhận', approved: 'Đã duyệt', rejected: 'Bị từ chối', cancelled: 'Đã hủy' };
  const COLS = [['revenueVnd', 'Doanh thu'], ['collectedVnd', 'Thu từ khách'], ['heldVnd', 'Chênh lệch dòng tiền trong kỳ'], ['balanceVnd', 'Số dư đến cuối kỳ'], ['payableVnd', 'Phải chuyển'], ['receivableVnd', 'Phải nhận']];
  let el;
  let range = {};

  const btn = (action, id, label) => `<button type="button" class="btn btn-outline btn-sm" data-chain="${action}" data-id="${esc(id)}">${label}</button>`;
  const li = (text, actions) => `<li class="bdocs-file"><span>${text}</span><span>${actions}</span></li>`;

  function reportHtml(r) {
    const cells = (row) => COLS.map(([k]) => `<td class="bdocs-num">${esc(Fmt.vnd(row[k]))}</td>`).join('');
    return `<form class="bdocs-upload" data-chain-range novalidate>
        <label class="bdocs-cell"><span>Từ ngày</span><input class="form-control" type="date" name="from" value="${esc(r.from)}"></label>
        <label class="bdocs-cell"><span>Đến ngày</span><input class="form-control" type="date" name="to" value="${esc(r.to)}"></label>
        <button type="submit" class="btn btn-outline btn-sm">Xem</button>
      </form>
      <div class="bdocs-scroll"><table class="bdocs-table">
        <thead><tr><th>Chi nhánh</th>${COLS.map(([, l]) => `<th class="bdocs-num">${l}</th>`).join('')}</tr></thead>
        <tbody>${r.branches.map((b) => `<tr><td>${esc(b.name)}</td>${cells(b)}</tr>`).join('')}<tr><td><strong>Toàn chuỗi</strong></td>${cells(r.total)}</tr></tbody>
      </table></div>
      <h3>Phiếu chuyển tiền trong chuỗi</h3>
      ${r.slips.length ? `<ul class="bdocs-files">${r.slips.map((t) => li(`${esc(t.fromName || '')} → ${esc(t.toName || '')} · <strong>${esc(Fmt.vnd(t.amountVnd))}</strong> · ${esc(STATUS[t.status] || t.status)} · ${esc(t.serviceName)} · mã ${esc(t.code)}${t.overdue ? ' · <strong>Quá 7 ngày</strong>' : ''}`, '')).join('')}</ul>` : '<p class="text-muted">Chưa có phiếu nào.</p>'}`;
  }

  async function render() {
    let d;
    let report = null;
    try {
      d = await Api.get('/provider/chain');
      if (d.role === 'parent') report = await Api.get('/provider/chain/report', range);
    } catch (e) {
      el.innerHTML = `<p class="text-muted">${esc(e.message || 'Chưa tải được thông tin chuỗi chi nhánh.')}</p>`;
      return;
    }
    let body = '';
    if (d.role === 'branch') {
      const out = d.outgoing;
      const last = out && out.status === 'rejected' ? `<p class="form-hint">Yêu cầu rời chuỗi trước đã bị từ chối${out.reason ? `: ${esc(out.reason)}` : ''}.</p>` : '';
      body = `<p>Bạn là chi nhánh của <strong>${esc(d.parent ? d.parent.name : '')}</strong>.</p>${out && out.status === 'pending'
        ? `<ul class="bdocs-files">${li('Đang chờ cơ sở cha duyệt yêu cầu rời chuỗi.', btn('cancel', out.id, 'Hủy yêu cầu'))}</ul>`
        : `${last}<p><button type="button" class="btn btn-outline btn-sm" data-chain-leave>Xin rời chuỗi</button></p>`}`;
    }
    if (d.role === 'standalone') {
      const out = d.outgoing;
      if (out && out.status === 'pending') {
        body = `<ul class="bdocs-files">${li(`Đang chờ <strong>${esc(out.parentName || '')}</strong> duyệt yêu cầu liên kết.`, btn('cancel', out.id, 'Hủy yêu cầu'))}</ul>`;
      } else {
        const last = out && out.status === 'rejected' ? `<p class="form-hint">${esc(out.parentName || '')} đã từ chối yêu cầu trước${out.reason ? `: ${esc(out.reason)}` : ''}.</p>` : '';
        body = `${last}<form class="bdocs-upload" data-chain-request novalidate>
          <label class="bdocs-cell"><span>Xin làm chi nhánh của</span><select class="form-control" name="parentProviderId"><option value="">Chọn cơ sở cha</option>${d.candidates.map((c) => `<option value="${esc(c.providerId)}">${esc(c.name)} · ${esc(c.area || '')}</option>`).join('')}</select></label>
          <button type="submit" class="btn btn-outline btn-sm">Gửi yêu cầu</button></form>`;
      }
    }
    const incoming = d.incoming.length ? `<h3>Yêu cầu chờ duyệt</h3><ul class="bdocs-files">${d.incoming.map((r) => li(`${esc(r.childName || '')} · ${r.kind === 'leave' ? 'xin rời chuỗi' : 'xin làm chi nhánh'}`, btn('approve', r.id, 'Duyệt') + btn('reject', r.id, 'Từ chối'))).join('')}</ul>` : '';
    const branches = d.role === 'parent' ? `<h3>Chi nhánh</h3><ul class="bdocs-files">${d.branches.map((b) => li(esc(b.name), btn('remove', b.providerId, 'Gỡ'))).join('')}</ul>` : '';
    el.innerHTML = `<section class="bdocs-tasks"><h2>Chuỗi chi nhánh</h2>${body}${incoming}${branches}${report ? reportHtml(report) : ''}</section>`;
    bind(d);
    if (window.location?.hash === '#providerChain') el.scrollIntoView?.();
  }

  async function run(button, fn, message) {
    if (button.disabled) return;
    button.disabled = true;
    try {
      await fn();
      Toast.show({ title: 'Thành công', message, type: 'success' });
      await render();
    } catch (e) {
      Toast.show({ title: 'Không thực hiện được', message: e.message || 'Vui lòng thử lại.', type: 'error' });
      button.disabled = false;
    }
  }

  function bind(d) {
    const leave = el.querySelector('[data-chain-leave]');
    if (leave) leave.addEventListener('click', async () => {
      const ok = await Dialog.confirm({ title: 'Xin rời chuỗi', text: 'Gửi yêu cầu rời chuỗi cho cơ sở cha?', confirmLabel: 'Gửi yêu cầu', cancelLabel: 'Ở lại' });
      if (ok) run(leave, () => Api.post('/provider/chain/leave'), 'Đã gửi yêu cầu rời chuỗi.');
    });
    const request = el.querySelector('[data-chain-request]');
    if (request) request.addEventListener('submit', (e) => {
      e.preventDefault();
      run(request.querySelector('[type="submit"]'), () => Api.post('/provider/chain/requests', Object.fromEntries(new FormData(request))), 'Đã gửi yêu cầu liên kết.');
    });
    const form = el.querySelector('[data-chain-range]');
    if (form) form.addEventListener('submit', (e) => {
      e.preventDefault();
      range = Object.fromEntries(new FormData(form));
      render();
    });
    el.querySelectorAll('[data-chain]').forEach((button) => button.addEventListener('click', async () => {
      const { chain: action, id } = button.dataset;
      if (action === 'remove') {
        const branch = d.branches.find((b) => b.providerId === id);
        const ok = await Dialog.confirm({ title: 'Gỡ chi nhánh', text: `Gỡ "${branch ? branch.name : ''}" khỏi chuỗi?`, confirmLabel: 'Gỡ', cancelLabel: 'Giữ lại', danger: true });
        if (ok) run(button, () => Api.del(`/provider/chain/branches/${encodeURIComponent(id)}`), 'Đã gỡ chi nhánh.');
        return;
      }
      run(button, () => Api.patch(`/provider/chain/requests/${encodeURIComponent(id)}`, { decision: action }), 'Đã xử lý yêu cầu.');
    }));
  }

  document.addEventListener('DOMContentLoaded', () => {
    el = document.getElementById('providerChain');
    if (el && window.AuthService?.currentUser?.()?.role === 'provider') render();
  });
}());
