/**
 * PetCare AI Hub - Vet Professional Profile section on account.html
 * Exposed as window.AccountVetProfile
 */
(function () {
  'use strict';

  const LICENSE_STATUS = {
    valid: { label: 'Còn hạn', badge: 'badge-success' },
    expiring: { label: 'Sắp hết hạn', badge: 'badge-warning' },
    expired: { label: 'Đã hết hạn', badge: 'badge-danger' },
    unknown: { label: 'Chưa khai báo', badge: 'badge-muted' }
  };

  const BANNER_BY_STATUS = {
    unknown: { cls: 'form-alert-info', text: 'Bạn chưa khai báo ngày hết hạn CCHN. Hãy cập nhật để hoàn tất hồ sơ.' },
    expiring: { cls: 'form-alert-warning', text: 'CCHN sắp hết hạn, hãy gửi ngày gia hạn.' },
    expired: { cls: 'form-alert-danger', text: 'CCHN đã hết hạn: bạn không nhận được lịch mới ở các cơ sở cho đến khi gia hạn được xác nhận.' }
  };

  function isoDate(d) {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function nextDayIso(dateStr) {
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    let base = today;
    if (dateStr) {
      const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dateStr));
      if (m) {
        const cur = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
        if (cur > base) base = cur;
      }
    }
    const next = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1);
    return isoDate(next);
  }

  let initialized = false;
  let serverUser = null;
  let busy = false;
  let el = null;

  function init() {
    if (initialized) return true;
    const card = document.getElementById('vetProfileCard');
    const form = document.getElementById('vetProfileForm');
    if (!card || !form) return false;

    el = {
      card,
      form,
      banner: document.getElementById('vetProfBanner'),
      licenseNo: document.getElementById('vetProfLicenseNo'),
      currentExpiry: document.getElementById('vetProfCurrentExpiry'),
      licenseBadge: document.getElementById('vetProfLicenseBadge'),
      pendingNote: document.getElementById('vetProfPendingNote'),
      licenseExpires: document.getElementById('vetProfLicenseExpires'),
      area: document.getElementById('vetProfArea'),
      specialty: document.getElementById('vetProfSpecialty'),
      experience: document.getElementById('vetProfExperience'),
      qualifications: document.getElementById('vetProfQualifications'),
      qualificationsCount: document.getElementById('vetProfQualifications-count'),
      bio: document.getElementById('vetProfBio'),
      bioCount: document.getElementById('vetProfBio-count'),
      save: document.getElementById('vetProfSaveBtn'),
      revert: document.getElementById('vetProfRevertBtn')
    };

    const FIELD_INPUTS = {
      orgLicenseNo: el.licenseNo,
      licenseExpiresOn: el.licenseExpires,
      orgArea: el.area,
      specialty: el.specialty,
      experienceYears: el.experience,
      qualifications: el.qualifications,
      bio: el.bio
    };

    function clearErrors() {
      Object.values(FIELD_INPUTS).forEach((input) => {
        if (!input) return;
        input.classList.remove('is-invalid');
        const err = document.getElementById(input.id + '-error');
        if (err) { err.textContent = ''; err.hidden = true; }
      });
    }

    function applyErrors(errors) {
      let firstInvalid = null;
      Object.entries(errors || {}).forEach(([key, msg]) => {
        const input = FIELD_INPUTS[key];
        if (!input) return;
        input.classList.add('is-invalid');
        const err = document.getElementById(input.id + '-error');
        if (err) { err.textContent = msg; err.hidden = false; }
        if (!firstInvalid) firstInvalid = input;
      });
      if (firstInvalid) firstInvalid.focus();
    }

    function updateCounters() {
      if (el.qualificationsCount && el.qualifications) {
        el.qualificationsCount.textContent = `${el.qualifications.value.length} / 500`;
      }
      if (el.bioCount && el.bio) {
        el.bioCount.textContent = `${el.bio.value.length} / 1000`;
      }
    }

    function formChanges() {
      const vp = (serverUser && serverUser.vetProfile) || {};
      const changes = {};
      if (el.licenseExpires && el.licenseExpires.value) {
        changes.licenseExpiresOn = el.licenseExpires.value;
      }
      if (el.area && el.area.value.trim() !== (vp.area || '')) {
        changes.orgArea = el.area.value.trim();
      }
      if (el.specialty && el.specialty.value.trim() !== (vp.specialty || '')) {
        changes.specialty = el.specialty.value.trim();
      }
      if (el.experience) {
        const rawExp = el.experience.value.trim();
        const serverExp = vp.experienceYears != null ? String(vp.experienceYears) : '';
        if (rawExp !== serverExp) {
          changes.experienceYears = rawExp === '' ? null : Number(rawExp);
        }
      }
      if (el.qualifications && el.qualifications.value.trim() !== (vp.qualifications || '')) {
        changes.qualifications = el.qualifications.value.trim();
      }
      if (el.bio && el.bio.value.trim() !== (vp.bio || '')) {
        changes.bio = el.bio.value.trim();
      }
      return changes;
    }

    function refreshButtons() {
      const dirty = Object.keys(formChanges()).length > 0;
      if (el.save) {
        el.save.disabled = busy || !dirty;
        el.save.classList.toggle('is-loading', busy);
      }
      if (el.revert) el.revert.disabled = busy || !dirty;
    }

    [el.licenseExpires, el.area, el.specialty, el.experience, el.qualifications, el.bio].forEach((input) => {
      if (!input) return;
      input.addEventListener('input', () => {
        updateCounters();
        refreshButtons();
      });
    });

    if (el.revert) {
      el.revert.addEventListener('click', () => {
        if (busy || !serverUser) return;
        render(serverUser);
      });
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const changes = formChanges();
      if (!Object.keys(changes).length) return;
      busy = true;
      clearErrors();
      refreshButtons();
      try {
        const updated = await window.AuthService.updateProfile(changes);
        serverUser = updated;
        render(updated);
        window.Toast.success('Đã cập nhật hồ sơ chuyên môn.');
      } catch (err) {
        if ((err.code === 'validation' || err.status === 422 || err.status === 409) && err.errors && Object.keys(err.errors).length) {
          applyErrors(err.errors);
        } else {
          window.Toast.error(err.message || 'Không thể cập nhật hồ sơ chuyên môn.');
        }
      } finally {
        busy = false;
        refreshButtons();
      }
    });

    el._updateCounters = updateCounters;
    el._refreshButtons = refreshButtons;
    el._clearErrors = clearErrors;
    initialized = true;
    return true;
  }

  function render(user) {
    if (!init()) return;
    serverUser = user;
    if (!user || user.role !== 'vet') {
      el.card.hidden = true;
      return;
    }
    el.card.hidden = false;
    const vp = user.vetProfile || {};
    const status = LICENSE_STATUS[vp.licenseStatus] ? vp.licenseStatus : 'unknown';
    const meta = LICENSE_STATUS[status];

    if (el.banner) {
      const b = BANNER_BY_STATUS[status];
      if (b) {
        el.banner.className = 'form-alert ' + b.cls;
        el.banner.textContent = b.text;
        el.banner.hidden = false;
      } else {
        el.banner.hidden = true;
        el.banner.textContent = '';
      }
    }

    if (el.licenseNo) el.licenseNo.value = vp.licenseNo || '';
    if (el.currentExpiry) {
      el.currentExpiry.textContent = vp.licenseExpiresOn ? window.Fmt.dateOnly(vp.licenseExpiresOn) : 'Chưa khai báo';
    }
    if (el.licenseBadge) {
      el.licenseBadge.className = 'badge ' + meta.badge;
      el.licenseBadge.textContent = meta.label;
    }
    if (el.pendingNote) {
      if (vp.pendingLicenseExpiresOn) {
        el.pendingNote.textContent = `Đang chờ quản trị viên xác nhận ngày hết hạn mới: ${window.Fmt.dateOnly(vp.pendingLicenseExpiresOn)}`;
        el.pendingNote.hidden = false;
      } else {
        el.pendingNote.hidden = true;
        el.pendingNote.textContent = '';
      }
    }
    if (el.licenseExpires) {
      el.licenseExpires.value = '';
      el.licenseExpires.min = nextDayIso(vp.licenseExpiresOn);
    }
    if (el.area) el.area.value = vp.area || '';
    if (el.specialty) el.specialty.value = vp.specialty || '';
    if (el.experience) el.experience.value = vp.experienceYears != null ? String(vp.experienceYears) : '';
    if (el.qualifications) el.qualifications.value = vp.qualifications || '';
    if (el.bio) el.bio.value = vp.bio || '';

    el._clearErrors();
    el._updateCounters();
    el._refreshButtons();
  }

  window.AccountVetProfile = { render };
})();
