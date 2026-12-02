/**
 * PetCare AI Hub - Landing page
 *  - Profile card: guests see the empty structure (labelled); a signed-in owner with pets sees the
 *    first pet with real weight / vaccine summary / next booking from the API.
 *  - Services ledger: first rows of /api/v1/services.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const esc = Fmt.esc;
  const AUTH_REASON = 'Đặt lịch gắn với hồ sơ thú cưng của bạn nên cần có tài khoản. Đăng ký miễn phí chỉ mất một phút.';
  const PET_STORAGE_KEY = 'petcare_landing_pet_id';
  const $ = (id) => document.getElementById(id);

  let renderVersion = 0;
  let petSwitchVersion = 0;
  let pcardPhotoFallbackBound = false;
  let activePets = [];
  let activePetIndex = 0;
  let activeFirstName = '';

  function readStoredPetId() {
    try {
      return window.sessionStorage ? window.sessionStorage.getItem(PET_STORAGE_KEY) : null;
    } catch (_) {
      return null;
    }
  }

  function writeStoredPetId(id) {
    try {
      if (window.sessionStorage && id != null) {
        window.sessionStorage.setItem(PET_STORAGE_KEY, String(id));
      }
    } catch (_) {
      // Ignore storage errors (e.g. private browsing)
    }
  }

  async function renderSelectedPet() {
    if (!activePets.length) return;
    const pet = activePets[activePetIndex] || activePets[0];
    const thisRender = renderVersion;
    const thisSwitch = ++petSwitchVersion;
    writeStoredPetId(pet.id);

    $('heroTitle').textContent = `Xin chào, ${activeFirstName}.`;
    $('heroSub').textContent = `Hồ sơ của bé ${pet.name} và các dịch vụ thú y sẵn sàng hỗ trợ bạn.`;
    $('heroActions').innerHTML = `
      <a href="pages/booking.html?pet=${encodeURIComponent(pet.id)}" class="btn btn-primary btn-lg" id="heroPrimaryBtn">Đặt lịch cho ${esc(pet.name)}</a>
      <a href="pages/health-records.html?petId=${encodeURIComponent(pet.id)}" class="btn btn-outline btn-lg" id="heroSecondaryBtn">Mở sổ sức khỏe</a>`;

    const avatarHtml = pet.photo
      ? `<img src="${esc(pet.photo)}" alt="">`
      : esc(pet.name.charAt(0).toUpperCase());

    const showNav = activePets.length >= 2;
    const navHiddenAttr = showNav ? '' : ' hidden';
    const navCountText = `${activePetIndex + 1} / ${activePets.length}`;

    $('pcardContent').innerHTML = `
      <div class="pcard-top">
        <p class="pcard-tag" id="pcardTag">Hồ sơ của bạn</p>
        <div class="pcard-nav" id="pcardNav"${navHiddenAttr}>
          <button type="button" class="pcard-nav-btn" data-action="prev-pet" aria-label="Thú cưng trước">‹</button>
          <span class="pcard-nav-count" id="pcardNavCount">${esc(navCountText)}</span>
          <button type="button" class="pcard-nav-btn" data-action="next-pet" aria-label="Thú cưng tiếp theo">›</button>
        </div>
      </div>
      <div class="pcard-head">
        <div class="pet-avatar" id="pcardAvatar" data-pet-initial="${esc(pet.name.charAt(0).toUpperCase())}" aria-hidden="true">${avatarHtml}</div>
        <div>
          <h2 class="pcard-name" id="pcardName">${esc(pet.name)}</h2>
          <p class="pcard-specs" id="pcardSpecs">${esc(PetService.summary(pet))}</p>
        </div>
      </div>
      <dl class="pcard-facts" id="pcardFacts">
        <div><dt>Cân nặng gần nhất</dt><dd id="pcardWeight">${pet.weightKg ? esc(Fmt.kg(pet.weightKg)) : 'Chưa có'}</dd></div>
        <div><dt>Tiêm chủng</dt><dd id="pcardVax">Đang tải…</dd></div>
        <div><dt>Lịch hẹn sắp tới</dt><dd id="pcardBooking">Đang tải…</dd></div>
      </dl>
      <a href="pages/health-records.html?petId=${encodeURIComponent(pet.id)}" class="btn btn-secondary btn-sm" id="pcardCta">Mở sổ sức khỏe</a>`;

    const pcard = $('pcardContent');
    if (pcard && !pcardPhotoFallbackBound) {
      pcardPhotoFallbackBound = true;
      pcard.addEventListener('error', (e) => {
        const img = e.target;
        if (!img || img.tagName !== 'IMG') return;
        const box = img.closest('.pet-avatar');
        if (box) box.textContent = box.getAttribute('data-pet-initial') || '?';
      }, true);
    }

    try {
      const [health, bookings] = await Promise.all([
        HealthService.get(pet.id),
        BookingService.list({ scope: 'upcoming', petId: pet.id, limit: 1 })
      ]);
      if (thisRender !== renderVersion || thisSwitch !== petSwitchVersion) return;
      const v = health.vaccineSummary;
      const vaxEl = $('pcardVax');
      if (vaxEl) {
        vaxEl.textContent = !v.total ? 'Chưa ghi nhận mũi tiêm nào'
          : v.overdue ? `${v.overdue} quá hạn · ${v.upToDate}/${v.total} còn hạn`
          : v.dueSoon ? `${v.dueSoon} sắp đến hạn · ${v.upToDate}/${v.total} còn hạn`
          : `${v.upToDate}/${v.total} loại còn hạn hoặc đã ghi nhận`;
      }
      const next = (bookings.items && bookings.items[0]) || null;
      const bookEl = $('pcardBooking');
      if (bookEl) {
        bookEl.textContent = next ? `${next.serviceName}, ${Fmt.dateShort(next.date)} ${next.time}` : 'Chưa có';
      }
    } catch (_) {
      if (thisRender !== renderVersion || thisSwitch !== petSwitchVersion) return;
      const vaxEl = $('pcardVax');
      const bookEl = $('pcardBooking');
      if (vaxEl) vaxEl.textContent = 'Chưa tải được';
      if (bookEl) bookEl.textContent = 'Chưa tải được';
    }
  }

  async function renderForAuth() {
    const thisVersion = ++renderVersion;
    const user = AuthService.currentUser();

    // 1. Guest state
    if (!user) {
      activePets = [];
      activePetIndex = 0;
      ++petSwitchVersion;
      document.documentElement.dataset.authReady = '1';
      $('heroTitle').textContent = 'Hồ sơ sức khỏe, lịch hẹn và Trợ lý AI cho từng bé.';
      $('heroSub').textContent = 'Lưu cân nặng, mũi tiêm và bệnh án của thú cưng ở một nơi. Đặt lịch với cơ sở thú y trong bốn bước và hỏi Trợ lý AI khi cần tham khảo.';
      $('heroActions').innerHTML = `
        <a href="pages/pet-profile.html" class="btn btn-primary btn-lg" id="heroPrimaryBtn" data-auth-required="Hồ sơ thú cưng gắn với tài khoản của bạn nên cần đăng nhập. Đăng ký miễn phí chỉ mất một phút.">Tạo hồ sơ cho bé</a>
        <a href="pages/services.html" class="btn btn-outline btn-lg" id="heroSecondaryBtn">Xem dịch vụ</a>`;

      $('pcardContent').innerHTML = `
        <p class="pcard-tag" id="pcardTag">Cấu trúc hồ sơ, chưa có dữ liệu</p>
        <div class="pcard-head">
          <div class="pet-avatar" id="pcardAvatar" aria-hidden="true">?</div>
          <div>
            <h2 class="pcard-name" id="pcardName">Tên thú cưng</h2>
            <p class="pcard-specs" id="pcardSpecs">Loài · giống · tuổi</p>
          </div>
        </div>
        <dl class="pcard-facts" id="pcardFacts">
          <div><dt>Cân nặng gần nhất</dt><dd id="pcardWeight">Chưa có</dd></div>
          <div><dt>Tiêm chủng</dt><dd id="pcardVax">Chưa có dữ liệu</dd></div>
          <div><dt>Lịch hẹn sắp tới</dt><dd id="pcardBooking">Chưa có</dd></div>
        </dl>
        <a href="pages/pet-profile.html" class="btn btn-secondary btn-sm" id="pcardCta" data-auth-required="Hồ sơ thú cưng gắn với tài khoản của bạn nên cần đăng nhập. Đăng ký miễn phí chỉ mất một phút.">Tạo hồ sơ cho bé</a>`;

      $('ctaBannerTitle').textContent = 'Bắt đầu với hồ sơ của bé.';
      $('ctaBannerSub').textContent = 'Đăng ký miễn phí, khai báo thú cưng và bạn có thể đặt lịch hoặc hỏi Trợ lý AI ngay.';
      $('ctaBannerActions').innerHTML = `
        <a href="pages/register.html" class="btn btn-primary btn-lg">Tạo tài khoản</a>
        <a href="pages/login.html" class="btn btn-outline-white btn-lg">Đăng nhập</a>`;
      return;
    }

    // 2. Non-customer roles: provider / vet / admin
    if (user.role !== 'customer') {
      activePets = [];
      activePetIndex = 0;
      ++petSwitchVersion;
      document.documentElement.dataset.authReady = '1';
      const ROLE_LABEL = (window.HeaderLabels && window.HeaderLabels.ROLE_LABEL) || {};
      const ROLE_DESC = {
        admin: 'Theo dõi đối tác, tài khoản và kho tri thức.',
        provider: 'Theo dõi lịch hẹn, bác sĩ và dịch vụ của cơ sở.',
        vet: 'Theo dõi lịch khám được phân công và bệnh án cần ghi.',
      };
      const roleLabel = ROLE_LABEL[user.role] || 'Bảng điều khiển';
      const roleDesc = ROLE_DESC[user.role] || 'Theo dõi công việc của bạn trên hệ thống.';

      const firstName = Fmt.firstName(user.fullName);
      $('heroTitle').textContent = `Xin chào, ${firstName}.`;
      $('heroSub').textContent = roleDesc;

      let roleSpecificLink = '';
      let pcardActionLink = '';
      if (user.role === 'admin') {
        roleSpecificLink = `
          <a href="pages/admin-dashboard.html" class="btn btn-primary btn-lg">Tổng quan quản trị</a>
          <a href="pages/admin-partners.html" class="btn btn-outline btn-lg">Duyệt đối tác</a>`;
        pcardActionLink = `
          <a href="pages/admin-dashboard.html" class="btn btn-primary btn-sm">Tổng quan quản trị</a>
          <a href="pages/admin-partners.html" class="btn btn-outline btn-sm">Duyệt đối tác</a>`;
      } else if (user.role === 'provider') {
        roleSpecificLink = `
          <a href="pages/provider-dashboard.html" class="btn btn-primary btn-lg">Tổng quan</a>
          <a href="pages/provider-services.html" class="btn btn-outline btn-lg">Dịch vụ của tôi</a>
          <a href="pages/provider-profile.html" class="btn btn-outline btn-lg">Hồ sơ cơ sở</a>
          <a href="pages/provider-vets.html" class="btn btn-outline btn-lg">Quản lý bác sĩ</a>`;
        pcardActionLink = `
          <a href="pages/provider-dashboard.html" class="btn btn-primary btn-sm">Tổng quan</a>
          <a href="pages/provider-services.html" class="btn btn-outline btn-sm">Dịch vụ của tôi</a>
          <a href="pages/provider-profile.html" class="btn btn-outline btn-sm">Hồ sơ cơ sở</a>
          <a href="pages/provider-vets.html" class="btn btn-outline btn-sm">Quản lý bác sĩ</a>`;
      } else if (user.role === 'vet' && !user.mustChangePassword) {
        roleSpecificLink = `
          <a href="pages/vet-dashboard.html" class="btn btn-primary btn-lg">Tổng quan</a>
          <a href="pages/vet-bookings.html" class="btn btn-outline btn-lg">Lịch khám của tôi</a>`;
        pcardActionLink = `
          <a href="pages/vet-dashboard.html" class="btn btn-primary btn-sm">Tổng quan</a>
          <a href="pages/vet-bookings.html" class="btn btn-outline btn-sm">Lịch khám của tôi</a>`;
      }

      $('heroActions').innerHTML = `
        ${roleSpecificLink}
        <a href="pages/services.html" class="btn btn-outline btn-lg" id="heroSecondaryBtn">Xem dịch vụ</a>`;

      $('pcardContent').innerHTML = `
        <div class="empty-state pcard-empty">
          <p class="pcard-tag">Bảng điều khiển</p>
          <h3>${esc(roleLabel)}</h3>
          <p>${esc(roleDesc)}</p>
          <div style="display: flex; gap: 8px; justify-content: center; flex-wrap: wrap; margin-top: 12px;">
            ${pcardActionLink}
            <a href="pages/services.html" class="btn btn-outline btn-sm">Xem dịch vụ</a>
          </div>
        </div>`;

      $('ctaBannerTitle').textContent = 'Khám phá dịch vụ & cơ sở đối tác.';
      $('ctaBannerSub').textContent = 'Tham khảo các gói chăm sóc y tế, spa và lưu trú đang hoạt động trên hệ thống.';
      $('ctaBannerActions').innerHTML = `
        ${roleSpecificLink}
        <a href="pages/services.html" class="btn btn-outline-white btn-lg">Xem dịch vụ</a>
        <a href="pages/providers.html" class="btn btn-outline-white btn-lg">Cơ sở & phòng khám</a>`;
      return;
    }

    // 3. Customer role
    const firstName = Fmt.firstName(user.fullName);
    $('ctaBannerTitle').textContent = 'Tiếp tục với hồ sơ của bé.';
    $('ctaBannerSub').textContent = 'Theo dõi cân nặng, lịch tiêm chủng và đặt lịch hẹn bất cứ khi nào bạn cần.';
    $('ctaBannerActions').innerHTML = `
      <a href="pages/customer-dashboard.html" class="btn btn-primary btn-lg">Mở bảng điều khiển</a>
      <a href="pages/booking.html" class="btn btn-outline-white btn-lg">Đặt lịch</a>`;

    // 3a. Trạng thái Đang tải (đã đăng nhập, chưa có dữ liệu): hero và thẻ hồ sơ hiện khung chờ, KHÔNG hiện nội dung khách
    $('heroTitle').textContent = `Xin chào, ${firstName}.`;
    $('heroSub').textContent = 'Đang tải thông tin hồ sơ của bé…';
    $('heroActions').innerHTML = `
      <a href="pages/customer-dashboard.html" class="btn btn-outline btn-lg" id="heroSecondaryBtn">Mở bảng điều khiển</a>`;

    $('pcardContent').innerHTML = `
      <div class="empty-state pcard-empty">
        <p class="pcard-tag">Hồ sơ thú cưng</p>
        <p>Đang tải thông tin…</p>
      </div>`;
    document.documentElement.dataset.authReady = '1';

    // Fetch pets
    let pets = null;
    let fetchError = false;
    try {
      pets = await PetService.list();
    } catch (_) {
      fetchError = true;
      pets = null;
    }

    // Drop stale response if another auth change triggered during await
    if (thisVersion !== renderVersion) return;

    // 3b. Trạng thái Lỗi
    if (fetchError) {
      $('heroTitle').textContent = `Xin chào, ${firstName}.`;
      $('heroSub').textContent = 'Không tải được hồ sơ thú cưng. Vui lòng thử lại hoặc mở bảng điều khiển.';
      $('heroActions').innerHTML = `
        <a href="pages/customer-dashboard.html" class="btn btn-outline btn-lg" id="heroSecondaryBtn">Mở bảng điều khiển</a>`;

      $('pcardContent').innerHTML = `
        <div class="empty-state pcard-empty">
          <p class="pcard-tag">Hồ sơ thú cưng</p>
          <h3>Không tải được hồ sơ</h3>
          <p>Đã xảy ra lỗi khi lấy danh sách thú cưng của bạn.</p>
          <button type="button" class="btn btn-outline btn-sm" data-action="reload-profile">Thử lại</button>
        </div>`;
      return;
    }

    // 3c. Trạng thái Thật sự trống (list thành công, 0 bé)
    if (!pets || pets.length === 0) {
      // Chủ nuôi chưa có bé
      $('heroTitle').textContent = `Xin chào, ${firstName}.`;
      $('heroSub').textContent = 'Thêm hồ sơ thú cưng đầu tiên của bạn để theo dõi cân nặng, mũi tiêm và đặt lịch khám nhanh chóng.';
      $('heroActions').innerHTML = `
        <a href="pages/pet-profile.html" class="btn btn-primary btn-lg" id="heroPrimaryBtn">Thêm bé đầu tiên</a>
        <a href="pages/services.html" class="btn btn-outline btn-lg" id="heroSecondaryBtn">Xem dịch vụ</a>`;

      $('pcardContent').innerHTML = `
        <div class="empty-state pcard-empty">
          <p class="pcard-tag">Hồ sơ thú cưng</p>
          <h3>Bạn chưa có hồ sơ thú cưng</h3>
          <p>Tạo hồ sơ cho bé để theo dõi sức khỏe và đặt lịch khám dễ dàng.</p>
          <a href="pages/pet-profile.html" class="btn btn-primary btn-sm">Thêm bé đầu tiên</a>
        </div>`;
      return;
    }

    // 3d. Trạng thái Có bé
    customerPets = pets;
    const savedId = readSavedPetId();
    const savedIdx = savedId ? customerPets.findIndex((p) => String(p.id) === String(savedId)) : -1;
    selectedPetIndex = savedIdx >= 0 ? savedIdx : 0;
    await renderSelectedPet(firstName, thisVersion);
  }

  async function renderSelectedPet(firstName, thisVersion) {
    const pet = customerPets[selectedPetIndex];
    if (!pet) return;
    savePetId(pet.id);

    const thisDetailVersion = ++petDetailVersion;
    const total = customerPets.length;
    const navHiddenAttr = total < 2 ? ' hidden' : '';
    const navCountText = `${selectedPetIndex + 1} / ${total}`;

    $('heroTitle').textContent = `Xin chào, ${firstName}.`;
    $('heroSub').textContent = `Hồ sơ của bé ${pet.name} và các dịch vụ thú y sẵn sàng hỗ trợ bạn.`;
    $('heroActions').innerHTML = `
      <a href="pages/booking.html?pet=${encodeURIComponent(pet.id)}" class="btn btn-primary btn-lg" id="heroPrimaryBtn">Đặt lịch cho ${esc(pet.name)}</a>
      <a href="pages/health-records.html?petId=${encodeURIComponent(pet.id)}" class="btn btn-outline btn-lg" id="heroSecondaryBtn">Mở sổ sức khỏe</a>`;

    const avatarHtml = pet.photo
      ? `<img src="${esc(pet.photo)}" alt="">`
      : esc(pet.name.charAt(0).toUpperCase());

    $('pcardContent').innerHTML = `
      <div class="pcard-top">
        <p class="pcard-tag" id="pcardTag">Hồ sơ của bạn</p>
        <div class="pcard-nav" id="pcardNav"${navHiddenAttr}>
          <button type="button" class="pcard-nav-btn" data-action="prev-pet" aria-label="Thú cưng trước">&#8249;</button>
          <span class="pcard-nav-count" id="pcardNavCount">${esc(navCountText)}</span>
          <button type="button" class="pcard-nav-btn" data-action="next-pet" aria-label="Thú cưng tiếp theo">&#8250;</button>
        </div>
      </div>
      <div class="pcard-head">
        <div class="pet-avatar" id="pcardAvatar" data-pet-initial="${esc(pet.name.charAt(0).toUpperCase())}" aria-hidden="true">${avatarHtml}</div>
        <div>
          <h2 class="pcard-name" id="pcardName">${esc(pet.name)}</h2>
          <p class="pcard-specs" id="pcardSpecs">${esc(PetService.summary(pet))}</p>
        </div>
      </div>
      <dl class="pcard-facts" id="pcardFacts">
        <div><dt>Cân nặng gần nhất</dt><dd id="pcardWeight">${pet.weightKg ? esc(Fmt.kg(pet.weightKg)) : 'Chưa có'}</dd></div>
        <div><dt>Tiêm chủng</dt><dd id="pcardVax">Đang tải…</dd></div>
        <div><dt>Lịch hẹn sắp tới</dt><dd id="pcardBooking">Đang tải…</dd></div>
      </dl>
      <a href="pages/health-records.html?petId=${encodeURIComponent(pet.id)}" class="btn btn-secondary btn-sm" id="pcardCta">Mở sổ sức khỏe</a>`;

    const pcard = $('pcardContent');
    if (pcard && !pcardPhotoFallbackBound) {
      pcardPhotoFallbackBound = true;
      pcard.addEventListener('error', (e) => {
        const img = e.target;
        if (!img || img.tagName !== 'IMG') return;
        const box = img.closest('.pet-avatar');
        if (box) box.textContent = box.getAttribute('data-pet-initial') || '?';
      }, true);
    }

    try {
      const [health, bookings] = await Promise.all([
        HealthService.get(pet.id),
        BookingService.list({ scope: 'upcoming', petId: pet.id, limit: 1 })
      ]);
      if (thisVersion !== renderVersion || thisDetailVersion !== petDetailVersion) return;
      const v = health.vaccineSummary;
      const vaxEl = $('pcardVax');
      if (vaxEl) {
        vaxEl.textContent = !v.total ? 'Chưa ghi nhận mũi tiêm nào'
          : v.overdue ? `${v.overdue} quá hạn · ${v.upToDate}/${v.total} còn hạn`
          : v.dueSoon ? `${v.dueSoon} sắp đến hạn · ${v.upToDate}/${v.total} còn hạn`
          : `${v.upToDate}/${v.total} loại còn hạn hoặc đã ghi nhận`;
      }
      const next = (bookings.items && bookings.items[0]) || null;
      const bookEl = $('pcardBooking');
      if (bookEl) {
        bookEl.textContent = next ? `${next.serviceName}, ${Fmt.dateShort(next.date)} ${next.time}` : 'Chưa có';
      }
    } catch (_) {
      if (thisVersion !== renderVersion || thisDetailVersion !== petDetailVersion) return;
      const vaxEl = $('pcardVax');
      const bookEl = $('pcardBooking');
      if (vaxEl) vaxEl.textContent = 'Chưa tải được';
      if (bookEl) bookEl.textContent = 'Chưa tải được';
    }
  }

  /* ---------- Services ledger ---------- */
  function row(s) {
    const user = AuthService.currentUser();
    const isStaff = Boolean(user && user.role !== 'customer');
    const actionHtml = isStaff
      ? ''
      : `<div class="ledger-action"><a class="btn btn-primary btn-sm" data-auth-required="${esc(AUTH_REASON)}" href="pages/booking.html?service=${encodeURIComponent(s.id)}">Đặt lịch</a></div>`;

    return `
      <article class="ledger-row">
        <div class="ledger-cat"><span class="ledger-cat-label">${esc(s.categoryLabel)}</span></div>
        <div class="ledger-main">
          <h3 class="ledger-title">${esc(s.name)}</h3>
          ${s.description ? `<p class="ledger-desc">${esc(s.description)}</p>` : ''}
          <p class="ledger-provider">${esc(Catalog.providerLabel(s))}</p>
        </div>
        <div class="ledger-price"><strong>${esc(Fmt.vnd(s.priceVnd))}</strong><span>/ ${esc(s.unit)}</span></div>
        ${actionHtml}
      </article>`;
  }

  Panel.load($('landingLedger'), () => Catalog.services(), (list) => {
    const note = $('landingSampleNote');
    const text = Catalog.sampleNotice(list);
    note.textContent = text;
    note.hidden = !text;
    const shown = list.slice(0, 5);
    $('landingLedger').innerHTML = shown.length ? shown.map(row).join('') : '<div class="empty-state"><h3>Chưa có dịch vụ nào</h3><p>Danh mục sẽ hiển thị khi có cơ sở đăng ký dịch vụ.</p></div>';
  }, { loading: 'Đang tải dịch vụ…' });

  renderForAuth();
  window.addEventListener('petcare:auth-changed', renderForAuth);

  document.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="reload-profile"]')) {
      e.preventDefault();
      renderForAuth();
      return;
    }
    if (e.target.closest('[data-action="prev-pet"]')) {
      e.preventDefault();
      if (customerPets.length < 2) return;
      selectedPetIndex = (selectedPetIndex - 1 + customerPets.length) % customerPets.length;
      const u = AuthService.currentUser();
      renderSelectedPet(u ? Fmt.firstName(u.fullName) : '', renderVersion);
      return;
    }
    if (e.target.closest('[data-action="next-pet"]')) {
      e.preventDefault();
      if (customerPets.length < 2) return;
      selectedPetIndex = (selectedPetIndex + 1) % customerPets.length;
      const u = AuthService.currentUser();
      renderSelectedPet(u ? Fmt.firstName(u.fullName) : '', renderVersion);
    }
  });
});
