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
      { type: 'link', text: 'Quản lý tài khoản', file: 'admin-users.html' }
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

  /** Resolves NAV_BY_ROLE entries into { type, text, href|items, active } for the current page. */
  function buildRoleEntries(role, currentFile) {
    return (NAV_BY_ROLE[role] || []).map((entry) => {
      if (entry.type === 'group') {
        const items = entry.items.map((item) => leaf(item, currentFile));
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
    navModel = [home].concat(buildRoleEntries(user.role, currentFile));
    nav.innerHTML = navModel.map(entryMarkup).join('\n        ');
  }

  function renderHeader() {
    const user = AuthService.currentUser();
    renderMainNav(user);
    buildDrawer();
    document.querySelectorAll('[data-auth-slot="header"]').forEach((slot) => {
      slot.innerHTML = user ? userMarkup(user) : guestMarkup();
    });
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
