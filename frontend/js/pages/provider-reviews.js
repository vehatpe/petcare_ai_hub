(function () {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'provider') return;

  const esc = Fmt.esc;
  const Rating = window.Rating;
  const ReviewService = window.ReviewService;
  const Pager = window.Pager;

  const summaryEl = document.getElementById('reviewSummary');
  const listEl = document.getElementById('reviewsList');
  const pagerEl = document.getElementById('reviewsPager');
  const refreshBtn = document.getElementById('refreshReviewsBtn');

  let currentPage = 1;
  const PAGE_LIMIT = 10;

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

  function loadPage(page) {
    currentPage = page;
    Panel.load(
      listEl,
      () => ReviewService.listMine({ page: currentPage, limit: PAGE_LIMIT }),
      (res) => {
        const data = (res && res.data) || {};
        const summary = data.summary || { avg: null, count: 0 };
        const items = data.items || [];
        renderSummary(summary);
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
        if (Pager && res.meta) {
          Pager.render(pagerEl, res.meta, (nextPage) => loadPage(nextPage));
        } else {
          pagerEl.innerHTML = '';
        }
      },
      {
        loading: 'Đang tải đánh giá…',
        onError: () => {
          pagerEl.innerHTML = '';
        },
      }
    );
  }

  if (refreshBtn) {
    refreshBtn.addEventListener('click', () => loadPage(currentPage));
  }

  loadPage(1);
})();
