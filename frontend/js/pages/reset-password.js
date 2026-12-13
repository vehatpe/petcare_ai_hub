/**
 * PetCare AI Hub - Reset password page controller (R2B)
 * Liên kết trong email mang token ở phần fragment (`#token=…`); vẫn chấp nhận `?token=…`. Token được đọc MỘT lần rồi xóa
 * khỏi thanh địa chỉ bằng history.replaceState (không nằm trong lịch sử/Referer); chỉ còn trong biến cục bộ, không vào storage/log.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const REDIRECT_DELAY_MS = 1500;
  const TOKEN_FORMAT = /^[A-Za-z0-9_-]{1,200}$/;
  const RATE_LIMITED_MESSAGE = 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.';
  const NETWORK_MESSAGE = 'Không kết nối được tới máy chủ. Vui lòng kiểm tra mạng rồi thử lại.';

  function tokenFrom(raw) {
    const value = new URLSearchParams(String(raw || '').replace(/^[#?]/, '')).get('token');
    return value ? value.trim() : '';
  }

  // 1. Đọc token rồi xóa NGAY khỏi URL (trước mọi xử lý khác, kể cả chuyển hướng).
  const loc = window.location;
  let token = tokenFrom(loc.hash) || tokenFrom(loc.search);
  if (token) {
    try {
      window.history.replaceState(null, '', loc.pathname);
    } catch (_) { /* trình duyệt không cho thay URL: token vẫn không được ghi ở đâu khác */ }
  }

  // 2. Người đã đăng nhập: về trang chủ của vai trò.
  if (AuthService.isLoggedIn()) {
    window.location.replace(AuthService.roleHomeUrl(AuthService.currentUser()));
    return;
  }

  const form = document.getElementById('resetForm');
  const invalidBox = document.getElementById('resetInvalid');
  const doneBox = document.getElementById('resetDone');
  const formWrap = document.getElementById('resetFormWrap');
  const alertBox = document.getElementById('formAlert');
  const submitBtn = document.getElementById('submitBtn');
  const pwInput = document.getElementById('newPassword');
  const confirmInput = document.getElementById('confirmPassword');
  const checksList = document.getElementById('password-checks');
  let busy = false;

  function showState(name) {
    invalidBox.hidden = name !== 'invalid';
    doneBox.hidden = name !== 'done';
    formWrap.hidden = name !== 'form';
    if (name === 'invalid') document.getElementById('requestNewLinkBtn').focus();
    if (name === 'done') document.getElementById('goLoginBtn').focus();
  }

  function wipeInputs() {
    pwInput.value = '';
    confirmInput.value = '';
  }

  function setFieldError(name, message) {
    const input = document.getElementById(name);
    const err = document.getElementById(`${name}-error`);
    if (message) {
      input.setAttribute('aria-invalid', 'true');
      err.textContent = message;
      err.hidden = false;
    } else {
      input.removeAttribute('aria-invalid');
      err.textContent = '';
      err.hidden = true;
    }
  }

  function clearErrors() {
    setFieldError('newPassword', '');
    setFieldError('confirmPassword', '');
    alertBox.hidden = true;
    alertBox.textContent = '';
  }

  function showAlert(message) {
    alertBox.textContent = message;
    alertBox.hidden = false;
    alertBox.focus();
  }

  function applyErrors(errors) {
    const names = ['newPassword', 'confirmPassword'].filter((n) => errors[n]);
    names.forEach((n) => setFieldError(n, errors[n]));
    if (names.length) document.getElementById(names[0]).focus();
  }

  function setBusy(value) {
    busy = value;
    submitBtn.disabled = value;
    submitBtn.classList.toggle('is-loading', value);
  }

  // Thiếu token hoặc sai dạng: cùng thông báo với token hết hạn, không gọi API.
  if (!token || !TOKEN_FORMAT.test(token)) {
    token = '';
    showState('invalid');
    return;
  }
  showState('form');

  pwInput.addEventListener('input', () => {
    setFieldError('newPassword', '');
    const state = AuthService.validators.passwordChecks(pwInput.value);
    checksList.querySelectorAll('[data-check]').forEach((li) => {
      const met = state[li.dataset.check];
      li.classList.toggle('is-met', met);
      li.firstElementChild.textContent = met ? '✓' : '○';
    });
  });
  confirmInput.addEventListener('input', () => setFieldError('confirmPassword', ''));

  document.querySelectorAll('[data-toggle-password]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const input = document.getElementById(btn.dataset.togglePassword);
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Ẩn' : 'Hiện';
      btn.setAttribute('aria-pressed', String(show));
    });
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy) return;
    clearErrors();

    const newPassword = pwInput.value;
    const confirmPassword = confirmInput.value;
    const errors = {};
    const check = AuthService.validators.passwordChecks(newPassword);
    if (!check.length || !check.mix || newPassword.length > 72) {
      errors.newPassword = 'Mật khẩu mới cần ít nhất 8 ký tự, gồm cả chữ và số (tối đa 72 ký tự).';
    }
    if (!confirmPassword) errors.confirmPassword = 'Vui lòng xác nhận mật khẩu mới.';
    else if (confirmPassword !== newPassword) errors.confirmPassword = 'Mật khẩu xác nhận không khớp.';
    if (Object.keys(errors).length) {
      applyErrors(errors); // chặn trước khi gọi API
      return;
    }

    setBusy(true);
    try {
      await AuthService.resetPassword(token, newPassword);
      token = '';
      wipeInputs();
      showState('done');
      setTimeout(() => { window.location.href = 'login.html'; }, REDIRECT_DELAY_MS);
    } catch (err) {
      if (err.code === 'invalid_or_expired_token') {
        token = '';
        wipeInputs();
        showState('invalid');
      } else if (err.code === 'validation') {
        applyErrors(err.errors || {});
        if (!err.errors || !Object.keys(err.errors).length) showAlert(err.message);
      } else if (err.status === 429) {
        showAlert(RATE_LIMITED_MESSAGE);
      } else if (err.code === 'network' || err.status === 0) {
        showAlert(NETWORK_MESSAGE); // giữ nguyên các ô nhập và token để thử lại
      } else {
        showAlert(err.message || 'Không thể đặt lại mật khẩu lúc này. Vui lòng thử lại sau.');
      }
    } finally {
      setBusy(false);
    }
  });
});
