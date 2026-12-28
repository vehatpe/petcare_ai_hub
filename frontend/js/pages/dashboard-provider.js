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
  const revenueContainer = document.getElementById('providerRevenueContainer');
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

    const isNonClinic = user.orgType === 'spa' || user.orgType === 'hotel';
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
        ${!isNonClinic && Number(data.needsReassignCount || 0) > 0 ? `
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
            <h2 id="pdTeamHeading">${isNonClinic ? 'Dịch vụ' : 'Bác sĩ &amp; dịch vụ'}</h2>
            ${isNonClinic
              ? '<a href="provider-services.html" class="btn btn-outline btn-sm">Quản lý dịch vụ</a>'
              : '<a href="provider-vet-links.html" class="btn btn-outline btn-sm">Liên kết bác sĩ</a>'}
          </div>
          <dl class="admin-stat-dl">
            ${isNonClinic ? '' : `${stat('Bác sĩ đang hoạt động', vets.active || 0)}${stat('Bác sĩ bị khóa', vets.disabled || 0)}`}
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

  /* ---------- Biểu đồ cột doanh thu (theo ngày / tháng / quý) ---------- */
  if (revenueContainer) {
    const nowDate = new Date();
    const revState = {
      period: 'day',
      year: nowDate.getFullYear(),
      month: nowDate.getMonth() + 1
    };

    const PERIOD_LABELS = {
      day: 'Theo ngày',
      month: 'Theo tháng',
      quarter: 'Theo quý'
    };

    function shortVnd(amount) {
      const n = Number(amount || 0);
      if (n >= 1000000000) return `${(n / 1000000000).toFixed(n % 1000000000 === 0 ? 0 : 1).replace('.', ',')} tỷ`;
      if (n >= 1000000) return `${(n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1).replace('.', ',')} tr`;
      if (n >= 1000) return `${Math.round(n / 1000)}k`;
      return String(n);
    }

    function niceMax(maxVal) {
      if (!(maxVal > 0)) return 100000;
      const exp = Math.pow(10, Math.floor(Math.log10(maxVal)));
      const norm = maxVal / exp;
      let step = 1;
      if (norm <= 1) step = 1;
      else if (norm <= 2) step = 2;
      else if (norm <= 5) step = 5;
      else step = 10;
      return step * exp;
    }

    function renderBarChart(rev) {
      const buckets = Array.isArray(rev.buckets) ? rev.buckets : [];
      if (!buckets.length) {
        return '<p class="admin-empty-note">Chưa có dữ liệu doanh thu.</p>';
      }
      const W = 760;
      const H = 280;
      const L = 66;
      const R = 18;
      const T = 26;
      const B = 42;
      const plotW = W - L - R;
      const plotH = H - T - B;
      const maxRaw = Math.max(0, ...buckets.map((b) => Number(b.revenueVnd || 0)));
      const maxY = niceMax(maxRaw);
      const yPos = (val) => T + plotH - (val / maxY) * plotH;
      const ticks = [0, maxY * 0.25, maxY * 0.5, maxY * 0.75, maxY];

      const slotW = plotW / buckets.length;
      const barW = Math.max(6, Math.min(48, slotW * (buckets.length > 15 ? 0.68 : 0.56)));
      const showAllX = buckets.length <= 12;
      const showValTop = buckets.length <= 12;

      const gridSvg = ticks.map((v) => {
        const y = yPos(v).toFixed(1);
        return `<line class="rev-grid" x1="${L}" x2="${W - R}" y1="${y}" y2="${y}"/><text class="rev-tick" x="${L - 10}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end">${esc(shortVnd(v))}</text>`;
      }).join('');

      const barsSvg = buckets.map((b, i) => {
        const val = Number(b.revenueVnd || 0);
        const cx = L + slotW * i + slotW / 2;
        const bx = cx - barW / 2;
        const bh = val > 0 ? Math.max(3, (val / maxY) * plotH) : 0;
        const by = T + plotH - bh;
        const tip = `${b.fullLabel}: ${Fmt.vnd(val)} (${b.completedCount} lịch hoàn tất)`;
        const showX = showAllX || i === 0 || i === buckets.length - 1 || (i + 1) % 2 === 1;
        const barEl = val > 0
          ? `<rect class="rev-bar" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4"><title>${esc(tip)}</title></rect>`
          : `<rect class="rev-bar-zero" x="${bx.toFixed(1)}" y="${(T + plotH - 2).toFixed(1)}" width="${barW.toFixed(1)}" height="2" rx="1"><title>${esc(tip)}</title></rect>`;
        const valEl = (showValTop && val > 0)
          ? `<text class="rev-val" x="${cx.toFixed(1)}" y="${Math.max(T - 6, by - 6).toFixed(1)}" text-anchor="middle">${esc(shortVnd(val))}</text>`
          : '';
        const xEl = showX
          ? `<text class="rev-tick" x="${cx.toFixed(1)}" y="${H - 14}" text-anchor="middle">${esc(b.label)}</text>`
          : '';
        return `${barEl}${valEl}${xEl}`;
      }).join('');

      const periodLabel = rev.period === 'day'
        ? `tháng ${rev.month}/${rev.year}`
        : (rev.period === 'month' ? `các tháng năm ${rev.year}` : `các quý năm ${rev.year}`);

      return `
        <div class="rev-chart-wrap">
          <svg class="rev-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Biểu đồ cột doanh thu ${esc(periodLabel)}, tổng ${esc(Fmt.vnd(rev.totalRevenueVnd || 0))}">
            ${gridSvg}
            ${barsSvg}
          </svg>
        </div>
        ${maxRaw === 0 ? '<p class="admin-empty-note rev-empty-hint">Chưa có lịch hẹn hoàn tất trong kỳ đang chọn.</p>' : ''}`;
    }

    function renderRevenue(rev) {
      revState.period = rev.period || revState.period;
      revState.year = Number(rev.year || revState.year);
      if (rev.month) revState.month = Number(rev.month);

      const baseYear = nowDate.getFullYear();
      const years = [];
      for (let y = baseYear - 3; y <= baseYear + 1; y += 1) years.push(y);
      if (!years.includes(revState.year)) years.push(revState.year);
      years.sort((a, b) => b - a);

      const periodBtns = ['day', 'month', 'quarter'].map((p) => {
        const active = revState.period === p;
        return `<button type="button" class="btn btn-sm rev-period-btn${active ? ' btn-primary is-active' : ' btn-outline'}" data-rev-period="${p}" aria-pressed="${active ? 'true' : 'false'}">${esc(PERIOD_LABELS[p])}</button>`;
      }).join('');

      const yearOptions = years.map((y) => `<option value="${y}"${y === revState.year ? ' selected' : ''}>Năm ${y}</option>`).join('');
      const monthOptions = Array.from({ length: 12 }, (_, idx) => {
        const m = idx + 1;
        return `<option value="${m}"${m === revState.month ? ' selected' : ''}>Tháng ${m}</option>`;
      }).join('');

      const periodHeading = revState.period === 'day'
        ? `Tháng ${revState.month}/${revState.year}`
        : `Năm ${revState.year}`;

      revenueContainer.innerHTML = `
        <section class="dash-section admin-stat-card rev-section" aria-labelledby="pdRevenueHeading">
          <div class="dash-section-head rev-head">
            <div>
              <h2 id="pdRevenueHeading">Doanh thu dịch vụ hoàn tất</h2>
              <p class="pet-summary">Thống kê theo các lịch hẹn ở trạng thái hoàn tất (${esc(periodHeading)})</p>
            </div>
            <div class="rev-controls">
              <div class="rev-period-group" role="group" aria-label="Chọn kỳ thống kê">${periodBtns}</div>
              <label class="sr-only" for="revYearSelect">Chọn năm</label>
              <select id="revYearSelect" class="form-control rev-select" aria-label="Chọn năm">${yearOptions}</select>
              ${revState.period === 'day' ? `<label class="sr-only" for="revMonthSelect">Chọn tháng</label><select id="revMonthSelect" class="form-control rev-select" aria-label="Chọn tháng">${monthOptions}</select>` : ''}
            </div>
          </div>

          <div class="rev-summary-grid">
            <div class="rev-kpi">
              <span class="rev-kpi-label">Doanh thu kỳ đang chọn</span>
              <strong class="rev-kpi-value" id="revPeriodTotal">${esc(Fmt.vnd(rev.totalRevenueVnd || 0))}</strong>
              <span class="rev-kpi-sub">${esc(String(rev.completedCount || 0))} lịch hoàn tất</span>
            </div>
            <div class="rev-kpi">
              <span class="rev-kpi-label">Tiền thực thu trong kỳ</span>
              <strong class="rev-kpi-value">${esc(Fmt.vnd(rev.collectedVnd || 0))}</strong>
              <span class="rev-kpi-sub">Theo ngày nhận tiền, đã trừ hoàn</span>
            </div>
            <div class="rev-kpi">
              <span class="rev-kpi-label">Còn phải thu trong kỳ</span>
              <strong class="rev-kpi-value">${esc(Fmt.vnd(rev.outstandingVnd || 0))}</strong>
              <span class="rev-kpi-sub"><a href="provider-bookings.html?unpaid=1">Xem lịch chưa thu đủ</a></span>
            </div>
            <div class="rev-kpi">
              <span class="rev-kpi-label">Tổng doanh thu tích lũy</span>
              <strong class="rev-kpi-value" id="revAllTimeTotal">${esc(Fmt.vnd(rev.allTimeRevenueVnd || 0))}</strong>
              <span class="rev-kpi-sub">${esc(String(rev.allTimeCompletedCount || 0))} lịch hoàn tất · thực thu ${esc(Fmt.vnd(rev.allTimeCollectedVnd || 0))} · còn thu ${esc(Fmt.vnd(rev.allTimeOutstandingVnd || 0))}</span>
            </div>
          </div>

          ${renderBarChart(rev)}
        </section>
        <div id="revSettlements"></div>`;

      if (rev.range) window.BookingDocs?.mountSettlements?.(revenueContainer.querySelector('#revSettlements'), rev.range);

      revenueContainer.querySelectorAll('[data-rev-period]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const next = btn.getAttribute('data-rev-period');
          if (!next || next === revState.period) return;
          revState.period = next;
          loadRevenue();
        });
      });
      const yearEl = revenueContainer.querySelector('#revYearSelect');
      if (yearEl) {
        yearEl.addEventListener('change', () => {
          revState.year = Number(yearEl.value);
          loadRevenue();
        });
      }
      const monthEl = revenueContainer.querySelector('#revMonthSelect');
      if (monthEl) {
        monthEl.addEventListener('change', () => {
          revState.month = Number(monthEl.value);
          loadRevenue();
        });
      }
    }

    function loadRevenue() {
      return Panel.load(
        revenueContainer,
        () => ProviderDashboardService.revenue(revState),
        renderRevenue,
        { loading: 'Đang tải biểu đồ doanh thu…' }
      );
    }

    loadRevenue();
  }
});
