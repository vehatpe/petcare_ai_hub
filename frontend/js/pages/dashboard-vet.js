/**
 * PetCare AI Hub - Vet Dashboard Page
 * Số liệu thật từ GET /vet/overview. Mọi chuỗi vào innerHTML đều qua Fmt.esc.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'vet' || user.mustChangePassword) return;

  const esc = Fmt.esc;
  const container = document.getElementById('vetOverviewContainer');
  const lockBanner = document.getElementById('vetLockBanner');
  const subtitleEl = document.getElementById('vetDashSubtitle');

  const STATUS_LABEL = {
    pending: 'Chờ xác nhận',
    confirmed: 'Đã xác nhận',
    completed: 'Hoàn tất',
    cancelled: 'Đã hủy',
    no_show: 'Vắng mặt'
  };

  function stat(label, value, href) {
    const v = esc(String(value));
    const inner = href ? `<a href="${esc(href)}">${v}</a>` : v;
    return `<div><dt>${esc(label)}</dt><dd>${inner}</dd></div>`;
  }

  const ETA_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

  /** SLOT-C: "Khung 08:30 · thứ tự #2 · dự kiến ~08:45 (ước tính)"; chỉ hiện phần máy chủ có trả, chỉ cho lịch còn hiệu lực. */
  function slotLine(b) {
    if (!(b.status === 'pending' || b.status === 'confirmed')) return '';
    const parts = [`Khung ${esc(b.time)}`];
    if (Number.isInteger(b.queueOrder) && b.queueOrder > 0) parts.push(`thứ tự #${esc(String(b.queueOrder))}`);
    if (typeof b.etaTime === 'string' && ETA_RE.test(b.etaTime)) parts.push(`dự kiến ~${esc(b.etaTime)} (ước tính)`);
    return parts.length > 1 ? parts.join(' · ') : '';
  }

  const orderKey = (b) => (Number.isInteger(b.queueOrder) && b.queueOrder > 0 ? b.queueOrder : Number.MAX_SAFE_INTEGER);

  /** Cùng khung (cùng ngày + giờ, liền nhau) xếp theo `queueOrder`; giữa các khung giữ thứ tự máy chủ. */
  function sortWithinSlot(list) {
    const out = [];
    let i = 0;
    while (i < list.length) {
      let j = i + 1;
      while (j < list.length && list[j].date === list[i].date && list[j].time === list[i].time) j += 1;
      list.slice(i, j).map((b, k) => ({ b, k }))
        .sort((x, y) => orderKey(x.b) - orderKey(y.b) || x.k - y.k)
        .forEach((x) => out.push(x.b));
      i = j;
    }
    return out;
  }

  function renderUpcomingItem(b) {
    const species = b.petSpecies ? ` (${PetService.speciesLabel(b.petSpecies)})` : '';
    const statusText = STATUS_LABEL[b.status] || b.status;
    return `
      <li class="vet-booking-item">
        <div class="vet-booking-item-main">
          <div class="vet-booking-item-top">
            <span class="vet-booking-date">${esc(b.date)} · ${esc(b.time)}</span>
            <span class="badge">${esc(statusText)}</span>
          </div>
          ${slotLine(b) ? `<div class="vet-booking-pet">${slotLine(b)}</div>` : ''}
          <div class="vet-booking-service">${esc(b.serviceName)}</div>
          <div class="vet-booking-pet">${esc(b.petName)}${esc(species)}</div>
        </div>
        <div class="vet-booking-item-actions">
          <a class="btn btn-outline btn-sm" href="vet-booking.html?id=${encodeURIComponent(b.id)}">Mở hồ sơ khám</a>
        </div>
      </li>`;
  }

  const MAX_NAMES_IN_SUBTITLE = 2;

  /**
   * Nơi bác sĩ thật sự làm việc = `facilities` (liên kết active). `facility` chỉ là cơ sở chính và NULL với bác sĩ
   * độc lập, nên không dùng làm điều kiện. Payload kiểu cũ (chưa có `facilities`) suy ra từ `facility`.
   */
  function facilitiesOf(data) {
    const named = (f) => ({ name: String((f && f.name) || '').trim(), isActive: !f || f.isActive !== false });
    if (Array.isArray(data.facilities)) return data.facilities.map(named).filter((f) => f.name);
    return data.facility ? [named(data.facility)].filter((f) => f.name) : [];
  }

  function subtitleOf(vetName, facilities) {
    if (!facilities.length) {
      const none = 'Chưa liên kết cơ sở nào';
      return { text: vetName ? `${vetName} · ${none}` : none, title: '' };
    }
    const names = facilities.map((f) => f.name);
    const shown = names.slice(0, MAX_NAMES_IN_SUBTITLE).join(', ');
    const more = names.length > MAX_NAMES_IN_SUBTITLE ? ` +${names.length - MAX_NAMES_IN_SUBTITLE}` : '';
    const where = `Làm việc tại ${shown}${more}`;
    return { text: vetName ? `${vetName} · ${where}` : where, title: names.join(', ') };
  }

  function render(data) {
    const vetName = (data.vet && data.vet.name) || user.fullName || '';
    const facilities = facilitiesOf(data);
    const sub = subtitleOf(vetName, facilities);
    subtitleEl.textContent = sub.text;
    if (typeof subtitleEl.setAttribute === 'function') {
      if (sub.title) subtitleEl.setAttribute('title', sub.title);
      else if (typeof subtitleEl.removeAttribute === 'function') subtitleEl.removeAttribute('title');
    }

    // Khóa: cơ sở chính hoặc bất kỳ cơ sở đang liên kết bị khóa (payload cũ chỉ có `facility`).
    const lockedNames = facilities.filter((f) => !f.isActive).map((f) => f.name);
    const primaryLocked = Boolean(data.facility && data.facility.isActive === false);
    if (primaryLocked && data.facility.name && !lockedNames.includes(data.facility.name)) lockedNames.push(data.facility.name);
    if (lockedNames.length || primaryLocked) {
      const which = lockedNames.length ? ` (${lockedNames.map((n) => esc(n)).join(', ')})` : '';
      lockBanner.innerHTML = `<strong>Cơ sở đang bị khóa${which}.</strong> Bạn chỉ có quyền xem dữ liệu; các thao tác ghi bệnh án tại cơ sở đó tạm thời bị chặn.`;
      lockBanner.hidden = false;
    } else {
      lockBanner.innerHTML = '';
      lockBanner.hidden = true;
    }

    const today = data.today;
    const b = data.bookings || {};
    const t = b.today || {};
    const rec = data.records || {};
    const needsRecord = Number(b.needsRecord || 0);
    const upcoming = sortWithinSlot(Array.isArray(data.upcoming) ? data.upcoming : []);
    const todayLink = `vet-bookings.html?date=${today}`;

    // Nhắc liên kết CHỈ khi thật sự chưa có liên kết active nào.
    const noFacilityNote = facilities.length
      ? ''
      : `<div class="form-alert form-alert-info" role="status">Bạn chưa có cơ sở nào đang hoạt động. <a href="vet-facilities.html">Gửi yêu cầu liên kết</a> để nhận lịch khám.</div>`;
    const pendingLinks = Number(data.pendingLinkCount) || 0;
    const pendingLinkNote = pendingLinks > 0
      ? `<div class="form-alert form-alert-info" role="status">Có ${esc(String(pendingLinks))} yêu cầu liên kết đang chờ cơ sở duyệt. <a href="vet-facilities.html">Xem yêu cầu</a></div>`
      : '';
    // Hơn 2 cơ sở: tiêu đề phụ đã rút gọn, nên liệt kê đầy đủ ở đây (không chỉ dựa vào `title`).
    const allFacilitiesNote = facilities.length > MAX_NAMES_IN_SUBTITLE
      ? `<div class="form-alert form-alert-info" role="status">Bạn đang làm việc tại ${esc(String(facilities.length))} cơ sở:<ul class="vdash-facility-list">${facilities.map((f) => `<li>${esc(f.name)}</li>`).join('')}</ul></div>`
      : '';

    container.innerHTML = `
      ${noFacilityNote}
      ${pendingLinkNote}
      ${allFacilitiesNote}
      <div class="admin-overview-grid">
        <section class="dash-section admin-stat-card" aria-labelledby="vdTodayHeading">
          <div class="dash-section-head">
            <h2 id="vdTodayHeading">Hôm nay</h2>
            <a href="${esc(todayLink)}" class="btn btn-outline btn-sm">Xem lịch hôm nay</a>
          </div>
          ${Number(t.total || 0) === 0
            ? '<p class="admin-empty-note">Hôm nay chưa có lịch khám nào.</p>'
            : `<dl class="admin-stat-dl">
                ${stat('Chờ xác nhận', t.pending || 0, `${todayLink}&status=pending`)}
                ${stat('Đã xác nhận', t.confirmed || 0, `${todayLink}&status=confirmed`)}
                ${stat('Hoàn tất', t.completed || 0)}
                ${stat('Đã hủy', t.cancelled || 0)}
                ${stat('Vắng mặt', t.no_show || 0)}
                ${stat('Tổng', t.total || 0)}
              </dl>`}
        </section>

        <section class="dash-section admin-stat-card" aria-labelledby="vdUpcomingHeading">
          <div class="dash-section-head">
            <h2 id="vdUpcomingHeading">Sắp tới</h2>
            <a href="vet-bookings.html" class="btn btn-outline btn-sm">Tất cả lịch khám</a>
          </div>
          <dl class="admin-stat-dl">
            ${stat('Lịch 7 ngày tới', b.upcoming7Days || 0)}
          </dl>
        </section>

        <section class="dash-section admin-stat-card" aria-labelledby="vdNeedsRecordHeading">
          <div class="dash-section-head">
            <h2 id="vdNeedsRecordHeading">Cần ghi bệnh án</h2>
            ${needsRecord > 0
              ? `<a href="vet-bookings.html?record=needed" class="btn btn-primary btn-sm">Ghi bệnh án</a>`
              : ''}
          </div>
          ${needsRecord === 0
            ? '<p class="admin-empty-note">Không có hồ sơ nào đang chờ</p>'
            : `<dl class="admin-stat-dl">
                ${stat('Hồ sơ chờ ghi', needsRecord, 'vet-bookings.html?record=needed')}
              </dl>`}
          <dl class="admin-stat-dl">
            ${stat('Chờ hoàn tất', Number(data.awaitingClose || 0), 'vet-bookings.html?awaitingClose=1')}
          </dl>
        </section>

        <section class="dash-section admin-stat-card" aria-labelledby="vdRecordsHeading">
          <div class="dash-section-head"><h2 id="vdRecordsHeading">Bệnh án đã ghi</h2></div>
          <dl class="admin-stat-dl">
            ${stat('Tổng số bệnh án', rec.total || 0)}
            ${stat('30 ngày qua', rec.last30Days || 0)}
          </dl>
        </section>
      </div>

      <section class="dash-section" aria-labelledby="vdUpcomingListHeading">
        <div class="dash-section-head">
          <h2 id="vdUpcomingListHeading">Lịch khám sắp tới</h2>
          <a href="vet-bookings.html?view=upcoming" class="btn btn-outline btn-sm">Xem danh sách</a>
        </div>
        ${upcoming.length === 0
          ? '<p class="admin-empty-note">Chưa có lịch khám sắp tới.</p>'
          : `<ul class="booking-list">${upcoming.map(renderUpcomingItem).join('')}</ul>`}
      </section>`;
  }

  Panel.load(container, () => VetDashboardService.overview(), render);
});
