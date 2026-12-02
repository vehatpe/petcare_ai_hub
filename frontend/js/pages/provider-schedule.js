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

  const rootEl = document.getElementById('scheduleRoot');
  const lockAlertEl = document.getElementById('scheduleLockAlert');
  const refreshBtn = document.getElementById('refreshScheduleBtn');

  let savedData = null;
  let draftCustom = false;
  let draftWeekly = []; // [{ weekday, label, slots: [...] }]
  let isLocked = false;
  let lockReason = '';
  let savingWeekly = false;
  let addingDayOff = false;
  let weeklyErrors = {}; // { _global, 'weekly.0', ... }
  let dayOffErrors = {}; // { _global, date, reason }
  let dayOffFormDraft = { date: '', reason: '' };
  let affectedNotice = null; // { date, count }

  function addDaysIso(isoDate, days) {
    const d = Fmt.parseDate(isoDate);
    if (!d) return '';
    d.setDate(d.getDate() + Number(days || 0));
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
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

  function isAllDaysClosed() {
    return draftCustom && draftWeekly.every((w) => !w.slots || w.slots.length === 0);
  }

  function setLockState(locked, reason = '') {
    isLocked = Boolean(locked);
    lockReason = reason || 'Cơ sở đã bị tạm khóa hoặc ngừng hoạt động. Bạn chỉ có thể xem thông tin.';
    if (!lockAlertEl) return;
    if (isLocked) {
      lockAlertEl.hidden = false;
      lockAlertEl.className = 'form-alert form-alert-error provider-lock-alert';
      lockAlertEl.innerHTML = `<strong>Cơ sở đang bị khóa:</strong> ${esc(lockReason)}`;
    } else {
      lockAlertEl.hidden = true;
      lockAlertEl.textContent = '';
    }
  }

  function renderWeeklySection() {
    if (!savedData) return '';
    const slotTimes = savedData.slotTimes || [];
    const dirty = isWeeklyDirty();
    const allClosed = isAllDaysClosed();
    const globalErr = weeklyErrors._global || '';

    const rowsHtml = draftWeekly.map((day, idx) => {
      const count = day.slots.length;
      const summary = count === 0 ? 'Đóng cả ngày' : `Mở ${count}/${slotTimes.length} khung`;
      const rowErr = weeklyErrors[`weekly.${idx}`] || '';
      const checkboxesHtml = slotTimes.map((time) => {
        const checked = day.slots.includes(time);
        const inputId = `slot-${day.weekday}-${time.replace(':', '')}`;
        return `
          <label class="sched-slot-chip" for="${esc(inputId)}">
            <input
              type="checkbox"
              id="${esc(inputId)}"
              data-action="toggle-slot"
              data-weekday="${esc(day.weekday)}"
              data-time="${esc(time)}"
              aria-label="${esc(`${day.label} ${time}`)}"
              ${checked ? 'checked' : ''}
              ${isLocked || savingWeekly ? 'disabled' : ''}
            >
            <span>${esc(time)}</span>
          </label>`;
      }).join('');

      return `
        <div class="sched-day-card ${rowErr ? 'sched-day-error' : ''}" data-weekday-row="${esc(day.weekday)}">
          <div class="sched-day-head">
            <div>
              <strong>${esc(day.label)}</strong>
              <span class="sched-day-summary" data-day-summary="${esc(day.weekday)}">${esc(summary)}</span>
            </div>
            <div class="sched-day-actions">
              <button type="button" class="btn btn-outline btn-sm" data-action="select-all-day" data-weekday="${esc(day.weekday)}" ${isLocked || savingWeekly ? 'disabled' : ''}>Chọn hết</button>
              <button type="button" class="btn btn-outline btn-sm" data-action="clear-all-day" data-weekday="${esc(day.weekday)}" ${isLocked || savingWeekly ? 'disabled' : ''}>Bỏ hết</button>
            </div>
          </div>
          <div class="sched-slot-grid">${checkboxesHtml}</div>
          ${rowErr ? `<p class="form-field-error" role="alert">${esc(rowErr)}</p>` : ''}
        </div>`;
    }).join('');

    return `
      <section class="dash-section" aria-labelledby="weeklyHeading">
        <div class="dash-section-head">
          <h2 id="weeklyHeading">Lịch theo tuần</h2>
        </div>

        <p class="form-alert form-alert-info">
          Đổi lịch không hủy hay dời các lịch hẹn đã có; chỉ áp dụng cho các lượt đặt mới.
        </p>

        ${globalErr ? `<div class="form-alert form-alert-error" role="alert">${esc(globalErr)}</div>` : ''}

        <fieldset class="sched-mode-fieldset">
          <legend>Chế độ hoạt động</legend>
          <div class="sched-mode-options">
            <label class="sched-mode-option">
              <input type="radio" name="scheduleMode" value="default" ${!draftCustom ? 'checked' : ''} ${isLocked || savingWeekly ? 'disabled' : ''}>
              <span>Mặc định: mở mọi khung giờ, mọi ngày</span>
            </label>
            <label class="sched-mode-option">
              <input type="radio" name="scheduleMode" value="custom" ${draftCustom ? 'checked' : ''} ${isLocked || savingWeekly ? 'disabled' : ''}>
              <span>Tùy chỉnh theo từng thứ</span>
            </label>
          </div>
        </fieldset>

        ${draftCustom ? `<div class="sched-weekly-list">${rowsHtml}</div>` : ''}

        ${allClosed ? '<div class="form-alert form-alert-error" role="alert">Cơ sở sẽ không nhận bất kỳ lịch nào</div>' : ''}

        <div class="sched-form-actions">
          <button type="button" class="btn btn-primary" id="saveWeeklyBtn" data-action="save-weekly" ${!dirty || isLocked || savingWeekly ? 'disabled' : ''}>
            ${savingWeekly ? 'Đang lưu...' : 'Lưu lịch'}
          </button>
          <button type="button" class="btn btn-outline" id="resetWeeklyBtn" data-action="reset-weekly" ${!dirty || isLocked || savingWeekly ? 'disabled' : ''}>
            Hoàn tác
          </button>
        </div>
      </section>`;
  }

  function renderDaysOffSection() {
    if (!savedData) return '';
    const daysOff = savedData.daysOff || [];
    const limits = savedData.limits || { reasonMax: 200, daysOffMax: 200, horizonDays: 365 };
    const today = Fmt.todayIso();
    const maxDate = addDaysIso(today, limits.horizonDays);
    const reasonLen = (dayOffFormDraft.reason || '').length;

    const affectedHtml = affectedNotice && affectedNotice.count > 0
      ? `<div class="form-alert form-alert-info sched-affected-alert" role="status">
          <div>
            Ngày ${esc(Fmt.dateShort(affectedNotice.date).slice(0, 5))} có ${esc(affectedNotice.count)} lịch hẹn đang chờ hoặc đã xác nhận. Hệ thống không tự hủy; vui lòng xử lý tại Lịch hẹn.
            <a href="provider-bookings.html?date=${esc(affectedNotice.date)}">Xem lịch hẹn</a>
          </div>
          <button type="button" class="btn btn-outline btn-sm" data-action="dismiss-affected" aria-label="Đóng thông báo">Đóng</button>
        </div>`
      : '';

    const listHtml = daysOff.length === 0
      ? '<p class="empty-state-text">Chưa có ngày nghỉ sắp tới.</p>'
      : `<ul class="pet-list sched-dayoff-list">${daysOff.map((d) => `
          <li class="pet-row">
            <div class="pet-info">
              <strong>${esc(Fmt.dateLong(d.date))}</strong>
              <span class="pet-meta">${esc(d.reason ? d.reason : 'Không ghi lý do')}</span>
            </div>
            <button type="button" class="btn btn-outline btn-sm" data-action="remove-day-off" data-id="${esc(d.id)}" data-date="${esc(d.date)}" ${isLocked ? 'disabled' : ''}>Xóa</button>
          </li>`).join('')}</ul>`;

    return `
      <section class="dash-section" aria-labelledby="daysOffHeading">
        <div class="dash-section-head">
          <h2 id="daysOffHeading">Ngày nghỉ</h2>
          <span class="sched-limit-badge">Đã dùng ${esc(daysOff.length)}/${esc(limits.daysOffMax)} ngày nghỉ sắp tới</span>
        </div>

        ${affectedHtml}
        ${dayOffErrors._global ? `<div class="form-alert form-alert-error" role="alert">${esc(dayOffErrors._global)}</div>` : ''}

        <form id="dayOffForm" class="sched-dayoff-form" novalidate>
          <div class="form-group">
            <label for="dayOffDateInput">Ngày nghỉ</label>
            <input
              type="date"
              id="dayOffDateInput"
              name="date"
              min="${esc(today)}"
              max="${esc(maxDate)}"
              value="${esc(dayOffFormDraft.date)}"
              ${isLocked || addingDayOff ? 'disabled' : ''}
              required
            >
            ${dayOffErrors.date ? `<p class="form-field-error" role="alert">${esc(dayOffErrors.date)}</p>` : ''}
          </div>
          <div class="form-group">
            <label for="dayOffReasonInput">Lý do (không bắt buộc)</label>
            <input
              type="text"
              id="dayOffReasonInput"
              name="reason"
              maxlength="${esc(limits.reasonMax)}"
              value="${esc(dayOffFormDraft.reason)}"
              placeholder="Ví dụ: Nghỉ lễ, bảo trì thiết bị..."
              ${isLocked || addingDayOff ? 'disabled' : ''}
            >
            <div class="sched-field-meta">
              <span id="dayOffReasonCount">${esc(reasonLen)}/${esc(limits.reasonMax)}</span>
            </div>
            ${dayOffErrors.reason ? `<p class="form-field-error" role="alert">${esc(dayOffErrors.reason)}</p>` : ''}
          </div>
          <div class="sched-form-actions">
            <button type="submit" class="btn btn-primary" id="addDayOffBtn" ${isLocked || addingDayOff ? 'disabled' : ''}>
              ${addingDayOff ? 'Đang thêm...' : 'Thêm ngày nghỉ'}
            </button>
          </div>
        </form>

        <div class="sched-dayoff-list-wrap">${listHtml}</div>
      </section>`;
  }

  function renderPage() {
    if (!rootEl || !savedData) return;
    rootEl.innerHTML = `${renderWeeklySection()}${renderDaysOffSection()}`;
  }

  async function refreshDaysOffOnly() {
    const fresh = await ProviderScheduleService.get();
    savedData = {
      ...savedData,
      daysOff: fresh.daysOff || [],
      limits: fresh.limits || savedData.limits
    };
    renderPage();
  }

  async function loadAll() {
    if (!rootEl) return;
    const user = AuthService.currentUser();
    if (!user || user.role !== 'provider') return;

    await Panel.load(rootEl, async () => {
      const [schedRes, profRes] = await Promise.allSettled([
        ProviderScheduleService.get(),
        Api.get('/provider/profile')
      ]);

      if (schedRes.status === 'rejected') {
        throw schedRes.reason;
      }

      savedData = schedRes.value;
      draftCustom = Boolean(savedData.custom);
      draftWeekly = cloneWeekly(savedData.weekly, savedData.slotTimes, false);
      weeklyErrors = {};
      dayOffErrors = {};

      if (profRes.status === 'fulfilled' && profRes.value && profRes.value.isActive === false) {
        setLockState(true, 'Cơ sở đã bị tạm khóa hoặc ngừng hoạt động.');
      } else {
        setLockState(false);
      }

      renderPage();
    }, {
      loadingText: 'Đang tải lịch làm việc...',
      onRetry: loadAll
    });
  }

  async function handleSaveWeekly() {
    if (savingWeekly || isLocked || !isWeeklyDirty()) return;

    if (isAllDaysClosed()) {
      const confirmed = await Dialog.confirm({
        title: 'Xác nhận đóng cửa hoàn toàn',
        message: 'Cơ sở sẽ không nhận bất kỳ lịch nào. Bạn có chắc chắn muốn lưu lịch này?',
        confirmText: 'Lưu lịch',
        cancelText: 'Hủy',
        danger: true
      });
      if (!confirmed) return;
    }

    savingWeekly = true;
    weeklyErrors = {};
    renderPage();

    const body = draftCustom
      ? {
          custom: true,
          weekly: draftWeekly.map((w) => ({
            weekday: w.weekday,
            slots: (savedData.slotTimes || []).filter((t) => w.slots.includes(t))
          }))
        }
      : { custom: false };

    try {
      const updated = await ProviderScheduleService.update(body);
      savedData = updated;
      draftCustom = Boolean(updated.custom);
      draftWeekly = cloneWeekly(updated.weekly, updated.slotTimes, false);
      Toast.success('Đã lưu lịch làm việc.');
    } catch (err) {
      if (err && err.code === 'facility_inactive') {
        setLockState(true, err.message);
      } else if (err && err.status === 422 && err.errors) {
        weeklyErrors = { ...err.errors };
        if (err.errors.weekly || err.errors.custom) {
          weeklyErrors._global = err.errors.weekly || err.errors.custom;
        }
      } else {
        weeklyErrors._global = (err && err.message) || 'Không thể lưu lịch làm việc.';
        Toast.error(weeklyErrors._global);
      }
    } finally {
      savingWeekly = false;
      renderPage();
    }
  }

  async function handleAddDayOff(formEl) {
    if (addingDayOff || isLocked) return;
    const dateVal = (dayOffFormDraft.date || '').trim();
    const reasonVal = (dayOffFormDraft.reason || '').trim();

    addingDayOff = true;
    dayOffErrors = {};
    affectedNotice = null;
    renderPage();

    const body = { date: dateVal };
    if (reasonVal) body.reason = reasonVal;

    try {
      const res = await ProviderScheduleService.addDayOff(body);
      dayOffFormDraft = { date: '', reason: '' };
      if (res && Number(res.affectedBookings) > 0) {
        affectedNotice = { date: dateVal, count: Number(res.affectedBookings) };
      }
      Toast.success('Đã thêm ngày nghỉ.');
      await refreshDaysOffOnly();
    } catch (err) {
      if (err && err.code === 'facility_inactive') {
        setLockState(true, err.message);
      } else if (err && err.status === 422 && err.errors) {
        dayOffErrors = { ...err.errors };
      } else if (err && err.status === 409 && err.code === 'day_off_exists') {
        dayOffErrors._global = err.message || 'Ngày nghỉ đã tồn tại.';
        await refreshDaysOffOnly().catch(() => {});
      } else if (err && err.status === 409 && err.code === 'limit_reached') {
        dayOffErrors._global = err.message || 'Đã đạt giới hạn ngày nghỉ.';
      } else {
        dayOffErrors._global = (err && err.message) || 'Không thể thêm ngày nghỉ.';
        Toast.error(dayOffErrors._global);
      }
    } finally {
      addingDayOff = false;
      renderPage();
    }
  }

  async function handleRemoveDayOff(id, dateIso) {
    if (isLocked || !id) return;
    const confirmed = await Dialog.confirm({
      title: 'Xóa ngày nghỉ',
      message: `Bạn có chắc chắn muốn xóa ngày nghỉ ${Fmt.dateShort(dateIso)}?`,
      confirmText: 'Xóa',
      cancelText: 'Hủy',
      danger: true
    });
    if (!confirmed) return;

    try {
      await ProviderScheduleService.removeDayOff(id);
      Toast.success('Đã xóa ngày nghỉ.');
      await refreshDaysOffOnly();
    } catch (err) {
      if (err && err.code === 'facility_inactive') {
        setLockState(true, err.message);
        renderPage();
      } else if (err && err.status === 404) {
        Toast.error((err && err.message) || 'Ngày nghỉ không còn tồn tại.');
        await refreshDaysOffOnly().catch(() => {});
      } else {
        Toast.error((err && err.message) || 'Không thể xóa ngày nghỉ.');
      }
    }
  }

  if (rootEl) {
    rootEl.addEventListener('change', (e) => {
      const target = e.target;
      if (!target) return;
      if (target.name === 'scheduleMode') {
        const nextCustom = target.value === 'custom';
        if (nextCustom !== draftCustom) {
          draftCustom = nextCustom;
          if (draftCustom && savedData && !savedData.custom) {
            draftWeekly = cloneWeekly(savedData.weekly, savedData.slotTimes, true);
          }
          weeklyErrors = {};
          renderPage();
        }
        return;
      }
      if (target.dataset && target.dataset.action === 'toggle-slot') {
        const wd = Number(target.dataset.weekday);
        const time = target.dataset.time;
        const day = draftWeekly.find((w) => w.weekday === wd);
        if (!day) return;
        if (target.checked) {
          if (!day.slots.includes(time)) day.slots.push(time);
        } else {
          day.slots = day.slots.filter((t) => t !== time);
        }
        renderPage();
      }
    });

    rootEl.addEventListener('input', (e) => {
      const target = e.target;
      if (!target) return;
      if (target.id === 'dayOffDateInput') {
        dayOffFormDraft.date = target.value;
      } else if (target.id === 'dayOffReasonInput') {
        dayOffFormDraft.reason = target.value;
        const counter = document.getElementById('dayOffReasonCount');
        const max = (savedData && savedData.limits && savedData.limits.reasonMax) || 200;
        if (counter) counter.textContent = `${target.value.length}/${max}`;
      }
    });

    rootEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      const action = btn.dataset.action;
      if (action === 'select-all-day') {
        const wd = Number(btn.dataset.weekday);
        const day = draftWeekly.find((w) => w.weekday === wd);
        if (day && savedData) {
          day.slots = [...(savedData.slotTimes || [])];
          renderPage();
        }
      } else if (action === 'clear-all-day') {
        const wd = Number(btn.dataset.weekday);
        const day = draftWeekly.find((w) => w.weekday === wd);
        if (day) {
          day.slots = [];
          renderPage();
        }
      } else if (action === 'save-weekly') {
        handleSaveWeekly();
      } else if (action === 'reset-weekly') {
        if (savedData) {
          draftCustom = Boolean(savedData.custom);
          draftWeekly = cloneWeekly(savedData.weekly, savedData.slotTimes, false);
          weeklyErrors = {};
          renderPage();
        }
      } else if (action === 'remove-day-off') {
        handleRemoveDayOff(btn.dataset.id, btn.dataset.date);
      } else if (action === 'dismiss-affected') {
        affectedNotice = null;
        renderPage();
      }
    });

    rootEl.addEventListener('submit', (e) => {
      if (e.target && e.target.id === 'dayOffForm') {
        e.preventDefault();
        handleAddDayOff(e.target);
      }
    });
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', loadAll);
  }

  document.addEventListener('DOMContentLoaded', loadAll);
})();
