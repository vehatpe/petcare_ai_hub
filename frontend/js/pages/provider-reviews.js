(function () {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'provider') return;

  const esc = Fmt.esc;
  const Rating = window.Rating;
  const ReviewService = window.ReviewService;
  const Pager = window.Pager;
  const Panel = window.Panel;

  const summaryEl = document.getElementById('reviewSummary');
  const listEl = document.getElementById('reviewsList');
  const pagerEl = document.getElementById('reviewsPager');
  const refreshBtn = document.getElementById('refreshReviewsBtn');

  const PAGE_LIMIT = 10;
  let currentPage = 1;

  function renderSummary(summary) {
    const avg = summary ? summary.avg : null;
    const count = summary ? summary.count : 0;
    summaryEl.innerHTML = `
      <div class="review-box-head">
        <span class="review-box-title">Tổng quan đánh giá</span>
      </div>
      ${Rating.summary(avg, count)}`;
  }

  function renderItem(it) {
    return `
      <article class="review-item">
        <div class="review-item-head">
          ${Rating.stars(it.rating)}
          <span class="review-box-date">${esc(Fmt.dateShort(it.createdAt))}</span>
        </div>
        <div class="review-item-meta">
          <strong>${esc(it.reviewerName || 'Khách hàng')}</strong>
          <span>·</span>
          <span>${esc(it.serviceName || '')}</span>
          <span>·</span>
          <span>Mã ${esc(it.bookingCode || '')}</span>
        </div>
        <p class="review-box-comment">${it.comment ? esc(it.comment) : 'Không có nhận xét'}</p>
      </article>`;
  }

  // Lấy một trang; nếu trang hiện tại rỗng (đã hết dữ liệu) thì lùi về trang trước.
  async function fetchPage() {
    try {
      for (;;) {
        const result = await ReviewService.listMine({ page: currentPage, limit: PAGE_LIMIT });
        const items = (result.data && result.data.items) || [];
        if (currentPage > 1 && items.length === 0) { currentPage -= 1; continue; }
        return result;
      }
    } catch (err) {
      summaryEl.innerHTML = '';
      pagerEl.innerHTML = '';
      throw err;
    }
  }

  function renderPage(result) {
    const payload = result.data || {};
    const items = payload.items || [];
    renderSummary(payload.summary || { avg: null, count: 0 });
    if (!items.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>Chưa có đánh giá nào.</h3>
          <p>Khách chỉ đánh giá được sau khi lịch hẹn hoàn tất.</p>
        </div>`;
      pagerEl.innerHTML = '';
      return;
    }
    listEl.innerHTML = `<div class="review-list">${items.map(renderItem).join('')}</div>`;
    pagerEl.innerHTML = Pager.render(result.meta);
  }

  function load() {
    return Panel.load(listEl, fetchPage, renderPage, { loading: 'Đang tải đánh giá…' });
  }

  Pager.bind(pagerEl, (nextPage) => {
    currentPage = nextPage;
    load();
  });

  if (refreshBtn) refreshBtn.addEventListener('click', () => load());

  load();
})();
