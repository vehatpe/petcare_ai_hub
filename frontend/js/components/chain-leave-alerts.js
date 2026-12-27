/* Trang quản trị: chỉ hiện khi có yêu cầu rời chuỗi bị cơ sở cha bỏ quá 7 ngày. */
(function () {
  'use strict';
  const { esc } = Fmt;

  async function render(box) {
    let items = [];
    try { items = (await Api.get('/admin/chain/overdue-leaves')).items; } catch (_) { return; }
    box.hidden = !items.length;
    box.innerHTML = items.length ? `<h2>Yêu cầu rời chuỗi quá 7 ngày</h2><ul class="bdocs-files">${items.map((r) => `<li class="bdocs-file"><span>${esc(r.childName || '')} xin rời ${esc(r.parentName || '')}. Gỡ bằng nút "Gỡ khỏi chuỗi" của cơ sở này.</span></li>`).join('')}</ul>` : '';
  }

  document.addEventListener('DOMContentLoaded', () => {
    const box = document.getElementById('adminLeaveRequests');
    if (box && window.AuthService?.currentUser?.()?.role === 'admin') render(box);
  });
}());
