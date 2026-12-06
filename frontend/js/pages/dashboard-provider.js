/**
 * PetCare AI Hub - Provider Dashboard Page
 * Số liệu thật từ GET /provider/overview. Mọi chuỗi vào innerHTML đều qua Fmt.esc;
 * tên cơ sở đưa vào textContent.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'provider') return;

  const esc = Fmt.esc;
  const container = document.getElementById('providerOverviewContainer');
  const lockBanner = document.getElementById('providerLockBanner');
  const facilityName = document.getElementById('dashFacilityName');

  const MISSING_LABEL = {
    address: 'Địa chỉ',
    phone: 'SĐT cơ sở',
    description: 'Mô tả cơ sở',
    licenseNo: 'Số giấy phép hành nghề',
    taxCode: 'Mã số thuế',
    licenseDocument: 'Tệp giấy phép'
  };

  function addDays(ymd, delta) {
    const d = new Date(Date.parse(`${ymd}T00:00:00Z`) + delta * 86400000);
    return d.toISOString().slice(0, 10);
  }

  function stat(label, value, href) {
    const v = esc(String(value));
    const inner = href ? `<a href="${esc(href)}">${v}</a>` : v;
    return `<div><dt>${esc(label)}</dt><dd>${inner}</dd></div>`;
  }

  function renderProfileCard(profile) {
    const missing = (profile && profile.missing) || [];
    if (!missing.length) {
      return `
        <section class="dash-section admin-stat-card" aria-labelledby="pdProfileHeading">
          <div class="dash-section-head"><h2 id="pdProfileHeading">Hồ sơ cơ sở</h2></div>
          <p class="admin-empty-note">Hồ sơ cơ sở đã đầy đủ.</p>
        </section>`;
    }
    const items = missing.map((k) => `<li>${esc(MISSING_LABEL[k] || k)}</li>`).join('');
    return `
      <section class="dash-section admin-stat-card" aria-labelledby="pdProfileHeading">
        <div class="dash-section-head">
          <h2 id="pdProfileHeading">Hồ sơ cơ sở</h2>
          <a href="provider-profile.html" class="btn btn-primary btn-sm">Bổ sung hồ sơ</a>
        </div>
        <p>Còn thiếu ${esc(String(missing.length))} mục:</p>
        <ul>${items}</ul>
      </section>`;
  }

  function render(data) {
    const f = data.facility || {};
    const b = data.bookings || {};
    const t = b.today || {};
    const vets = data.vets || {};
    const services = data.services || {};
    const today = data.today;

    facilityName.textContent = f.name || '';
    if (f.isActive === false) {
      lockBanner.innerHTML = '<strong>Cơ sở đang bị khóa.</strong> Bạn chỉ có quyền chỉ đọc dữ liệu; mọi thao tác ghi tạm thời bị chặn cho tới khi quản trị viên mở khóa.';
      lockBanner.hidden = false;
    } else {
      lockBanner.innerHTML = '';
      lockBanner.hidden = true;
    }

    const overdue = Number(b.pendingBeforeToday || 0);
    const overdueCard = overdue > 0
      ? `
        <section class="dash-section admin-stat-card" aria-labelledby="pdOverdueHeading">
          <div class="dash-section-head">
            <h2 id="pdOverdueHeading">Lịch chờ xác nhận quá hạn</h2>
            <a href="provider-bookings.html?status=pending&amp;to=${esc(addDays(today, -1))}" class="btn btn-primary btn-sm">Xử lý ngay (${esc(String(overdue))})</a>
          </div>
          <p>Có ${esc(String(overdue))} lịch hẹn đã quá hạn nhưng chưa được xác nhận hoặc từ chối.</p>
        </section>`
      : '';

    const todayLink = `provider-bookings.html?date=${today}`;
    container.innerHTML = `
      <div class="admin-overview-grid">
        <section class="dash-section admin-stat-card" aria-labelledby="pdTodayHeading">
          <div class="dash-section-head">
            <h2 id="pdTodayHeading">Lịch hôm nay</h2>
            <a href="${esc(todayLink)}" class="btn btn-outline btn-sm">Xem lịch hôm nay</a>
          </div>
          ${Number(t.total || 0) === 0
            ? '<p class="admin-empty-note">Hôm nay chưa có lịch hẹn nào.</p>'
            : `<dl class="admin-stat-dl">
                ${stat('Chờ xác nhận', t.pending || 0, `${todayLink}&status=pending`)}
                ${stat('Đã xác nhận', t.confirmed || 0, `${todayLink}&status=confirmed`)}
                ${stat('Hoàn tất', t.completed || 0)}
                ${stat('Đã hủy', t.cancelled || 0)}
                ${stat('Vắng mặt', t.no_show || 0)}
                ${stat('Tổng', t.total || 0)}
              </dl>`}
        </section>

        <section class="dash-section admin-stat-card" aria-labelledby="pdUpcomingHeading">
          <div class="dash-section-head"><h2 id="pdUpcomingHeading">Sắp tới</h2></div>
          <dl class="admin-stat-dl">
            ${stat('Chờ xác nhận từ hôm nay', b.pendingFromToday || 0, `provider-bookings.html?status=pending&from=${today}`)}
            ${stat('Lịch 7 ngày tới', b.upcoming7Days || 0)}
            ${stat('Chờ hoàn tất', Number(data.awaitingClose || 0), 'provider-bookings.html?awaitingClose=1')}
          </dl>
        </section>

        ${overdueCard}
        ${Number(data.needsReassignCount || 0) > 0 ? `
        <section class="dash-section admin-stat-card admin-stat-card--alert reas-alert-card" aria-labelledby="pdReassignHeading">
          <div class="dash-section-head">
            <h2 id="pdReassignHeading">Cần điều phối lại bác sĩ</h2>
            <a href="provider-bookings.html?needsReassign=1" class="btn btn-outline btn-sm">Xem lịch</a>
          </div>
          <dl class="admin-stat-dl">
            ${stat('Lịch có bác sĩ báo vắng', Number(data.needsReassignCount || 0), 'provider-bookings.html?needsReassign=1')}
          </dl>
        </section>` : ''}

        <section class="dash-section admin-stat-card" aria-labelledby="pdTeamHeading">
          <div class="dash-section-head">
            <h2 id="pdTeamHeading">Bác sĩ &amp; dịch vụ</h2>
            <a href="provider-vet-links.html" class="btn btn-outline btn-sm">Liên kết bác sĩ</a>
          </div>
          <dl class="admin-stat-dl">
            ${stat('Bác sĩ đang hoạt động', vets.active || 0)}
            ${stat('Bác sĩ bị khóa', vets.disabled || 0)}
            ${stat('Dịch vụ đang bán', services.active || 0, 'provider-services.html')}
            ${stat('Dịch vụ đang ẩn', services.inactive || 0)}
          </dl>
        </section>

        ${renderProfileCard(data.profile)}
      </div>`;
  }

  Panel.load(container, () => ProviderDashboardService.overview(), render, {
    loading: 'Đang tải tổng quan cơ sở…'
  });
});
