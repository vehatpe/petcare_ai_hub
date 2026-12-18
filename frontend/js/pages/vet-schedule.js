(function () {
  'use strict';

  const Fmt = window.Fmt;
  const Toast = window.Toast;
  const Dialog = window.Dialog;
  const Panel = window.Panel;
  const AuthService = window.AuthService;
  const VetScheduleService = window.VetScheduleService;
  const esc = (v) => Fmt.esc(v);

  // Danh mục khung giờ của hệ thống (không phải luật khả dụng); máy chủ vẫn kiểm tra từng khung.
  const TimeSlots = window.TimeSlots;
  const SLOT_TIMES = TimeSlots.TIME_SLOTS;
  const DEFAULT_LIMITS = { reasonMax: 200, absencesMax: 200, horizonDays: 365, rangeMaxDays: 60 };

  const rootEl = document.getElementById('vetScheduleRoot');
  const refreshBtn = document.getElementById('refreshVetScheduleBtn');

  let facilities = [];
  let selectedProviderId = '';
  let savedData = null;
  let linkNotice = '';

  let draftCustom = false;
  let draftWeekly = [];
  let copySourceWeekday = 1;
  let savingWeekly = false;
  let weeklyErrors = {};
  let weeklyNotice = null;
  let conflicts = [];
  // N7: ô (thứ|giờ) có lịch hẹn bị khóa bởi quy tắc báo trước; token chống kết quả muộn khi đổi cơ sở/tải lại.
  let lockedCells = new Set();
  let viewToken = 0;
  let pendingProviderId = ''; // pill vừa bấm, đang tải lịch cơ sở đó (giữ nguyên bảng cũ, không xóa trắng)
  let switchSeq = 0;

  // F-8: tổng quan lịch ở mọi cơ sở (màu theo cơ sở, giờ trực chéo). Chỉ tải khi có >= 2 cơ sở đang hoạt động.
  const FAC_THEME_COUNT = 6;
  let overview = null; // { facilities, absences } hoặc null (chưa có / lỗi)
  let overviewFailed = false;
  let facilityIndex = new Map(); // providerId -> k (thứ tự trong overview.facilities; màu = k mod 6)
  let overviewOn = new Map(); // providerId -> Set('thứ|giờ') lịch hiệu lực của cơ sở đó
  let hintDismissed = false; // banner gợi ý: chỉ nhớ trong phiên bằng biến module, không lưu lên trình duyệt

  let addFormOpen = false;
  let addForm = createEmptyAddForm();
  let addErrors = {};
  let addingAbsence = false;
  let editingId = null;
  let editForm = null;
  let editErrors = {};
  let savingEditId = null;
  let affectedNotice = null;

  function createEmptyAddForm() {
    return { scope: 'single', date: '', from: '', to: '', mode: 'closed', slots: [], reason: '' };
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

  function limitsOf() {
    return (savedData && savedData.limits) || DEFAULT_LIMITS;
  }

  function weekdayLabel(weekday) {
    const row = ((savedData && savedData.weekly) || []).find((w) => Number(w.weekday) === Number(weekday));
    return row ? row.label : `Thứ ${weekday}`;
  }

  function facilityOpenSlots(weekday) {
    const row = ((savedData && savedData.facilityWeekly) || []).find((w) => Number(w.weekday) === Number(weekday));
    return new Set((row && row.slots) || []);
  }

  function cloneWeekly(weekly) {
    return (weekly || []).map((w) => ({ weekday: w.weekday, label: w.label, slots: [...(w.slots || [])] }));
  }

  /** Lưới nháp: lịch riêng đã lưu; chưa có lịch riêng thì lấy các khung cơ sở đang mở làm điểm xuất phát. */
  function seedDraft(data) {
    draftCustom = Boolean(data.custom);
    draftWeekly = data.custom ? cloneWeekly(data.weekly) : cloneWeekly(data.facilityWeekly);
    weeklyErrors = {};
  }

  function isWeeklyDirty() {
    if (!savedData) return false;
    if (draftCustom !== Boolean(savedData.custom)) return true;
    if (!draftCustom) return false;
    const saved = savedData.weekly || [];
    if (draftWeekly.length !== saved.length) return true;
    for (let i = 0; i < draftWeekly.length; i += 1) {
      const a = draftWeekly[i].slots || [];
      const b = saved[i].slots || [];
      if (a.length !== b.length) return true;
      for (let j = 0; j < a.length; j += 1) {
        if (a[j] !== b[j]) return true;
      }
    }
    return false;
  }

  function formatShortDate(isoDate) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate || '');
    return m ? `${m[3]}/${m[2]}/${m[1]}` : String(isoDate || '');
  }

  function rangeText(item) {
    return item.from === item.to
      ? formatShortDate(item.from)
      : `${formatShortDate(item.from)} – ${formatShortDate(item.to)}`;
  }

  function sortSlots(slots) {
    return SLOT_TIMES.filter((s) => (slots || []).includes(s));
  }

  /** Thứ của ngày YYYY-MM-DD theo quy ước máy chủ: 1 = Thứ Hai … 7 = Chủ Nhật; null nếu ngày không hợp lệ. */
  function weekdayOfIso(isoDate) {
    const d = Fmt.parseDate(isoDate);
    if (!d) return null;
    const day = d.getDay();
    return day === 0 ? 7 : day;
  }

  function cellKey(weekday, time) {
    return `${weekday}|${time}`;
  }

  // ---------- F-8: màu theo cơ sở & giờ trực chéo ----------

  function applyOverview(result) {
    overviewFailed = Boolean(result && result.failed);
    const data = result && result.overview;
    overview = data && Array.isArray(data.facilities) ? data : null;
    facilityIndex = new Map();
    overviewOn = new Map();
    ((overview && overview.facilities) || []).forEach((f, k) => {
      facilityIndex.set(f.providerId, k);
      const cells = new Set();
      (f.weekly || []).forEach((d) => (d.slots || []).forEach((s) => cells.add(cellKey(d.weekday, s))));
      overviewOn.set(f.providerId, cells);
    });
  }

  /** Tải tổng quan; không bao giờ ném lỗi (lỗi tổng quan chỉ làm mất phần màu/chéo, không hỏng trang). */
  async function fetchOverview() {
    try {
      return { overview: await VetScheduleService.getOverview(), failed: false };
    } catch {
      return { overview: null, failed: true };
    }
  }

  function overviewReady() {
    return Boolean(overview && facilities.length >= 2 && facilityIndex.has(selectedProviderId));
  }

  function themeOf(providerId) {
    const k = facilityIndex.get(providerId);
    return k === undefined ? '' : `fac-theme-${k % FAC_THEME_COUNT}`;
  }

  function shortName(name) {
    const s = String(name || '');
    return s.length > 14 ? `${s.slice(0, 13)}…` : s;
  }

  function selectedName() {
    const f = ((overview && overview.facilities) || []).find((x) => x.providerId === selectedProviderId);
    return (f && f.name) || (savedData && savedData.providerName) || '';
  }

  function dotHtml(providerId, name) {
    return `<span class="fac-dot ${themeOf(providerId)}" role="img" aria-label="${esc(`Màu của ${name}`)}"></span>`;
  }

  /** Các cơ sở KHÁC cơ sở đang chọn có lịch hiệu lực bật ở ô này (theo thứ tự overview). */
  function otherFacilitiesOn(weekday, time) {
    if (!overview) return [];
    const key = cellKey(weekday, time);
    return overview.facilities.filter((f) => f.providerId !== selectedProviderId
      && overviewOn.has(f.providerId) && overviewOn.get(f.providerId).has(key));
  }

  /** Ô (thứ, giờ) đang BẬT thật ở cơ sở đang chọn trong lưới nháp: cơ sở mở cửa VÀ (theo cơ sở hoặc bác sĩ đã bật). */
  function selectedEffectiveOn(weekday, time) {
    if (!facilityOpenSlots(weekday).has(time)) return false;
    if (!draftCustom) return true;
    const row = draftWeekly.find((w) => Number(w.weekday) === Number(weekday));
    return Boolean(row && (row.slots || []).includes(time));
  }

  /** Các khung trong `slots` của `weekday` đang mở ở cơ sở này mà cơ sở KHÁC đã trực: [{ slot, names: [...] }]. */
  function heldByOthers(weekday, slots) {
    if (!overviewReady()) return [];
    const out = [];
    slots.forEach((slot) => {
      if (!facilityOpenSlots(weekday).has(slot)) return; // ô cơ sở đóng không hiệu lực → không xung đột
      const others = otherFacilitiesOn(weekday, slot);
      if (others.length) out.push({ slot, names: others.map((f) => f.name) });
    });
    return out;
  }

  /** Báo rõ vì sao không chọn được; trả true nếu có khung bị giữ (hành động phải dừng, trạng thái giữ nguyên). */
  function rejectIfHeld(held) {
    if (!held.length) return false;
    const names = [...new Set(held.flatMap((h) => h.names))].join(', ');
    Toast.show({
      title: 'Không chọn được khung giờ',
      message: `Đã trực tại ${names} — hãy tắt bên đó trước khi chọn ở đây.`,
      type: 'warning'
    });
    return true;
  }

  /** Lưu bị khóa khi lịch riêng đang nháp vẫn còn khung giao với cơ sở khác (máy chủ cũng chặn 409 schedule_overlap). */
  function saveBlockedByOverlap() {
    return Boolean(draftCustom && overviewReady() && countSelectedOverlap() > 0);
  }

  /** Số ô lưới đang sửa bật ở cơ sở đang chọn (và cơ sở mở cửa) mà ≥ 1 cơ sở khác cũng trực. */
  function countSelectedOverlap() {
    let n = 0;
    draftWeekly.forEach((w) => {
      SLOT_TIMES.forEach((slot) => {
        if (selectedEffectiveOn(w.weekday, slot) && otherFacilitiesOn(w.weekday, slot).length > 0) n += 1;
      });
    });
    return n;
  }

  /** Tổng số ô mà ≥ 2 cơ sở (kể cả cơ sở đang chọn, theo nháp) cùng trực. */
  function countTotalOverlap() {
    let n = 0;
    draftWeekly.forEach((w) => {
      SLOT_TIMES.forEach((slot) => {
        const holders = (selectedEffectiveOn(w.weekday, slot) ? 1 : 0) + otherFacilitiesOn(w.weekday, slot).length;
        if (holders >= 2) n += 1;
      });
    });
    return n;
  }

  function shouldShowHint() {
    if (hintDismissed || !overviewReady()) return false;
    const followingFacility = (draftCustom ? 0 : 1)
      + overview.facilities.filter((f) => f.providerId !== selectedProviderId && !f.custom).length;
    return followingFacility >= 2 && countTotalOverlap() > 0;
  }

  /**
   * Trạng thái hiển thị của một ô khi đã có tổng quan (null = dùng kiểu cũ).
   * Ưu tiên: bật ở cơ sở đang chọn > tắt mà cơ sở khác trực > cơ sở đóng > nghỉ. Màu luôn đi kèm chữ.
   */
  function cellInfo(weekday, time, on, closed, editable) {
    if (!overviewReady()) return null;
    const others = otherFacilitiesOn(weekday, time);
    const names = others.map((f) => f.name).join(', ');
    const first = others[0];
    const selTheme = themeOf(selectedProviderId);
    if (on && closed) {
      return { chipClass: ` fac-cell-self ${selTheme}`, tag: '<span class="vsched-closed-tag">Cơ sở đóng</span>', status: 'cơ sở đóng' };
    }
    if (on) {
      const text = editable ? 'Đang trực' : 'Mở';
      const tag = `<span class="fac-cell-tag ${selTheme}">${dotHtml(selectedProviderId, selectedName())}<span>${text}</span></span>`;
      if (!others.length) return { chipClass: ` fac-cell-self ${selTheme}`, tag, status: 'đang trực' };
      const overlapText = others.length === 1 ? shortName(first.name) : `${others.length} cơ sở`;
      const overlap = `<span class="fac-cell-overlap ${themeOf(first.providerId)}" title="${esc(names)}">Trùng: ${esc(overlapText)}</span>`;
      return { chipClass: ` fac-cell-self ${selTheme}`, tag: tag + overlap, status: `đang trực, trùng với: ${names}` };
    }
    if (others.length) {
      // Nhãn gọn: chấm màu + tên ngắn (cắt ellipsis bằng CSS); tên đầy đủ nằm ở title.
      const text = others.length === 1 ? shortName(first.name) : `${others.length} cơ sở`;
      const title = `Trực ở ${others.length === 1 ? first.name : names}`;
      const tag = `<span class="fac-cell-tag ${themeOf(first.providerId)}" title="${esc(title)}">${dotHtml(first.providerId, first.name)}<span>${esc(text)}</span></span>`;
      return { chipClass: ` fac-cell-other ${themeOf(first.providerId)}`, tag, status: `${closed ? 'cơ sở đóng' : 'nghỉ'}, đang trực ở ${names}` };
    }
    if (closed) return { chipClass: '', tag: '<span class="vsched-closed-tag">Cơ sở đóng</span>', status: 'cơ sở đóng' };
    return { chipClass: '', tag: '<span class="fac-cell-tag fac-cell-tag-neutral">Nghỉ</span>', status: 'nghỉ' };
  }

  function bookingLines(list) {
    return (list || []).map((b) => `${Fmt.dateShort(b.date) || b.date} · ${b.time} · ${b.petName || 'Thú cưng'}`);
  }

  function moreLine(total, shown) {
    const rest = Number(total || 0) - shown;
    return rest > 0 ? `và còn ${rest} lịch khác` : '';
  }

  function markLockedCells(list) {
    lockedCells = new Set();
    (list || []).forEach((b) => {
      const wd = weekdayOfIso(b.date);
      if (wd && SLOT_TIMES.includes(b.time)) lockedCells.add(cellKey(wd, b.time));
    });
  }

  function focusSaveButton() {
    const btn = rootEl.querySelector('[data-action="save-weekly"]');
    if (btn && !btn.disabled && typeof btn.focus === 'function') btn.focus();
  }

  // ---------- Render ----------

  /** Số khung giờ hiệu lực (đã GIAO giờ mở cửa cơ sở) của một cơ sở theo overview. */
  function facCount(providerId) {
    return (overviewOn.get(providerId) || new Set()).size;
  }

  /** Các khung đang trùng giữa ≥ 2 cơ sở, gom theo thứ: [{ weekday, times: [...] }] và tổng số khung trùng. */
  function overviewClashes() {
    const groups = [];
    let total = 0;
    for (let wd = 1; wd <= 7; wd += 1) {
      const times = SLOT_TIMES.filter((slot) => overview.facilities
        .filter((f) => overviewOn.has(f.providerId) && overviewOn.get(f.providerId).has(cellKey(wd, slot))).length > 1);
      if (times.length) { groups.push({ weekday: wd, times }); total += times.length; }
    }
    return { groups, total };
  }

  /**
   * Dải pill vừa TÓM TẮT vừa CHỌN CƠ SỞ: chấm màu + tên + số khung (bấm để chuyển cơ sở đang xem), thêm pill "Trống".
   * Tên dài bị cắt ellipsis, tên đầy đủ ở title. Thứ tự = thứ tự gán màu trong overview.
   */
  function renderLegend() {
    if (!overviewReady()) return '';
    const pills = overview.facilities
      .map((o) => facilities.find((f) => f.providerId === o.providerId))
      .filter(Boolean)
      .map((f) => {
        const on = f.providerId === (pendingProviderId || selectedProviderId);
        const theme = themeOf(f.providerId);
        const n = facCount(f.providerId);
        const label = `${f.providerName}${f.isPrimary ? ' (cơ sở chính)' : ''}: ${n} khung`;
        return `
          <button type="button" class="fac-pill ${theme}" data-action="pick-facility" data-provider-id="${esc(f.providerId)}" aria-pressed="${on ? 'true' : 'false'}" aria-label="${esc(label)}" title="${esc(label)}">
            ${dotHtml(f.providerId, f.providerName)}
            <span class="fac-pill-name">${esc(f.providerName)}</span><span class="fac-pill-count">: ${esc(n)} khung</span>${f.isPrimary ? '<span class="fac-pill-note">(cơ sở chính)</span>' : ''}${on ? '<span class="fac-pill-check" aria-hidden="true">✓</span>' : ''}
          </button>`;
      }).join('');
    return `<div class="fac-legend" role="group" aria-label="Chọn cơ sở đang xem">${pills}</div>`;
  }

  /** Banner vàng: có khung trùng giữa các cơ sở → ghi rõ thứ + giờ trùng. */
  function renderClashBanner() {
    if (!overviewReady()) return '';
    const { groups, total } = overviewClashes();
    if (!total) return '';
    const detail = groups.map((g) => `${weekdayLabel(g.weekday)} ${g.times.join(', ')}`).join(' · ');
    return `<p class="form-alert form-alert-warning vsum-clash-banner" role="status" id="vsSummaryClash">Có ${esc(total)} khung giờ đang trùng giữa các cơ sở (${esc(detail)}); lịch đặt đến trước sẽ được giữ.</p>`;
  }

  function renderOverviewWarn() {
    if (!overviewFailed || facilities.length < 2) return '';
    return '<p class="fac-overview-warn" role="status">Chưa tải được lịch ở các cơ sở khác.</p>';
  }

  function renderOverlapNote() {
    if (!overviewReady()) return '';
    const n = countSelectedOverlap();
    if (!n) return '';
    return `<p class="fac-overlap-note" role="alert">Còn ${esc(n)} khung giờ trùng với cơ sở khác. Hãy tắt các khung đó (hoặc tắt bên cơ sở kia) rồi mới lưu được.</p>`;
  }

  /**
   * Lịch ĐÃ LƯU (chưa sửa gì ở phiên này) mà vẫn còn trùng cơ sở khác: thường do dữ liệu cũ được
   * hệ thống tự chuyển sang cách tính lịch mới. Giải thích rõ nguồn gốc, khác với renderOverlapNote
   * (dành cho lúc đang sửa dở) để bác sĩ không tưởng mình vừa làm sai.
   */
  function renderMigrationOverlapBanner() {
    if (!overviewReady() || !draftCustom || isWeeklyDirty()) return '';
    const n = countSelectedOverlap();
    if (!n) return '';
    return `<p class="form-alert form-alert-warning vsched-migration-note" role="status">Lịch đã lưu của bạn ở cơ sở này đang có ${esc(n)} khung giờ trùng với cơ sở khác (dữ liệu cũ trước khi hệ thống áp dụng quy tắc chống trùng lịch). Khách đặt trước vẫn được giữ, nhưng bạn cần tự tắt bớt các khung có nhãn “Trùng” trước khi lưu bất kỳ thay đổi nào khác ở lịch này.</p>`;
  }

  function renderHintBanner() {
    if (!shouldShowHint()) return '';
    return `
      <div class="fac-hint-banner" role="status">
        <p>Bạn đang chạy theo lịch của nhiều cơ sở; hãy chuyển sang “Lịch riêng của tôi” để chia ca rõ ràng.</p>
        <button type="button" class="btn btn-outline btn-xs" data-action="dismiss-hint" aria-label="Đóng gợi ý">Đóng</button>
      </div>`;
  }

  function renderFacilityPicker() {
    if (facilities.length >= 2) {
      // Có tổng quan: dải pill (kiêm tóm tắt) thay cho combobox. Chưa có tổng quan (đang lỗi): giữ combobox để vẫn chuyển được cơ sở.
      if (overviewReady()) {
        return `
          <div class="vsched-facility-pick vsched-facility-strip">
            <span class="form-label">Cơ sở đang xem</span>
            ${renderLegend()}
          </div>
          ${renderClashBanner()}`;
      }
      return `
        <div class="vsched-facility-pick">
          <label for="vsFacility" class="form-label">Cơ sở đang xem</label>
          <select id="vsFacility" class="form-control">
            ${facilities.map((f) => `<option value="${esc(f.providerId)}"${f.providerId === selectedProviderId ? ' selected' : ''}>${esc(f.providerName)}${f.isPrimary ? ' (cơ sở chính)' : ''}</option>`).join('')}
          </select>
        </div>
        ${renderOverviewWarn()}`;
    }
    const only = facilities[0];
    return `
      <div class="vsched-facility-pick">
        <span class="form-label">Cơ sở</span>
        <strong id="vsFacilityName">${esc(only ? only.providerName : '')}</strong>
      </div>`;
  }

  function renderConflicts() {
    if (!conflicts.length) return '';
    const items = conflicts.map((c) => `<li>${esc(weekdayLabel(c.weekday))} ${esc(c.time)}</li>`).join('');
    return `
      <div class="form-alert form-alert-info" role="status">
        <p>Các khung này cơ sở đang đóng nên khách chưa đặt được:</p>
        <ul class="vsched-conflict-list">${items}</ul>
      </div>`;
  }

  function renderWeeklyNotice() {
    if (!weeklyNotice || !weeklyNotice.affectedBookings) return '';
    return `
      <div class="form-alert alert-warning" role="alert">
        <p>Có ${esc(weeklyNotice.affectedBookings)} lịch hẹn sắp tới của bạn rơi vào các khung vừa thay đổi — cơ sở sẽ cần sắp xếp lại. Hệ thống không tự hủy hoặc đổi lịch.</p>
        <button type="button" class="btn btn-outline btn-xs" data-action="dismiss-weekly-notice">Đóng</button>
      </div>`;
  }

  /** Một ô khung giờ. Có tổng quan (nhiều cơ sở) → hiển thị màu + chữ theo cellInfo; ngược lại giữ kiểu cũ. */
  function renderSlotCell(w, slot, editable, open) {
    const on = (w.slots || []).includes(slot);
    const closed = !open.has(slot);
    const warn = editable && lockedCells.has(cellKey(w.weekday, slot));
    const info = cellInfo(w.weekday, slot, on, closed, editable);
    const closedTag = closed ? '<span class="vsched-closed-tag">Cơ sở đóng</span>' : '';
    const warnTag = warn ? '<span class="vnote-cell-tag">Có lịch hẹn</span>' : '';
    const warnText = warn ? ' (có lịch hẹn trong vòng báo trước, chưa thể tắt)' : '';
    const chipExtra = info ? info.chipClass : '';
    if (!editable) {
      const tdAria = info ? ` aria-label="${esc(`${w.label} ${slot}: ${info.status}`)}"` : '';
      const tag = info ? info.tag : (on ? '<span class="vsched-open-tag">Mở</span>' : closedTag);
      return `
        <td class="sched-slot-cell"${tdAria}>
          <span class="sched-chip${on ? ' is-on' : ''}${chipExtra}"><span>${esc(slot)}</span></span>
          ${tag}
        </td>`;
    }
    // Cơ sở đóng giờ này: không cho bật/tắt từ ô lưới nữa (chỉ gỡ được bằng nút "Bỏ hết" của cả ngày).
    const label = info
      ? `${w.label} ${slot}: ${info.status}${warnText}`
      : `${w.label} ${slot}${closed ? ' (cơ sở đóng, không thể chọn)' : ''}${warnText}`;
    return `
      <td class="sched-slot-cell${warn ? ' vnote-cell-warn' : ''}">
        <label class="sched-chip${on ? ' is-on' : ''}${chipExtra}${closed ? ' sched-chip-disabled' : ''}">
          <input type="checkbox" class="visually-hidden" data-action="toggle-slot" data-weekday="${esc(w.weekday)}" data-slot="${esc(slot)}" aria-label="${esc(label)}"${on ? ' checked' : ''}${closed ? ' disabled' : ''}>
          <span>${esc(slot)}</span>
        </label>
        ${info ? info.tag : closedTag}${warnTag}
      </td>`;
  }

  function renderWeeklyTable(editable) {
    const rows = editable ? draftWeekly : (savedData.facilityWeekly || []);
    return `
      <div class="sched-table-wrap">
        <table class="sched-table sched-table-weekly">
          <thead>
            <tr>
              <th scope="col" class="sched-day-col">Thứ</th>
              ${SLOT_TIMES.map((s) => `<th scope="col">${esc(s)}<span class="sched-slot-sub">${esc(TimeSlots.periodLabel(s))}</span></th>`).join('')}
              ${editable ? '<th scope="col" class="sched-actions-col">Thao tác</th>' : ''}
            </tr>
          </thead>
          <tbody>
            ${rows.map((w, idx) => {
              const open = facilityOpenSlots(w.weekday);
              const rowErr = weeklyErrors[`weekly.${idx}`] || '';
              const count = (w.slots || []).length;
              return `
                <tr data-weekday="${esc(w.weekday)}">
                  <th scope="row" class="sched-day-cell">
                    <span class="sched-day-name">${esc(w.label)}</span>
                    <span class="sched-day-count">${editable ? `Làm ${count}/${SLOT_TIMES.length} khung` : `Cơ sở mở ${count}/${SLOT_TIMES.length} khung`}</span>
                    ${rowErr ? `<span class="form-error">${esc(rowErr)}</span>` : ''}
                  </th>
                  ${SLOT_TIMES.map((slot) => renderSlotCell(w, slot, editable, open)).join('')}
                  ${editable ? `
                    <td class="sched-actions-cell">
                      <div class="sched-row-actions">
                        <button type="button" class="btn btn-outline btn-xs" data-action="select-morning" data-weekday="${esc(w.weekday)}" aria-label="${esc(`Chọn cả buổi sáng ${w.label}`)}">Sáng</button>
                        <button type="button" class="btn btn-outline btn-xs" data-action="select-afternoon" data-weekday="${esc(w.weekday)}" aria-label="${esc(`Chọn cả buổi chiều ${w.label}`)}">Chiều</button>
                        <button type="button" class="btn btn-outline btn-xs" data-action="select-row" data-weekday="${esc(w.weekday)}" aria-label="${esc(`Chọn cả ngày ${w.label}`)}">Cả ngày</button>
                        <button type="button" class="btn btn-outline btn-xs" data-action="clear-row" data-weekday="${esc(w.weekday)}" aria-label="${esc(`Bỏ hết khung giờ ${w.label}`)}">Bỏ hết</button>
                      </div>
                    </td>` : ''}
                </tr>`;
            }).join('')}
          </tbody>
        </table>
      </div>`;
  }

  // ---------- Hình thức làm việc & lịch tổng hợp tuần ----------

  const WORK_MODE_LABEL = { full_time: 'Toàn thời gian', shift: 'Theo ca' };

  /**
   * Khóa chế độ lịch theo hình thức đã chốt (server vẫn là nơi quyết định, 409 work_mode_locked):
   * full_time theo giờ cơ sở nên không bật "Lịch riêng"; shift phải tự chọn giờ nên không bật "Theo lịch cơ sở".
   * Dữ liệu cũ đã lệch (full_time đang có lịch riêng / shift đang theo cơ sở) vẫn được giữ nguyên trạng thái hiện có.
   */
  function modeLocks() {
    const mode = savedData && savedData.workMode;
    return {
      facility: mode === 'shift' && Boolean(savedData.custom),
      custom: mode === 'full_time' && !savedData.custom
    };
  }

  /** Trạng thái nhất quán: full_time + theo giờ cơ sở, hoặc shift + lịch riêng → không còn gì để chọn, ẩn cụm nút chế độ. */
  function modeIsConsistent() {
    const mode = savedData && savedData.workMode;
    return (mode === 'full_time' && !savedData.custom) || (mode === 'shift' && Boolean(savedData.custom));
  }

  function workModeLine() {
    const mode = savedData && savedData.workMode;
    if (!mode || !WORK_MODE_LABEL[mode]) return '';
    let hint;
    if (modeIsConsistent()) {
      hint = mode === 'full_time'
        ? 'Bạn làm toàn thời gian: lịch theo giờ mở cửa của cơ sở này (cơ sở chính). Liên hệ cơ sở nếu muốn đổi sang làm theo ca.'
        : 'Bạn làm theo ca. Liên hệ cơ sở nếu muốn đổi sang toàn thời gian.';
    } else {
      hint = mode === 'full_time'
        ? 'Bạn theo giờ mở cửa của cơ sở này (cơ sở chính). Cơ sở có thể đổi hình thức làm việc của bạn.'
        : 'Bạn tự chọn khung giờ làm việc tại cơ sở này. Khung giờ không được trùng giờ toàn thời gian của bạn ở cơ sở khác.';
    }
    return `<p class="form-hint vsched-mode-line" id="vsWorkModeLine"><span class="badge badge-mint">${esc(WORK_MODE_LABEL[mode])}</span> ${esc(hint)}</p>`;
  }

  // ---------- Tóm tắt tuần (7 ô ngang × Sáng/Chiều), dựng từ overview đã tải ----------

  const DAY_SHORT = { 1: 'T2', 2: 'T3', 3: 'T4', 4: 'T5', 5: 'T6', 6: 'T7', 7: 'CN' };

  /**
   * Khung hiệu lực để vẽ Tóm tắt tuần cho một cơ sở: mặc định lấy từ overview đã tải (đã lưu).
   * Riêng cơ sở đang xem, nếu đang bật lịch riêng và bản nháp chưa lưu khác bản đã lưu, dùng
   * ngay bản nháp — để bật/tắt ô bên dưới phản ánh lên Tóm tắt tuần tức thì, không cần bấm Lưu.
   */
  function effectiveOnForWeek(providerId) {
    const base = overviewOn.get(providerId) || new Set();
    if (providerId !== selectedProviderId || !draftCustom || !isWeeklyDirty()) return base;
    const cells = new Set();
    draftWeekly.forEach((w) => (w.slots || []).forEach((s) => cells.add(cellKey(w.weekday, s))));
    return cells;
  }

  function weekChip(providerId, name, text, title) {
    return `<span class="vweek-chip ${themeOf(providerId)}" title="${esc(title)}">${dotHtml(providerId, name)}<span class="vweek-name">${esc(shortName(name))}</span><span class="vweek-text">${esc(text)}</span></span>`;
  }

  /** Một buổi của một ngày theo 5 quy tắc: trọn 1 cơ sở / chia nhiều cơ sở / một phần / nghỉ / trùng chéo cơ sở. */
  function renderWeekPeriod(weekday, per, dayName) {
    const fac = overview.facilities;
    const byFac = new Map();
    const clash = [];
    let covered = 0;
    per.slots.forEach((slot) => {
      const on = fac.filter((f) => effectiveOnForWeek(f.providerId).has(cellKey(weekday, slot)));
      if (on.length) covered += 1;
      if (on.length > 1) clash.push({ slot, names: on.map((f) => f.name) });
      else if (on.length === 1) {
        if (!byFac.has(on[0].providerId)) byFac.set(on[0].providerId, { f: on[0], times: [] });
        byFac.get(on[0].providerId).times.push(slot);
      }
    });
    const chips = [];
    if (!covered) {
      chips.push('<span class="vweek-chip vweek-chip-off" title="Cả buổi không trực"><span class="vweek-text">— Nghỉ</span></span>');
    } else {
      byFac.forEach(({ f, times }) => {
        const full = times.length === per.slots.length;
        const text = full ? `${times.length}/${per.slots.length}` : times.join(', ');
        chips.push(weekChip(f.providerId, f.name, text, `${f.name} · ${times.join(', ')}`));
      });
      if (clash.length) {
        const detail = clash.map((c) => `${c.slot}: ${c.names.join(' + ')}`).join('; ');
        chips.push(`<span class="vweek-chip vweek-chip-warn" title="${esc(`Trùng: ${detail}`)}"><span class="vweek-text">▲ Trùng: ${esc(clash.map((c) => c.slot).join(', '))}</span></span>`);
      }
      const free = per.slots.length - covered;
      if (free > 0) chips.push(`<span class="vweek-free">còn ${esc(free)} trống</span>`);
    }
    return `<div class="vweek-period" role="group" aria-label="${esc(`${dayName} ${per.label.toLowerCase()}`)}"><span class="vweek-plabel">${esc(per.label)}</span><div class="vweek-chips">${chips.join('')}</div></div>`;
  }

  function renderWeekStrip() {
    if (!overviewReady()) return '';
    const periods = [
      { label: 'Sáng', slots: TimeSlots.slotsOfPeriod('morning') },
      { label: 'Chiều', slots: TimeSlots.slotsOfPeriod('afternoon') }
    ];
    const days = [1, 2, 3, 4, 5, 6, 7].map((wd) => {
      const dayName = weekdayLabel(wd);
      return `<li class="vweek-day"><span class="vweek-dayname" title="${esc(dayName)}">${esc(DAY_SHORT[wd])}</span>${periods.map((per) => renderWeekPeriod(wd, per, dayName)).join('')}</li>`;
    }).join('');
    return `
      <section class="vweek" aria-labelledby="vweekTitle" id="vsWeekStrip">
        <h2 id="vweekTitle" class="vweek-title">Tóm tắt tuần</h2>
        <ol class="vweek-grid">${days}</ol>
      </section>`;
  }

  function renderWeeklySection() {
    const dirty = isWeeklyDirty();
    const allZero = draftCustom && draftWeekly.every((w) => !w.slots || w.slots.length === 0);
    const locks = modeLocks();

    return `
      <section class="dash-section" aria-labelledby="vsWeeklyHeading">
        <div class="dash-section-head">
          <div>
            <h2 id="vsWeeklyHeading" class="dash-section-title">Lịch làm việc hằng tuần</h2>
            <p class="dash-section-desc">Áp dụng cho cơ sở đang chọn. Khách chỉ đặt được khung giờ mà cả cơ sở lẫn bạn đều mở.</p>
          </div>
        </div>

        <p class="form-alert sched-policy-note" role="status">Thay đổi chỉ áp dụng cho lịch đặt mới; lịch đã đặt không bị hủy tự động.</p>

        ${workModeLine()}
        ${modeIsConsistent() ? '' : `<div class="sched-segmented" role="radiogroup" aria-label="Chế độ lịch làm việc">
          <label class="sched-seg-btn${!draftCustom ? ' is-active' : ''}">
            <input type="radio" name="vetScheduleMode" value="facility" class="visually-hidden"${!draftCustom ? ' checked' : ''}${locks.facility ? ' disabled' : ''}>
            <span>Theo lịch của cơ sở</span>
          </label>
          <label class="sched-seg-btn${draftCustom ? ' is-active' : ''}">
            <input type="radio" name="vetScheduleMode" value="custom" class="visually-hidden"${draftCustom ? ' checked' : ''}${locks.custom ? ' disabled' : ''}>
            <span>Lịch riêng của tôi</span>
          </label>
        </div>`}

        ${renderMigrationOverlapBanner()}
        ${weeklyErrors._global ? `<div class="form-alert form-alert-error" role="alert">${esc(weeklyErrors._global)}</div>` : ''}
        ${allZero ? '<div class="form-alert form-alert-error" role="alert">Cảnh báo: cả 7 ngày đều chưa có khung giờ nào. Khách sẽ không đặt được lịch với bạn.</div>' : ''}
        ${renderConflicts()}
        ${renderWeeklyNotice()}
        ${renderHintBanner()}

        ${draftCustom ? `
          <div class="sched-quick-bar">
            <div class="sched-quick-source">
              <label for="vsCopySource" class="sched-quick-label">Lấy mẫu từ</label>
              <select id="vsCopySource" class="form-control sched-copy-select">
                ${draftWeekly.map((w) => `<option value="${esc(w.weekday)}"${Number(copySourceWeekday) === Number(w.weekday) ? ' selected' : ''}>${esc(w.label)}</option>`).join('')}
              </select>
            </div>
            <div class="sched-quick-actions">
              <button type="button" class="btn btn-outline btn-sm" data-action="apply-all">Áp dụng cho tất cả các ngày</button>
            </div>
          </div>
          ${renderWeeklyTable(true)}
        ` : `
          <p class="form-hint">${modeIsConsistent() ? 'Bạn đang làm theo lịch của cơ sở (chỉ xem).' : 'Bạn đang làm theo lịch của cơ sở (chỉ xem). Muốn tự chọn khung giờ, hãy chọn “Lịch riêng của tôi”.'}</p>
          ${renderWeeklyTable(false)}
        `}

        ${renderOverlapNote()}

        <div class="sched-save-bar${dirty ? ' is-dirty' : ''}">
          <span class="sched-save-status">${dirty ? 'Có thay đổi chưa lưu' : 'Đã đồng bộ với máy chủ'}</span>
          <div class="sched-save-actions">
            <button type="button" class="btn btn-outline btn-sm" data-action="reset-weekly"${!dirty || savingWeekly ? ' disabled' : ''}>Hoàn tác</button>
            <button type="button" class="btn btn-primary" data-action="save-weekly"${!dirty || savingWeekly || saveBlockedByOverlap() ? ' disabled' : ''}>${savingWeekly ? 'Đang lưu…' : 'Lưu lịch'}</button>
          </div>
        </div>
      </section>`;
  }

  function renderSlotChips(action, selected, labelPrefix) {
    return SLOT_TIMES.map((slot) => {
      const on = selected.includes(slot);
      return `
        <label class="sched-chip${on ? ' is-on' : ''}">
          <input type="checkbox" class="visually-hidden" data-action="${action}" data-slot="${esc(slot)}" aria-label="${esc(`${labelPrefix} ${slot}`)}"${on ? ' checked' : ''}>
          <span>${esc(slot)}</span>
        </label>`;
    }).join('');
  }

  function renderAddForm() {
    if (!addFormOpen) return '';
    const limits = limitsOf();
    const reasonMax = limits.reasonMax || DEFAULT_LIMITS.reasonMax;
    const today = Fmt.todayIso();
    const maxDate = addDaysIso(today, limits.horizonDays || DEFAULT_LIMITS.horizonDays);
    const previewCount = addForm.scope === 'single'
      ? (addForm.date ? 1 : 0)
      : countDaysInclusive(addForm.from, addForm.to);
    const rangeMax = limits.rangeMaxDays || DEFAULT_LIMITS.rangeMaxDays;
    const overRange = addForm.scope === 'range' && previewCount > rangeMax;

    return `
      <div class="sched-override-form-card" id="addAbsenceCard">
        <div class="sched-override-form-head">
          <h3>Thêm lịch vắng</h3>
          <button type="button" class="btn btn-outline btn-sm" data-action="close-add-form">Đóng</button>
        </div>

        ${addErrors._global ? `<div class="form-alert form-alert-error" role="alert">${esc(addErrors._global)}</div>` : ''}

        <div class="form-group">
          <span class="form-label">Phạm vi</span>
          <div class="sched-segmented sched-segmented-sm" role="radiogroup" aria-label="Phạm vi lịch vắng">
            <label class="sched-seg-btn${addForm.scope === 'single' ? ' is-active' : ''}">
              <input type="radio" name="abScope" value="single" class="visually-hidden"${addForm.scope === 'single' ? ' checked' : ''}>
              <span>Một ngày</span>
            </label>
            <label class="sched-seg-btn${addForm.scope === 'range' ? ' is-active' : ''}">
              <input type="radio" name="abScope" value="range" class="visually-hidden"${addForm.scope === 'range' ? ' checked' : ''}>
              <span>Khoảng ngày</span>
            </label>
          </div>
        </div>

        ${addForm.scope === 'single' ? `
          <div class="form-group">
            <label for="abDate">Ngày <span class="required">*</span></label>
            <input type="date" id="abDate" class="form-control" value="${esc(addForm.date)}" min="${esc(today)}" max="${esc(maxDate)}">
            ${addErrors.from ? `<div class="form-error">${esc(addErrors.from)}</div>` : ''}
          </div>
        ` : `
          <div class="sched-date-range-row">
            <div class="form-group">
              <label for="abFrom">Từ ngày <span class="required">*</span></label>
              <input type="date" id="abFrom" class="form-control" value="${esc(addForm.from)}" min="${esc(today)}" max="${esc(maxDate)}">
              ${addErrors.from ? `<div class="form-error">${esc(addErrors.from)}</div>` : ''}
            </div>
            <div class="form-group">
              <label for="abTo">Đến ngày <span class="required">*</span></label>
              <input type="date" id="abTo" class="form-control" value="${esc(addForm.to)}" min="${esc(today)}" max="${esc(maxDate)}">
              ${addErrors.to ? `<div class="form-error">${esc(addErrors.to)}</div>` : ''}
            </div>
          </div>
        `}
        ${addForm.scope === 'single' && addErrors.to ? `<div class="form-error">${esc(addErrors.to)}</div>` : ''}
        ${overRange ? `<p class="form-error" role="alert">Tối đa ${esc(rangeMax)} ngày mỗi lần</p>` : ''}

        <div class="form-group">
          <span class="form-label">Chế độ</span>
          <div class="sched-segmented sched-segmented-sm" role="radiogroup" aria-label="Chế độ lịch vắng">
            <label class="sched-seg-btn${addForm.mode === 'closed' ? ' is-active' : ''}">
              <input type="radio" name="abMode" value="closed" class="visually-hidden"${addForm.mode === 'closed' ? ' checked' : ''}>
              <span>Đóng cả ngày</span>
            </label>
            <label class="sched-seg-btn${addForm.mode === 'custom' ? ' is-active' : ''}">
              <input type="radio" name="abMode" value="custom" class="visually-hidden"${addForm.mode === 'custom' ? ' checked' : ''}>
              <span>Chọn khung vắng</span>
            </label>
          </div>
          ${addErrors.mode ? `<div class="form-error">${esc(addErrors.mode)}</div>` : ''}
        </div>

        ${addForm.mode === 'custom' ? `
          <div class="form-group">
            <span class="form-label">Khung giờ vắng</span>
            <div class="sched-chip-list">${renderSlotChips('toggle-add-slot', addForm.slots, 'Vắng khung')}</div>
            ${addErrors.slots ? `<div class="form-error">${esc(addErrors.slots)}</div>` : ''}
          </div>
        ` : ''}

        <div class="form-group">
          <label for="abReason">Lý do (tùy chọn)</label>
          <input type="text" id="abReason" class="form-control" maxlength="${esc(reasonMax)}" value="${esc(addForm.reason)}" placeholder="Ví dụ: Nghỉ phép, Đi học…">
          <div class="sched-reason-meta">
            <span class="form-hint" id="abReasonCount">${addForm.reason.length}/${esc(reasonMax)}</span>
          </div>
          <p class="form-hint">Lý do này không hiển thị cho khách.</p>
          ${addErrors.reason ? `<div class="form-error">${esc(addErrors.reason)}</div>` : ''}
        </div>

        <div class="sched-form-actions">
          <button type="button" class="btn btn-primary" data-action="submit-absence"${addingAbsence || overRange ? ' disabled' : ''}>${addingAbsence ? 'Đang thêm…' : 'Thêm lịch vắng'}</button>
        </div>
      </div>`;
  }

  function renderAffectedNotice() {
    if (!affectedNotice || !affectedNotice.affectedBookings) return '';
    return `
      <div class="form-alert alert-warning sched-affected-alert" role="alert">
        <div class="sched-affected-head">
          <p>Có ${esc(affectedNotice.affectedBookings)} lịch hẹn sắp tới của bạn rơi vào khoảng này — cơ sở sẽ cần sắp xếp lại. Hệ thống không tự hủy hoặc đổi lịch.</p>
          <button type="button" class="btn btn-outline btn-xs" data-action="dismiss-affected" aria-label="Đóng thông báo">Đóng</button>
        </div>
      </div>`;
  }

  function renderEditPanel(item) {
    if (String(editingId) !== String(item.id) || !editForm) return '';
    const limits = limitsOf();
    const reasonMax = limits.reasonMax || DEFAULT_LIMITS.reasonMax;
    const today = Fmt.todayIso();
    const maxDate = addDaysIso(today, limits.horizonDays || DEFAULT_LIMITS.horizonDays);
    const saving = String(savingEditId) === String(item.id);
    return `
      <div class="sched-edit-panel">
        ${editErrors._global ? `<div class="form-alert form-alert-error" role="alert">${esc(editErrors._global)}</div>` : ''}
        <div class="sched-date-range-row">
          <div class="form-group">
            <label for="editAbFrom">Từ ngày</label>
            <input type="date" id="editAbFrom" class="form-control" value="${esc(editForm.from)}" min="${esc(today)}" max="${esc(maxDate)}">
            ${editErrors.from ? `<div class="form-error">${esc(editErrors.from)}</div>` : ''}
          </div>
          <div class="form-group">
            <label for="editAbTo">Đến ngày</label>
            <input type="date" id="editAbTo" class="form-control" value="${esc(editForm.to)}" min="${esc(today)}" max="${esc(maxDate)}">
            ${editErrors.to ? `<div class="form-error">${esc(editErrors.to)}</div>` : ''}
          </div>
        </div>

        <div class="form-group">
          <span class="form-label">Chế độ</span>
          <div class="sched-segmented sched-segmented-sm" role="radiogroup" aria-label="Chế độ sửa lịch vắng">
            <label class="sched-seg-btn${editForm.mode === 'closed' ? ' is-active' : ''}">
              <input type="radio" name="editAbMode" value="closed" class="visually-hidden"${editForm.mode === 'closed' ? ' checked' : ''}>
              <span>Đóng cả ngày</span>
            </label>
            <label class="sched-seg-btn${editForm.mode === 'custom' ? ' is-active' : ''}">
              <input type="radio" name="editAbMode" value="custom" class="visually-hidden"${editForm.mode === 'custom' ? ' checked' : ''}>
              <span>Chọn khung vắng</span>
            </label>
          </div>
          ${editErrors.mode ? `<div class="form-error">${esc(editErrors.mode)}</div>` : ''}
        </div>

        ${editForm.mode === 'custom' ? `
          <div class="form-group">
            <div class="sched-chip-list">${renderSlotChips('toggle-edit-slot', editForm.slots, 'Sửa khung vắng')}</div>
            ${editErrors.slots ? `<div class="form-error">${esc(editErrors.slots)}</div>` : ''}
          </div>
        ` : ''}

        <div class="form-group">
          <label for="editAbReason">Lý do</label>
          <input type="text" id="editAbReason" class="form-control" maxlength="${esc(reasonMax)}" value="${esc(editForm.reason)}">
          ${editErrors.reason ? `<div class="form-error">${esc(editErrors.reason)}</div>` : ''}
        </div>

        <div class="sched-form-actions">
          <button type="button" class="btn btn-primary btn-sm" data-action="save-edit-absence" data-id="${esc(item.id)}"${saving ? ' disabled' : ''}>${saving ? 'Đang lưu…' : 'Lưu'}</button>
          <button type="button" class="btn btn-outline btn-sm" data-action="cancel-edit-absence">Hủy</button>
        </div>
      </div>`;
  }

  function renderAbsencesSection() {
    const limits = limitsOf();
    const absences = savedData.absences || [];

    return `
      <section class="dash-section" aria-labelledby="vsAbsencesHeading">
        <div class="dash-section-head">
          <div>
            <h2 id="vsAbsencesHeading" class="dash-section-title">Lịch vắng</h2>
            <p class="dash-section-desc">Lịch vắng áp dụng cho mọi cơ sở bạn đang làm việc, không riêng cơ sở đang chọn. Đang có ${esc(absences.length)} lịch vắng sắp tới (tối đa ${esc(limits.absencesMax || DEFAULT_LIMITS.absencesMax)}).</p>
          </div>
          <button type="button" class="btn btn-primary btn-sm" data-action="toggle-add-form">Thêm lịch vắng</button>
        </div>

        ${renderAddForm()}
        ${renderAffectedNotice()}

        ${!absences.length ? `
          <div class="sched-empty-state">
            <p>Chưa có lịch vắng sắp tới.</p>
          </div>
        ` : `
          <ul class="sched-ov-list">
            ${absences.map((item) => {
              const isCustom = item.mode === 'custom';
              const modeLabel = isCustom ? `Vắng ${(item.slots || []).length} khung` : 'Đóng cả ngày';
              const slotsText = isCustom ? sortSlots(item.slots).join(', ') : '';
              const affected = Number(item.affectedBookings || 0);
              return `
                <li class="sched-ov-item" data-absence-id="${esc(item.id)}">
                  <div class="sched-ov-row">
                    <div class="sched-ov-date">${esc(rangeText(item))}</div>
                    <div class="sched-ov-mode">
                      <span class="badge ${isCustom ? 'badge-cream' : 'badge-warning'}">${esc(modeLabel)}</span>
                      ${slotsText ? `<span class="sched-ov-slots">${esc(slotsText)}</span>` : ''}
                    </div>
                    <div class="sched-ov-reason">${item.reason ? esc(item.reason) : '<span class="text-muted">Không ghi lý do</span>'}</div>
                    <div class="sched-ov-actions">
                      <button type="button" class="btn btn-outline btn-sm" data-action="edit-absence" data-id="${esc(item.id)}">Sửa</button>
                      <button type="button" class="btn btn-outline btn-sm" data-action="delete-absence" data-id="${esc(item.id)}" data-range="${esc(rangeText(item))}">Xóa</button>
                    </div>
                  </div>
                  ${affected > 0 ? `<p class="vsched-affected-line">Có ${esc(affected)} lịch hẹn sắp tới của bạn rơi vào khoảng này — cơ sở sẽ cần sắp xếp lại.</p>` : ''}
                  ${renderEditPanel(item)}
                </li>`;
            }).join('')}
          </ul>
        `}
      </section>`;
  }

  function renderEmpty() {
    rootEl.innerHTML = `
      ${linkNotice ? `<div class="form-alert form-alert-info" role="status">${esc(linkNotice)}</div>` : ''}
      <div class="sched-empty-state">
        <p>Bạn chưa liên kết với cơ sở nào đang hoạt động.</p>
        <p class="form-hint">Hãy gửi yêu cầu liên kết tới cơ sở bạn làm việc; sau khi cơ sở duyệt, lịch làm việc sẽ hiện ở đây.</p>
        <a href="vet-facilities.html" class="btn btn-primary btn-sm">Gửi yêu cầu liên kết</a>
      </div>`;
  }

  function render() {
    if (!savedData) { renderEmpty(); return; }
    rootEl.innerHTML = `
      ${linkNotice ? `<div class="form-alert form-alert-info" role="status">${esc(linkNotice)}</div>` : ''}
      ${renderFacilityPicker()}
      <div class="vsched-body${pendingProviderId ? ' is-switching' : ''}" aria-busy="${pendingProviderId ? 'true' : 'false'}">
        ${renderWeekStrip()}
        ${renderWeeklySection()}
        ${renderAbsencesSection()}
      </div>`;
  }

  // ---------- Data ----------

  function activeFacilities(list) {
    // isActive === false: cơ sở đang bị khóa → ẩn khỏi select/legend (DTO cũ không có isActive thì coi là đang hoạt động).
    return (list || []).filter((f) => f.status === 'active' && f.isActive !== false);
  }

  function pickDefaultProvider() {
    if (facilities.some((f) => f.providerId === selectedProviderId)) return selectedProviderId;
    const primary = facilities.find((f) => f.isPrimary);
    return (primary || facilities[0] || {}).providerId || '';
  }

  function resetTransientState() {
    savingWeekly = false; // một yêu cầu lưu đang bay của màn hình cũ bị bỏ (token), không được khóa nút ở màn hình mới
    conflicts = [];
    lockedCells = new Set();
    weeklyNotice = null;
    affectedNotice = null;
    addFormOpen = false;
    addForm = createEmptyAddForm();
    addErrors = {};
    editingId = null;
    editForm = null;
    editErrors = {};
  }

  async function loadAll() {
    viewToken += 1; // mọi yêu cầu lưu đang bay trước đó trở thành "cũ"
    await Panel.load(rootEl, async () => {
      let list = activeFacilities(await VetScheduleService.getFacilities());
      facilities = list;
      selectedProviderId = pickDefaultProvider();
      if (!selectedProviderId) return null;
      // F-8: lịch cơ sở đang chọn và tổng quan tải SONG SONG; chỉ cần tổng quan khi có >= 2 cơ sở (không có gì để hiện chéo).
      // fetchOverview không bao giờ ném lỗi nên lỗi tổng quan không làm hỏng trang.
      let overviewPromise = facilities.length >= 2 ? fetchOverview() : Promise.resolve(null);
      let data;
      try {
        data = await VetScheduleService.get(selectedProviderId);
      } catch (err) {
        if (err && err.code === 'no_active_link') return null; // bác sĩ độc lập chưa có liên kết active -> trạng thái rỗng
        if (!(err && err.status === 404)) throw err;
        linkNotice = (err.message || 'Liên kết với cơ sở này không còn.');
        list = activeFacilities(await VetScheduleService.getFacilities());
        facilities = list;
        selectedProviderId = pickDefaultProvider();
        if (!selectedProviderId) return null;
        overviewPromise = facilities.length >= 2 ? fetchOverview() : Promise.resolve(null);
        data = await VetScheduleService.get(selectedProviderId);
      }
      return { data, overviewResult: await overviewPromise };
    }, (loaded) => {
      resetTransientState();
      if (!loaded) {
        savedData = null;
        applyOverview(null);
        render();
        return;
      }
      savedData = loaded.data;
      applyOverview(loaded.overviewResult);
      seedDraft(loaded.data);
      render();
    }, { loading: 'Đang tải lịch làm việc…' });
  }

  /** Sau khi lưu lịch: tải lại tổng quan (lịch hiệu lực của cơ sở vừa lưu đã đổi). Lỗi thì giữ bản cũ, không phá trạng thái đã lưu. */
  async function refreshOverviewAfterSave(view) {
    if (facilities.length < 2) return;
    const result = await fetchOverview();
    if (view !== viewToken || !savedData || result.failed) return;
    applyOverview(result);
    render();
  }

  /**
   * Đổi cơ sở bằng pill: tổng quan đã có sẵn nên KHÔNG gọi lại overview và KHÔNG xóa trắng trang; bảng cũ hơi mờ tới khi
   * lịch cơ sở mới về rồi đổi một lần. Lỗi (404, liên kết mất…) → quay về luồng tải đầy đủ để xử lý như cũ.
   */
  async function switchFacility(providerId) {
    if (!overviewReady()) { onFacilityChange(providerId); return; }
    pendingProviderId = providerId;
    const seq = switchSeq += 1;
    const view = viewToken;
    render();
    try {
      const data = await VetScheduleService.get(providerId);
      if (seq !== switchSeq || view !== viewToken) return;
      viewToken += 1; // yêu cầu lưu đang bay của cơ sở cũ trở thành "cũ"
      pendingProviderId = '';
      selectedProviderId = providerId;
      linkNotice = '';
      resetTransientState();
      savedData = data;
      seedDraft(data);
      render();
    } catch {
      if (seq !== switchSeq) return;
      pendingProviderId = '';
      onFacilityChange(providerId);
    }
  }

  function onFacilityChange(providerId) {
    pendingProviderId = '';
    selectedProviderId = providerId;
    linkNotice = '';
    loadAll();
  }

  async function refreshAbsencesOnly() {
    const fresh = await VetScheduleService.get(selectedProviderId);
    savedData.absences = fresh.absences || [];
    savedData.limits = fresh.limits || savedData.limits;
    render();
  }

  async function handleLinkGone(err) {
    linkNotice = (err && err.message) || 'Liên kết với cơ sở này không còn.';
    await loadAll();
  }

  function describeLocked(err) {
    const d = (err && err.data) || {};
    const list = Array.isArray(d.lockedBookings) ? d.lockedBookings : [];
    return { list, total: Number(d.lockedTotal) || list.length };
  }

  function describeAffected(err) {
    const d = (err && err.data) || {};
    const list = Array.isArray(d.affectedBookings) ? d.affectedBookings : [];
    return { list, total: Number(d.affectedTotal) || list.length };
  }

  async function handleSaveWeekly() {
    if (savingWeekly || !isWeeklyDirty() || !selectedProviderId || saveBlockedByOverlap()) return;
    const view = viewToken;
    weeklyErrors = {};
    conflicts = [];
    weeklyNotice = null;
    lockedCells = new Set();
    savingWeekly = true;
    let usedDialog = false;
    let savedOk = false;
    render();
    try {
      const body = draftCustom
        ? { providerId: selectedProviderId, custom: true, weekly: draftWeekly.map((w) => ({ weekday: w.weekday, slots: [...(w.slots || [])] })) }
        : { providerId: selectedProviderId, custom: false };
      let res;
      try {
        res = await VetScheduleService.update(body);
      } catch (err) {
        if (view !== viewToken) return;
        if (!(err && err.status === 409 && err.code === 'schedule_affected_confirm')) throw err;
        // Lịch ở xa (> số ngày báo trước) bị ảnh hưởng: hỏi xác nhận rồi gửi lại CÙNG dữ liệu.
        usedDialog = true;
        const { list, total } = describeAffected(err);
        const ok = await Dialog.confirm({
          title: 'Các lịch hẹn sẽ bị ảnh hưởng',
          text: 'Các lịch này vẫn thuộc về bạn. Bạn xác nhận đã (hoặc sẽ) báo cơ sở điều phối lại?',
          items: bookingLines(list),
          moreText: moreLine(total, list.length),
          confirmLabel: 'Vẫn lưu lịch',
          cancelLabel: 'Quay lại chỉnh',
          danger: true
        });
        if (view !== viewToken || !ok) return;
        res = await VetScheduleService.update({ ...body, confirmAffected: true });
      }
      if (view !== viewToken) return;
      savedData.custom = Boolean(res.custom);
      savedData.weekly = res.weekly || savedData.weekly;
      seedDraft(savedData);
      conflicts = res.conflictsWithFacility || [];
      const affected = typeof res.affectedTotal === 'number' ? res.affectedTotal : (Number(res.affectedBookings) || 0);
      weeklyNotice = affected > 0 ? { affectedBookings: affected } : null;
      savedOk = true;
      Toast.show({
        title: 'Đã lưu lịch làm việc',
        message: 'Lịch làm việc hằng tuần đã được cập nhật.' + (affected > 0 ? ` Có ${affected} lịch hẹn bị ảnh hưởng — cơ sở sẽ được nhắc điều phối lại.` : ''),
        type: 'success'
      });
    } catch (err) {
      if (view !== viewToken) return;
      if (err && err.status === 404) {
        savingWeekly = false;
        await handleLinkGone(err);
        return;
      }
      if (err && err.status === 409 && err.code === 'schedule_notice_7_days') {
        // Không lưu. Giữ nguyên lưới của bác sĩ để họ khôi phục các khung bị khóa.
        usedDialog = true;
        const { list, total } = describeLocked(err);
        markLockedCells(list);
        weeklyErrors = { _global: err.message };
        render();
        await Dialog.confirm({
          title: 'Chưa thể tắt các khung giờ này',
          text: err.message || 'Có lịch hẹn sắp tới nằm trong các khung giờ bạn định tắt.',
          items: bookingLines(list),
          moreText: moreLine(total, list.length),
          note: 'Hãy liên hệ cơ sở để điều phối lại các ca này trước.',
          confirmLabel: 'Đã hiểu',
          hideCancel: true
        });
      } else if (err && err.status === 409 && err.code === 'schedule_overlap') {
        // Không lưu: khung giờ trùng lịch hiệu lực của chính bác sĩ ở cơ sở khác (full_time hoặc shift).
        usedDialog = true;
        const found = err.data && Array.isArray(err.data.conflicts) ? err.data.conflicts : [];
        const total = Number(err.data && err.data.conflictTotal) || found.length;
        weeklyErrors = { _global: err.message };
        render();
        await Dialog.confirm({
          title: 'Trùng lịch với cơ sở khác',
          text: err.message || 'Khung giờ bạn chọn trùng với lịch làm việc của bạn ở cơ sở khác.',
          items: found.map((c) => `${c.label || `Ngày ${c.weekday}`} ${c.time} · ${c.providerName || 'cơ sở khác'}`),
          moreText: total > found.length ? `và còn ${total - found.length} ô khác` : undefined,
          note: 'Hãy tắt các khung đó ở cơ sở kia trước, hoặc bỏ chúng ở đây rồi lưu lại.',
          confirmLabel: 'Đã hiểu',
          hideCancel: true
        });
      } else if (err && err.status === 409 && err.code === 'work_mode_locked') {
        weeklyErrors = { _global: err.message };
      } else if (err && err.status === 422 && err.errors) {
        weeklyErrors = { ...err.errors, _global: err.message };
      } else {
        weeklyErrors = { _global: (err && err.message) || 'Không thể lưu lịch làm việc.' };
      }
    } finally {
      savingWeekly = false;
      if (view === viewToken && savedData) {
        render();
        if (usedDialog) focusSaveButton();
        if (savedOk) refreshOverviewAfterSave(view);
      }
    }
  }

  function buildAbsenceBody(form, scope) {
    const body = { mode: form.mode };
    if (scope === 'single') {
      body.from = form.date;
      body.to = form.date;
    } else {
      body.from = form.from;
      body.to = form.to;
    }
    if (form.mode === 'custom') body.slots = [...form.slots];
    const reason = String(form.reason || '').trim();
    if (reason) body.reason = reason;
    return body;
  }

  function noticeAfterWrite(res, toastTitle, toastMessage) {
    if (res && res.affectedBookings > 0) {
      affectedNotice = { affectedBookings: res.affectedBookings };
    } else {
      Toast.show({ title: toastTitle, message: toastMessage, type: 'success' });
    }
  }

  async function handleSubmitAdd() {
    if (addingAbsence) return;
    addErrors = {};
    affectedNotice = null;
    if (addForm.mode === 'custom' && !addForm.slots.length) {
      addErrors.slots = 'Chọn ít nhất một khung giờ, hoặc chọn Đóng cả ngày.';
      render();
      return;
    }
    addingAbsence = true;
    render();
    try {
      const res = await VetScheduleService.addAbsence(buildAbsenceBody(addForm, addForm.scope));
      addForm = createEmptyAddForm();
      addFormOpen = false;
      noticeAfterWrite(res, 'Đã thêm lịch vắng', 'Lịch vắng đã được lưu.');
      await refreshAbsencesOnly();
    } catch (err) {
      if (err && err.status === 422 && err.errors) {
        addErrors = { ...err.errors, _global: err.message };
      } else {
        addErrors = { _global: (err && err.message) || 'Không thể thêm lịch vắng.' };
      }
    } finally {
      addingAbsence = false;
      if (savedData) render();
    }
  }

  async function handleSaveEdit(id) {
    if (savingEditId || !editForm) return;
    editErrors = {};
    affectedNotice = null;
    if (editForm.mode === 'custom' && !editForm.slots.length) {
      editErrors.slots = 'Chọn ít nhất một khung giờ, hoặc chọn Đóng cả ngày.';
      render();
      return;
    }
    const body = buildAbsenceBody({ ...editForm, date: '' }, 'range');
    if (!body.reason) body.reason = '';
    savingEditId = id;
    render();
    try {
      const res = await VetScheduleService.updateAbsence(id, body);
      editingId = null;
      editForm = null;
      noticeAfterWrite(res, 'Đã cập nhật lịch vắng', 'Thay đổi đã được lưu.');
      await refreshAbsencesOnly();
    } catch (err) {
      if (err && err.status === 404) {
        Toast.show({ title: 'Không tìm thấy', message: err.message || 'Lịch vắng không còn tồn tại.', type: 'warning' });
        editingId = null;
        editForm = null;
        try { await refreshAbsencesOnly(); } catch { /* giữ nguyên màn hình */ }
      } else if (err && err.status === 422 && err.errors) {
        editErrors = { ...err.errors, _global: err.message };
      } else {
        editErrors = { _global: (err && err.message) || 'Không thể cập nhật lịch vắng.' };
      }
    } finally {
      savingEditId = null;
      if (savedData) render();
    }
  }

  async function handleDelete(id, rangeLabel) {
    const ok = await Dialog.confirm({
      title: 'Xóa lịch vắng',
      text: `Bạn có chắc muốn xóa lịch vắng ${rangeLabel || ''}? Khách có thể đặt lại các khung giờ này.`,
      confirmLabel: 'Xóa',
      cancelLabel: 'Hủy',
      danger: true
    });
    if (!ok) return;
    try {
      await VetScheduleService.removeAbsence(id);
      if (String(editingId) === String(id)) { editingId = null; editForm = null; }
      affectedNotice = null;
      Toast.show({ title: 'Đã xóa lịch vắng', message: 'Danh sách lịch vắng đã được cập nhật.', type: 'success' });
      await refreshAbsencesOnly();
    } catch (err) {
      if (err && err.status === 404) {
        Toast.show({ title: 'Không tìm thấy', message: err.message || 'Lịch vắng không còn tồn tại.', type: 'warning' });
        try { await refreshAbsencesOnly(); } catch { /* giữ nguyên màn hình */ }
      } else {
        Toast.show({ title: 'Lỗi xóa lịch vắng', message: (err && err.message) || 'Vui lòng thử lại.', type: 'danger' });
      }
    }
  }

  // ---------- Events ----------

  rootEl.addEventListener('change', (e) => {
    const t = e.target;
    if (!t) return;

    if (t.id === 'vsFacility') {
      onFacilityChange(t.value);
      return;
    }
    if (t.name === 'vetScheduleMode') {
      draftCustom = t.value === 'custom';
      weeklyErrors = {};
      render();
      return;
    }
    if (t.id === 'vsCopySource') { copySourceWeekday = Number(t.value) || 1; return; }
    if (t.dataset && t.dataset.action === 'toggle-slot') {
      const row = draftWeekly.find((w) => Number(w.weekday) === Number(t.dataset.weekday));
      if (!row) return;
      const slot = t.dataset.slot;
      // Cơ sở đã đóng giờ này: ô đã bị `disabled` ở HTML, chặn thêm ở đây để chắc chắn dù event vẫn lọt qua.
      if (t.checked && !facilityOpenSlots(row.weekday).has(slot)) { render(); return; }
      // Bật thêm một ô mà cơ sở khác đang trực → giữ nguyên trạng thái cũ + báo rõ (tắt thì luôn được, kể cả dữ liệu cũ đã trùng).
      if (t.checked && !(row.slots || []).includes(slot) && rejectIfHeld(heldByOthers(row.weekday, [slot]))) { render(); return; }
      row.slots = t.checked
        ? sortSlots([...row.slots, slot])
        : row.slots.filter((s) => s !== slot);
      if (t.checked) lockedCells.delete(cellKey(row.weekday, slot));
      render();
      return;
    }

    if (t.name === 'abScope') { addForm.scope = t.value; addErrors = {}; render(); return; }
    if (t.name === 'abMode') { addForm.mode = t.value; addErrors = {}; render(); return; }
    if (t.id === 'abDate') { addForm.date = t.value; render(); return; }
    if (t.id === 'abFrom') { addForm.from = t.value; render(); return; }
    if (t.id === 'abTo') { addForm.to = t.value; render(); return; }
    if (t.dataset && t.dataset.action === 'toggle-add-slot') {
      const slot = t.dataset.slot;
      addForm.slots = t.checked ? sortSlots([...addForm.slots, slot]) : addForm.slots.filter((s) => s !== slot);
      render();
      return;
    }

    if (!editForm) return;
    if (t.name === 'editAbMode') { editForm.mode = t.value; editErrors = {}; render(); return; }
    if (t.id === 'editAbFrom') { editForm.from = t.value; return; }
    if (t.id === 'editAbTo') { editForm.to = t.value; return; }
    if (t.dataset && t.dataset.action === 'toggle-edit-slot') {
      const slot = t.dataset.slot;
      editForm.slots = t.checked ? sortSlots([...editForm.slots, slot]) : editForm.slots.filter((s) => s !== slot);
      render();
    }
  });

  rootEl.addEventListener('input', (e) => {
    const t = e.target;
    if (!t) return;
    if (t.id === 'abReason') {
      addForm.reason = t.value;
      const countEl = document.getElementById('abReasonCount');
      if (countEl) countEl.textContent = `${addForm.reason.length}/${limitsOf().reasonMax || DEFAULT_LIMITS.reasonMax}`;
      return;
    }
    if (t.id === 'editAbReason' && editForm) editForm.reason = t.value;
  });

  rootEl.addEventListener('click', (e) => {
    const btn = e.target.closest && e.target.closest('[data-action]');
    if (!btn) return;
    const action = btn.dataset.action;

    if (action === 'apply-all') {
      const source = draftWeekly.find((w) => Number(w.weekday) === Number(copySourceWeekday));
      if (!source) return;
      // Chỉ áp những khung cơ sở đang MỞ ở từng ngày đích; khung cơ sở đóng không bao giờ được thêm.
      const perDay = draftWeekly.map((w) => ({ w, slots: source.slots.filter((x) => facilityOpenSlots(w.weekday).has(x)) }));
      const heldAll = perDay.flatMap(({ w, slots }) => heldByOthers(w.weekday, slots.filter((x) => !(w.slots || []).includes(x))));
      if (rejectIfHeld(heldAll)) return;
      draftWeekly = perDay.map(({ w, slots }) => ({ ...w, slots }));
      Toast.show({ title: 'Đã áp dụng vào bản nháp', message: 'Nhớ bấm Lưu lịch để áp dụng (khung cơ sở đóng đã được bỏ qua).', type: 'info' });
      render();
      return;
    }
    if (action === 'select-row') {
      const row = draftWeekly.find((w) => Number(w.weekday) === Number(btn.dataset.weekday));
      if (row) {
        const open = facilityOpenSlots(row.weekday);
        const slots = SLOT_TIMES.filter((x) => open.has(x));
        if (rejectIfHeld(heldByOthers(row.weekday, slots.filter((x) => !(row.slots || []).includes(x))))) return;
        row.slots = slots;
        render();
      }
      return;
    }
    if (action === 'select-morning' || action === 'select-afternoon') {
      const row = draftWeekly.find((w) => Number(w.weekday) === Number(btn.dataset.weekday));
      if (row) {
        const open = facilityOpenSlots(row.weekday);
        const add = TimeSlots.slotsOfPeriod(action === 'select-morning' ? 'morning' : 'afternoon').filter((x) => open.has(x));
        if (rejectIfHeld(heldByOthers(row.weekday, add.filter((x) => !(row.slots || []).includes(x))))) return;
        row.slots = sortSlots([...(row.slots || []), ...add]);
        render();
      }
      return;
    }
    if (action === 'clear-row') {
      const row = draftWeekly.find((w) => Number(w.weekday) === Number(btn.dataset.weekday));
      if (row) { row.slots = []; render(); }
      return;
    }
    if (action === 'pick-facility') {
      // Pill thay combobox khi đã có tổng quan; chưa có tổng quan thì combobox vẫn là đường đổi cơ sở (onFacilityChange).
      const id = btn.dataset.providerId;
      if (!id || (id === selectedProviderId && !pendingProviderId) || id === pendingProviderId) return;
      switchFacility(id);
      return;
    }
    if (action === 'dismiss-hint') { hintDismissed = true; render(); return; }
    if (action === 'reset-weekly') { seedDraft(savedData); lockedCells = new Set(); render(); return; }
    if (action === 'save-weekly') { handleSaveWeekly(); return; }
    if (action === 'dismiss-weekly-notice') { weeklyNotice = null; render(); return; }

    if (action === 'toggle-add-form') { addFormOpen = !addFormOpen; addErrors = {}; render(); return; }
    if (action === 'close-add-form') { addFormOpen = false; addErrors = {}; render(); return; }
    if (action === 'submit-absence') { handleSubmitAdd(); return; }
    if (action === 'dismiss-affected') { affectedNotice = null; render(); return; }

    if (action === 'edit-absence') {
      const item = (savedData.absences || []).find((a) => String(a.id) === String(btn.dataset.id));
      if (!item) return;
      const today = Fmt.todayIso();
      editingId = item.id;
      editForm = {
        from: item.from < today ? today : item.from,
        to: item.to,
        mode: item.mode === 'custom' ? 'custom' : 'closed',
        slots: [...(item.slots || [])],
        reason: item.reason || ''
      };
      editErrors = {};
      render();
      return;
    }
    if (action === 'cancel-edit-absence') { editingId = null; editForm = null; editErrors = {}; render(); return; }
    if (action === 'save-edit-absence') { handleSaveEdit(btn.dataset.id); return; }
    if (action === 'delete-absence') { handleDelete(btn.dataset.id, btn.dataset.range); }
  });

  if (refreshBtn) refreshBtn.addEventListener('click', loadAll);

  if (AuthService && typeof AuthService.currentUser === 'function') {
    const user = AuthService.currentUser();
    if (!user || user.role !== 'vet') return;
  }

  loadAll();
})();
