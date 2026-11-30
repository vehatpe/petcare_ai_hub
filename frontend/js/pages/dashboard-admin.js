/**
 * PetCare AI Hub - Admin Dashboard Page
 * Tabs: Tổng quan (overview stats) + Tri thức RAG (knowledge review)
 * No ES Modules; IIFE; all strings into innerHTML via Fmt.esc or textContent.
 */
document.addEventListener('DOMContentLoaded', () => {
  'use strict';

  const user = AuthService.currentUser();
  if (!user || user.role !== 'admin') return;

  const esc = Fmt.esc;

  /* ================================================================
     TAB MANAGEMENT (WAI-ARIA tablist)
  ================================================================ */
  const TAB_PARAM = 'tab';
  const tabBtns = Array.from(document.querySelectorAll('.admin-tab-btn'));
  const tabPanels = {
    overview: document.getElementById('tabpanel-overview'),
    knowledge: document.getElementById('tabpanel-knowledge')
  };

  function getActiveTab() {
    const p = new URLSearchParams(window.location.search).get(TAB_PARAM);
    return (p === 'knowledge') ? 'knowledge' : 'overview';
  }

  function activateTab(name, pushState) {
    tabBtns.forEach((btn) => {
      const isActive = btn.dataset.tab === name;
      btn.setAttribute('aria-selected', isActive ? 'true' : 'false');
      btn.classList.toggle('is-active', isActive);
    });
    Object.keys(tabPanels).forEach((key) => {
      tabPanels[key].hidden = (key !== name);
    });
    const url = new URL(window.location.href);
    url.searchParams.set(TAB_PARAM, name);
    if (pushState) {
      history.replaceState(null, '', url.toString());
    }
    if (name === 'overview') loadOverview();
    if (name === 'knowledge') loadKnowledgeList();
  }

  // Keyboard navigation (arrow keys)
  document.addEventListener('keydown', (e) => {
    if (!e.target.closest('[role="tablist"]')) return;
    const idx = tabBtns.indexOf(document.activeElement);
    if (idx === -1) return;
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      tabBtns[(idx + 1) % tabBtns.length].focus();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      tabBtns[(idx - 1 + tabBtns.length) % tabBtns.length].focus();
    }
  });

  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => activateTab(btn.dataset.tab, true));
  });

  /* ================================================================
     OVERVIEW TAB
  ================================================================ */
  const overviewContainer = document.getElementById('overviewContainer');

  let currentOverview = null;

  function statusBadge(val, label, cls) {
    return `<span class="badge ${esc(cls)}">${esc(label)}: ${esc(String(val))}</span>`;
  }

  function renderOverview(data) {
    currentOverview = data;
    const p = data.providers || {};
    const b = data.bookings || {};
    const k = data.knowledge || {};
    const rag = data.rag || {};

    // Build AI status alert
    let aiAlert = '';
    if (k.docs === 0) {
      aiAlert = `
        <div class="admin-ai-alert admin-ai-alert-empty" role="status">
          <strong>Kho tri thức đang trống.</strong>
          Cần nạp tài liệu bằng lệnh ingest (cần khóa Gemini) trước khi trợ lý AI trả lời được.
        </div>`;
    } else if (rag.requireApproved && k.approvedChunks === 0) {
      aiAlert = `
        <div class="admin-ai-alert admin-ai-alert-paused" role="status">
          <strong>Trợ lý AI đang tạm dừng</strong> vì chưa có tài liệu nào được duyệt.
          <div class="admin-ai-alert-actions">
            <button type="button" class="btn btn-primary btn-sm" data-action="goto-knowledge">Mở danh sách tri thức</button>
          </div>
        </div>`;
    } else if (!rag.requireApproved) {
      aiAlert = `
        <div class="admin-ai-alert admin-ai-alert-dev" role="status">
          <small>Chế độ phát triển: AI đang dùng cả tài liệu chưa duyệt.</small>
        </div>`;
    }

    // Bookings info
    const bookingRows = b.total === 0
      ? '<p class="admin-empty-note">Chưa có lịch hẹn nào.</p>'
      : `<dl class="admin-stat-dl">
          <div><dt>Chờ xác nhận</dt><dd>${esc(String(b.pending))}</dd></div>
          <div><dt>Đã xác nhận</dt><dd>${esc(String(b.confirmed))}</dd></div>
          <div><dt>Hoàn tất</dt><dd>${esc(String(b.completed))}</dd></div>
          <div><dt>Đã hủy</dt><dd>${esc(String(b.cancelled))}</dd></div>
          <div><dt>Vắng mặt</dt><dd>${esc(String(b.no_show))}</dd></div>
          <div><dt>Tổng</dt><dd><strong>${esc(String(b.total))}</strong></dd></div>
        </dl>`;

    const pendingLink = p.pending > 0
      ? `<a href="admin-partners.html" class="btn btn-primary btn-sm admin-shortcut-link">Duyệt ngay (${esc(String(p.pending))})</a>`
      : '';

    overviewContainer.innerHTML = `
      <div class="admin-overview-grid">

        <!-- Card: Đối tác -->
        <section class="dash-section admin-stat-card" aria-labelledby="ovPartnerHeading">
          <div class="dash-section-head">
            <h2 id="ovPartnerHeading">Đối tác</h2>
            ${pendingLink}
          </div>
          <dl class="admin-stat-dl">
            <div><dt>Chờ duyệt</dt><dd>${esc(String(p.pending))}</dd></div>
            <div><dt>Đang hoạt động</dt><dd>${esc(String(p.active))}</dd></div>
            <div><dt>Bị khóa</dt><dd>${esc(String(p.disabled))}</dd></div>
            <div><dt>Bị từ chối</dt><dd>${esc(String(p.rejected))}</dd></div>
          </dl>
        </section>

        <!-- Card: Hệ thống -->
        <section class="dash-section admin-stat-card" aria-labelledby="ovSystemHeading">
          <div class="dash-section-head">
            <h2 id="ovSystemHeading">Hệ thống</h2>
            <a href="admin-users.html" class="btn btn-outline btn-sm">Quản lý tài khoản</a>
          </div>
          <dl class="admin-stat-dl">
            <div><dt>Cơ sở đang hoạt động</dt><dd>${esc(String(data.facilitiesActive))}</dd></div>
            <div><dt>Bác sĩ thú y đang hoạt động</dt><dd>${esc(String(data.vetsActive))}</dd></div>
            <div><dt>Chủ nuôi đang hoạt động</dt><dd>${esc(String(data.customersActive))}</dd></div>
          </dl>
        </section>

        <!-- Card: Lịch hẹn -->
        <section class="dash-section admin-stat-card" aria-labelledby="ovBookingHeading">
          <div class="dash-section-head">
            <h2 id="ovBookingHeading">Lịch hẹn</h2>
          </div>
          ${bookingRows}
        </section>

        <!-- Card: Tri thức AI -->
        <section class="dash-section admin-stat-card admin-stat-card-full" aria-labelledby="ovKnowledgeHeading">
          <div class="dash-section-head">
            <h2 id="ovKnowledgeHeading">Tri thức AI</h2>
            <button type="button" class="btn btn-outline btn-sm" data-action="goto-knowledge">Mở danh sách tri thức</button>
          </div>
          ${aiAlert}
          <dl class="admin-stat-dl admin-stat-dl-wrap">
            <div><dt>Tổng tài liệu</dt><dd>${esc(String(k.docs))}</dd></div>
            <div><dt>Chờ duyệt</dt><dd>${esc(String(k.pendingDocs))}</dd></div>
            <div><dt>Đã duyệt</dt><dd>${esc(String(k.approvedDocs))}</dd></div>
            <div><dt>Đã từ chối</dt><dd>${esc(String(k.rejectedDocs))}</dd></div>
            <div><dt>Chưa đồng nhất</dt><dd>${esc(String(k.mixedDocs))}</dd></div>
            <div><dt>Chunk đã duyệt / tổng</dt><dd>${esc(String(k.approvedChunks))} / ${esc(String(k.chunks))}</dd></div>
          </dl>
        </section>

      </div>`;
  }

  // Ủy quyền MỘT lần lúc khởi động: renderOverview chỉ thay innerHTML, container giữ nguyên
  // nên listener không bị nhân lên sau mỗi lần vẽ lại.
  overviewContainer.addEventListener('click', (e) => {
    if (e.target.closest('[data-action="goto-knowledge"]')) {
      activateTab('knowledge', true);
    }
  });

  let overviewLoaded = false;
  function loadOverview() {
    if (overviewLoaded) return;
    overviewLoaded = true;
    Panel.load(overviewContainer, () => AdminDashboardService.overview(), (data) => {
      renderOverview(data);
    });
  }

  /** Reload overview cards (called after a review action). */
  function refreshOverview() {
    overviewLoaded = false;
    loadOverview();
  }

  /* ================================================================
     KNOWLEDGE TAB
  ================================================================ */
  const knowledgeListContainer = document.getElementById('knowledgeListContainer');
  const knowledgePagerContainer = document.getElementById('knowledgePagerContainer');
  const knowledgeDetailContainer = document.getElementById('knowledgeDetailContainer');
  const knowledgeStatusFilter = document.getElementById('knowledgeStatusFilter');
  const knowledgeRefreshBtn = document.getElementById('knowledgeRefreshBtn');

  let kPage = 1;
  const K_LIMIT = 20;
  let kStatus = '';
  let knowledgeListLoaded = false;
  // Danh sách đang hiển thị (để vẽ lại dòng sau khi duyệt bằng đúng một hàm dựng)
  let kDocs = [];
  let kMeta = null;
  // Token to discard stale detail loads when switching docs quickly
  let detailToken = 0;
  // Tài liệu đang mở trong khung chi tiết
  let currentDoc = null;

  const REVIEW_STATUS_LABEL = {
    'pending-veterinary-review': 'Chờ bác sĩ thú y duyệt',
    'approved': 'Đã duyệt',
    'rejected': 'Đã từ chối',
    'mixed': 'Chưa đồng nhất'
  };
  const REVIEW_STATUS_BADGE = {
    'pending-veterinary-review': 'badge-warning',
    'approved': 'badge-success',
    'rejected': 'badge-danger',
    'mixed': 'badge-cream'
  };

  function reviewStatusBadgeHtml(status) {
    const label = REVIEW_STATUS_LABEL[status] ? esc(REVIEW_STATUS_LABEL[status]) : esc(status);
    const cls = REVIEW_STATUS_BADGE[status] || 'badge-cream';
    return `<span class="badge ${cls}">${label}</span>`;
  }

  /**
   * MỘT hàm dựng phần trạng thái (nhãn + người duyệt + thời điểm),
   * dùng chung cho dòng danh sách và khung chi tiết để hai nơi không lệch nhau.
   */
  function reviewStatusHtml(status, reviewerName, reviewedAt) {
    let by = '';
    if (reviewerName) {
      by = ` · bởi ${esc(reviewerName)}`;
      if (reviewedAt) by += ` lúc ${esc(Fmt.dateTime(reviewedAt))}`;
    } else if (reviewedAt) {
      by = ` · lúc ${esc(Fmt.dateTime(reviewedAt))}`;
    }
    return reviewStatusBadgeHtml(status) + (by ? `<span class="admin-detail-reviewer">${by}</span>` : '');
  }

  function docReviewerName(doc) {
    return doc && doc.reviewedBy && doc.reviewedBy.name ? doc.reviewedBy.name : '';
  }

  function renderKnowledgeList(docs, meta) {
    kDocs = docs || [];
    kMeta = meta || null;
    if (!docs || docs.length === 0) {
      const isFiltered = !!kStatus;
      knowledgeListContainer.innerHTML = `
        <div class="panel-empty">
          <p>${isFiltered ? 'Không có tài liệu nào ở trạng thái này.' : 'Chưa có tài liệu tri thức nào. Chạy lệnh nạp tài liệu (ingest) để thêm.'}</p>
          ${isFiltered ? '<button type="button" class="btn btn-outline btn-sm" data-action="clear-filter">Xem tất cả</button>' : ''}
        </div>`;
      knowledgePagerContainer.innerHTML = '';
      return;
    }

    const rows = docs.map((doc) => {
      return `
        <div class="admin-knowledge-row" data-slug="${esc(doc.slug)}" role="button" tabindex="0" aria-label="Xem tài liệu ${esc(doc.title)}">
          <div class="admin-knowledge-row-title">${esc(doc.title)}</div>
          <div class="admin-knowledge-row-meta">
            <code class="admin-knowledge-slug">${esc(doc.slug)}</code>
            · ${esc(String(doc.chunkCount))} chunk · ${esc(String(doc.charCount))} ký tự
          </div>
          <div class="admin-knowledge-row-status">
            ${reviewStatusHtml(doc.reviewStatus, docReviewerName(doc), doc.reviewedAt)}
          </div>
        </div>`;
    }).join('');

    knowledgeListContainer.innerHTML = `<div class="admin-knowledge-list">${rows}</div>`;
    knowledgePagerContainer.innerHTML = Pager.render(meta);
  }

  function loadKnowledgeList(opts = {}) {
    if (opts.reset) {
      kPage = 1;
      closeDetail();
    }
    Panel.load(knowledgeListContainer, () => AdminDashboardService.listKnowledge({ page: kPage, limit: K_LIMIT, status: kStatus || undefined }),
      ({ data, meta }) => {
        // Trang hiện tại không còn dòng nào (vừa duyệt xong dòng cuối của trang) → lùi về trang cuối
        if (data.docs.length === 0 && meta && meta.total > 0 && kPage > meta.totalPages) {
          kPage = meta.totalPages;
          loadKnowledgeList();
          return;
        }
        renderKnowledgeList(data.docs, meta);
        Pager.bind(knowledgePagerContainer, (page) => {
          kPage = page;
          loadKnowledgeList();
        });
      }
    );
    knowledgeListLoaded = true;
  }

  /* ---------- Detail panel ---------- */
  function closeDetail() {
    knowledgeDetailContainer.hidden = true;
    knowledgeDetailContainer.innerHTML = '';
    currentDoc = null;
    detailToken += 1;
  }

  /** Nút hành động theo trạng thái HIỆN TẠI của tài liệu. */
  function detailActionsHtml(status) {
    if (status === 'approved') {
      return '<button type="button" class="btn btn-danger btn-sm" data-action="reject-doc" aria-label="Thu hồi duyệt tài liệu">Thu hồi duyệt</button>';
    }
    if (status === 'rejected') {
      return '<button type="button" class="btn btn-primary btn-sm" data-action="approve-doc" aria-label="Duyệt lại tài liệu">Duyệt lại</button>';
    }
    // pending / mixed
    return '<button type="button" class="btn btn-primary btn-sm" data-action="approve-doc" aria-label="Duyệt tài liệu">Duyệt</button>'
      + '<button type="button" class="btn btn-danger btn-sm" data-action="reject-doc" aria-label="Từ chối tài liệu">Từ chối</button>';
  }

  function renderDetail(doc) {
    currentDoc = doc;

    const chunksHtml = (doc.chunks || []).map((chunk, i) => `
      <div class="admin-chunk-item">
        <div class="admin-chunk-index">Chunk ${i + 1}</div>
        <pre class="admin-chunk-content">${esc(chunk.content)}</pre>
      </div>`).join('');

    knowledgeDetailContainer.innerHTML = `
      <div class="admin-detail-header">
        <h3 class="admin-detail-title">${esc(doc.title)}</h3>
        <button type="button" class="btn btn-outline btn-sm" data-action="close-detail" aria-label="Đóng chi tiết">Đóng</button>
      </div>
      <div class="admin-detail-meta">
        <code>${esc(doc.slug)}</code>
        <span class="admin-detail-status">${reviewStatusHtml(doc.reviewStatus, docReviewerName(doc), doc.reviewedAt)}</span>
      </div>
      <div class="admin-chunk-list" aria-label="Nội dung tài liệu">
        ${chunksHtml || '<p class="admin-empty-note">Tài liệu chưa có chunk nào.</p>'}
      </div>
      <div class="admin-detail-actions">
        ${detailActionsHtml(doc.reviewStatus)}
      </div>`;

    knowledgeDetailContainer.dataset.slug = doc.slug;
    knowledgeDetailContainer.dataset.revision = doc.revision;
    knowledgeDetailContainer.dataset.status = doc.reviewStatus;
    knowledgeDetailContainer.hidden = false;
  }

  /**
   * Sau khi chuyển trạng thái thành công: dựng lại khung chi tiết theo trạng thái MỚI
   * (nút đổi từ Duyệt/Từ chối ↔ Thu hồi duyệt/Duyệt lại, không khóa vĩnh viễn).
   * revision không đổi vì chỉ phụ thuộc tiêu đề + nội dung chunk.
   */
  function applyReviewToDetail(slug, reviewStatus, reviewerName, reviewedAt) {
    if (!currentDoc || currentDoc.slug !== slug || knowledgeDetailContainer.dataset.slug !== slug) return;
    renderDetail(Object.assign({}, currentDoc, {
      reviewStatus,
      reviewedBy: reviewerName ? { name: reviewerName } : null,
      reviewedAt: reviewedAt || null
    }));
    const firstBtn = knowledgeDetailContainer.querySelector('.admin-detail-actions .btn');
    if (firstBtn) firstBtn.focus();
  }

  /**
   * Cập nhật dòng trong danh sách bằng cùng hàm dựng trạng thái.
   * Trả true nếu dòng còn khớp bộ lọc đang bật (hoặc không có bộ lọc).
   */
  function applyReviewToList(slug, reviewStatus, reviewerName, reviewedAt) {
    const doc = kDocs.find((d) => d.slug === slug);
    if (doc) {
      doc.reviewStatus = reviewStatus;
      doc.reviewedBy = reviewerName ? { name: reviewerName } : null;
      doc.reviewedAt = reviewedAt || null;
      renderKnowledgeList(kDocs, kMeta);
    }
    return !kStatus || kStatus === reviewStatus;
  }

  async function openDetail(slug) {
    const myToken = ++detailToken;
    knowledgeDetailContainer.hidden = false;
    knowledgeDetailContainer.innerHTML = `<p class="panel-loading" role="status">Đang tải…</p>`;

    let doc;
    try {
      doc = await AdminDashboardService.getKnowledge(slug);
    } catch (err) {
      if (detailToken !== myToken) return;
      if (err.status === 404) {
        knowledgeDetailContainer.innerHTML = `<p class="panel-error">Tài liệu không tồn tại.</p>`;
        loadKnowledgeList({ reset: true });
      } else if (err.status === 403) {
        // gate handles 403 for session issues; here just show message
        knowledgeDetailContainer.innerHTML = `<p class="panel-error">Không có quyền xem tài liệu này.</p>`;
      } else {
        knowledgeDetailContainer.innerHTML = `<p class="panel-error">${esc(err.message || 'Không tải được tài liệu.')}</p>`;
      }
      return;
    }

    if (detailToken !== myToken) return; // stale, another doc was opened
    renderDetail(doc);
  }

  /* ---------- Review action ---------- */
  function reviewDialogCopy(isApprove, fromStatus) {
    if (isApprove) {
      return {
        title: fromStatus === 'rejected' ? 'Duyệt lại tài liệu' : 'Duyệt tài liệu',
        text: 'Chỉ duyệt khi bác sĩ thú y đã đọc và chịu trách nhiệm về nội dung tài liệu này. Xác nhận duyệt?',
        confirmLabel: fromStatus === 'rejected' ? 'Duyệt lại' : 'Duyệt'
      };
    }
    if (fromStatus === 'approved') {
      return {
        title: 'Thu hồi duyệt tài liệu',
        text: 'AI sẽ ngừng dùng tài liệu này ngay sau khi thu hồi. Xác nhận thu hồi duyệt?',
        confirmLabel: 'Thu hồi duyệt'
      };
    }
    return {
      title: 'Từ chối tài liệu',
      text: 'Tài liệu sẽ không còn được AI sử dụng nếu bị từ chối. Xác nhận từ chối?',
      confirmLabel: 'Từ chối'
    };
  }

  async function handleReview(action) {
    const slug = knowledgeDetailContainer.dataset.slug;
    const revision = knowledgeDetailContainer.dataset.revision;
    const fromStatus = knowledgeDetailContainer.dataset.status;
    if (!slug || !revision) return;

    const isApprove = action === 'approve';
    const copy = reviewDialogCopy(isApprove, fromStatus);
    const confirmed = await Dialog.confirm({
      title: copy.title,
      text: copy.text,
      confirmLabel: copy.confirmLabel,
      cancelLabel: 'Hủy',
      danger: !isApprove
    });

    if (!confirmed) return;

    // Lock buttons to prevent double-click
    const actionBtns = knowledgeDetailContainer.querySelectorAll('.admin-detail-actions .btn');
    actionBtns.forEach((btn) => { btn.disabled = true; });

    let result;
    try {
      result = await AdminDashboardService.review(slug, action, revision);
    } catch (err) {
      actionBtns.forEach((btn) => { btn.disabled = false; });

      if (err.code === 'stale_revision') {
        Toast.warning('Tài liệu đã thay đổi từ lúc bạn mở. Đã tải lại nội dung mới, hãy đọc lại rồi duyệt.');
        // Reload detail + list (do NOT resend)
        await openDetail(slug);
        loadKnowledgeList({ reset: false });
        return;
      }
      if (err.code === 'already_reviewed') {
        Toast.info(err.message || 'Tài liệu này đã ở trạng thái đó.');
        await openDetail(slug);
        loadKnowledgeList({ reset: false });
        return;
      }
      if (err.status === 404) {
        Toast.error('Tài liệu không còn tồn tại.');
        closeDetail();
        loadKnowledgeList({ reset: false });
        return;
      }
      if (err.status === 403) {
        Toast.error('Phiên đăng nhập hết hạn. Vui lòng tải lại trang.');
        return;
      }
      Toast.error(err.message || 'Không thực hiện được thao tác. Vui lòng thử lại.');
      return;
    }

    // Success: dữ liệu lấy từ phản hồi `review` + tên admin hiện tại
    const reviewerName = user.fullName || '';
    const reviewedAt = result.reviewedAt || null;
    const newStatus = result.reviewStatus;

    Toast.success(isApprove
      ? (fromStatus === 'rejected' ? 'Đã duyệt lại tài liệu.' : 'Đã duyệt tài liệu.')
      : (fromStatus === 'approved' ? 'Đã thu hồi duyệt tài liệu.' : 'Đã từ chối tài liệu.'));

    applyReviewToDetail(slug, newStatus, reviewerName, reviewedAt);
    const stillMatches = applyReviewToList(slug, newStatus, reviewerName, reviewedAt);
    // Dòng không còn khớp bộ lọc trạng thái → tải lại danh sách (giữ trang)
    if (!stillMatches) loadKnowledgeList({ reset: false });
    // Refresh overview cards
    refreshOverview();
  }

  /* ---------- Event delegation for knowledge tab ---------- */
  document.getElementById('tabpanel-knowledge').addEventListener('click', (e) => {
    // Open doc detail
    const row = e.target.closest('[data-slug][role="button"]');
    if (row) {
      openDetail(row.dataset.slug);
      return;
    }

    // Close detail
    if (e.target.closest('[data-action="close-detail"]')) {
      closeDetail();
      return;
    }

    // Approve
    if (e.target.closest('[data-action="approve-doc"]')) {
      handleReview('approve');
      return;
    }

    // Reject
    if (e.target.closest('[data-action="reject-doc"]')) {
      handleReview('reject');
      return;
    }

    // Clear filter
    if (e.target.closest('[data-action="clear-filter"]')) {
      knowledgeStatusFilter.value = '';
      kStatus = '';
      loadKnowledgeList({ reset: true });
      return;
    }
  });

  // Keyboard activation for doc rows
  document.getElementById('tabpanel-knowledge').addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      const row = e.target.closest('[data-slug][role="button"]');
      if (row) {
        e.preventDefault();
        openDetail(row.dataset.slug);
      }
    }
  });

  knowledgeStatusFilter.addEventListener('change', () => {
    kStatus = knowledgeStatusFilter.value;
    loadKnowledgeList({ reset: true });
  });

  knowledgeRefreshBtn.addEventListener('click', () => {
    loadKnowledgeList({ reset: false });
  });

  /* ================================================================
     INIT
  ================================================================ */
  activateTab(getActiveTab(), false);
});
