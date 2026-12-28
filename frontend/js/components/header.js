/**
 * PetCare AI Hub - Header & Mobile Drawer
 * Fills <div data-auth-slot="header"> with guest or signed-in controls. The role-based business
 * navigation (NAV_BY_ROLE) is the single source for the desktop main nav (dropdown groups), the
 * mobile drawer and the footer account block; the avatar menu only holds account actions.
 */
(function () {
  'use strict';

  const DASHBOARD_BY_ROLE = {
    customer: 'customer-dashboard.html',
    provider: 'provider-dashboard.html',
    vet: 'vet-dashboard.html',
    admin: 'admin-dashboard.html'
  };
  const ROLE_LABEL = { customer: 'Chủ nuôi', provider: 'Đối tác dịch vụ', vet: 'Bác sĩ thú y', admin: 'Quản trị viên' };

  /**
   * Business navigation per role (after "Trang chủ"). One entry = a plain link or a dropdown group.
   * `file` may carry a #hash for the href; `match` lists the page files that mark the entry as current
   * (defaults to [file without hash]; an empty list means "never current", e.g. an in-page anchor).
   * Customers keep the public links already in the page markup; only the entries below are added.
   */
  const NAV_BY_ROLE = {
    customer: [
      { type: 'link', text: 'Tổng quan', file: 'customer-dashboard.html' },
      {
        type: 'group', id: 'mine', text: 'Của tôi', items: [
          { text: 'Lịch hẹn của tôi', file: 'customer-dashboard.html#bookingList', match: [] },
          { text: 'Sổ sức khỏe', file: 'health-records.html' },
          { text: 'Hồ sơ thú cưng', file: 'pet-profile.html' }
        ]
      }
    ],
    provider: [
      { type: 'link', text: 'Tổng quan', file: 'provider-dashboard.html' },
      {
        type: 'group', id: 'ops', text: 'Vận hành', items: [
          { text: 'Lịch hẹn', file: 'provider-bookings.html' },
          { text: 'Giờ làm việc', file: 'provider-schedule.html' }
        ]
      },
      {
        type: 'group', id: 'catalog', text: 'Dịch vụ', items: [
          { text: 'Dịch vụ của tôi', file: 'provider-services.html' },
          { text: 'Đánh giá', file: 'provider-reviews.html' }
        ]
      },
      {
        type: 'group', id: 'facility', text: 'Cơ sở', items: [
          { text: 'Hồ sơ cơ sở', file: 'provider-profile.html' },
          { text: 'Liên kết bác sĩ', file: 'provider-vet-links.html' }
        ]
      }
    ],
    vet: [
      { type: 'link', text: 'Tổng quan', file: 'vet-dashboard.html' },
      {
        type: 'group', id: 'exam', text: 'Khám bệnh', items: [
          { text: 'Lịch khám của tôi', file: 'vet-bookings.html', match: ['vet-bookings.html', 'vet-booking.html'] },
          { text: 'Lịch làm việc', file: 'vet-schedule.html' }
        ]
      },
      { type: 'link', text: 'Cơ sở liên kết', file: 'vet-facilities.html' }
    ],
    admin: [
      { type: 'link', text: 'Tổng quan quản trị', file: 'admin-dashboard.html' },
      {
        type: 'group', id: 'partners', text: 'Đối tác', items: [
          { text: 'Duyệt đối tác', file: 'admin-partners.html' },
          { text: 'Chuỗi chi nhánh', file: 'admin-providers.html' }
        ]
      },
      { type: 'link', text: 'Quản lý tài khoản', file: 'admin-users.html' },
      { type: 'link', text: 'Lịch hẹn', file: 'admin-bookings.html' }
    ]
  };

  const esc = Fmt.esc;
  const url = (file) => AuthService.pageUrl(file);
  const assetUrl = (value) => (typeof Api !== 'undefined' && Api && typeof Api.assetUrl === 'function' ? Api.assetUrl(value) : value);

  // Shared with pages that need the same role names (e.g. account.html).
  window.HeaderLabels = { ROLE_LABEL };

  // Entries currently shown in the main nav; the drawer is rendered from the same list.
  let navModel = [];

  /**
   * Avatar circle: initials always render; when the user has a photo an <img> is layered on top.
   * A broken photo is removed by the capture-phase error listener below, which reveals the initials again.
   */
  function avatarMarkup(user) {
    const initials = esc(Fmt.initials(user.fullName));
    const src = user.avatarUrl ? assetUrl(user.avatarUrl) : null;
    if (!src) return `<span class="account-avatar" aria-hidden="true">${initials}</span>`;
    return `<span class="account-avatar has-photo" aria-hidden="true">${initials}<img class="account-avatar-img" src="${esc(src)}" alt="" data-avatar-img></span>`;
  }

  function guestMarkup() {
    return `
      <a href="${url('login.html')}" class="btn btn-outline btn-sm header-login">Đăng nhập</a>
      <a href="${url('register.html')}" class="btn btn-primary btn-sm">Đăng ký</a>`;
  }

  /* Avatar menu: account actions only. Business links live in the main nav (NAV_BY_ROLE). */
  function userMarkup(user) {
    const accountLinks = user.mustChangePassword
      ? `<a role="menuitem" href="${url('change-password.html')}">Đổi mật khẩu</a>`
      : `<a role="menuitem" href="${url('account.html')}">Tài khoản của tôi</a>
          <a role="menuitem" href="${url('change-password.html')}">Đổi mật khẩu</a>`;
    const cta = user.role === 'customer' && !user.mustChangePassword
      ? `<a href="${url('booking.html')}" class="btn btn-primary btn-sm header-cta">Đặt lịch</a>`
      : '';
    return `
      ${cta}
      ${bellEnabled(user) ? bellMarkup() : ''}
      <div class="account-menu">
        <button type="button" class="account-trigger" id="accountTrigger" aria-haspopup="menu" aria-expanded="false" aria-controls="accountPopover">
          ${avatarMarkup(user)}
          <span class="account-name">${esc(Fmt.firstName(user.fullName))}</span>
        </button>
        <div class="account-popover" id="accountPopover" role="menu" aria-labelledby="accountTrigger" hidden>
          <div class="account-who">
            <strong>${esc(user.fullName)}</strong>
            <span>${esc(user.email)}</span>
            <span class="account-role">${esc(ROLE_LABEL[user.role] || '')}</span>
          </div>
          ${accountLinks}
          <button type="button" role="menuitem" class="account-logout" data-action="logout">Đăng xuất</button>
        </div>
      </div>`;
  }

  /* ---------- Role-aware navigation model ---------- */
  function currentFileName() {
    return (window.location.pathname.split('/').pop() || 'index.html').toLowerCase();
  }

  function fileOf(file) {
    return String(file).split('#')[0].toLowerCase();
  }

  function isCurrent(item, currentFile) {
    const match = item.match || [fileOf(item.file)];
    return match.includes(currentFile);
  }

  function leaf(item, currentFile) {
    return { href: url(item.file), text: item.text, active: isCurrent(item, currentFile) };
  }

  function isNonClinicProvider(user) {
    return Boolean(user && user.role === 'provider' && (user.orgType === 'spa' || user.orgType === 'hotel'));
  }

  /** Resolves NAV_BY_ROLE entries into { type, text, href|items, active } for the current page. */
  function buildRoleEntries(role, currentFile, user) {
    const hideVetLinks = isNonClinicProvider(user);
    return (NAV_BY_ROLE[role] || []).map((entry) => {
      if (entry.type === 'group') {
        const rawItems = hideVetLinks
          ? entry.items.filter((item) => fileOf(item.file) !== 'provider-vet-links.html')
          : entry.items;
        const items = rawItems.map((item) => leaf(item, currentFile));
        if (hideVetLinks && items.length === 1) return Object.assign({ type: 'link' }, items[0]);
        return { type: 'group', id: entry.id, text: entry.text, items, active: items.some((i) => i.active) };
      }
      return Object.assign({ type: 'link' }, leaf(entry, currentFile));
    });
  }

  function linkMarkup(item) {
    const cls = item.active ? 'nav-link active' : 'nav-link';
    const current = item.active ? ' aria-current="page"' : '';
    return `<a href="${esc(item.href)}" class="${cls}"${current}>${esc(item.text)}</a>`;
  }

  function groupMarkup(group) {
    const btnId = `navGroupBtn-${group.id}`;
    const listId = `navGroup-${group.id}`;
    const items = group.items.map((item) => {
      const current = item.active ? ' aria-current="page"' : '';
      return `<li><a href="${esc(item.href)}" class="nav-group-item"${current}>${esc(item.text)}</a></li>`;
    }).join('');
    return `<div class="nav-group">
          <button type="button" class="${group.active ? 'nav-group-btn active' : 'nav-group-btn'}" id="${btnId}" aria-haspopup="true" aria-expanded="false" aria-controls="${listId}">${esc(group.text)}<svg class="nav-group-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" aria-hidden="true"><polyline points="6 9 12 15 18 9"></polyline></svg></button>
          <ul class="nav-group-list" id="${listId}" aria-labelledby="${btnId}" hidden>${items}</ul>
        </div>`;
  }

  function entryMarkup(entry) {
    return entry.type === 'group' ? groupMarkup(entry) : linkMarkup(entry);
  }

  function renderMainNav(user) {
    navModel = [];
    const nav = document.querySelector('.main-nav');
    if (!nav) return;

    // Cache initial markup (and its links) for guest / customer so we can restore on logout/role change
    if (!nav._defaultNavHtml) {
      nav._defaultNavHtml = nav.innerHTML;
      nav._defaultLinks = typeof nav.querySelectorAll === 'function'
        ? Array.from(nav.querySelectorAll('a')).map((a) => ({
          type: 'link',
          href: a.getAttribute('href'),
          text: a.textContent.trim(),
          active: a.classList.contains('active')
        }))
        : [];
    }
    const defaultLinks = nav._defaultLinks || [];

    if (!user || user.role === 'customer') {
      const extra = user && !user.mustChangePassword ? buildRoleEntries('customer', currentFileName()) : [];
      navModel = defaultLinks.concat(extra);
      nav.innerHTML = extra.length
        ? [nav._defaultNavHtml].concat(extra.map(entryMarkup)).join('\n        ')
        : nav._defaultNavHtml;
      return;
    }

    if (user.mustChangePassword) {
      navModel = defaultLinks;
      return;
    }

    const currentFile = currentFileName();
    const home = {
      type: 'link',
      href: AuthService.homeUrl(),
      text: 'Trang chủ',
      active: currentFile === '' || currentFile === 'index.html'
    };
    navModel = [home].concat(buildRoleEntries(user.role, currentFile, user));
    nav.innerHTML = navModel.map(entryMarkup).join('\n        ');
  }

  // "Chữ ký" các trường quyết định giao diện header; giống lần dựng trước thì bỏ qua (không đụng DOM).
  let headerSignature = null;

  function headerSignatureOf(user) {
    if (!user) return 'guest';
    return JSON.stringify([user.id, user.role, user.orgType || '', user.fullName, user.email, user.avatarUrl || '', Boolean(user.mustChangePassword), user.status || '']);
  }

  function renderHeader() {
    const user = AuthService.currentUser();
    const signature = headerSignatureOf(user);
    const slots = Array.from(document.querySelectorAll('[data-auth-slot="header"]'));
    // Chỉ bỏ qua khi dữ liệu hiển thị không đổi VÀ mọi ô header đã có nội dung (tránh nhấp nháy chuông, đóng bảng thông báo).
    if (signature === headerSignature && slots.every((slot) => slot.innerHTML)) return;
    headerSignature = signature;
    renderMainNav(user);
    buildDrawer();
    slots.forEach((slot) => {
      slot.innerHTML = user ? userMarkup(user) : guestMarkup();
    });
    syncNotifications(user);
    applyAuthVisibility(user);
    renderFooterAuth(user);
    renderDrawerAuth(user);
  }

  function applyAuthVisibility(user) {
    document.querySelectorAll('[data-guest-only]').forEach((el) => {
      el.hidden = !!user;
    });
    document.querySelectorAll('[data-user-only]').forEach((el) => {
      el.hidden = !user;
    });
    document.querySelectorAll('[data-role-only]').forEach((el) => {
      const allowedRoles = (el.getAttribute('data-role-only') || '').split(',').map((r) => r.trim());
      el.hidden = !user || !allowedRoles.includes(user.role);
    });
  }

  function renderFooterAuth(user) {
    // Hide booking footer links and bento booking section for staff roles (admin, provider, vet)
    const isStaff = Boolean(user && user.role !== 'customer');

    // Bento booking card on landing page
    document.querySelectorAll('.bento2-booking').forEach((el) => {
      el.hidden = isStaff;
    });

    // Footer links to booking.html ("Đặt lịch" / "Đặt lịch khám")
    document.querySelectorAll('footer a[href*="booking.html"]').forEach((link) => {
      const parentLi = link.closest('li');
      if (parentLi) {
        parentLi.hidden = isStaff;
      } else {
        link.hidden = isStaff;
      }
    });

    document.querySelectorAll('[data-auth-slot="footer-account"]').forEach((slot) => {
      if (!user) {
        slot.innerHTML = `
          <li><a href="${url('login.html')}">Đăng nhập</a></li>
          <li><a href="${url('register.html')}">Đăng ký chủ nuôi</a></li>
          <li><a href="${url('register.html')}?role=provider">Đăng ký cơ sở dịch vụ</a></li>`;
      } else if (user.mustChangePassword) {
        slot.innerHTML = `
          <li><a href="${url('change-password.html')}">Đổi mật khẩu</a></li>
          <li><button type="button" class="btn-link" data-action="logout">Đăng xuất</button></li>`;
      } else {
        const dash = DASHBOARD_BY_ROLE[user.role];
        slot.innerHTML = `
          ${dash ? `<li><a href="${url(dash)}">Bảng điều khiển</a></li>` : ''}
          <li><a href="${url('account.html')}">Tài khoản của tôi</a></li>
          <li><a href="${url('change-password.html')}">Đổi mật khẩu</a></li>
          <li><button type="button" class="btn-link" data-action="logout">Đăng xuất</button></li>`;
      }
    });
  }

  /* A photo that fails to load falls back to the initials (error does not bubble: capture phase). */
  document.addEventListener('error', (e) => {
    const img = e.target;
    if (!img || img.tagName !== 'IMG' || !img.hasAttribute || !img.hasAttribute('data-avatar-img')) return;
    const wrap = img.parentElement;
    if (wrap && wrap.classList) wrap.classList.remove('has-photo');
    img.remove();
  }, true);

  /* Delegated account popover event handling - attached once */
  document.addEventListener('click', (e) => {
    const trigger = e.target.closest('#accountTrigger');
    const pop = document.getElementById('accountPopover');
    if (trigger) {
      if (!pop) return;
      const isOpen = !pop.hidden;
      if (isOpen) {
        pop.hidden = true;
        trigger.setAttribute('aria-expanded', 'false');
      } else {
        pop.hidden = false;
        trigger.setAttribute('aria-expanded', 'true');
        const first = pop.querySelector('[role="menuitem"]');
        if (first) first.focus();
      }
      return;
    }

    if (pop && !pop.hidden && !e.target.closest('.account-menu')) {
      pop.hidden = true;
      const trig = document.getElementById('accountTrigger');
      if (trig) trig.setAttribute('aria-expanded', 'false');
    }
  });

  document.addEventListener('keydown', (e) => {
    const pop = document.getElementById('accountPopover');
    if (!pop || pop.hidden) return;
    const trigger = document.getElementById('accountTrigger');
    const items = Array.from(pop.querySelectorAll('[role="menuitem"]'));
    const i = items.indexOf(document.activeElement);

    if (e.key === 'Escape') {
      e.preventDefault();
      pop.hidden = true;
      if (trigger) {
        trigger.setAttribute('aria-expanded', 'false');
        trigger.focus();
      }
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length) items[(i + 1) % items.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) items[(i - 1 + items.length) % items.length].focus();
    }
  });

  document.addEventListener('focusout', (e) => {
    const pop = document.getElementById('accountPopover');
    if (pop && !pop.hidden && e.relatedTarget && !e.relatedTarget.closest('.account-menu')) {
      pop.hidden = true;
      const trig = document.getElementById('accountTrigger');
      if (trig) trig.setAttribute('aria-expanded', 'false');
    }
  });

  /* ---------- Main nav dropdown groups (click / keyboard; never hover-only) ---------- */
  function groupList(btn) {
    return document.getElementById(btn.getAttribute('aria-controls'));
  }

  function setGroupOpen(btn, open) {
    btn.setAttribute('aria-expanded', String(open));
    const list = groupList(btn);
    if (list) list.hidden = !open;
  }

  /** Closes every open group except `keep` (only one group is open at a time). */
  function closeGroups(keep) {
    document.querySelectorAll('.nav-group-btn[aria-expanded="true"]').forEach((btn) => {
      if (btn !== keep) setGroupOpen(btn, false);
    });
  }

  function focusItem(btn, which) {
    const list = groupList(btn);
    if (!list) return;
    const items = Array.from(list.querySelectorAll('a'));
    if (!items.length) return;
    items[which === 'last' ? items.length - 1 : 0].focus();
  }

  document.addEventListener('click', (e) => {
    const btn = e.target.closest('.nav-group-btn');
    if (btn) {
      const willOpen = btn.getAttribute('aria-expanded') !== 'true';
      closeGroups(btn);
      setGroupOpen(btn, willOpen);
      return;
    }
    if (!e.target.closest('.nav-group')) closeGroups(null);
  });

  document.addEventListener('keydown', (e) => {
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    const ownBtn = target.closest('.nav-group-btn');

    // ArrowDown on a group button opens it and moves into the list.
    if (ownBtn && e.key === 'ArrowDown') {
      e.preventDefault();
      closeGroups(ownBtn);
      setGroupOpen(ownBtn, true);
      focusItem(ownBtn, 'first');
      return;
    }

    const openBtn = document.querySelector('.nav-group-btn[aria-expanded="true"]');
    if (!openBtn) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      setGroupOpen(openBtn, false);
      openBtn.focus();
      return;
    }

    const list = groupList(openBtn);
    if (!list) return;
    const items = Array.from(list.querySelectorAll('a'));
    const i = items.indexOf(target);
    if (i === -1 || !items.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      items[(i + 1) % items.length].focus();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      items[(i - 1 + items.length) % items.length].focus();
    } else if (e.key === 'Home') {
      e.preventDefault();
      items[0].focus();
    } else if (e.key === 'End') {
      e.preventDefault();
      items[items.length - 1].focus();
    }
  });

  // Tab (or a click) that moves focus out of the open group closes it.
  document.addEventListener('focusout', (e) => {
    if (!e.relatedTarget || typeof e.relatedTarget.closest !== 'function') return;
    if (e.relatedTarget.closest('.nav-group')) return;
    closeGroups(null);
  });

  /* ---------- Mobile drawer ---------- */
  function drawerLink(item) {
    const active = item.active ? ' class="active" aria-current="page"' : '';
    return `<a href="${esc(item.href)}"${active}>${esc(item.text)}</a>`;
  }

  function drawerEntry(entry) {
    if (entry.type !== 'group') return drawerLink(entry);
    return `<details class="drawer-group"${entry.active ? ' open' : ''}>
          <summary class="drawer-group-summary">${esc(entry.text)}</summary>
          <div class="drawer-group-items">${entry.items.map(drawerLink).join('')}</div>
        </details>`;
  }

  function buildDrawer() {
    const nav = document.querySelector('.main-nav');
    const toggle = document.getElementById('mobileMenuToggle');
    if (!nav || !toggle) return;

    const old = document.getElementById('mobileDrawer');
    if (old) old.remove();

    const links = navModel.map(drawerEntry).join('');

    const drawer = document.createElement('div');
    drawer.className = 'mobile-drawer';
    drawer.id = 'mobileDrawer';
    drawer.innerHTML = `
      <div class="mobile-drawer-content" role="dialog" aria-modal="true" aria-label="Menu điều hướng">
        <div class="mobile-drawer-header">
          <span class="brand-logo">PetCare AI Hub</span>
          <button type="button" class="drawer-close" id="mobileDrawerClose" aria-label="Đóng menu">&times;</button>
        </div>
        <nav class="mobile-nav-links" aria-label="Điều hướng chính">${links}</nav>
        <div class="mobile-drawer-auth" data-drawer-auth></div>
      </div>`;
    document.body.appendChild(drawer);

    toggle.setAttribute('aria-controls', 'mobileDrawer');
    toggle.setAttribute('aria-expanded', 'false');

    const closeBtn = drawer.querySelector('#mobileDrawerClose');
    const setOpen = (isOpen) => {
      drawer.classList.toggle('active', isOpen);
      toggle.setAttribute('aria-expanded', String(isOpen));
      document.body.classList.toggle('drawer-open', isOpen);
      if (isOpen) closeBtn.focus(); else toggle.focus();
    };

    toggle.addEventListener('click', () => setOpen(true));
    closeBtn.addEventListener('click', () => setOpen(false));
    drawer.addEventListener('click', (e) => { if (e.target === drawer) setOpen(false); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && drawer.classList.contains('active')) setOpen(false);
    });
    window.matchMedia('(min-width: 861px)').addEventListener('change', (m) => {
      if (m.matches && drawer.classList.contains('active')) setOpen(false);
    });
  }

  /* Drawer footer: account actions only (business links are in the drawer nav above). */
  function renderDrawerAuth(user) {
    const slot = document.querySelector('[data-drawer-auth]');
    if (!slot) return;
    if (!user) {
      slot.innerHTML = `
        <a href="${url('login.html')}" class="btn btn-outline">Đăng nhập</a>
        <a href="${url('register.html')}" class="btn btn-primary">Đăng ký</a>`;
      return;
    }
    const who = `<div class="drawer-who"><strong>${esc(user.fullName)}</strong><span>${esc(user.email)}</span></div>`;
    if (user.mustChangePassword) {
      slot.innerHTML = `
        ${who}
        <a href="${url('change-password.html')}" class="btn btn-secondary">Đổi mật khẩu</a>
        <button type="button" class="btn btn-outline" data-action="logout">Đăng xuất</button>`;
      return;
    }
    slot.innerHTML = `
      ${who}
      <a href="${url('account.html')}" class="btn btn-secondary">Tài khoản của tôi</a>
      <a href="${url('change-password.html')}" class="btn btn-outline">Đổi mật khẩu</a>
      <button type="button" class="btn btn-outline" data-action="logout">Đăng xuất</button>`;
  }

  /* ---------- Notification bell (F6-D) ----------
   * One bell for every signed-in role. The data/polling lives in NotificationService (loaded before this file);
   * when that script is missing the header still renders, just without the bell. */
  const NAV_WAIT_MS = 1500; // longest we wait for "mark read" before leaving the page
  let notifUserId = null; // user the service is currently running for
  let notifOpen = false;

  const notifApi = () => (typeof NotificationService !== 'undefined' ? NotificationService : null);

  // No bell while the account is forced to change its password: every API call would be refused (403).
  function bellEnabled(user) {
    return Boolean(user && !user.mustChangePassword && notifApi());
  }

  const bellLabel = (count) => `Thông báo, ${count} chưa đọc`;
  const badgeText = (count) => (count > 99 ? '99+' : String(count));

  function bellMarkup() {
    const st = notifApi().getState();
    return `<div class="notif">
        <button type="button" class="notif-bell" id="notifTrigger" aria-haspopup="true" aria-expanded="false" aria-controls="notifPanel" aria-label="${esc(bellLabel(st.count))}">
          <svg class="notif-bell-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"></path><path d="M13.73 21a2 2 0 0 1-3.46 0"></path></svg>
          <span class="notif-badge" id="notifBadge" aria-hidden="true"${st.count > 0 ? '' : ' hidden'}>${esc(badgeText(st.count))}</span>
        </button>
        <div class="notif-panel" id="notifPanel" role="region" aria-labelledby="notifPanelTitle" hidden></div>
      </div>`;
  }

  function skeletonMarkup() {
    const row = `<li class="notif-skeleton" aria-hidden="true"><span class="notif-skeleton-line notif-skeleton-line--title"></span><span class="notif-skeleton-line"></span></li>`;
    return `<p class="sr-only" role="status">Đang tải thông báo…</p><ul class="notif-list">${row}${row}${row}</ul>`;
  }

  function errorMarkup(message) {
    return `<div class="notif-error" role="alert">
        <p class="notif-error-text">${esc(message)}</p>
        <button type="button" class="btn btn-outline btn-sm" data-notif-action="retry">Thử lại</button>
      </div>`;
  }

  function itemMarkup(item, now) {
    const unread = !item.isRead;
    const when = notifApi().formatRelative(item.createdAt, now);
    return `<li class="notif-li"><button type="button" class="notif-item${unread ? ' notif-item--unread' : ''}" data-notif-id="${esc(item.id)}">
        <span class="notif-dot" aria-hidden="true"></span>
        <span class="notif-text">
          <span class="notif-item-title">${unread ? '<span class="sr-only">Chưa đọc: </span>' : ''}${esc(item.title)}</span>
          ${item.body ? `<span class="notif-item-body">${esc(item.body)}</span>` : ''}
          ${when ? `<time class="notif-time" datetime="${esc(item.createdAt)}">${esc(when)}</time>` : ''}
        </span>
      </button></li>`;
  }

  function notifBodyMarkup(st) {
    if (!st.items.length) {
      if (st.error) return errorMarkup(st.error);
      if (!st.loaded) return skeletonMarkup();
      return `<div class="notif-empty">
        <p class="notif-empty-title">Chưa có thông báo nào</p>
        <p class="notif-empty-text">Khi có cập nhật về lịch hẹn hoặc tài khoản, bạn sẽ thấy ở đây.</p>
      </div>`;
    }
    const now = new Date();
    const more = st.nextCursor
      ? `<button type="button" class="btn btn-outline btn-sm notif-more" data-notif-action="more"${st.loading ? ' disabled' : ''}>${st.loading ? 'Đang tải…' : 'Xem thêm'}</button>`
      : '';
    return `<ul class="notif-list">${st.items.map((it) => itemMarkup(it, now)).join('')}</ul>${st.error ? errorMarkup(st.error) : ''}${more}`;
  }

  function paintBadge(st) {
    const trigger = document.getElementById('notifTrigger');
    const badge = document.getElementById('notifBadge');
    if (trigger) trigger.setAttribute('aria-label', bellLabel(st.count));
    if (badge) {
      badge.textContent = badgeText(st.count);
      badge.hidden = st.count <= 0;
    }
  }

  function focusKeyOf(el) {
    if (!el || typeof el.getAttribute !== 'function') return null;
    return el.getAttribute('data-notif-id') || el.getAttribute('data-notif-action') || null;
  }

  function paintPanel(st) {
    const panel = document.getElementById('notifPanel');
    if (!panel) return;
    // Repainting replaces the nodes: remember the focused entry and the list scroll so neither jumps.
    const active = document.activeElement;
    const hadFocus = Boolean(active && typeof active.closest === 'function' && active.closest('#notifPanel'));
    const focusKey = hadFocus ? focusKeyOf(active) : null;
    const prevBody = panel.querySelector('.notif-body');
    const prevScroll = prevBody ? prevBody.scrollTop : 0;

    panel.innerHTML = `
      <div class="notif-head">
        <h2 class="notif-title" id="notifPanelTitle" tabindex="-1">Thông báo</h2>
        <button type="button" class="notif-markall" data-notif-action="markall"${st.count > 0 ? '' : ' hidden'}>Đánh dấu tất cả đã đọc</button>
      </div>
      ${st.actionError ? `<p class="notif-notice" role="alert">${esc(st.actionError)}</p>` : ''}
      <div class="notif-body" aria-busy="${st.loading ? 'true' : 'false'}">${notifBodyMarkup(st)}</div>`;

    const body = panel.querySelector('.notif-body');
    if (body && prevScroll) body.scrollTop = prevScroll;
    if (!hadFocus) return;
    let target = null;
    if (focusKey) {
      target = panel.querySelectorAll('[data-notif-id], [data-notif-action]').find((el) => focusKeyOf(el) === focusKey && !el.hidden && !el.disabled) || null;
    }
    if (!target) target = panel.querySelector('#notifPanelTitle');
    if (target) target.focus();
  }

  function onNotifState(st) {
    paintBadge(st);
    if (notifOpen) paintPanel(st);
  }

  function setNotifOpen(open, returnFocus) {
    const trigger = document.getElementById('notifTrigger');
    const panel = document.getElementById('notifPanel');
    if (!trigger || !panel) {
      notifOpen = false;
      return;
    }
    notifOpen = open;
    panel.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open) {
      const api = notifApi();
      paintPanel(api.getState());
      api.loadPage(true); // opening never marks anything as read
      api.refreshCount();
    } else if (returnFocus) {
      trigger.focus();
    }
  }

  /** Starts/stops the service when the signed-in user changes; the previous user's data is cleared first. */
  function syncNotifications(user) {
    const api = notifApi();
    const wanted = bellEnabled(user) ? user.id : null;
    if (wanted === notifUserId) {
      notifOpen = false; // the slot was just repainted (panel closed)
      return;
    }
    notifOpen = false;
    if (api) api.stop();
    notifUserId = wanted;
    if (wanted) api.start();
  }

  function waitAtMost(promise, ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      const done = () => { clearTimeout(timer); resolve(); };
      promise.then(done, done);
    });
  }

  function goTo(link) {
    window.location.href = link.startsWith('/') ? link : url(link);
  }

  async function activateNotification(id) {
    const api = notifApi();
    const item = api && api.getState().items.find((it) => it.id === id);
    if (!item) return;
    const canGo = api.isInternalLink(item.linkUrl);
    // Wait (briefly) for the server so leaving the page cannot cancel the request; a failure is reverted by the service.
    if (!item.isRead) await waitAtMost(api.markRead(id), NAV_WAIT_MS);
    if (!canGo) return;
    setNotifOpen(false, false);
    goTo(item.linkUrl);
  }

  function runNotifAction(action) {
    const api = notifApi();
    if (!api) return;
    if (action === 'markall') api.markAllRead();
    else if (action === 'more') api.loadPage(false);
    else if (action === 'retry') api.loadPage(true);
  }

  if (notifApi()) notifApi().subscribe(onNotifState);

  document.addEventListener('click', (e) => {
    const target = e.target;
    if (!target || typeof target.closest !== 'function') return;
    if (target.closest('#notifTrigger')) {
      setNotifOpen(!notifOpen, false);
      return;
    }
    const action = target.closest('[data-notif-action]');
    if (action) {
      runNotifAction(action.getAttribute('data-notif-action'));
      return;
    }
    const entry = target.closest('[data-notif-id]');
    if (entry) {
      activateNotification(entry.getAttribute('data-notif-id'));
      return;
    }
    if (notifOpen && !target.closest('.notif')) setNotifOpen(false, false);
  });

  document.addEventListener('keydown', (e) => {
    if (!notifOpen || e.key !== 'Escape') return;
    e.preventDefault();
    setNotifOpen(false, true);
  });

  // Tab (or a click) that moves focus out of the open panel closes it; the panel never traps focus.
  document.addEventListener('focusout', (e) => {
    if (!notifOpen) return;
    const next = e.relatedTarget;
    if (!next || typeof next.closest !== 'function') return;
    if (next.closest('.notif')) return;
    setNotifOpen(false, false);
  });

  /* ---------- Logout (header + drawer) ---------- */
  document.addEventListener('click', (e) => {
    if (!e.target.closest('[data-action="logout"]')) return;
    AuthService.logout();
    window.location.href = AuthService.homeUrl();
  });

  window.addEventListener('petcare:auth-changed', renderHeader);

  renderHeader();
  // Re-validate the stored token once per page load; a revoked/expired one signs out (-> auth-changed).
  AuthService.refresh();
})();
