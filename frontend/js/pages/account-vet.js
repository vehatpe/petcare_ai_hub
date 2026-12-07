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
  // Giấy tờ (DOC-FE): khóa theo loại để chống gửi đúp; lỗi theo hàng; tệp gia hạn đang chọn (chưa tải lên).
  const docBusy = new Set();
  const rowErrors = {};
  let renewalPick = null;
  let renewalNotice = '';

  const VDS = () => window.VetDocumentService;
  const esc = (v) => window.Fmt.esc(v);
  const ROW_TYPES = ['practice_license', 'degree', 'other'];
  const REQUIRED_NOTE = 'Chỉ thay thế, không xóa.';

  function docsList() {
    const vp = serverUser && serverUser.vetProfile;
    return vp && Array.isArray(vp.documents) ? vp.documents : [];
  }

  function pendingRenewal() {
    const vp = serverUser && serverUser.vetProfile;
    return Boolean(vp && vp.pendingLicenseExpiresOn);
  }

  function setLive(text) {
    if (el && el.docsLive) el.docsLive.textContent = text || '';
  }

  /* ---------- Hồ sơ giấy tờ (DOC-FE) ---------- */

  function setRowError(type, message) {
    rowErrors[type] = message || '';
    renderDocs();
  }

  function patchLocalDoc(type, updatedAt) {
    const vp = serverUser && serverUser.vetProfile;
    if (!vp) return;
    const docs = docsList().filter((d) => d.type !== type);
    if (updatedAt) docs.push({ type, updatedAt });
    vp.documents = docs;
    if (updatedAt) {
      const key = 'doc_' + type;
      vp.missing = (Array.isArray(vp.missing) ? vp.missing : []).filter((k) => k !== key);
      vp.profileComplete = vp.missing.length === 0;
    }
  }

  /** Tải lại hồ sơ từ server (cùng GET /auth/me mà trang đang dùng); không vẽ lại biểu mẫu để giữ phần đang gõ. */
  async function reloadProfile() {
    let fresh = null;
    try { fresh = await window.AuthService.refresh(); } catch (_) { fresh = null; }
    if (fresh && fresh.role === 'vet' && fresh.vetProfile) {
      serverUser = fresh;
      return true;
    }
    return false;
  }

  async function afterDocChange(type, updatedAt) {
    const ok = await reloadProfile();
    if (!ok) patchLocalDoc(type, updatedAt);
    renderDocs();
    renderRenewal();
    if (el && el._refreshButtons) el._refreshButtons();
  }

  function renderDocs() {
    if (!el || !el.docs || !el.docsBody || !el.docsStatus) return;
    const vp = (serverUser && serverUser.vetProfile) || {};
    const svc = VDS();
    const docs = docsList();
    const missing = Array.isArray(vp.missing) ? vp.missing : [];

    if (vp.profileComplete === true) {
      el.docsStatus.innerHTML = '<p class="vdoc-status-ok"><strong>Hồ sơ đã đủ để gửi yêu cầu liên kết</strong></p>';
    } else if (missing.length) {
      el.docsStatus.innerHTML = '<p class="vdoc-status-missing"><strong>Hồ sơ chưa đầy đủ. Còn thiếu:</strong></p>'
        + '<ul class="vdoc-missing-list">'
        + missing.map((k) => `<li>${esc(svc.missingLabel(k))}${svc.isProfileFieldKey(k) ? ' <a class="vdoc-missing-link" href="#vetProfileCard">Điền ở Hồ sơ chuyên môn</a>' : ''}</li>`).join('')
        + '</ul>';
    } else {
      el.docsStatus.innerHTML = '';
    }

    el.docsBody.innerHTML = ROW_TYPES.map((type) => {
      const doc = svc.docOf(docs, type);
      const required = svc.REQUIRED_TYPES.indexOf(type) !== -1;
      const busyRow = busy || docBusy.has(type);
      const dis = busyRow ? ' disabled' : '';
      const err = rowErrors[type] || '';
      const describedBy = `vdocMeta-${type}${err ? ` vdocErr-${type}` : ''}`;
      const meta = doc ? `Đã tải ngày ${esc(window.Fmt.dateTime(doc.updatedAt))}` : 'Chưa tải tệp';
      const label = esc(svc.labelOf(type));
      const attrs = `data-doc-type="${esc(type)}" aria-describedby="${describedBy}"`;
      return `
        <li class="vdoc-row" data-doc-type="${esc(type)}">
          <div class="vdoc-row-head">
            <strong class="vdoc-name">${label}</strong>
            <span class="badge ${required ? 'badge-warning' : 'badge-muted'}">${required ? 'Bắt buộc' : 'Tùy chọn'}</span>
          </div>
          <p class="vdoc-meta" id="vdocMeta-${esc(type)}">${meta}</p>
          <div class="vdoc-actions">
            <button type="button" class="btn btn-outline btn-sm" data-action="doc-pick" ${attrs} aria-label="${doc ? 'Thay tệp' : 'Tải lên'}: ${label}"${dis}>${doc ? 'Thay tệp' : 'Tải lên'}</button>
            <input type="file" class="vdoc-file" id="vdocInput-${esc(type)}" data-doc-input="${esc(type)}" accept="${esc(svc.ACCEPT)}" aria-label="Chọn tệp: ${label}" hidden>
            ${doc ? `<button type="button" class="btn btn-outline btn-sm" data-action="doc-view" ${attrs} aria-label="Xem: ${label}"${dis}>Xem</button>` : ''}
            ${doc && type === 'other' ? `<button type="button" class="btn btn-outline-danger btn-sm" data-action="doc-delete" ${attrs} aria-label="Xóa: ${label}"${dis}>Xóa</button>` : ''}
          </div>
          ${required && doc ? `<p class="form-hint vdoc-hint">${REQUIRED_NOTE}</p>` : ''}
          ${err ? `<p class="field-error vdoc-error" id="vdocErr-${esc(type)}" role="alert">${esc(err)}</p>` : ''}
        </li>`;
    }).join('');
  }

  function renderRenewal() {
    if (!el || !el.renewalState) return;
    const svc = VDS();
    const pending = pendingRenewal();
    const hasRenewal = svc.hasDoc(docsList(), 'license_renewal');
    const locked = pending || busy || docBusy.has('license_renewal');
    if (el.renewalFile) el.renewalFile.disabled = locked;
    if (el.renewalClear) {
      el.renewalClear.hidden = pending || !hasRenewal;
      el.renewalClear.disabled = locked;
    }
    let text;
    if (pending) {
      text = 'Đang chờ quản trị viên xác nhận. Không thể thay hoặc xóa tệp gia hạn lúc này.';
    } else if (hasRenewal) {
      text = 'Đã tải tệp gia hạn nhưng chưa gửi yêu cầu. Nhập ngày hết hạn mới rồi bấm “Lưu hồ sơ chuyên môn” để gửi.';
      if (renewalPick) text += ' Tệp bạn vừa chọn sẽ thay tệp đã tải.';
    } else if (renewalPick) {
      text = `Đã chọn tệp CCHN mới (${svc.describeFile(renewalPick)}). Nhập ngày hết hạn mới rồi bấm “Lưu hồ sơ chuyên môn”.`;
    } else {
      text = 'Chọn tệp CCHN mới (PDF, PNG hoặc JPG, tối đa 5 MB), nhập ngày hết hạn mới rồi bấm “Lưu hồ sơ chuyên môn”.';
    }
    el.renewalState.textContent = renewalNotice ? `${renewalNotice} ${text}` : text;
  }

  function pickDoc(type) {
    if (busy || docBusy.has(type)) return;
    const input = document.getElementById('vdocInput-' + type);
    if (input && typeof input.click === 'function') input.click();
  }

  async function uploadDoc(type, file) {
    if (busy || docBusy.has(type)) return false;
    const svc = VDS();
    const invalid = svc.validateFile(file);
    if (invalid) { setRowError(type, invalid); return false; }
    docBusy.add(type);
    try {
      if (svc.hasDoc(docsList(), type)) {
        // Cơ sở đã liên kết hoặc đang xét yêu cầu sẽ thấy tệp mới: phải xác nhận trước khi thay.
        const ok = await window.Dialog.confirm({
          title: `Thay ${svc.labelOf(type)}`,
          text: 'Cơ sở đã liên kết hoặc đang xét yêu cầu của bạn sẽ thấy tệp mới.',
          confirmLabel: 'Thay tệp',
          cancelLabel: 'Giữ tệp cũ'
        });
        if (!ok) return false;
      }
      rowErrors[type] = '';
      renderDocs();
      setLive(`Đang tải lên ${svc.labelOf(type)}…`);
      const res = await svc.upload(type, file);
      await afterDocChange(type, res && res.updatedAt);
      setLive(`Đã tải lên ${svc.labelOf(type)}.`);
      window.Toast.success('Đã tải tệp giấy tờ.');
      return true;
    } catch (err) {
      const msg = svc.describeError(err, 'Không tải được tệp giấy tờ.');
      rowErrors[type] = msg;
      setLive(msg);
      return false;
    } finally {
      docBusy.delete(type);
      renderDocs();
    }
  }

  async function viewDoc(type) {
    if (docBusy.has(type)) return;
    const svc = VDS();
    docBusy.add(type);
    rowErrors[type] = '';
    renderDocs();
    try {
      await svc.openDocument(() => svc.view(type));
    } catch (err) {
      rowErrors[type] = err && err.status === 404
        ? 'Không tìm thấy tệp. Vui lòng tải lên lại.'
        : svc.describeError(err, 'Không mở được tệp.');
    } finally {
      docBusy.delete(type);
      renderDocs();
    }
  }

  async function deleteDoc(type) {
    if (type !== 'other' || docBusy.has(type)) return;
    const svc = VDS();
    docBusy.add(type);
    try {
      const ok = await window.Dialog.confirm({
        title: `Xóa ${svc.labelOf(type)}`,
        text: 'Bạn có chắc muốn xóa tệp này không?',
        confirmLabel: 'Xóa tệp',
        danger: true
      });
      if (!ok) return;
      rowErrors[type] = '';
      renderDocs();
      await svc.remove(type);
      await afterDocChange(type, null);
      setLive(`Đã xóa ${svc.labelOf(type)}.`);
      window.Toast.success('Đã xóa tệp giấy tờ.');
    } catch (err) {
      const msg = svc.describeError(err, 'Không xóa được tệp.');
      rowErrors[type] = msg;
      setLive(msg);
    } finally {
      docBusy.delete(type);
      renderDocs();
    }
  }

  /** Xóa tệp gia hạn mồ côi (đã tải nhưng chưa gửi yêu cầu). Đang có yêu cầu chờ → server trả 409. */
  async function clearRenewalFile() {
    const svc = VDS();
    if (busy || docBusy.has('license_renewal')) return;
    docBusy.add('license_renewal');
    renderRenewal();
    try {
      const ok = await window.Dialog.confirm({
        title: 'Xóa tệp gia hạn',
        text: 'Xóa tệp CCHN gia hạn đã tải lên? Bạn có thể tải lại sau.',
        confirmLabel: 'Xóa tệp',
        danger: true
      });
      if (!ok) return;
      el._setRenewalError('');
      await svc.remove('license_renewal');
      await afterDocChange('license_renewal', null);
      window.Toast.success('Đã xóa tệp gia hạn.');
    } catch (err) {
      el._setRenewalError(svc.describeError(err, 'Không xóa được tệp gia hạn.'));
      if (err && err.status === 409 && await reloadProfile()) { renderDocs(); }
    } finally {
      docBusy.delete('license_renewal');
      renderRenewal();
    }
  }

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
      revert: document.getElementById('vetProfRevertBtn'),
      renewalFile: document.getElementById('vetProfRenewalFile'),
      renewalState: document.getElementById('vetRenewalState'),
      renewalError: document.getElementById('vetProfRenewalFile-error'),
      renewalClear: document.getElementById('vetRenewalClearBtn'),
      docs: document.getElementById('vetDocsCard'),
      docsStatus: document.getElementById('vetDocsStatus'),
      docsBody: document.getElementById('vetDocsBody'),
      docsLive: document.getElementById('vetDocsLive')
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
      const dirty = Object.keys(formChanges()).length > 0 || Boolean(renewalPick);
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

    function setRenewalError(message) {
      if (!el.renewalError) return;
      el.renewalError.textContent = message || '';
      el.renewalError.hidden = !message;
      if (el.renewalFile) {
        if (message) el.renewalFile.classList.add('is-invalid');
        else el.renewalFile.classList.remove('is-invalid');
      }
    }
    el._setRenewalError = setRenewalError;

    if (el.renewalFile) {
      el.renewalFile.addEventListener('change', () => {
        const file = el.renewalFile.files && el.renewalFile.files[0];
        setRenewalError('');
        renewalNotice = '';
        if (!file) {
          renewalPick = null;
        } else {
          const msg = VDS().validateFile(file);
          if (msg) {
            renewalPick = null;
            el.renewalFile.value = '';
            setRenewalError(msg);
          } else {
            renewalPick = file;
          }
        }
        renderRenewal();
        refreshButtons();
      });
    }

    if (el.renewalClear) {
      el.renewalClear.addEventListener('click', () => { clearRenewalFile(); });
    }

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (busy) return;
      const changes = formChanges();
      if (!Object.keys(changes).length && !renewalPick) return;
      clearErrors();
      setRenewalError('');
      if (!changes.licenseExpiresOn && renewalPick) {
        applyErrors({ licenseExpiresOn: 'Nhập ngày hết hạn mới để gửi gia hạn.' });
        return;
      }
      busy = true;
      refreshButtons();
      renderRenewal();
      renderDocs();
      let uploaded = false;
      try {
        if (changes.licenseExpiresOn && !pendingRenewal()) {
          // Gia hạn CCHN gồm HAI bước: tải tệp `license_renewal` TRƯỚC, rồi PUT /auth/me kèm ngày mới.
          if (renewalPick) {
            let res;
            try {
              res = await VDS().upload('license_renewal', renewalPick);
            } catch (err) {
              setRenewalError(VDS().describeError(err, 'Không tải được tệp gia hạn.'));
              return;
            }
            uploaded = true;
            renewalPick = null;
            if (el.renewalFile) el.renewalFile.value = '';
            patchLocalDoc('license_renewal', res && res.updatedAt);
            renderDocs();
          } else if (!VDS().hasDoc(docsList(), 'license_renewal')) {
            setRenewalError('Vui lòng chọn tệp CCHN mới trước khi gửi gia hạn.');
            if (el.renewalFile) el.renewalFile.focus();
            return;
          }
        }
        const updated = await window.AuthService.updateProfile(changes);
        serverUser = updated;
        renewalNotice = '';
        render(updated);
        window.Toast.success('Đã cập nhật hồ sơ chuyên môn.');
      } catch (err) {
        const errors = Object.assign({}, err && err.errors);
        if (err && err.code === 'renewal_document_required') {
          setRenewalError(err.message || 'Vui lòng tải tệp CCHN mới trước khi xin gia hạn.');
          delete errors.licenseExpiresOn;
        }
        if (uploaded) {
          // Tệp gia hạn đã lên máy chủ: GIỮ nguyên, không bắt tải lại.
          renewalNotice = 'Đã tải tệp gia hạn; vui lòng sửa ngày rồi gửi lại.';
          window.Toast.warning('Đã tải tệp gia hạn', 'Vui lòng sửa ngày rồi gửi lại. Không cần tải lại tệp.');
        }
        if ((err.code === 'validation' || err.status === 422 || err.status === 409) && Object.keys(errors).length) {
          applyErrors(errors);
        } else if (err && err.code !== 'renewal_document_required') {
          window.Toast.error(err.message || 'Không thể cập nhật hồ sơ chuyên môn.');
        }
      } finally {
        busy = false;
        refreshButtons();
        renderRenewal();
        renderDocs();
      }
    });

    if (el.docs) {
      el.docs.addEventListener('click', (e) => {
        const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-action]') : null;
        if (!btn || btn.disabled) return;
        const type = btn.dataset && btn.dataset.docType;
        if (!type || ROW_TYPES.indexOf(type) === -1) return;
        const action = btn.dataset.action;
        if (action === 'doc-pick') pickDoc(type);
        else if (action === 'doc-view') viewDoc(type);
        else if (action === 'doc-delete') deleteDoc(type);
      });
      el.docs.addEventListener('change', (e) => {
        const input = e.target;
        const type = input && input.dataset && input.dataset.docInput;
        if (!type || ROW_TYPES.indexOf(type) === -1) return;
        const file = input.files && input.files[0];
        input.value = '';
        if (file) uploadDoc(type, file);
      });
    }

    el._updateCounters = updateCounters;
    el._refreshButtons = refreshButtons;
    el._clearErrors = clearErrors;
    initialized = true;
    return true;
  }

  function render(user) {
    if (!init()) return;
    serverUser = user;
    if (el.docs) el.docs.hidden = !user || user.role !== 'vet';
    if (!user || user.role !== 'vet') {
      el.card.hidden = true;
      return;
    }
    el.card.hidden = false;
    renewalPick = null;
    if (el.renewalFile) el.renewalFile.value = '';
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
    el._setRenewalError('');
    el._updateCounters();
    el._refreshButtons();
    renderRenewal();
    renderDocs();
  }

  window.AccountVetProfile = { render };
})();
