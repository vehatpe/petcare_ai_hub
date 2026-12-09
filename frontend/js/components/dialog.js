/**
 * PetCare AI Hub - Confirm Dialog (native <dialog>, focus handled by the browser)
 * Dialog.confirm({ title, text, confirmLabel, cancelLabel, danger, items, moreText, note, hideCancel }) -> Promise<boolean>
 *   items:      mảng chuỗi hiển thị thành danh sách (được escape, an toàn với dữ liệu người dùng)
 *   moreText:   dòng phụ dưới danh sách (vd. "và còn 3 lịch khác")
 *   note:       đoạn gợi ý cuối hộp thoại
 *   hideCancel: hộp thoại thông báo chỉ có một nút (kết quả luôn là false khi đóng bằng Esc/nền)
 */
(function () {
  'use strict';

  const ESC_MAP = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  // Tự chứa (không phụ thuộc Fmt) vì Dialog được nạp ở nhiều trang.
  const escHtml = (v) => String(v ?? '').replace(/[&<>"']/g, (ch) => ESC_MAP[ch]);

  const Dialog = {
    confirm({ title, text, confirmLabel = 'Xác nhận', cancelLabel = 'Giữ lại', danger = false, items, moreText, note, hideCancel = false }) {
      return new Promise((resolve) => {
        const hasItems = Array.isArray(items) && items.length > 0;
        const dlg = document.createElement('dialog');
        dlg.className = 'pc-dialog';
        dlg.setAttribute('aria-labelledby', 'confirmTitle');
        dlg.setAttribute('aria-describedby', 'confirmText');
        dlg.innerHTML = `
          <div class="pc-dialog-body">
            <h2 id="confirmTitle"></h2>
            <p id="confirmText"></p>
            ${hasItems ? '<ul class="vnote-list" id="confirmList"></ul>' : ''}
            ${hasItems && moreText ? '<p class="vnote-more" id="confirmMore"></p>' : ''}
            ${note ? '<p class="vnote-hint" id="confirmNote"></p>' : ''}
            <div class="pc-dialog-actions${hideCancel ? '' : ' pc-dialog-actions-row'}">
              ${hideCancel ? '' : '<button type="button" class="btn btn-outline" data-act="cancel"></button>'}
              <button type="button" class="btn ${danger ? 'btn-danger' : 'btn-primary'}" data-act="ok"></button>
            </div>
          </div>`;
        dlg.querySelector('#confirmTitle').textContent = title;
        dlg.querySelector('#confirmText').textContent = text;
        if (hasItems) dlg.querySelector('#confirmList').innerHTML = items.map((it) => `<li>${escHtml(it)}</li>`).join('');
        if (hasItems && moreText) dlg.querySelector('#confirmMore').textContent = moreText;
        if (note) dlg.querySelector('#confirmNote').textContent = note;
        if (!hideCancel) dlg.querySelector('[data-act="cancel"]').textContent = cancelLabel;
        dlg.querySelector('[data-act="ok"]').textContent = confirmLabel;

        let result = false;
        let closing = false;

        // Play the exit animation (.is-closing), then really close the dialog.
        const requestClose = () => {
          if (closing) return;
          closing = true;
          dlg.classList.add('is-closing');
          const finish = () => { if (dlg.open) dlg.close(); };
          dlg.addEventListener('animationend', (e) => { if (e.target === dlg) finish(); }, { once: true });
          setTimeout(finish, 320); // fallback when animations are disabled
        };

        dlg.addEventListener('click', (e) => {
          const act = e.target.getAttribute && e.target.getAttribute('data-act');
          if (act === 'ok') { result = true; requestClose(); }
          else if (act === 'cancel' || e.target === dlg) requestClose();
        });
        // Esc must follow the same exit path instead of closing instantly
        dlg.addEventListener('cancel', (e) => { e.preventDefault(); requestClose(); });
        dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });

        document.body.appendChild(dlg);
        dlg.showModal();
        // Mặc định focus nút an toàn (Hủy); hộp thoại chỉ có một nút thì focus nút đó.
        dlg.querySelector(hideCancel ? '[data-act="ok"]' : '[data-act="cancel"]').focus();
      });
    }
  };

  window.Dialog = Dialog;
})();
