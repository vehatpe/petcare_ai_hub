/**
 * PetCare AI Hub - Providers directory
 * Shows what the API returns: name, area, type, services, and real ratings (ratingAvg, ratingCount).
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const listEl = document.getElementById('providersList');
  if (!listEl) return;
  const esc = Fmt.esc;
  const Rating = window.Rating;
  const ReviewService = window.ReviewService;
  const note = document.getElementById('sampleNote');
  const AUTH_REASON = 'Đặt lịch gắn với hồ sơ thú cưng của bạn nên cần có tài khoản. Đăng ký miễn phí chỉ mất một phút.';
  const reviewState = new Map();

  function card(p, services) {
    const user = AuthService.currentUser();
    const isStaff = Boolean(user && user.role !== 'customer');
    const mine = services.filter((s) => s.providerId === p.id);
    const actionHtml = (!isStaff && mine.length)
      ? `<a class="btn btn-primary btn-sm" data-auth-required="${esc(AUTH_REASON)}" href="booking.html?provider=${encodeURIComponent(p.id)}">Đặt lịch tại đây</a>`
      : '';

    const metaParts = [];
    if (Catalog.TYPE_LABEL[p.type]) metaParts.push(Catalog.TYPE_LABEL[p.type]);
    if (p.area) metaParts.push(p.area);

    const contactParts = [];
    if (p.address) contactParts.push(`<span>📍 ${esc(p.address)}</span>`);
    if (p.phone) contactParts.push(`<span>📞 ${esc(p.phone)}</span>`);

    const hasReviews = Number(p.ratingCount) > 0;
    const reviewsBtn = hasReviews
      ? `<button type="button" class="btn btn-ghost btn-sm" data-action="toggle-reviews" data-provider-id="${esc(p.id)}">Xem đánh giá</button>`
      : '';

    return `
      <article class="provider-row">
        <div class="provider-row-head">
          <h2 class="provider-row-name">${esc(p.name)}</h2>
          <p class="provider-row-meta">${metaParts.map(esc).join(' · ')}</p>
          <p class="provider-row-rating">${Rating.summary(p.ratingAvg, p.ratingCount)}</p>
          ${contactParts.length ? `<p class="provider-row-contact" style="font-size: 0.875rem; color: var(--text-secondary); margin-top: 4px;">${contactParts.join(' · ')}</p>` : ''}
          ${p.description ? `<p class="provider-row-desc" style="font-size: 0.875rem; color: var(--text-secondary); margin-top: 6px; line-height: 1.4;">${esc(p.description)}</p>` : ''}
        </div>
        ${mine.length
          ? `<ul class="provider-services">${mine.map((s) => `<li><span>${esc(s.name)}</span><span class="provider-services-price">${esc(Fmt.vnd(s.priceVnd))} / ${esc(s.unit)}</span></li>`).join('')}</ul>`
          : '<p class="provider-row-empty">Cơ sở chưa đăng dịch vụ nào.</p>'}
        <div class="provider-row-actions">
          ${actionHtml}
          ${reviewsBtn}
        </div>
        ${hasReviews ? `<div class="review-drawer" id="providerReviews-${esc(p.id)}" hidden></div>` : ''}
      </article>`;
  }

  Panel.load(listEl, () => Promise.all([Catalog.providers(), Catalog.services()]), ([providers, services]) => {
    const text = Catalog.sampleNotice(providers);
    note.textContent = text;
    note.hidden = !text;
    listEl.innerHTML = providers.length
      ? providers.map((p) => card(p, services)).join('')
      : '<div class="empty-state"><h3>Chưa có cơ sở nào</h3><p>Danh bạ sẽ hiển thị khi có cơ sở đăng ký dịch vụ.</p></div>';
  }, { loading: 'Đang tải danh sách cơ sở…' });

  function renderDrawer(providerId) {
    const drawer = document.getElementById(`providerReviews-${providerId}`);
    if (!drawer) return;
    const st = reviewState.get(providerId);
    if (!st || !st.open) {
      drawer.hidden = true;
      return;
    }
    drawer.hidden = false;
    if (st.loading && !st.items.length) {
      drawer.innerHTML = '<p class="form-hint">Đang tải đánh giá…</p>';
      return;
    }
    if (st.error && !st.items.length) {
      drawer.innerHTML = `<p class="form-error" role="alert">${esc(st.error)}</p><button type="button" class="btn btn-ghost btn-sm" data-action="retry-provider-reviews" data-provider-id="${esc(providerId)}">Thử lại</button>`;
      return;
    }
    if (!st.items.length) {
      drawer.innerHTML = '<p class="form-hint">Chưa có đánh giá nào.</p>';
      return;
    }
    const itemsHtml = st.items.map((it) => `
      <div class="review-item">
        <div class="review-item-head">
          ${Rating.stars(it.rating)}
          <span class="review-box-date">${esc(Fmt.dateShort(it.createdAt))}</span>
        </div>
        <div class="review-item-meta">
          <span>${esc(it.reviewerName || 'Khách hàng')}</span>
        </div>
        <p class="review-box-comment">${it.comment ? esc(it.comment) : 'Không có nhận xét'}</p>
      </div>`).join('');

    const hasMore = st.meta && st.meta.totalPages && st.page < st.meta.totalPages;
    const moreHtml = hasMore
      ? `<div class="review-form-actions"><button type="button" class="btn btn-ghost btn-sm" data-action="load-more-provider-reviews" data-provider-id="${esc(providerId)}"${st.loading ? ' disabled' : ''}>${st.loading ? 'Đang tải…' : 'Tải thêm'}</button></div>`
      : '';
    drawer.innerHTML = `<div class="review-list">${itemsHtml}</div>${moreHtml}`;
  }

  async function loadProviderReviews(providerId, page) {
    const st = reviewState.get(providerId) || { open: true, items: [], page: 0, meta: null, loading: false, error: '' };
    st.loading = true;
    st.error = '';
    reviewState.set(providerId, st);
    renderDrawer(providerId);
    try {
      const res = await ReviewService.listForProvider(providerId, { page, limit: 5 });
      const newItems = (res && res.data && res.data.items) || [];
      st.items = page === 1 ? newItems : st.items.concat(newItems);
      st.page = page;
      st.meta = (res && res.meta) || null;
      st.loading = false;
      renderDrawer(providerId);
    } catch (err) {
      st.loading = false;
      st.error = (err && err.message) || 'Không tải được đánh giá.';
      renderDrawer(providerId);
    }
  }

  listEl.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-action="toggle-reviews"]');
    if (toggleBtn) {
      const id = toggleBtn.dataset.providerId;
      const st = reviewState.get(id) || { open: false, items: [], page: 0, meta: null, loading: false, error: '' };
      st.open = !st.open;
      reviewState.set(id, st);
      toggleBtn.textContent = st.open ? 'Ẩn đánh giá' : 'Xem đánh giá';
      if (st.open && !st.items.length && !st.loading) {
        loadProviderReviews(id, 1);
      } else {
        renderDrawer(id);
      }
      return;
    }

    const retryBtn = e.target.closest('[data-action="retry-provider-reviews"]');
    if (retryBtn) {
      loadProviderReviews(retryBtn.dataset.providerId, 1);
      return;
    }

    const moreBtn = e.target.closest('[data-action="load-more-provider-reviews"]');
    if (moreBtn) {
      const id = moreBtn.dataset.providerId;
      const st = reviewState.get(id);
      if (st && !st.loading) {
        loadProviderReviews(id, st.page + 1);
      }
    }
  });
});
