/**
 * PetCare AI Hub - Forgot password page controller (R2B)
 * POST /auth/forgot-password luôn trả cùng một thông báo dù email có tồn tại hay không; trang này chỉ hiển thị đúng thông báo đó,
 * khóa nút gửi 30 giây sau mỗi lần gửi (kể cả khi bị giới hạn 429) và không bao giờ tiết lộ email có tài khoản hay không.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const COOLDOWN_SECONDS = 30;
  const SUBMIT_LABEL = 'Gửi hướng dẫn';
  const RATE_LIMITED_MESSAGE = 'Bạn thao tác quá nhanh, vui lòng thử lại sau ít phút.';
  const NETWORK_MESSAGE = 'Không kết nối được tới máy chủ. Vui lòng kiểm tra mạng rồi thử lại.';

  // Người đã đăng nhập không cần quên mật khẩu: về trang chủ của vai trò.
  if (AuthService.isLoggedIn()) {
    window.location.replace(AuthService.roleHomeUrl(AuthService.currentUser()));
    return;
  }

  const form = document.getElementById('forgotForm');
  const emailInput = document.getElementById('email');
  const alertBox = document.getElementById('formAlert');
  const doneBox = document.getElementById('formDone');
  const submitBtn = document.getElementById('submitBtn');
  const backBtn = document.getElementById('backToLoginBtn');

  let busy = false;
  let remaining = 0; // số giây còn bị khóa
  let timer = null;

  function setFieldError(message) {
    if (message) {
      emailInput.setAttribute('aria-invalid', 'true');
      const err = document.getElementById('email-error');
      err.textContent = message;
      err.hidden = false;
    } else {
      emailInput.removeAttribute('aria-invalid');
      const err = document.getElementById('email-error');
      err.textContent = '';
      err.hidden = true;
    }
  }

  function clearMessages() {
    setFieldError('');
    alertBox.hidden = true;
    alertBox.textContent = '';
    doneBox.hidden = true;
    doneBox.textContent = '';
  }

  function showAlert(message) {
    alertBox.textContent = message;
    alertBox.hidden = false;
    alertBox.focus();
  }

  function showDone(message) {
    doneBox.textContent = message;
    doneBox.hidden = false;
    backBtn.hidden = false;
    doneBox.focus();
  }

  // Trạng thái nút: đang gửi, đang khóa (đếm ngược bằng chữ) hoặc sẵn sàng.
  function renderSubmit() {
    if (remaining > 0) {
      submitBtn.disabled = true;
      submitBtn.textContent = `Gửi lại sau ${remaining} giây`;
    } else {
      submitBtn.disabled = busy;
      submitBtn.textContent = SUBMIT_LABEL;
    }
    submitBtn.classList.toggle('is-loading', busy);
  }

  function startCooldown() {
    if (timer) clearTimeout(timer);
    remaining = COOLDOWN_SECONDS;
    renderSubmit();
    const tick = () => {
      remaining -= 1;
      timer = remaining > 0 ? setTimeout(tick, 1000) : null;
      renderSubmit();
    };
    timer = setTimeout(tick, 1000);
  }

  emailInput.addEventListener('input', () => setFieldError(''));

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (busy || remaining > 0) return; // Enter trong ô nhập không được vượt qua khóa
    clearMessages();
    busy = true;
    renderSubmit();
    let startLock = false;
    try {
      const res = await AuthService.forgotPassword(emailInput.value);
      showDone(res.message);
      startLock = true;
    } catch (err) {
      if (err.code === 'validation') {
        const message = (err.errors && err.errors.email) || err.message;
        setFieldError(message);
        emailInput.focus();
      } else if (err.status === 429) {
        showAlert(RATE_LIMITED_MESSAGE);
        startLock = true;
      } else if (err.code === 'network' || err.status === 0) {
        showAlert(NETWORK_MESSAGE); // giữ nguyên nội dung ô nhập để thử lại ngay
      } else {
        showAlert(err.message || 'Không thể gửi yêu cầu lúc này. Vui lòng thử lại sau.');
      }
    } finally {
      busy = false;
      if (startLock) startCooldown();
      else renderSubmit();
    }
  });
});
