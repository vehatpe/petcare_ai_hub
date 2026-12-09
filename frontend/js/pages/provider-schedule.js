(function () {
  'use strict';

  const Fmt = window.Fmt;
  const Toast = window.Toast;
  const Dialog = window.Dialog;
  const Panel = window.Panel;
  const Api = window.Api;
  const AuthService = window.AuthService;
  const ProviderScheduleService = window.ProviderScheduleService;
  const esc = (v) => Fmt.esc(v);

  const DEFAULT_LIMITS = { reasonMax: 200, daysOffMax: 200, horizonDays: 365, rangeMaxDays: 60 };

  const rootEl = document.getElementById('scheduleRoot');
  const lockAlertEl = document.getElementById('scheduleLockAlert');
  const refreshBtn = document.getElementById('refreshScheduleBtn');

  let savedData = null;
  let draftCustom = false;
  let draftWeekly = [];
  let copySourceWeekday = 1;
  let isLocked = false;
  let lockReason = '';
  let savingWeekly = false;
  let addingDayOff = false;
  let savingEditId = null;

  let weeklyErrors = {};
  let addFormOpen = false;
  let addForm = createEmptyAddForm();
  let addErrors = {};
  let editingId = null;
  let editForm = null;
  let editErrors = {};
  let affectedNotice = null;

  function createEmptyAddForm() {
    return {
      scope: 'single',
      date: '',
      from: '',
      to: '',
      mode: 'closed',
      slots: [],
      reason: ''
    };
  }

  function addDaysIso(isoDate, days) {
    const d = Fmt.parseDate(isoDate);
    if (!d) return '';
    d.setDate(d.getDate() + Number(days || 0));
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function countDaysInclusive(fromIso, toIso) {
    const a = Fmt.parseDate(fromIso);
    const b = Fmt.parseDate(toIso);
    if (!a || !b) return 0;
    const diff = Math.round((b.getTime() - a.getTime()) / 86400000);
    return diff >= 0 ? diff + 1 : 0;
  }

  function cloneWeekly(weekly, slotTimes, useAllSlots) {
    return (weekly || []).map((w) => ({
      weekday: w.weekday,
      label: w.label,
      slots: useAllSlots ? [...(slotTimes || [])] : [...(w.slots || [])]
    }));
  }

  function isWeeklyDirty() {
    if (!savedData) return false;
    if (draftCustom !== Boolean(savedData.custom)) return true;
    if (!draftCustom) return false;
    const savedWeekly = savedData.weekly || [];
    if (draftWeekly.length !== savedWeekly.length) return true;
    for (let i = 0; i < draftWeekly.length; i += 1) {
      const a = draftWeekly[i].slots || [];
      const b = savedWeekly[i].slots || [];
      if (a.length !== b.length) return true;
      for (let j = 0; j < a.length; j += 1) {
        if (a[j] !== b[j]) return true;
      }
    }
    return false;
  }

  function renderLockBanner() {
    if (!lockAlertEl) return;
    if (!isLocked) {
      lockAlertEl.hidden = true;
      lockAlertEl.innerHTML = '';
      return;
    }
    lockAlertEl.hidden = false;
    lockAlertEl.className = 'form-alert form-alert-error provider-lock-alert';
    lockAlertEl.setAttribute('role', 'alert');
    lockAlertEl.textContent = lockReason || 'Cơ sở hiện đang bị khóa. Bạn chỉ có thể xem thông tin, không thể thay đổi lịch.';
  }

  function syncDraftFromServer(data) {
    savedData = data;
    draftCustom = Boolean(data.custom);
    draftWeekly = cloneWeekly(data.weekly, data.slotTimes, !data.custom);
    weeklyErrors = {};
  }

  function formatShortDate(isoDate) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || '');
    return m ? `${m[3]}/${m[2]}` : isoDate;
  }

  function groupDaysOffByMonth(daysOff) {
    const sorted = [...(daysOff || [])].sort((a, b) => String(a.date).localeCompare(String(b.date)));
    const groups = [];
    let currentKey = '';
    sorted.forEach((item) => {
      const m = /^(\d{4})-(\d{2})-/.exec(item.date || '');
      const key = m ? `${m[2]}/${m[1]}` : 'Khác';
      if (key !== currentKey) {
        currentKey = key;
        groups.push({ label: m ? `Tháng ${m[2]}/${m[1]}` : 'Khác', items: [] });
      }
      groups[groups.length - 1].items.push(item);
    });
    return groups;
  }

  function renderWeeklySection() {
    const slotTimes = savedData.slotTimes || [];
    const dirty = isWeeklyDirty();
    const allZero = draftCustom && draftWeekly.every((w) => !w.slots || w.slots.length === 0);

    return `
      <section class="dash-section" aria-labelledby="weeklyHeading">
        <div class="dash-section-head">
          <div>
            <h2 id="weeklyHeading" class="dash-section-title">Lịch chuẩn theo tuần</h2>
            <p class="dash-section-desc">Thiết lập khung giờ tiếp nhận mặc định cho từng thứ trong tuần.</p>
          </div>
        </div>

        <div class="sched-segmented" role="radiogroup" aria-label="Chế độ lịch làm việc">
          <label class="sched-seg-btn${!draftCustom ? ' is-active' : ''}">
            <input type="radio" name="scheduleMode" value="default" class="visually-hidden"${!draftCustom ? ' checked' : ''}${isLocked ? ' disabled' : ''}>
            <span>Mở mọi khung giờ, mọi ngày</span>
          </label>
          <label class="sched-seg-btn${draftCustom ? ' is-active' : ''}">
            <input type="radio" name="scheduleMode" value="custom" class="visually-hidden"${draftCustom ? ' checked' : ''}${isLocked ? ' disabled' : ''}>
            <span>Tùy chỉnh theo từng thứ</span>
          </label>
        </div>

        <p class="form-alert sched-policy-note" role="status">Thay đổi chỉ áp dụng cho lượt đặt mới, không tự động hủy các lịch hẹn đã xác nhận trước đó.</p>

        ${weeklyErrors._global ? `<div class="form-alert form-alert-error" role="alert">${esc(weeklyErrors._global)}</div>` : ''}
        ${allZero ? '<div class="form-alert form-alert-error" role="alert">Cảnh báo: cả 7 ngày đều chưa mở khung giờ nào. Khách sẽ không thể đặt lịch mới.</div>' : ''}

        ${draftCustom ? `
          <div class="sched-quick-bar">
            <div class="sched-quick-source">
              <label for="schedCopySource" class="sched-quick-label">Lấy mẫu từ</label>
              <select id="schedCopySource" class="form-control sched-copy-select"${isLocked ? ' disabled' : ''}>
                ${draftWeekly.map((w) => `<option value="${esc(w.weekday)}"${Number(copySourceWeekday) === Number(w.weekday) ? ' selected' : ''}>${esc(w.label)}</option>`).join('')}
              </select>
            </div>
            <div class="sched-quick-actions">
              <button type="button" class="btn btn-outline btn-sm" data-action="apply-all"${isLocked ? ' disabled' : ''}>Áp dụng cho tất cả các ngày</button>
              <button type="button" class="btn btn-outline btn-sm" data-action="apply-weekdays"${isLocked ? ' disabled' : ''}>Áp dụng cho Thứ Hai–Thứ Sáu</button>
            </div>
          </div>

          <div class="sched-table-wrap">
            <table class="sched-table">
              <thead>
                <tr>
                  <th scope="col" class="sched-day-col">Thứ</th>
                  ${slotTimes.map((s) => `<th scope="col">${esc(s)}</th>`).join('')}
                  <th scope="col">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                ${draftWeekly.map((w, idx) => {
                  const rowErr = weeklyErrors[`weekly.${idx}`] || '';
                  const count = (w.slots || []).length;
                  return `
                    <tr data-weekday="${esc(w.weekday)}">
                      <th scope="row" class="sched-day-cell">
                        <span class="sched-day-name">${esc(w.label)}</span>
                        <span class="sched-day-count">Mở ${count}/${slotTimes.length} khung</span>
                        ${rowErr ? `<span class="form-error">${esc(rowErr)}</span>` : ''}
                      </th>
                      ${slotTimes.map((slot) => {
                        const checked = (w.slots || []).includes(slot);
                        return `
                          <td class="sched-slot-cell">
                            <label class="sched-chip${checked ? ' is-on' : ''}">
                              <input type="checkbox" class="visually-hidden" data-action="toggle-slot" data-weekday="${esc(w.weekday)}" data-slot="${esc(slot)}" aria-label="${esc(`${w.label} ${slot}`)}"${checked ? ' checked' : ''}${isLocked ? ' disabled' : ''}>
                              <span>${esc(slot)}</span>
                            </label>
                          </td>`;
                      }).join('')}
                      <td class="sched-row-actions">
                        <button type="button" class="btn btn-outline btn-xs" data-action="select-row" data-weekday="${esc(w.weekday)}"${isLocked ? ' disabled' : ''}>Chọn hết</button>
                        <button type="button" class="btn btn-outline btn-xs" data-action="clear-row" data-weekday="${esc(w.weekday)}"${isLocked ? ' disabled' : ''}>Bỏ hết</button>
                      </td>
                    </tr>`;
                }).join('')}
              </tbody>
            </table>
          </div>
        ` : ''}

        <div class="sched-save-bar${dirty ? ' is-dirty' : ''}">
          <span class="sched-save-status">${dirty ? 'Có thay đổi chưa lưu' : 'Đã đồng bộ với máy chủ'}</span>
          <div class="sched-save-actions">
            <button type="button" class="btn btn-outline btn-sm" data-action="reset-weekly"${!dirty || savingWeekly || isLocked ? ' disabled' : ''}>Hoàn tác</button>
            <button type="button" class="btn btn-primary" data-action="save-weekly"${!dirty || savingWeekly || isLocked ? ' disabled' : ''}>${savingWeekly ? 'Đang lưu…' : 'Lưu lịch'}</button>
          </div>
        </div>
      </section>`;
  }

  function renderAddOverrideForm() {
    if (!addFormOpen) return '';
    const limits = savedData.limits || DEFAULT_LIMITS;
    const slotTimes = savedData.slotTimes || [];
    const daysOff = savedData.daysOff || [];
    const today = Fmt.todayIso();
    const maxDate = addDaysIso(today, limits.horizonDays || DEFAULT_LIMITS.horizonDays);

    const previewCount = addForm.scope === 'single'
      ? (addForm.date ? 1 : 0)
      : countDaysInclusive(addForm.from, addForm.to);
    const remaining = Math.max(0, (limits.daysOffMax || DEFAULT_LIMITS.daysOffMax) - daysOff.length);
    const overRange = addForm.scope === 'range' && previewCount > (limits.rangeMaxDays || DEFAULT_LIMITS.rangeMaxDays);
    const overLimit = previewCount > remaining;

    return `
      <div class="sched-override-form-card" id="addOverrideCard">
        <div class="sched-override-form-head">
          <h3>Thêm ngày ngoại lệ mới</h3>
          <button type="button" class="btn btn-outline btn-sm" data-action="close-add-form">Đóng</button>
        </div>

        ${addErrors._global ? `<div class="form-alert form-alert-error" role="alert">${esc(addErrors._global)}</div>` : ''}

        <div class="form-group">
          <span class="form-label">Phạm vi</span>
          <div class="sched-segmented sched-segmented-sm" role="radiogroup" aria-label="Phạm vi ngày ngoại lệ">
            <label class="sched-seg-btn${addForm.scope === 'single' ? ' is-active' : ''}">
              <input type="radio" name="ovScope" value="single" class="visually-hidden"${addForm.scope === 'single' ? ' checked' : ''}>
              <span>Một ngày</span>
            </label>
            <label class="sched-seg-btn${addForm.scope === 'range' ? ' is-active' : ''}">
              <input type="radio" name="ovScope" value="range" class="visually-hidden"${addForm.scope === 'range' ? ' checked' : ''}>
              <span>Khoảng ngày</span>
            </label>
          </div>
        </div>

        ${addForm.scope === 'single' ? `
          <div class="form-group">
            <label for="ovDate">Ngày <span class="required">*</span></label>
            <input type="date" id="ovDate" class="form-control" value="${esc(addForm.date)}" min="${esc(today)}" max="${esc(maxDate)}"${isLocked ? ' disabled' : ''}>
            ${addErrors.date ? `<div class="form-error">${esc(addErrors.date)}</div>` : ''}
          </div>
        ` : `
          <div class="sched-date-range-row">
            <div class="form-group">
              <label for="ovFrom">Từ ngày <span class="required">*</span></label>
              <input type="date" id="ovFrom" class="form-control" value="${esc(addForm.from)}" min="${esc(today)}" max="${esc(maxDate)}"${isLocked ? ' disabled' : ''}>
              ${addErrors.from ? `<div class="form-error">${esc(addErrors.from)}</div>` : ''}
            </div>
            <div class="form-group">
              <label for="ovTo">Đến ngày <span class="required">*</span></label>
              <input type="date" id="ovTo" class="form-control" value="${esc(addForm.to)}" min="${esc(today)}" max="${esc(maxDate)}"${isLocked ? ' disabled' : ''}>
              ${addErrors.to ? `<div class="form-error">${esc(addErrors.to)}</div>` : ''}
            </div>
          </div>
        `}

        ${previewCount > 0 ? `<p class="form-hint" id="ovPreviewCount">Sẽ tạo ${previewCount} ngày ngoại lệ</p>` : ''}
        ${overRange ? `<p class="form-error" role="alert">Tối đa ${limits.rangeMaxDays} ngày mỗi lần</p>` : ''}
        ${!overRange && overLimit ? `<p class="form-error" role="alert">Chỉ còn thêm được tối đa ${remaining} ngày ngoại lệ.</p>` : ''}

        <div class="form-group">
          <span class="form-label">Chế độ</span>
          <div class="sched-segmented sched-segmented-sm" role="radiogroup" aria-label="Chế độ ngày ngoại lệ">
            <label class="sched-seg-btn${addForm.mode === 'closed' ? ' is-active' : ''}">
              <input type="radio" name="ovMode" value="closed" class="visually-hidden"${addForm.mode === 'closed' ? ' checked' : ''}>
              <span>Nghỉ cả ngày</span>
            </label>
            <label class="sched-seg-btn${addForm.mode === 'custom' ? ' is-active' : ''}">
              <input type="radio" name="ovMode" value="custom" class="visually-hidden"${addForm.mode === 'custom' ? ' checked' : ''}>
              <span>Chỉ mở một số khung giờ</span>
            </label>
          </div>
          ${addErrors.mode ? `<div class="form-error">${esc(addErrors.mode)}</div>` : ''}
        </div>

        ${addForm.mode === 'custom' ? `
          <div class="form-group">
            <span class="form-label">Khung giờ mở</span>
            <div class="sched-chip-list">
              ${slotTimes.map((slot) => {
                const on = addForm.slots.includes(slot);
                return `
                  <label class="sched-chip${on ? ' is-on' : ''}">
                    <input type="checkbox" class="visually-hidden" data-action="toggle-add-slot" data-slot="${esc(slot)}" aria-label="${esc(`Mở khung ${slot}`)}"${on ? ' checked' : ''}>
                    <span>${esc(slot)}</span>
                  </label>`;
              }).join('')}
            </div>
            ${addErrors.slots ? `<div class="form-error">${esc(addErrors.slots)}</div>` : ''}
          </div>
        ` : ''}

        <div class="form-group">
          <label for="ovReason">Lý do (tùy chọn)</label>
          <input type="text" id="ovReason" class="form-control" maxlength="${esc(limits.reasonMax || DEFAULT_LIMITS.reasonMax)}" value="${esc(addForm.reason)}" placeholder="Ví dụ: Nghỉ lễ, Bảo trì…"${isLocked ? ' disabled' : ''}>
          <div class="sched-reason-meta">
            <span class="form-hint" id="ovReasonCount">${addForm.reason.length} / ${limits.reasonMax || DEFAULT_LIMITS.reasonMax}</span>
            <div class="sched-reason-presets">
              <button type="button" class="btn btn-outline btn-xs" data-action="fill-reason" data-value="Nghỉ lễ">Nghỉ lễ</button>
              <button type="button" class="btn btn-outline btn-xs" data-action="fill-reason" data-value="Bảo trì">Bảo trì</button>
              <button type="button" class="btn btn-outline btn-xs" data-action="fill-reason" data-value="Việc riêng">Việc riêng</button>
            </div>
          </div>
          <p class="form-hint">Lý do này hiển thị công khai cho khách khi đặt lịch.</p>
          ${addErrors.reason ? `<div class="form-error">${esc(addErrors.reason)}</div>` : ''}
        </div>

        <div class="sched-form-actions">
          <button type="button" class="btn btn-primary" data-action="submit-day-off"${addingDayOff || isLocked || overRange || overLimit ? ' disabled' : ''}>${addingDayOff ? 'Đang thêm…' : 'Thêm'}</button>
        </div>
      </div>`;
  }

  function renderAffectedNotice() {
    if (!affectedNotice || !affectedNotice.affectedBookings) return '';
    const list = affectedNotice.affectedByDate || [];
    return `
      <div class="form-alert alert-warning sched-affected-alert" role="alert">
        <div class="sched-affected-head">
          <p>Có ${affectedNotice.affectedBookings} lịch hẹn đang chờ hoặc đã xác nhận rơi vào ngày/khung giờ này. Hệ thống không tự hủy; vui lòng xử lý tại Lịch hẹn.</p>
          <button type="button" class="btn btn-outline btn-xs" data-action="dismiss-affected" aria-label="Đóng thông báo">Đóng</button>
        </div>
        ${list.length ? `
          <ul class="sched-affected-list">
            ${list.map((item) => `
              <li>
                <span>${esc(formatShortDate(item.date))}: ${esc(item.count)} lịch</span>
                <a href="provider-bookings.html?date=${esc(item.date)}" class="btn btn-outline btn-xs">Xem lịch hẹn</a>
              </li>`).join('')}
          </ul>` : ''}
      </div>`;
  }

  function renderEditPanel(item) {
    if (String(editingId) !== String(item.id) || !editForm) return '';
    const limits = savedData.limits || DEFAULT_LIMITS;
    const slotTimes = savedData.slotTimes || [];
    return `
      <div class="sched-edit-panel">
        <p class="form-hint">Ngày: <strong>${esc(Fmt.dateLong(item.date))}</strong> (Muốn đổi ngày: xóa rồi thêm lại)</p>
        ${editErrors._global ? `<div class="form-alert form-alert-error" role="alert">${esc(editErrors._global)}</div>` : ''}

        <div class="form-group">
          <span class="form-label">Chế độ</span>
          <div class="sched-segmented sched-segmented-sm" role="radiogroup" aria-label="Chế độ sửa ngoại lệ">
            <label class="sched-seg-btn${editForm.mode === 'closed' ? ' is-active' : ''}">
              <input type="radio" name="editOvMode" value="closed" class="visually-hidden"${editForm.mode === 'closed' ? ' checked' : ''}>
              <span>Nghỉ cả ngày</span>
            </label>
            <label class="sched-seg-btn${editForm.mode === 'custom' ? ' is-active' : ''}">
              <input type="radio" name="editOvMode" value="custom" class="visually-hidden"${editForm.mode === 'custom' ? ' checked' : ''}>
              <span>Chỉ mở một số khung giờ</span>
            </label>
          </div>
        </div>

        ${editForm.mode === 'custom' ? `
          <div class="form-group">
            <div class="sched-chip-list">
              ${slotTimes.map((slot) => {
                const on = editForm.slots.includes(slot);
                return `
                  <label class="sched-chip${on ? ' is-on' : ''}">
                    <input type="checkbox" class="visually-hidden" data-action="toggle-edit-slot" data-slot="${esc(slot)}" aria-label="${esc(`Sửa khung ${slot}`)}"${on ? ' checked' : ''}>
                    <span>${esc(slot)}</span>
                  </label>`;
              }).join('')}
            </div>
            ${editErrors.slots ? `<div class="form-error">${esc(editErrors.slots)}</div>` : ''}
          </div>
        ` : ''}

        <div class="form-group">
          <label for="editOvReason">Lý do</label>
          <input type="text" id="editOvReason" class="form-control" maxlength="${esc(limits.reasonMax || DEFAULT_LIMITS.reasonMax)}" value="${esc(editForm.reason)}">
          ${editErrors.reason ? `<div class="form-error">${esc(editErrors.reason)}</div>` : ''}
        </div>

        <div class="sched-form-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="save-edit-day-off" data-id="${esc(item.id)}"${String(savingEditId) === String(item.id) || isLocked ? ' disabled' : ''}>${String(savingEditId) === String(item.id) ? 'Đang lưu…' : 'Lưu'}</button>
          <button type="button" class="btn btn-outline btn-sm" data-action="cancel-edit-day-off">Hủy</button>
        </div>
      </div>`;
  }

  function renderOverridesSection() {
    const limits = savedData.limits || DEFAULT_LIMITS;
    const daysOff = savedData.daysOff || [];
    const groups = groupDaysOffByMonth(daysOff);

    return `
      <section class="dash-section" aria-labelledby="overridesHeading">
        <div class="dash-section-head">
          <div>
            <h2 id="overridesHeading" class="dash-section-title">Ngày ngoại lệ &amp; ngày nghỉ lễ</h2>
            <p class="dash-section-desc">Đã dùng ${daysOff.length}/${limits.daysOffMax} ngày ngoại lệ sắp tới. Ngoại lệ luôn ghi đè lịch tuần cho đúng ngày đó.</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-action="toggle-add-form"${isLocked ? ' disabled' : ''}>Thêm ngày ngoại lệ</button>
        </div>

        ${renderAddOverrideForm()}
        ${renderAffectedNotice()}

        ${!daysOff.length ? `
          <div class="sched-empty-state">
            <p>Chưa có ngày ngoại lệ sắp tới.</p>
            <button type="button" class="btn btn-outline btn-sm" data-action="toggle-add-form"${isLocked ? ' disabled' : ''}>Thêm ngày ngoại lệ</button>
          </div>
        ` : groups.map((g) => `
          <div class="sched-ov-group">
            <h3 class="sched-ov-month">${esc(g.label)}</h3>
            <ul class="sched-ov-list">
              ${g.items.map((item) => {
                const isCustom = item.mode === 'custom';
                const modeLabel = isCustom
                  ? `Mở ${(item.slots || []).length} khung`
                  : 'Nghỉ cả ngày';
                const slotsText = isCustom && item.slots && item.slots.length ? item.slots.join(', ') : '';
                return `
                  <li class="sched-ov-item" data-day-off-id="${esc(item.id)}">
                    <div class="sched-ov-row">
                      <div class="sched-ov-date">${esc(Fmt.dateLong(item.date))}</div>
                      <div class="sched-ov-mode">
                        <span class="badge ${isCustom ? 'badge-info' : 'badge-warning'}">${esc(modeLabel)}</span>
                        ${slotsText ? `<span class="sched-ov-slots">${esc(slotsText)}</span>` : ''}
                      </div>
                      <div class="sched-ov-reason">${item.reason ? esc(item.reason) : '<span class="text-muted">Không ghi lý do</span>'}</div>
                      <div class="sched-ov-actions">
                        <button type="button" class="btn btn-outline btn-sm" data-action="edit-day-off" data-id="${esc(item.id)}"${isLocked ? ' disabled' : ''}>Sửa</button>
                        <button type="button" class="btn btn-outline btn-sm" data-action="delete-day-off" data-id="${esc(item.id)}" data-date="${esc(item.date)}"${isLocked ? ' disabled' : ''}>Xóa</button>
                      </div>
                    </div>
                    ${renderEditPanel(item)}
                  </li>`;
              }).join('')}
            </ul>
          </div>
        `).join('')}
      </section>`;
  }

  function render() {
    if (!savedData) return;
    renderLockBanner();
    rootEl.innerHTML = renderWeeklySection() + renderOverridesSection();
  }

  async function refreshOverridesOnly() {
    const fresh = await ProviderScheduleService.get();
    savedData.daysOff = fresh.daysOff || [];
    savedData.limits = fresh.limits || savedData.limits;
    savedData.slotTimes = fresh.slotTimes || savedData.slotTimes;
    render();
  }

  async function checkFacilityActive() {
    try {
      const prof = await Api.get('/provider/profile');
      if (prof && prof.isActive === false) {
        isLocked = true;
        lockReason = 'Cơ sở hiện đang bị khóa. Bạn chỉ có thể xem thông tin, không thể thay đổi lịch.';
      }
    } catch {
      // ignore profile check failure
    }
  }

  async function handleSaveWeekly() {
    if (savingWeekly || isLocked) return;
    weeklyErrors = {};
    if (draftCustom && draftWeekly.every((w) => !w.slots || w.slots.length === 0)) {
      const ok = await Dialog.confirm({
        title: 'Xác nhận đóng toàn bộ lịch tuần',
        text: 'Bạn đang tắt tất cả khung giờ của cả 7 ngày. Khách sẽ không thể đặt lịch mới trừ khi có ngày ngoại lệ mở riêng. Tiếp tục lưu?',
        confirmLabel: 'Lưu lịch',
        cancelLabel: 'Giữ lại',
        danger: true
      });
      if (!ok) return;
    }

    savingWeekly = true;
    render();
    try {
      const body = draftCustom
        ? { custom: true, weekly: draftWeekly.map((w) => ({ weekday: w.weekday, slots: [...(w.slots || [])] })) }
        : { custom: false };
      const updated = await ProviderScheduleService.update(body);
      syncDraftFromServer(updated);
      Toast.show({ title: 'Đã lưu lịch làm việc', message: 'Lịch chuẩn theo tuần đã được cập nhật.', type: 'success' });
    } catch (err) {
      if (err && err.code === 'facility_inactive') {
        isLocked = true;
        lockReason = err.message;
      } else if (err && err.status === 422 && err.errors) {
        weeklyErrors = err.errors;
        weeklyErrors._global = err.message;
      } else {
        weeklyErrors = { _global: (err && err.message) || 'Không thể lưu lịch làm việc.' };
      }
    } finally {
      savingWeekly = false;
      render();
    }
  }

  async function handleSubmitAddDayOff() {
    if (addingDayOff || isLocked) return;
    addErrors = {};
    affectedNotice = null;

    if (addForm.mode === 'custom' && (!addForm.slots || !addForm.slots.length)) {
      addErrors.slots = 'Chọn ít nhất một khung giờ, hoặc chọn Nghỉ cả ngày.';
      render();
      return;
    }

    const body = { mode: addForm.mode };
    if (addForm.scope === 'single') {
      body.date = addForm.date;
    } else {
      body.from = addForm.from;
      body.to = addForm.to;
    }
    if (addForm.mode === 'custom') {
      body.slots = [...addForm.slots];
    }
    const trimmedReason = String(addForm.reason || '').trim();
    if (trimmedReason) {
      body.reason = trimmedReason;
    }

    addingDayOff = true;
    render();
    try {
      const res = await ProviderScheduleService.addDayOff(body);
      addForm = createEmptyAddForm();
      addFormOpen = false;
      if (res && res.affectedBookings > 0) {
        affectedNotice = {
          affectedBookings: res.affectedBookings,
          affectedByDate: res.affectedByDate || []
        };
      } else {
        Toast.show({ title: 'Đã thêm ngày ngoại lệ', message: 'Ngày ngoại lệ đã được lưu.', type: 'success' });
      }
      await refreshOverridesOnly();
    } catch (err) {
      if (err && err.code === 'facility_inactive') {
        isLocked = true;
        lockReason = err.message;
      } else if (err && err.status === 409 && err.code === 'day_off_exists') {
        const dup = err.errors && err.errors.date ? ` (${err.errors.date})` : '';
        addErrors = { _global: `${err.message || 'Ngày ngoại lệ đã tồn tại.'}${dup}` };
        try { await refreshOverridesOnly(); } catch { /* ignore */ }
      } else if (err && err.status === 422 && err.errors) {
        addErrors = { ...err.errors, _global: err.message };
      } else {
        addErrors = { _global: (err && err.message) || 'Không thể thêm ngày ngoại lệ.' };
      }
    } finally {
      addingDayOff = false;
      render();
    }
  }

  async function handleSaveEditDayOff(id) {
    if (savingEditId || isLocked || !editForm) return;
    editErrors = {};
    affectedNotice = null;

    if (editForm.mode === 'custom' && (!editForm.slots || !editForm.slots.length)) {
      editErrors.slots = 'Chọn ít nhất một khung giờ, hoặc chọn Nghỉ cả ngày.';
      render();
      return;
    }

    const body = { mode: editForm.mode };
    if (editForm.mode === 'custom') {
      body.slots = [...editForm.slots];
    }
    const trimmedReason = String(editForm.reason || '').trim();
    if (trimmedReason) {
      body.reason = trimmedReason;
    } else {
      body.reason = '';
    }

    savingEditId = id;
    render();
    try {
      const res = await ProviderScheduleService.updateDayOff(id, body);
      editingId = null;
      editForm = null;
      if (res && res.affectedBookings > 0) {
        affectedNotice = {
          affectedBookings: res.affectedBookings,
          affectedByDate: res.affectedByDate || []
        };
      } else {
        Toast.show({ title: 'Đã cập nhật ngoại lệ', message: 'Thay đổi đã được lưu.', type: 'success' });
      }
      await refreshOverridesOnly();
    } catch (err) {
      if (err && err.code === 'facility_inactive') {
        isLocked = true;
        lockReason = err.message;
      } else if (err && err.status === 404) {
        Toast.show({ title: 'Không tìm thấy', message: err.message || 'Ngày ngoại lệ không còn tồn tại.', type: 'warning' });
        editingId = null;
        editForm = null;
        try { await refreshOverridesOnly(); } catch { /* ignore */ }
      } else if (err && err.status === 422 && err.errors) {
        editErrors = { ...err.errors, _global: err.message };
      } else {
        editErrors = { _global: (err && err.message) || 'Không thể cập nhật ngày ngoại lệ.' };
      }
    } finally {
      savingEditId = null;
      render();
    }
  }

  async function handleDeleteDayOff(id, isoDate) {
    if (isLocked) return;
    const ok = await Dialog.confirm({
      title: 'Xóa ngày ngoại lệ',
      text: `Bạn có chắc muốn xóa ngày ngoại lệ ${Fmt.dateLong(isoDate) || isoDate}?`,
      confirmLabel: 'Xóa',
      cancelLabel: 'Hủy',
      danger: true
    });
    if (!ok) return;

    try {
      await ProviderScheduleService.removeDayOff(id);
      if (String(editingId) === String(id)) {
        editingId = null;
        editForm = null;
      }
      Toast.show({ title: 'Đã xóa ngày ngoại lệ', message: 'Danh sách ngoại lệ đã được cập nhật.', type: 'success' });
      await refreshOverridesOnly();
    } catch (err) {
      if (err && err.code === 'facility_inactive') {
        isLocked = true;
        lockReason = err.message;
        render();
      } else if (err && err.status === 404) {
        Toast.show({ title: 'Không tìm thấy', message: err.message || 'Ngày ngoại lệ không còn tồn tại.', type: 'warning' });
        try { await refreshOverridesOnly(); } catch { /* ignore */ }
      } else {
        Toast.show({ title: 'Lỗi xóa ngoại lệ', message: (err && err.message) || 'Vui lòng thử lại.', type: 'danger' });
      }
    }
  }

  function applyQuickCopy(weekdaysOnly) {
    const source = draftWeekly.find((w) => Number(w.weekday) === Number(copySourceWeekday));
    if (!source) return;
    const copiedSlots = [...(source.slots || [])];
    draftWeekly = draftWeekly.map((w) => {
      if (weekdaysOnly && Number(w.weekday) > 5) return w;
      return { ...w, slots: [...copiedSlots] };
    });
    Toast.show({ title: 'Đã áp dụng vào bản nháp', message: 'Đã áp dụng vào bản nháp, nhớ bấm Lưu lịch.', type: 'info' });
    render();
  }

  rootEl.addEventListener('change', (e) => {
    const target = e.target;
    if (!target) return;

    if (target.name === 'scheduleMode') {
      draftCustom = target.value === 'custom';
      weeklyErrors = {};
      render();
      return;
    }

    if (target.id === 'schedCopySource') {
      copySourceWeekday = Number(target.value) || 1;
      return;
    }

    if (target.dataset.action === 'toggle-slot') {
      const wd = Number(target.dataset.weekday);
      const slot = target.dataset.slot;
      const row = draftWeekly.find((w) => Number(w.weekday) === wd);
      if (!row) return;
      if (target.checked) {
        if (!row.slots.includes(slot)) row.slots.push(slot);
      } else {
        row.slots = row.slots.filter((s) => s !== slot);
      }
      render();
      return;
    }

    if (target.name === 'ovScope') {
      addForm.scope = target.value;
      addErrors = {};
      render();
      return;
    }

    if (target.name === 'ovMode') {
      addForm.mode = target.value;
      addErrors = {};
      render();
      return;
    }

    if (target.id === 'ovDate') { addForm.date = target.value; render(); return; }
    if (target.id === 'ovFrom') { addForm.from = target.value; render(); return; }
    if (target.id === 'ovTo') { addForm.to = target.value; render(); return; }

    if (target.dataset.action === 'toggle-add-slot') {
      const slot = target.dataset.slot;
      if (target.checked) {
        if (!addForm.slots.includes(slot)) addForm.slots.push(slot);
      } else {
        addForm.slots = addForm.slots.filter((s) => s !== slot);
      }
      render();
      return;
    }

    if (target.name === 'editOvMode' && editForm) {
      editForm.mode = target.value;
      editErrors = {};
      render();
      return;
    }

    if (target.dataset.action === 'toggle-edit-slot' && editForm) {
      const slot = target.dataset.slot;
      if (target.checked) {
        if (!editForm.slots.includes(slot)) editForm.slots.push(slot);
      } else {
        editForm.slots = editForm.slots.filter((s) => s !== slot);
      }
      render();
    }
  });

  rootEl.addEventListener('input', (e) => {
    const target = e.target;
    if (!target) return;
    if (target.id === 'ovReason') {
      addForm.reason = target.value;
      const countEl = document.getElementById('ovReasonCount');
      const max = (savedData && savedData.limits && savedData.limits.reasonMax) || DEFAULT_LIMITS.reasonMax;
      if (countEl) countEl.textContent = `${addForm.reason.length} / ${max}`;
      return;
    }
    if (target.id === 'editOvReason' && editForm) {
      editForm.reason = target.value;
    }
  });

  rootEl.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'apply-all') { applyQuickCopy(false); return; }
    if (action === 'apply-weekdays') { applyQuickCopy(true); return; }
    if (action === 'select-row') {
      const wd = Number(btn.dataset.weekday);
      const row = draftWeekly.find((w) => Number(w.weekday) === wd);
      if (row) { row.slots = [...(savedData.slotTimes || [])]; render(); }
      return;
    }
    if (action === 'clear-row') {
      const wd = Number(btn.dataset.weekday);
      const row = draftWeekly.find((w) => Number(w.weekday) === wd);
      if (row) { row.slots = []; render(); }
      return;
    }
    if (action === 'reset-weekly') {
      syncDraftFromServer(savedData);
      render();
      return;
    }
    if (action === 'save-weekly') { handleSaveWeekly(); return; }

    if (action === 'toggle-add-form') {
      addFormOpen = !addFormOpen;
      addErrors = {};
      render();
      return;
    }
    if (action === 'close-add-form') {
      addFormOpen = false;
      addErrors = {};
      render();
      return;
    }
    if (action === 'fill-reason') {
      addForm.reason = btn.dataset.value || '';
      render();
      return;
    }
    if (action === 'submit-day-off') { handleSubmitAddDayOff(); return; }
    if (action === 'dismiss-affected') { affectedNotice = null; render(); return; }

    if (action === 'edit-day-off') {
      const id = btn.dataset.id;
      const item = (savedData.daysOff || []).find((d) => String(d.id) === String(id));
      if (!item) return;
      editingId = item.id;
      editForm = {
        mode: item.mode === 'custom' ? 'custom' : 'closed',
        slots: [...(item.slots || [])],
        reason: item.reason || ''
      };
      editErrors = {};
      render();
      return;
    }
    if (action === 'cancel-edit-day-off') {
      editingId = null;
      editForm = null;
      editErrors = {};
      render();
      return;
    }
    if (action === 'save-edit-day-off') {
      handleSaveEditDayOff(btn.dataset.id);
      return;
    }
    if (action === 'delete-day-off') {
      handleDeleteDayOff(btn.dataset.id, btn.dataset.date);
    }
  });

  async function loadSchedule() {
    await Panel.load(rootEl, async () => {
      const [data] = await Promise.all([
        ProviderScheduleService.get(),
        checkFacilityActive()
      ]);
      return data;
    }, (data) => {
      syncDraftFromServer(data);
      render();
    }, {
      loading: 'Đang tải lịch làm việc…'
    });
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', loadSchedule);
  }

  if (AuthService && typeof AuthService.currentUser === 'function') {
    const user = AuthService.currentUser();
    if (!user || user.role !== 'provider') return;
  }

  loadSchedule();
})();
