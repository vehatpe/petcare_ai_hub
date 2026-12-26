/**
 * PetCare AI Hub - Provider Services Management Page
 * Handles listing services with pagination (limit 20 + load more), options from API (categories/labels/limits),
 * add & edit dialog (with discard confirmation), disable (hide) & enable dialog,
 * empty state, and facility lock handling (403/409).
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'provider') return;

  const esc = Fmt.esc;
  const listEl = document.getElementById('serviceListContainer');
  const loadMoreWrap = document.getElementById('loadMoreWrap');
  const loadMoreBtn = document.getElementById('loadMoreBtn');
  const totalEl = document.getElementById('serviceTotal');
  const refreshBtn = document.getElementById('refreshServicesBtn');
  const openAddBtn = document.getElementById('openAddServiceBtn');
  const alertBox = document.getElementById('serviceAlertBox');

  const PAGE_SIZE = 20;
  let services = [];
  let currentPage = 1;
  let currentTotal = 0;
  let currentMeta = { page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 };
  let serviceOptions = null; // populated from API options
  let isLocked = false;
  let lockReason = '';

  const CATEGORY_NAMES = {
    medical: 'Y tế & Khám bệnh',
    grooming: 'Spa & Làm đẹp',
    hotel: 'Khách sạn thú cưng'
  };

  // SLOT-C: thời lượng dịch vụ (phút). Cùng luật với backend (validators.js): số nguyên 5–90, bội của 5; mặc định 30.
  const DURATION = { min: 5, max: 90, step: 5, def: 30 };
  const DURATION_MSG = `Thời lượng dịch vụ phải là số phút nguyên từ ${DURATION.min} đến ${DURATION.max}, là bội của ${DURATION.step}.`;

  /** @returns {{value:number}|{error:string}} */
  function parseDuration(raw) {
    const text = String(raw ?? '').trim();
    if (!/^\d+$/.test(text)) return { error: DURATION_MSG };
    const n = Number(text);
    if (n < DURATION.min || n > DURATION.max || n % DURATION.step !== 0) return { error: DURATION_MSG };
    return { value: n };
  }

  // Lưu trú đếm theo số chỗ; khám/spa đếm theo số quầy phục vụ song song (mỗi quầy có quỹ 90 phút mỗi khung giờ).
  const CAPACITY_COPY = {
    stay: {
      label: 'Số chỗ lưu trú mỗi khung giờ',
      placeholder: 'Số thú cưng có thể nhận lưu trú cùng lúc (1-50)',
      hint: 'Số lượng lịch lưu trú tối đa mà cơ sở có thể nhận trong cùng 1 khung giờ.'
    },
    lanes: {
      label: 'Số quầy/bàn phục vụ song song',
      placeholder: 'Số quầy/bàn phục vụ cùng lúc (1-50)',
      hint: 'Mỗi quầy phục vụ tối đa 90 phút mỗi khung giờ.'
    }
  };

  function setLockState(locked, reason = '') {
    isLocked = locked;
    lockReason = reason;
    if (locked) {
      if (openAddBtn) openAddBtn.disabled = true;
      alertBox.hidden = false;
      alertBox.className = 'form-alert form-alert-error provider-lock-alert';
      alertBox.innerHTML = `<strong>Cơ sở đang bị tạm khóa:</strong> ${esc(reason || 'Cơ sở hoặc tài khoản đang bị vô hiệu hóa. Các thao tác thêm, sửa, ẩn/hiện dịch vụ bị vô hiệu.')}`;
    } else {
      if (openAddBtn) openAddBtn.disabled = false;
      alertBox.hidden = true;
      alertBox.innerHTML = '';
    }
  }

  function serviceRow(s) {
    const catName = CATEGORY_NAMES[s.category] || s.category;
    const statusBadge = s.isActive
      ? '<span class="badge badge-mint">Đang hiển thị</span>'
      : '<span class="badge psvc-badge-off">Đã ẩn</span>';

    const actionButtons = isLocked
      ? `<button type="button" class="btn btn-outline btn-sm" disabled>Sửa</button>`
      : `
        <button type="button" class="btn btn-outline btn-sm" data-action="edit" data-id="${esc(s.id)}">Sửa</button>
        ${s.isActive
          ? `<button type="button" class="btn btn-outline btn-sm u-text-danger" data-action="toggle-status" data-id="${esc(s.id)}" data-active="1">Ẩn</button>`
          : `<button type="button" class="btn btn-primary btn-sm" data-action="toggle-status" data-id="${esc(s.id)}" data-active="0">Hiện</button>`
        }`;

    const durationNum = Number(s.durationMinutes);
    const capacityHtml = s.category === 'hotel'
      ? `<strong>Số chỗ lưu trú:</strong> ${esc(s.slotCapacity)} / khung giờ`
      : `${Number.isFinite(durationNum) && durationNum > 0 ? `<strong>Thời lượng:</strong> ${esc(durationNum)} phút · ` : ''}<strong>Số quầy/bàn:</strong> ${esc(s.slotCapacity)} phục vụ song song`;

    return `
      <li class="pet-row${s.isActive ? '' : ' psvc-row-off'}" data-service-id="${esc(s.id)}">
        <div class="pet-avatar psvc-avatar${s.isActive ? '' : ' psvc-avatar-off'}" aria-hidden="true">
          ${esc(Fmt.initials(s.name))}
        </div>
        <div class="pet-main">
          <div class="u-flex-title">
            <h3 class="pet-name u-m-0">${esc(s.name)}</h3>
            ${statusBadge}
          </div>
          <p class="pet-summary u-mb-1">
            <strong>Danh mục:</strong> <span class="badge badge-mint">${esc(catName)}</span>
            ${s.categoryLabel ? ` · <span>${esc(s.categoryLabel)}</span>` : ''}
          </p>
          <p class="pet-summary u-mb-1">
            <strong>Giá niêm yết:</strong> <span class="psvc-price">${Fmt.vnd(s.priceVnd)}</span> / ${esc(s.unit)} ·
            ${capacityHtml}
          </p>
          ${s.description ? `<p class="pet-summary u-hint-flat">${esc(s.description)}</p>` : ''}
        </div>
        <div class="pet-actions psvc-actions">
          ${actionButtons}
        </div>
      </li>`;
  }

  function renderList() {
    totalEl.textContent = String(currentTotal);

    if (services.length === 0) {
      listEl.innerHTML = `
        <div class="empty-state psvc-empty">
          <h3 class="psvc-empty-title">Cơ sở chưa có dịch vụ nào</h3>
          <p class="psvc-empty-text">Hãy thêm dịch vụ đầu tiên để khách hàng có thể tìm kiếm và đặt lịch tại cơ sở của bạn.</p>
          <button type="button" class="btn btn-primary" data-action="add-first" ${isLocked ? 'disabled' : ''}>+ Thêm dịch vụ đầu tiên</button>
        </div>`;
      loadMoreWrap.hidden = true;
      return;
    }

    listEl.innerHTML = `
      <ul class="pet-list u-list-reset">
        ${services.map(serviceRow).join('')}
      </ul>`;

    const pagerHtml = Pager.render(currentMeta);
    loadMoreWrap.innerHTML = pagerHtml;
    loadMoreWrap.hidden = !pagerHtml;
  }

  async function loadPage(page = 1) {
    currentPage = Math.max(1, Number(page) || 1);
    return Panel.load(listEl, async () => {
      try {
        const { data, meta } = await Api.get('/provider/services', { limit: PAGE_SIZE, page: currentPage }, { withMeta: true });
        const list = (data && data.services) || [];
        if (currentPage > 1 && list.length === 0) {
          return loadPage(currentPage - 1);
        }
        services = list;
        serviceOptions = (data && data.options) || null;
        currentMeta = meta || { page: currentPage, limit: PAGE_SIZE, total: services.length, totalPages: 1 };
        currentTotal = currentMeta.total ?? services.length;

        // Kiểm tra trạng thái cơ sở từ profile
        try {
          const prof = await Api.get('/provider/profile');
          if (prof && prof.isActive === false) {
            setLockState(true, 'Cơ sở đã bị tạm khóa hoặc ngừng hoạt động.');
          } else {
            setLockState(false);
          }
        } catch (_) {
          // Nếu get profile lỗi
        }

        return data;
      } catch (err) {
        if (err.status === 403 || err.status === 409) {
          setLockState(true, err.message);
          services = [];
          currentTotal = 0;
          currentMeta = { page: 1, limit: PAGE_SIZE, total: 0, totalPages: 1 };
          return { services: [] };
        }
        throw err;
      }
    }, renderList, { loading: 'Đang tải danh sách dịch vụ…' });
  }

  function loadInitial() {
    return loadPage(1);
  }

  /**
   * Dialog thêm/sửa dịch vụ
   */
  function openServiceModal(service = null) {
    if (isLocked) {
      Toast.show({ title: 'Thao tác bị khóa', message: lockReason || 'Cơ sở đang bị khóa.', type: 'danger' });
      return;
    }

    const isEdit = Boolean(service && service.id);
    const dlg = document.createElement('dialog');
    dlg.className = 'pc-dialog';
    dlg.style.maxWidth = '600px';
    dlg.style.width = '90%';
    dlg.setAttribute('aria-labelledby', 'serviceDlgTitle');

    const categories = (serviceOptions && serviceOptions.categories) || [
      { id: 'medical', labels: ['Khám & điều trị', 'Tiêm chủng', 'Phòng bệnh', 'Phẫu thuật'] },
      { id: 'grooming', labels: ['Spa & làm đẹp', 'Cắt tỉa lông', 'Tắm & vệ sinh'] },
      { id: 'hotel', labels: ['Lưu trú', 'Trông giữ theo giờ'] }
    ];

    const currentCatId = service?.category || categories[0]?.id || 'medical';
    const currentCatDef = categories.find((c) => c.id === currentCatId) || categories[0];
    const currentLabel = service?.categoryLabel || (currentCatDef && currentCatDef.labels[0]) || '';
    const initialDuration = service && Number(service.durationMinutes) > 0 ? Number(service.durationMinutes) : DURATION.def;
    const copyNow = currentCatId === 'hotel' ? CAPACITY_COPY.stay : CAPACITY_COPY.lanes;

    const catOptionsHtml = categories.map((c) => `
      <option value="${esc(c.id)}" ${c.id === currentCatId ? 'selected' : ''}>
        ${esc(CATEGORY_NAMES[c.id] || c.id)}
      </option>
    `).join('');

    const labelOptionsHtml = (currentCatDef?.labels || []).map((lbl) => `
      <option value="${esc(lbl)}" ${lbl === currentLabel ? 'selected' : ''}>
        ${esc(lbl)}
      </option>
    `).join('');

    dlg.innerHTML = `
      <div class="pc-dialog-body u-p-5">
        <h2 class="u-mb-2" id="serviceDlgTitle">${isEdit ? 'Chỉnh sửa dịch vụ' : 'Thêm dịch vụ mới'}</h2>
        <p class="psvc-dlg-sub">
          ${isEdit ? 'Cập nhật thông tin chi tiết dịch vụ của bạn.' : 'Khai báo dịch vụ, đơn giá niêm yết, thời lượng và số quầy phục vụ trong mỗi khung giờ.'}
        </p>

        <form id="serviceModalForm" novalidate>
          <div class="form-group">
            <label class="form-label" for="svcName">Tên dịch vụ <span>*</span></label>
            <input class="form-control" id="svcName" name="name" type="text" maxlength="200" required
              value="${esc(service?.name || '')}" placeholder="Ví dụ: Khám tổng quát & tư vấn dinh dưỡng" aria-describedby="svcName-error">
            <p class="field-error" id="svcName-error" hidden></p>
          </div>

          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="svcCategory">Danh mục dịch vụ <span>*</span></label>
              <select class="form-control" id="svcCategory" name="category" aria-describedby="svcCategory-error">
                ${catOptionsHtml}
              </select>
              <p class="field-error" id="svcCategory-error" hidden></p>
            </div>

            <div class="form-group">
              <label class="form-label" for="svcCategoryLabel">Nhãn phân loại</label>
              <select class="form-control" id="svcCategoryLabel" name="categoryLabel" aria-describedby="svcCategoryLabel-error">
                ${labelOptionsHtml}
              </select>
              <p class="field-error" id="svcCategoryLabel-error" hidden></p>
            </div>
          </div>

          <div class="form-row">
            <div class="form-group">
              <label class="form-label" for="svcPrice">Giá dịch vụ (VND) <span>*</span></label>
              <input class="form-control" id="svcPrice" name="priceVnd" type="number" min="0" max="100000000" step="1000" required
                value="${service ? esc(service.priceVnd) : ''}" placeholder="Ví dụ: 150000" aria-describedby="svcPrice-error">
              <p class="field-error" id="svcPrice-error" hidden></p>
            </div>

            <div class="form-group">
              <label class="form-label" for="svcUnit">Đơn vị tính <span>*</span></label>
              <input class="form-control" id="svcUnit" name="unit" type="text" maxlength="30" required
                value="${esc(service?.unit || 'lần khám')}" placeholder="Ví dụ: lần khám, ngày, liệu trình" aria-describedby="svcUnit-error">
              <p class="field-error" id="svcUnit-error" hidden></p>
            </div>
          </div>

          <div class="form-group">
            <label class="form-label" for="svcDeposit">Đặt cọc (% giá dịch vụ)</label>
            <input class="form-control" id="svcDeposit" name="depositPercent" type="number" inputmode="numeric" min="0" max="100" step="1"
              value="${esc(service?.depositPercent ?? 0)}" aria-describedby="svcDeposit-hint svcDeposit-error">
            <p class="form-hint" id="svcDeposit-hint">0 là không cần cọc. Nếu lớn hơn 0, bạn chỉ xác nhận được lịch sau khi khách đã cọc.</p>
            <p class="field-error" id="svcDeposit-error" hidden></p>
          </div>

          <div class="form-group" id="svcDurationGroup"${currentCatId === 'hotel' ? ' hidden' : ''}>
            <label class="form-label" for="svcDuration">Thời lượng (phút) <span>*</span></label>
            <input class="form-control" id="svcDuration" name="durationMinutes" type="number" inputmode="numeric" min="${DURATION.min}" max="${DURATION.max}" step="${DURATION.step}"
              value="${esc(initialDuration)}" placeholder="Ví dụ: 30" aria-describedby="svcDuration-hint svcDuration-error">
            <p class="form-hint" id="svcDuration-hint">Tắm/spa 30, khám bệnh 45 (từ ${DURATION.min} đến ${DURATION.max} phút, bội của ${DURATION.step}).</p>
            <p class="field-error" id="svcDuration-error" hidden></p>
          </div>

          <div class="form-group">
            <label class="form-label" for="svcCapacity"><span id="svcCapacityLabelText">${esc(copyNow.label)}</span> <span>*</span></label>
            <input class="form-control" id="svcCapacity" name="slotCapacity" type="number" min="1" max="50" step="1" required
              value="${service ? esc(service.slotCapacity) : '3'}" placeholder="${esc(copyNow.placeholder)}" aria-describedby="svcCapacity-hint svcCapacity-error">
            <p class="form-hint" id="svcCapacity-hint">${esc(copyNow.hint)}</p>
            <p class="field-error" id="svcCapacity-error" hidden></p>
          </div>

          <div class="form-group">
            <div class="u-flex-between-baseline">
              <label class="form-label" for="svcDescription">Mô tả chi tiết dịch vụ</label>
              <span class="u-hint" id="svcDescCount">${(service?.description || '').length}/500</span>
            </div>
            <textarea class="form-control u-resize-v" id="svcDescription" name="description" rows="3" maxlength="500"
              placeholder="Quy trình, đối tượng phù hợp, lưu ý trước khi mang bé đến…" aria-describedby="svcDescription-error">${esc(service?.description || '')}</textarea>
            <p class="field-error" id="svcDescription-error" hidden></p>
          </div>

          <div class="pc-dialog-actions pc-dialog-actions-row u-mt-5">
            <button type="button" class="btn btn-outline" data-dlg-action="cancel">Hủy</button>
            <button type="submit" class="btn btn-primary" id="saveSvcBtn">${isEdit ? 'Lưu thay đổi' : 'Tạo dịch vụ'}</button>
          </div>
        </form>
      </div>`;

    document.body.appendChild(dlg);
    dlg.showModal();

    const form = dlg.querySelector('#serviceModalForm');
    const nameInput = dlg.querySelector('#svcName');
    const catSelect = dlg.querySelector('#svcCategory');
    const labelSelect = dlg.querySelector('#svcCategoryLabel');
    const priceInput = dlg.querySelector('#svcPrice');
    const unitInput = dlg.querySelector('#svcUnit');
    const capInput = dlg.querySelector('#svcCapacity');
    const durInput = dlg.querySelector('#svcDuration');
    const durGroup = dlg.querySelector('#svcDurationGroup');
    const capLabelText = dlg.querySelector('#svcCapacityLabelText');
    const capHint = dlg.querySelector('#svcCapacity-hint');
    const descTextarea = dlg.querySelector('#svcDescription');
    const descCount = dlg.querySelector('#svcDescCount');

    // Nhóm đang chọn: ô thời lượng chỉ có ở khám/spa; lưu trú đổi nghĩa ô "quầy" thành số chỗ lưu trú.
    let activeCat = currentCatId;
    function applyCategoryView() {
      const stay = activeCat === 'hotel';
      const copy = stay ? CAPACITY_COPY.stay : CAPACITY_COPY.lanes;
      if (durGroup) durGroup.hidden = stay;
      if (capLabelText) capLabelText.textContent = copy.label;
      if (capHint) capHint.textContent = copy.hint;
      if (capInput) capInput.setAttribute('placeholder', copy.placeholder);
      if (stay) {
        const durErr = dlg.querySelector('#svcDuration-error');
        if (durErr) { durErr.hidden = true; durErr.textContent = ''; }
        if (durInput && durInput.classList) durInput.classList.remove('is-invalid');
      }
    }

    const depositInput = dlg.querySelector('#svcDeposit');

    // Initial snapshot to check dirty state on cancel
    const initialValues = {
      name: nameInput.value,
      category: catSelect.value,
      categoryLabel: labelSelect.value,
      priceVnd: priceInput.value,
      unit: unitInput.value,
      slotCapacity: capInput.value,
      durationMinutes: durInput.value,
      depositPercent: depositInput.value,
      description: descTextarea.value
    };

    function isDirty() {
      return nameInput.value !== initialValues.name ||
             catSelect.value !== initialValues.category ||
             labelSelect.value !== initialValues.categoryLabel ||
             priceInput.value !== initialValues.priceVnd ||
             unitInput.value !== initialValues.unit ||
             capInput.value !== initialValues.slotCapacity ||
             durInput.value !== initialValues.durationMinutes ||
             depositInput.value !== initialValues.depositPercent ||
             descTextarea.value !== initialValues.description;
    }

    // Dynamic category label update
    catSelect.addEventListener('change', () => {
      activeCat = catSelect.value || activeCat;
      applyCategoryView();
      const selectedCat = categories.find((c) => c.id === catSelect.value);
      if (selectedCat) {
        labelSelect.innerHTML = selectedCat.labels.map((lbl) => `
          <option value="${esc(lbl)}">${esc(lbl)}</option>
        `).join('');
      } else {
        labelSelect.innerHTML = '';
      }
    });

    if (descTextarea && descCount) {
      descTextarea.addEventListener('input', () => {
        descCount.textContent = `${descTextarea.value.length}/500`;
      });
    }

    let closing = false;
    const requestClose = (force = false) => {
      if (closing) return;
      if (!force && isDirty()) {
        const confirmDiscard = window.confirm('Bạn có thay đổi chưa lưu. Bạn có chắc muốn hủy bỏ?');
        if (!confirmDiscard) return;
      }
      closing = true;
      dlg.classList.add('is-closing');
      const finish = () => { if (dlg.open) dlg.close(); };
      dlg.addEventListener('animationend', (e) => { if (e.target === dlg) finish(); }, { once: true });
      setTimeout(finish, 320);
    };

    dlg.addEventListener('click', (e) => {
      if (e.target.getAttribute('data-dlg-action') === 'cancel') {
        requestClose(false);
      } else if (e.target === dlg) {
        requestClose(false);
      }
    });

    dlg.addEventListener('cancel', (e) => {
      e.preventDefault();
      requestClose(false);
    });

    dlg.addEventListener('close', () => dlg.remove());

    // Submit handler
    form.addEventListener('submit', async (e) => {
      e.preventDefault();

      // Clear previous errors
      dlg.querySelectorAll('.field-error').forEach((p) => { p.hidden = true; p.textContent = ''; });
      dlg.querySelectorAll('.is-invalid').forEach((el) => { el.classList.remove('is-invalid'); });

      const category = catSelect.value || activeCat;
      const payload = {
        name: nameInput.value.trim(),
        category,
        categoryLabel: labelSelect.value,
        priceVnd: Number(priceInput.value),
        unit: unitInput.value.trim(),
        slotCapacity: Number(capInput.value),
        depositPercent: Number(depositInput.value || 0),
        description: descTextarea.value.trim()
      };

      // SLOT-C: thời lượng chỉ áp dụng cho khám/spa; kiểm ngay tại máy khách (cùng luật backend), lỗi hiện dưới ô, không gọi API.
      if (category !== 'hotel') {
        const dur = parseDuration(durInput.value);
        if (dur.error) {
          const durErr = dlg.querySelector('#svcDuration-error');
          durInput.classList.add('is-invalid');
          if (durErr) { durErr.textContent = dur.error; durErr.hidden = false; }
          durInput.focus();
          return;
        }
        payload.durationMinutes = dur.value;
      }

      const saveBtn = dlg.querySelector('#saveSvcBtn');
      saveBtn.disabled = true;
      saveBtn.classList.add('is-loading');

      try {
        if (isEdit) {
          await Api.put(`/provider/services/${encodeURIComponent(service.id)}`, payload);
          Toast.show({ title: 'Thành công', message: 'Đã cập nhật dịch vụ.', type: 'success' });
        } else {
          await Api.post('/provider/services', payload);
          Toast.show({ title: 'Thành công', message: 'Đã tạo dịch vụ mới.', type: 'success' });
        }
        requestClose(true);
        loadInitial();
      } catch (err) {
        if (err.status === 403 || err.status === 409) {
          try {
            const check = await Api.get('/provider/profile');
            if (check && check.isActive === false) {
              setLockState(true, err.message);
              Toast.show({ title: 'Cơ sở bị khóa', message: err.message, type: 'danger' });
              requestClose(true);
              return;
            }
          } catch (_) {}

          // Nếu cơ sở không bị khóa (hoặc check profile lỗi), giữ nguyên trạng thái mở khóa trang
          Toast.show({ title: 'Không thể thực hiện', message: err.message, type: 'danger' });
          loadInitial();
          // Không đóng dialog nếu gặp lỗi giới hạn 50 dịch vụ hoặc conflict
          return;
        }

        if (err.code === 'validation' && err.errors) {
          const fieldMap = {
            name: 'svcName',
            category: 'svcCategory',
            categoryLabel: 'svcCategoryLabel',
            priceVnd: 'svcPrice',
            unit: 'svcUnit',
            slotCapacity: 'svcCapacity',
            durationMinutes: 'svcDuration',
            depositPercent: 'svcDeposit',
            description: 'svcDescription'
          };
          Object.keys(err.errors).forEach((k) => {
            const elId = fieldMap[k];
            if (elId) {
              const inp = dlg.querySelector(`#${elId}`);
              const errEl = dlg.querySelector(`#${elId}-error`);
              if (inp) inp.classList.add('is-invalid');
              if (errEl) {
                errEl.textContent = err.errors[k];
                errEl.hidden = false;
              }
            }
          });
          Toast.show({ title: 'Dữ liệu chưa đúng', message: err.message || 'Vui lòng kiểm tra lại các trường được đánh dấu.', type: 'danger' });
        } else {
          Toast.show({ title: 'Lỗi', message: err.message || 'Không thể lưu dịch vụ.', type: 'danger' });
        }
      } finally {
        saveBtn.disabled = false;
        saveBtn.classList.remove('is-loading');
      }
    });
  }

  /**
   * Dialog xác nhận Ẩn / Hiện dịch vụ
   */
  function confirmToggleStatus(service, activate) {
    if (isLocked) {
      Toast.show({ title: 'Thao tác bị khóa', message: lockReason || 'Cơ sở đang bị khóa.', type: 'danger' });
      return;
    }

    const dlg = document.createElement('dialog');
    dlg.className = 'pc-dialog';
    dlg.setAttribute('aria-labelledby', 'toggleDlgTitle');

    const title = activate ? 'Hiển thị lại dịch vụ' : 'Ẩn dịch vụ';
    const text = activate
      ? `Dịch vụ <strong>${esc(service.name)}</strong> sẽ được hiển thị công khai trở lại và tiếp nhận lịch hẹn mới.`
      : `Dịch vụ sẽ không còn hiển thị và không nhận lịch mới; các lịch đã đặt vẫn giữ nguyên. Bạn có chắc muốn ẩn <strong>${esc(service.name)}</strong>?`;

    const btnClass = activate ? 'btn-primary' : 'btn-danger';
    const btnLabel = activate ? 'Hiển thị lại' : 'Xác nhận ẩn';

    dlg.innerHTML = `
      <div class="pc-dialog-body u-p-5">
        <h2 class="u-mb-2" id="toggleDlgTitle">${title}</h2>
        <p class="psvc-dlg-text">${text}</p>
        <div class="pc-dialog-actions pc-dialog-actions-row">
          <button type="button" class="btn btn-outline" data-action="cancel">Hủy</button>
          <button type="button" class="btn ${btnClass}" data-action="confirm">${btnLabel}</button>
        </div>
      </div>`;

    document.body.appendChild(dlg);
    dlg.showModal();

    let closing = false;
    const requestClose = () => {
      if (closing) return;
      closing = true;
      dlg.classList.add('is-closing');
      const finish = () => { if (dlg.open) dlg.close(); };
      dlg.addEventListener('animationend', (e) => { if (e.target === dlg) finish(); }, { once: true });
      setTimeout(finish, 320);
    };

    dlg.addEventListener('click', async (e) => {
      const act = e.target.getAttribute('data-action');
      if (act === 'cancel' || e.target === dlg) {
        requestClose();
      } else if (act === 'confirm') {
        const btn = e.target;
        btn.disabled = true;
        btn.classList.add('is-loading');
        try {
          const endpoint = activate
            ? `/provider/services/${encodeURIComponent(service.id)}/enable`
            : `/provider/services/${encodeURIComponent(service.id)}/disable`;
          await Api.post(endpoint);
          Toast.show({
            title: 'Thành công',
            message: activate ? 'Đã kích hoạt lại dịch vụ.' : 'Đã ẩn dịch vụ thành công.',
            type: 'success'
          });
          requestClose();
          loadInitial();
        } catch (err) {
          if (err.status === 403 || err.status === 409) {
            try {
              const check = await Api.get('/provider/profile');
              if (check && check.isActive === false) {
                setLockState(true, err.message);
                Toast.show({ title: 'Cơ sở bị khóa', message: err.message, type: 'danger' });
                requestClose();
                return;
              }
            } catch (_) {}
          }
          Toast.show({ title: 'Lỗi', message: err.message || 'Không thể thực hiện thao tác.', type: 'danger' });
          loadInitial();
          requestClose();
        }
      }
    });

    dlg.addEventListener('cancel', (e) => { e.preventDefault(); requestClose(); });
    dlg.addEventListener('close', () => dlg.remove());
  }

  // Delegated events on list
  listEl.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const action = btn.getAttribute('data-action');

    if (action === 'add-first') {
      openServiceModal(null);
      return;
    }

    const row = btn.closest('li[data-service-id]');
    if (!row) return;
    const serviceId = row.getAttribute('data-service-id');
    const service = services.find((s) => s.id === serviceId);
    if (!service) return;

    if (action === 'edit') {
      openServiceModal(service);
    } else if (action === 'toggle-status') {
      const currentlyActive = btn.getAttribute('data-active') === '1';
      confirmToggleStatus(service, !currentlyActive);
    }
  });

  if (openAddBtn) {
    openAddBtn.addEventListener('click', () => openServiceModal(null));
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadInitial());
  }

  Pager.bind(loadMoreWrap, (nextPage) => loadPage(nextPage));

  loadInitial();
});
