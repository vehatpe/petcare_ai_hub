/**
 * PetCare AI Hub - Auth Service
 * Talks to /api/v1/auth. The server is the source of truth: it hashes passwords (bcrypt),
 * issues the JWT and enforces roles. This file keeps fast client-side validation for
 * friendlier messages, the cached session, and the "next" redirect whitelist.
 *
 * Exposed as window.AuthService
 */
(function () {
  'use strict';

  const NEXT_PATTERN = /^[a-z][a-z-]*\.html(?:\?[A-Za-z0-9=&%._-]*)?$/;
  const PROVIDER_TYPES = ['clinic', 'spa', 'hotel'];
  const AVATAR_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
  const AVATAR_MAX_BYTES = 5 * 1024 * 1024;

  class AuthError extends Error {
    constructor(code, message, errors = {}) {
      super(message);
      this.name = 'AuthError';
      this.code = code;
      this.errors = errors; // { fieldName: message }
    }
  }

  /* ---------- Paths (works from / and /pages/) ---------- */
  const inPagesDir = /\/pages\/[^/]*$/.test(window.location.pathname);
  const pageUrl = (name) => (inPagesDir ? '' : 'pages/') + name;
  const homeUrl = () => (inPagesDir ? '../index.html' : 'index.html');

  /** Accepts "booking.html?x=1", "pages/booking.html", "../pages/booking.html"; rejects everything else. */
  function safeNext(raw) {
    if (typeof raw !== 'string') return null;
    const cleaned = raw.trim().replace(/^(?:\.\.\/|\.\/)+/, '').replace(/^pages\//, '');
    return NEXT_PATTERN.test(cleaned) ? cleaned : null;
  }

  function currentAsNext() {
    if (!inPagesDir) return null;
    const file = window.location.pathname.split('/').pop();
    return safeNext(file + window.location.search);
  }

  /* ---------- Validation (mirrors the server; the server is still authoritative) ---------- */
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  const PHONE_RE = /^(?:\+?84|0)(?:3|5|7|8|9)\d{8}$/;

  function normalizePhone(raw) {
    const compact = String(raw || '').replace(/[\s.\-()]/g, '');
    if (!PHONE_RE.test(compact)) return null;
    return compact.replace(/^\+?84/, '0');
  }

  const validators = {
    email: (v) => EMAIL_RE.test(String(v || '').trim()),
    phone: (v) => normalizePhone(v) !== null,
    passwordChecks(v) {
      const value = String(v || '');
      return { length: value.length >= 8, mix: /[A-Za-zÀ-ỹ]/.test(value) && /\d/.test(value) };
    }
  };

  // R2B: Api.post trả thẳng `payload.data` (null với /auth/forgot-password), nên thông báo chung phải khớp chuỗi của máy chủ.
  const FORGOT_GENERIC_MESSAGE = 'Nếu email tồn tại, chúng tôi đã gửi hướng dẫn đặt lại mật khẩu.';
  const DASHBOARD_BY_ROLE = {
    customer: 'customer-dashboard.html',
    provider: 'provider-dashboard.html',
    vet: 'vet-dashboard.html',
    admin: 'admin-dashboard.html'
  };

  /** Trang chủ theo vai trò (đường dẫn tương đối với thư mục pages/); vai trò lạ → trang chủ chung. */
  function roleHomeUrl(user) {
    const file = user && DASHBOARD_BY_ROLE[user.role];
    return file ? pageUrl(file) : homeUrl();
  }

  const VET_PROFILE_KEYS = ['licenseExpiresOn', 'orgArea', 'specialty', 'experienceYears', 'qualifications', 'bio'];

  /** Turns an ApiError into an AuthError the forms already know how to display. */
  function toAuthError(err) {
    if (err instanceof ApiError) {
      const authErr = new AuthError(err.code, err.message, err.errors);
      authErr.status = err.status; // lets forms tell a 409/422 from a 429 or a network failure
      return authErr;
    }
    return err;
  }

  const AuthService = {
    AuthError,
    validators,
    normalizePhone,
    PROVIDER_TYPES,
    AVATAR_TYPES,
    AVATAR_MAX_BYTES,
    pageUrl,
    homeUrl,
    roleHomeUrl,
    safeNext,
    currentAsNext,

    /** Cached user from the stored session (synchronous). Call refresh() to re-check with the server. */
    currentUser() {
      const s = Api.session.get();
      return s ? s.user : null;
    },

    isLoggedIn() {
      return this.currentUser() !== null;
    },

    /** Validates the stored token with the server; signs out locally if it is no longer valid. */
    async refresh() {
      if (!this.isLoggedIn()) return null;
      try {
        const data = await Api.get('/auth/me');
        Api.session.updateUser(data.user);
        return data.user;
      } catch (err) {
        if (err.status === 401) Api.session.clear();
        return null; // network errors keep the cached session
      }
    },

    async register(input) {
      const data = {
        role: ['provider', 'vet'].includes(input.role) ? input.role : 'customer',
        fullName: String(input.fullName || '').trim().replace(/\s+/g, ' '),
        email: String(input.email || '').trim().toLowerCase(),
        phone: normalizePhone(input.phone),
        password: String(input.password || ''),
        orgName: String(input.orgName || '').trim(),
        orgType: String(input.orgType || ''),
        orgArea: String(input.orgArea || '').trim(),
        licenseNo: input.licenseNo !== undefined && input.licenseNo !== null ? String(input.licenseNo).trim() : null,
        licenseExpiresOn: input.licenseExpiresOn !== undefined && input.licenseExpiresOn !== null ? String(input.licenseExpiresOn).trim() : null,
        taxCode: input.taxCode !== undefined && input.taxCode !== null ? String(input.taxCode).trim() : null
      };

      const errors = {};
      if (data.fullName.length < 2) errors.fullName = 'Vui lòng nhập họ và tên (ít nhất 2 ký tự).';
      if (!validators.email(data.email)) errors.email = 'Email chưa đúng định dạng, ví dụ: ten@gmail.com.';
      if (!data.phone) errors.phone = 'Số điện thoại Việt Nam gồm 10 số, ví dụ: 0912 345 678.';
      const pw = validators.passwordChecks(data.password);
      if (!pw.length || !pw.mix) errors.password = 'Mật khẩu cần ít nhất 8 ký tự, gồm cả chữ và số.';
      if (data.role === 'vet') {
        if (!data.licenseNo) errors.licenseNo = 'Vui lòng nhập số chứng chỉ hành nghề.';
        else if (data.licenseNo.length > 50) errors.licenseNo = 'Số chứng chỉ hành nghề tối đa 50 ký tự.';
        else if (!/^[A-Za-z0-9\s/.\-]+$/.test(data.licenseNo)) errors.licenseNo = 'Số chứng chỉ chỉ gồm chữ, số, khoảng trắng và các ký tự / - .';
        if (!data.orgArea) errors.orgArea = 'Vui lòng nhập khu vực hoạt động.';
        else if (data.orgArea.length > 100) errors.orgArea = 'Khu vực tối đa 100 ký tự.';
      }
      if (data.role === 'provider') {
        if (data.orgName.length < 2) errors.orgName = 'Vui lòng nhập tên cơ sở.';
        if (!PROVIDER_TYPES.includes(data.orgType)) errors.orgType = 'Vui lòng chọn loại hình cơ sở.';
        if (!data.orgArea) errors.orgArea = 'Vui lòng nhập khu vực hoạt động của cơ sở.';
        else if (data.orgArea.length > 100) errors.orgArea = 'Khu vực tối đa 100 ký tự.';

        if (data.licenseNo) {
          if (data.licenseNo.length > 50) errors.licenseNo = 'Số giấy phép hành nghề tối đa 50 ký tự.';
          else if (!/^[A-Za-z0-9\s/.\-]+$/.test(data.licenseNo)) errors.licenseNo = 'Số giấy phép chỉ gồm chữ, số, khoảng trắng và các ký tự / - .';
        }
        if (data.taxCode) {
          const compactTax = data.taxCode.replace(/[\s\-]/g, '');
          if (!/^\d{10}$|^\d{13}$/.test(compactTax)) errors.taxCode = 'Mã số thuế phải gồm 10 hoặc 13 chữ số.';
        }
      }
      if (Object.keys(errors).length) {
        throw new AuthError('validation', 'Vui lòng kiểm tra lại các trường được đánh dấu.', errors);
      }

      // Bác sĩ độc lập: server trả 422 nếu có orgName/orgType/taxCode, nên không gửi các trường này.
      if (data.role === 'vet') {
        delete data.orgName;
        delete data.orgType;
        delete data.taxCode;
      }

      // R5: mặc định KHÔNG ghi nhớ (như đăng nhập). Chỉ ghi nhớ khi người dùng tích rõ ràng; cùng một giá trị cho
      // thời hạn token (máy chủ: 1 ngày / 30 ngày) và nơi lưu phiên (sessionStorage / localStorage).
      const remember = Boolean(input.remember);
      try {
        const res = await Api.post('/auth/register', { ...data, remember }, { auth: false });
        if (res.token) Api.session.set({ token: res.token, user: res.user }, remember);
        return res.user;
      } catch (err) {
        throw toAuthError(err);
      }
    },

    async login({ identifier, password, remember }) {
      const id = String(identifier || '').trim();
      const pw = String(password || '');
      const errors = {};
      if (!id) errors.identifier = 'Vui lòng nhập email hoặc số điện thoại.';
      if (!pw) errors.password = 'Vui lòng nhập mật khẩu.';
      if (Object.keys(errors).length) throw new AuthError('validation', 'Vui lòng nhập đủ thông tin đăng nhập.', errors);

      try {
        const res = await Api.post('/auth/login', { identifier: id, password: pw, remember: Boolean(remember) }, { auth: false });
        Api.session.set({ token: res.token, user: res.user }, Boolean(remember));
        return res.user;
      } catch (err) {
        throw toAuthError(err);
      }
    },

    logout() {
      Api.session.clear();
    },

    /**
     * PUT /auth/me — only fullName / phone. Client checks mirror the server (which stays authoritative).
     * Throws AuthError('validation', ..., errors) without calling the API when the input is unusable.
     * On success the cached session user is replaced so the header updates at once.
     */
    async updateProfile(input) {
      const src = input && typeof input === 'object' ? input : {};
      const body = {};
      const errors = {};

      if (src.fullName !== undefined) {
        const name = String(src.fullName === null ? '' : src.fullName).trim().replace(/\s+/g, ' ');
        if (name.length < 2) errors.fullName = 'Vui lòng nhập họ và tên (ít nhất 2 ký tự).';
        else if (name.length > 100) errors.fullName = 'Họ và tên tối đa 100 ký tự.';
        else body.fullName = name;
      }
      if (src.phone !== undefined) {
        const phone = normalizePhone(src.phone);
        if (!phone) errors.phone = 'Số điện thoại Việt Nam gồm 10 số, ví dụ: 0912 345 678.';
        else body.phone = phone;
      }
      // Hồ sơ chuyên môn của bác sĩ (và ngày gia hạn CCHN): chuyển nguyên giá trị, máy chủ là nơi kiểm cuối cùng.
      VET_PROFILE_KEYS.forEach((key) => {
        if (src[key] !== undefined) body[key] = src[key];
      });

      if (Object.keys(errors).length) {
        throw new AuthError('validation', 'Vui lòng kiểm tra lại các trường được đánh dấu.', errors);
      }
      if (!Object.keys(body).length) {
        throw new AuthError('validation', 'Không có thông tin nào để cập nhật.', { body: 'Không có thông tin nào để cập nhật.' });
      }

      try {
        const data = await Api.put('/auth/me', body);
        Api.session.updateUser(data.user);
        return data.user;
      } catch (err) {
        throw toAuthError(err);
      }
    },

    /** PUT /auth/me/avatar (multipart, field "avatar"). The server re-checks the real file content. */
    async setAvatar(file) {
      const type = file && file.type ? String(file.type).toLowerCase() : '';
      let message = null;
      if (!file) message = 'Vui lòng chọn một ảnh.';
      else if (!AVATAR_TYPES.includes(type)) message = 'Ảnh đại diện chỉ nhận định dạng PNG, JPEG hoặc WEBP.';
      else if (!(file.size > 0)) message = 'Tệp ảnh bị trống. Vui lòng chọn ảnh khác.';
      else if (file.size > AVATAR_MAX_BYTES) message = 'Ảnh đại diện tối đa 5 MB.';
      if (message) throw new AuthError('validation', message, { avatar: message });

      const form = new FormData();
      form.append('avatar', file, file.name || 'avatar');
      try {
        const data = await Api.upload('/auth/me/avatar', form, { method: 'PUT' });
        Api.session.updateUser(data.user);
        return data.user;
      } catch (err) {
        throw toAuthError(err);
      }
    },

    /** DELETE /auth/me/avatar */
    async removeAvatar() {
      try {
        const data = await Api.del('/auth/me/avatar');
        Api.session.updateUser(data.user);
        return data.user;
      } catch (err) {
        throw toAuthError(err);
      }
    },

    /**
     * POST /auth/forgot-password (không cần đăng nhập). Máy chủ luôn trả 200 với cùng một thông báo dù email có tồn tại hay không,
     * nên hàm trả { message } cố định. Email sai định dạng bị chặn trước khi gọi API (AuthError 'validation').
     * Lỗi 429 / mạng được ném ra nguyên dạng (AuthError có `status`) để trang tự hiển thị.
     */
    async forgotPassword(email) {
      const value = String(email || '').trim().toLowerCase();
      if (!value) throw new AuthError('validation', 'Vui lòng nhập email.', { email: 'Vui lòng nhập email.' });
      if (value.length > 254 || !validators.email(value)) {
        throw new AuthError('validation', 'Email chưa đúng định dạng, ví dụ: ten@gmail.com.', { email: 'Email chưa đúng định dạng, ví dụ: ten@gmail.com.' });
      }
      try {
        await Api.post('/auth/forgot-password', { email: value }, { auth: false });
        return { message: FORGOT_GENERIC_MESSAGE };
      } catch (err) {
        throw toAuthError(err);
      }
    },

    /**
     * POST /auth/reset-password (không cần đăng nhập). Mật khẩu yếu bị chặn trước khi gọi API (cùng quy tắc với đổi mật khẩu).
     * Token sai/hết hạn/đã dùng → AuthError code 'invalid_or_expired_token'. Không lưu token ở bất cứ đâu.
     */
    async resetPassword(token, newPassword) {
      const tk = String(token || '').trim();
      const pw = String(newPassword || '');
      if (!tk) throw new AuthError('invalid_or_expired_token', 'Liên kết không hợp lệ hoặc đã hết hạn.');
      const check = validators.passwordChecks(pw);
      if (!check.length || !check.mix || pw.length > 72) {
        const message = 'Mật khẩu mới cần ít nhất 8 ký tự, gồm cả chữ và số (tối đa 72 ký tự).';
        throw new AuthError('validation', message, { newPassword: message });
      }
      try {
        await Api.post('/auth/reset-password', { token: tk, newPassword: pw }, { auth: false });
        return { ok: true };
      } catch (err) {
        throw toAuthError(err);
      }
    },

    async changePassword({ currentPassword, newPassword, confirmPassword }) {
      const cur = String(currentPassword || '');
      const nextPw = String(newPassword || '');
      const confirm = String(confirmPassword || '');
      const errors = {};

      if (!cur) errors.currentPassword = 'Vui lòng nhập mật khẩu hiện tại.';
      const pwCheck = validators.passwordChecks(nextPw);
      if (!pwCheck.length || !pwCheck.mix || nextPw.length > 72) {
        errors.newPassword = 'Mật khẩu mới cần ít nhất 8 ký tự, gồm cả chữ và số (tối đa 72 ký tự).';
      } else if (cur && cur === nextPw) {
        errors.newPassword = 'Mật khẩu mới phải khác mật khẩu hiện tại.';
      }
      if (!confirm) {
        errors.confirmPassword = 'Vui lòng xác nhận mật khẩu mới.';
      } else if (nextPw && confirm !== nextPw) {
        errors.confirmPassword = 'Mật khẩu xác nhận không khớp.';
      }

      if (Object.keys(errors).length) {
        throw new AuthError('validation', 'Vui lòng kiểm tra lại thông tin đổi mật khẩu.', errors);
      }

      try {
        const res = await Api.post('/auth/change-password', { currentPassword: cur, newPassword: nextPw });
        if (res.token) {
          Api.session.updateToken(res.token);
        }
        if (res.user) {
          Api.session.updateUser(res.user);
        }
        return res.user;
      } catch (err) {
        throw toAuthError(err);
      }
    }
  };

  window.AuthService = AuthService;
})();