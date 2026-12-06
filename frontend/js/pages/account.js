/**
 * PetCare AI Hub - Account page ("Tài khoản của tôi"), shared by all four roles.
 * Data comes from GET /auth/me; edits go through AuthService.updateProfile / setAvatar / removeAvatar.
 * All user text is written with textContent/value (never as markup), so names containing "<" stay text.
 */
(function () {
  'use strict';

  document.addEventListener('DOMContentLoaded', () => {
    const $ = (id) => document.getElementById(id);
    const form = $('profileForm');
    if (!form) return;

    const cached = AuthService.currentUser();
    if (cached && cached.mustChangePassword) {
      // Temporary-password accounts must change it first; do not call the API from here.
      window.location.replace(AuthService.pageUrl('change-password.html'));
      return;
    }

    const FIELDS = ['fullName', 'phone'];
    const TYPE_LABEL = {
      clinic: 'Phòng khám / Bệnh viện thú y',
      spa: 'Spa & Cắt tỉa grooming',
      hotel: 'Khách sạn thú cưng',
      emergency: 'Cấp cứu thú y 24/7'
    };
    const ROLE_LABEL = (window.HeaderLabels && window.HeaderLabels.ROLE_LABEL) || {};

    const el = {
      status: $('accountStatus'),
      content: $('accountContent'),
      alert: $('formAlert'),
      fullName: $('fullName'),
      phone: $('phone'),
      email: $('email'),
      save: $('saveBtn'),
      revert: $('revertBtn'),
      initials: $('acctInitials'),
      img: $('acctAvatarImg'),
      name: $('acctName'),
      role: $('acctRole'),
      factRole: $('factRole'),
      factJoined: $('factJoined'),
      pick: $('avatarPick'),
      remove: $('avatarRemove'),
      input: $('avatarInput'),
      orgCard: $('orgCard'),
      orgName: $('orgName'),
      orgType: $('orgType'),
      orgArea: $('orgArea')
    };

    let serverUser = null;
    let busy = false;
    let avatarBusy = false;

    /* ---------- Errors ---------- */
    function setFieldError(name, message) {
      const input = $(name);
      const err = $(`${name}-error`);
      if (!input || !err) return;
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
      FIELDS.forEach((n) => setFieldError(n, ''));
      el.alert.hidden = true;
      el.alert.textContent = '';
    }

    function showAlert(message) {
      el.alert.textContent = message;
      el.alert.hidden = false;
      el.alert.focus();
    }

    function handleError(err) {
      const isAuthErr = err instanceof AuthService.AuthError;
      const errors = (isAuthErr && err.errors) || {};
      const fieldKeys = FIELDS.filter((k) => errors[k]);
      fieldKeys.forEach((k) => setFieldError(k, errors[k]));
      if (fieldKeys.length) {
        el[fieldKeys[0]].focus();
        return;
      }
      if (isAuthErr && err.message) showAlert(err.message);
      else showAlert('Đã xảy ra lỗi. Vui lòng thử lại.');
    }

    /* ---------- Rendering ---------- */
    function formChanges() {
      if (!serverUser) return {};
      const changes = {};
      const name = el.fullName.value.trim().replace(/\s+/g, ' ');
      if (name !== serverUser.fullName) changes.fullName = el.fullName.value;
      const rawPhone = el.phone.value;
      const phone = AuthService.normalizePhone(rawPhone) || rawPhone.trim();
      if (phone !== (serverUser.phone || '')) changes.phone = rawPhone;
      return changes;
    }

    function refreshButtons() {
      const dirty = Object.keys(formChanges()).length > 0;
      el.save.disabled = busy || !dirty;
      el.revert.disabled = busy || !dirty;
      el.save.classList.toggle('is-loading', busy);
    }

    function renderAvatar(user) {
      el.initials.textContent = Fmt.initials(user.fullName);
      const src = user.avatarUrl ? Api.assetUrl(user.avatarUrl) : null;
      if (src) {
        el.img.setAttribute('src', src);
        el.img.hidden = false;
      } else {
        el.img.removeAttribute('src');
        el.img.hidden = true;
      }
      el.remove.hidden = !user.avatarUrl;
    }

    function renderSummary(user) {
      const roleText = ROLE_LABEL[user.role] || '';
      el.name.textContent = user.fullName || '';
      el.role.textContent = roleText;
      el.factRole.textContent = roleText || 'Chưa xác định';
      el.factJoined.textContent = Fmt.dateOnly(user.createdAt) || 'Chưa có thông tin';
      el.email.value = user.email || '';
    }

    function renderForm(user) {
      el.fullName.value = user.fullName || '';
      el.phone.value = user.phone || '';
      clearErrors();
      refreshButtons();
    }

    function renderOrg(user) {
      const isProvider = user.role === 'provider';
      el.orgCard.hidden = !isProvider;
      if (!isProvider) return;
      el.orgName.textContent = user.orgName || 'Chưa có thông tin';
      el.orgType.textContent = TYPE_LABEL[user.orgType] || user.orgType || 'Chưa phân loại';
      el.orgArea.textContent = user.orgArea || 'Chưa có thông tin';
    }

    function renderAll(user) {
      serverUser = user;
      renderAvatar(user);
      renderSummary(user);
      renderForm(user);
      renderOrg(user);
      if (window.AccountVetProfile) window.AccountVetProfile.render(user);
    }

    /* ---------- Load ---------- */
    async function loader() {
      const data = await Api.get('/auth/me');
      Api.session.updateUser(data.user);
      return data.user;
    }

    function start() {
      el.content.hidden = true;
      return Panel.load(el.status, loader, (user) => {
        if (user.mustChangePassword) {
          window.location.replace(AuthService.pageUrl('change-password.html'));
          return;
        }
        renderAll(user);
        el.content.hidden = false;
      }, { loading: 'Đang tải thông tin tài khoản…' });
    }

    /* ---------- Profile form ---------- */
    FIELDS.forEach((n) => el[n].addEventListener('input', () => {
      setFieldError(n, '');
      refreshButtons();
    }));

    el.revert.addEventListener('click', () => {
      if (busy || !serverUser) return;
      renderForm(serverUser);
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const changes = formChanges();
      if (!Object.keys(changes).length) return;
      busy = true;
      clearErrors();
      refreshButtons();
      try {
        const sent = {};
        Object.keys(changes).forEach((k) => { sent[k] = el[k].value; }); // giá trị ô tại thời điểm gửi
        const user = await AuthService.updateProfile(changes);
        serverUser = user;
        renderAvatar(user);
        renderSummary(user);
        // Chỉ nhận giá trị server cho ô đã gửi và chưa bị gõ tiếp; ô đang gõ giữ nguyên.
        Object.keys(sent).forEach((k) => {
          if (el[k].value === sent[k]) el[k].value = user[k] || '';
        });
        clearErrors();
        refreshButtons();
        Toast.success('Đã cập nhật thông tin tài khoản.');
      } catch (err) {
        handleError(err);
      } finally {
        busy = false;
        refreshButtons();
      }
    });

    /* ---------- Avatar ---------- */
    function setAvatarBusy(value) {
      avatarBusy = value;
      el.pick.disabled = value;
      el.remove.disabled = value;
      el.pick.classList.toggle('is-loading', value);
    }

    // A photo that cannot be loaded falls back to the initials.
    el.img.addEventListener('error', () => {
      el.img.hidden = true;
    });

    el.pick.addEventListener('click', () => {
      if (!avatarBusy) el.input.click();
    });

    el.input.addEventListener('change', async () => {
      const file = el.input.files && el.input.files[0];
      el.input.value = ''; // allow choosing the same file again
      if (!file || avatarBusy) return;
      setAvatarBusy(true);
      try {
        const user = await AuthService.setAvatar(file);
        serverUser = user;
        renderAvatar(user);
        renderSummary(user);
        refreshButtons();
        Toast.success('Đã cập nhật ảnh đại diện.');
      } catch (err) {
        Toast.error('Không đổi được ảnh đại diện', (err && err.message) || 'Vui lòng thử lại.');
      } finally {
        setAvatarBusy(false);
      }
    });

    el.remove.addEventListener('click', async () => {
      if (avatarBusy) return;
      const ok = await Dialog.confirm({
        title: 'Xóa ảnh đại diện?',
        text: 'Ảnh hiện tại sẽ bị xóa. Bạn có thể tải ảnh khác bất cứ lúc nào.',
        confirmLabel: 'Xóa ảnh',
        cancelLabel: 'Giữ lại',
        danger: true
      });
      if (!ok) return;
      setAvatarBusy(true);
      try {
        const user = await AuthService.removeAvatar();
        serverUser = user;
        renderAvatar(user);
        renderSummary(user);
        refreshButtons();
        Toast.success('Đã xóa ảnh đại diện.');
      } catch (err) {
        Toast.error('Không xóa được ảnh đại diện', (err && err.message) || 'Vui lòng thử lại.');
      } finally {
        setAvatarBusy(false);
      }
    });

    start();
  });
})();
