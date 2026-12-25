'use strict';
/**
 * H1 — header: nhóm menu thả xuống theo vai trò, menu avatar chỉ còn việc tài khoản,
 * ngăn kéo/chân trang cùng nguồn dữ liệu, và bỏ trang "Quản lý bác sĩ" của đối tác.
 * Nạp script THẬT (format.js, api.config.js, auth.service.js, header.js) trên DOM có cấu trúc cây (helpers/mini-dom.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { openHeaderPage, HEADER_SCRIPTS, FRONTEND } = require('./helpers/mini-dom');

const U = (role, extra = {}) => ({ token: 't', user: { id: `${role}-1`, role, status: 'active', fullName: 'Người Test', email: 'x@y.vn', ...extra } });
const open = (file, role, extra) => openHeaderPage({ file, session: role ? U(role, extra) : null, scripts: HEADER_SCRIPTS });

function navShape(page) {
  return page.$('.main-nav').children.map((el) => (el.tagName === 'A'
    ? { link: el.textContent, href: el.getAttribute('href') }
    : { group: el.querySelector('button').textContent, items: el.querySelectorAll('a').map((a) => [a.textContent, a.getAttribute('href')]) }));
}

const HOME = { link: 'Trang chủ', href: '../index.html' };
const EXPECTED = {
  provider: [
    HOME,
    { link: 'Tổng quan', href: 'provider-dashboard.html' },
    { group: 'Vận hành', items: [['Lịch hẹn', 'provider-bookings.html'], ['Giờ làm việc', 'provider-schedule.html']] },
    { group: 'Dịch vụ', items: [['Dịch vụ của tôi', 'provider-services.html'], ['Đánh giá', 'provider-reviews.html']] },
    { group: 'Cơ sở', items: [['Hồ sơ cơ sở', 'provider-profile.html'], ['Liên kết bác sĩ', 'provider-vet-links.html']] }
  ],
  vet: [
    HOME,
    { link: 'Tổng quan', href: 'vet-dashboard.html' },
    { group: 'Khám bệnh', items: [['Lịch khám của tôi', 'vet-bookings.html'], ['Lịch làm việc', 'vet-schedule.html']] },
    { link: 'Cơ sở liên kết', href: 'vet-facilities.html' }
  ],
  admin: [
    HOME,
    { link: 'Tổng quan quản trị', href: 'admin-dashboard.html' },
    { group: 'Đối tác', items: [['Duyệt đối tác', 'admin-partners.html'], ['Chuỗi chi nhánh', 'admin-providers.html']] },
    { link: 'Quản lý tài khoản', href: 'admin-users.html' },
    { link: 'Lịch hẹn', href: 'admin-bookings.html' } // R5
  ]
};
const DEFAULT_LINKS = [
  { link: 'Trang chủ', href: '../index.html' },
  { link: 'Dịch vụ Thú cưng', href: 'services.html' },
  { link: 'Cơ sở & Phòng khám', href: 'providers.html' },
  { link: 'Đặt lịch hẹn', href: 'booking.html' },
  { link: 'Trợ lý AI', href: 'ai-assistant.html' }
];
const CUSTOMER_EXTRA = [
  { link: 'Tổng quan', href: 'customer-dashboard.html' },
  { group: 'Của tôi', items: [['Lịch hẹn của tôi', 'customer-dashboard.html#bookingList'], ['Sổ sức khỏe', 'health-records.html'], ['Hồ sơ thú cưng', 'pet-profile.html']] }
];

test('(a) menu chính dựng đúng nhóm/mục (tên, đường dẫn) cho cả 4 vai trò và khách', () => {
  for (const role of ['provider', 'vet', 'admin']) {
    assert.deepEqual(navShape(open('account.html', role)), EXPECTED[role], role);
  }
  assert.deepEqual(navShape(open('account.html', 'customer')), [...DEFAULT_LINKS, ...CUSTOMER_EXTRA]);
  assert.deepEqual(navShape(open('booking.html', null)), DEFAULT_LINKS, 'khách vãng lai giữ nguyên liên kết hiện có');
});

test('(a) đối tác spa/hotel: ẩn Liên kết bác sĩ trên menu chính, Hồ sơ cơ sở thành liên kết trực tiếp', () => {
  for (const orgType of ['spa', 'hotel']) {
    const shape = navShape(open('provider-dashboard.html', 'provider', { orgType }));
    assert.deepEqual(shape, [
      HOME,
      { link: 'Tổng quan', href: 'provider-dashboard.html' },
      { group: 'Vận hành', items: [['Lịch hẹn', 'provider-bookings.html'], ['Giờ làm việc', 'provider-schedule.html']] },
      { group: 'Dịch vụ', items: [['Dịch vụ của tôi', 'provider-services.html'], ['Đánh giá', 'provider-reviews.html']] },
      { link: 'Hồ sơ cơ sở', href: 'provider-profile.html' }
    ], orgType);
  }
  assert.deepEqual(navShape(open('provider-dashboard.html', 'provider', { orgType: 'clinic' })), EXPECTED.provider, 'clinic giữ nguyên Liên kết bác sĩ');
});

test('(a) vai trò này không thấy mục của vai trò kia; không còn "Quản lý bác sĩ"', () => {
  const hrefsOf = (page) => page.$('.main-nav').querySelectorAll('a').map((a) => a.getAttribute('href'));
  const prefix = { provider: 'provider-', vet: 'vet-', admin: 'admin-' };
  for (const role of ['provider', 'vet', 'admin', 'customer']) {
    const page = open('account.html', role);
    const hrefs = hrefsOf(page);
    for (const other of Object.keys(prefix)) {
      if (other === role) continue;
      assert.ok(!hrefs.some((h) => h.startsWith(prefix[other])), `${role} không được thấy ${prefix[other]}*`);
    }
    if (role !== 'customer') assert.ok(!hrefs.some((h) => h.startsWith('customer-') || h.startsWith('health-') || h.startsWith('pet-')), `${role}: không có mục của chủ nuôi`);
    assert.ok(!page.$('.main-nav').textContent.includes('Quản lý bác sĩ'), role);
  }
  assert.equal(open('booking.html', null).$$('.nav-group').length, 0, 'khách không có nhóm');
});

test('(b) nút nhóm: thuộc tính ARIA đúng và danh sách ẩn bằng `hidden`', () => {
  const page = open('provider-dashboard.html', 'provider');
  const btns = page.$$('.nav-group-btn');
  assert.equal(btns.length, 3);
  for (const btn of btns) {
    assert.equal(btn.tagName, 'BUTTON');
    assert.equal(btn.getAttribute('type'), 'button');
    assert.equal(btn.getAttribute('aria-haspopup'), 'true');
    assert.equal(btn.getAttribute('aria-expanded'), 'false');
    const list = page.doc.getElementById(btn.getAttribute('aria-controls'));
    assert.ok(list && list.hidden, 'danh sách mặc định ẩn');
    assert.equal(list.getAttribute('aria-labelledby'), btn.id);
  }
});

test('(b) click (cũng là Enter/Space trên <button>) mở/đóng; một nhóm mở một lúc; click ngoài đóng', () => {
  const page = open('provider-dashboard.html', 'provider');
  const [ops, catalog] = page.$$('.nav-group-btn');
  const listOf = (btn) => page.doc.getElementById(btn.getAttribute('aria-controls'));

  page.click(ops);
  assert.equal(ops.getAttribute('aria-expanded'), 'true');
  assert.equal(listOf(ops).hidden, false);

  page.click(catalog);
  assert.equal(ops.getAttribute('aria-expanded'), 'false', 'mở nhóm khác đóng nhóm trước');
  assert.equal(listOf(ops).hidden, true);
  assert.equal(catalog.getAttribute('aria-expanded'), 'true');
  assert.equal(page.$$('.nav-group-btn[aria-expanded="true"]').length, 1);

  page.click(catalog);
  assert.equal(catalog.getAttribute('aria-expanded'), 'false', 'bấm lại đóng');

  page.click(ops);
  page.click(page.$('#outside'));
  assert.equal(ops.getAttribute('aria-expanded'), 'false', 'click ra ngoài đóng');
  assert.equal(listOf(ops).hidden, true);

  // click vào chính danh sách không đóng
  page.click(ops);
  page.click(listOf(ops).querySelector('a'));
  assert.equal(ops.getAttribute('aria-expanded'), 'true');
});

test('(b) Esc đóng và trả tiêu điểm về nút; bàn phím mũi tên di chuyển trong danh sách', () => {
  const page = open('provider-dashboard.html', 'provider');
  const [ops] = page.$$('.nav-group-btn');
  const list = page.doc.getElementById(ops.getAttribute('aria-controls'));
  const items = list.querySelectorAll('a');

  const down = page.key(ops, 'ArrowDown');
  assert.ok(down.defaultPrevented);
  assert.equal(ops.getAttribute('aria-expanded'), 'true', 'mũi tên xuống mở nhóm');
  assert.equal(page.doc.activeElement, items[0], 'tiêu điểm vào mục đầu');

  page.key(items[0], 'ArrowDown');
  assert.equal(page.doc.activeElement, items[1]);
  page.key(items[1], 'ArrowDown');
  assert.equal(page.doc.activeElement, items[0], 'vòng lại mục đầu');
  page.key(items[0], 'ArrowUp');
  assert.equal(page.doc.activeElement, items[1], 'mũi tên lên vòng về mục cuối');
  page.key(items[1], 'Home');
  assert.equal(page.doc.activeElement, items[0]);
  page.key(items[0], 'End');
  assert.equal(page.doc.activeElement, items[1]);

  page.key(items[1], 'Escape');
  assert.equal(ops.getAttribute('aria-expanded'), 'false');
  assert.equal(list.hidden, true);
  assert.equal(page.doc.activeElement, ops, 'Esc trả tiêu điểm về nút');

  // Esc khi không có nhóm nào mở: không làm gì
  assert.equal(page.key(ops, 'Escape').defaultPrevented, false);
});

test('(b) Tab rời khỏi nhóm thì đóng; chuyển tiêu điểm trong nhóm thì giữ mở', () => {
  const page = open('provider-dashboard.html', 'provider');
  const [ops] = page.$$('.nav-group-btn');
  const list = page.doc.getElementById(ops.getAttribute('aria-controls'));
  const items = list.querySelectorAll('a');

  page.click(ops);
  page.fire(ops, 'focusout', { relatedTarget: items[0] });
  assert.equal(ops.getAttribute('aria-expanded'), 'true', 'Tab từ nút vào mục: vẫn mở');
  page.fire(items[1], 'focusout', { relatedTarget: page.$('#outside') });
  assert.equal(ops.getAttribute('aria-expanded'), 'false', 'Tab ra ngoài: đóng');
  assert.equal(list.hidden, true);
});

test('(c) nhóm active + mục con aria-current theo trang hiện tại', () => {
  const cases = [
    ['provider', 'provider-bookings.html', 'Vận hành', 'Lịch hẹn'],
    ['provider', 'provider-reviews.html', 'Dịch vụ', 'Đánh giá'],
    ['provider', 'provider-vet-links.html', 'Cơ sở', 'Liên kết bác sĩ'],
    ['vet', 'vet-bookings.html', 'Khám bệnh', 'Lịch khám của tôi'],
    ['vet', 'vet-booking.html', 'Khám bệnh', 'Lịch khám của tôi'],
    ['vet', 'vet-schedule.html', 'Khám bệnh', 'Lịch làm việc'],
    ['admin', 'admin-partners.html', 'Đối tác', 'Duyệt đối tác'],
    ['admin', 'admin-providers.html', 'Đối tác', 'Chuỗi chi nhánh'],
    ['customer', 'health-records.html', 'Của tôi', 'Sổ sức khỏe'],
    ['customer', 'pet-profile.html', 'Của tôi', 'Hồ sơ thú cưng']
  ];
  for (const [role, file, groupText, itemText] of cases) {
    const page = open(file, role);
    const groups = page.$$('.nav-group');
    for (const g of groups) {
      const btn = g.querySelector('button');
      const isThis = btn.textContent === groupText;
      assert.equal(btn.classList.contains('active'), isThis, `${file}: nhóm ${btn.textContent}`);
      for (const a of g.querySelectorAll('a')) {
        const should = isThis && a.textContent === itemText;
        assert.equal(a.getAttribute('aria-current') === 'page', should, `${file}: mục ${a.textContent}`);
      }
    }
  }
  // liên kết thường
  const dash = open('provider-dashboard.html', 'provider');
  const dashLink = dash.$$('a.nav-link').find((a) => a.textContent === 'Tổng quan');
  assert.ok(dashLink.classList.contains('active'));
  assert.equal(dashLink.getAttribute('aria-current'), 'page');
  assert.equal(dash.$$('.nav-group-btn.active').length, 0, 'trang tổng quan: không nhóm nào active');
  const fac = open('vet-facilities.html', 'vet').$$('a.nav-link').find((a) => a.textContent === 'Cơ sở liên kết');
  assert.ok(fac.classList.contains('active'));
  const home = open('index.html', 'admin').$$('a.nav-link').find((a) => a.textContent === 'Trang chủ');
  assert.ok(home.classList.contains('active'));
  // "Lịch hẹn của tôi" là mốc trong trang tổng quan nên không đánh dấu hiện hành
  const cust = open('customer-dashboard.html', 'customer');
  assert.equal(cust.$$('.nav-group a[aria-current="page"]').length, 0);
  assert.ok(cust.$$('a.nav-link').find((a) => a.textContent === 'Tổng quan').classList.contains('active'));
});

function popoverShape(page) {
  const pop = page.$('#accountPopover');
  return {
    who: pop.querySelector('.account-who').textContent,
    items: pop.querySelectorAll('[role="menuitem"]').map((el) => [el.textContent, el.getAttribute('href')])
  };
}

test('(d) menu avatar chỉ còn khối who + Tài khoản của tôi + Đổi mật khẩu + Đăng xuất (4 vai trò)', () => {
  for (const role of ['customer', 'provider', 'vet', 'admin']) {
    const page = open('account.html', role);
    const shape = popoverShape(page);
    assert.deepEqual(shape.items, [
      ['Tài khoản của tôi', 'account.html'],
      ['Đổi mật khẩu', 'change-password.html'],
      ['Đăng xuất', null]
    ], role);
    assert.ok(shape.who.includes('Người Test') && shape.who.includes('x@y.vn'));
    assert.ok(!page.$('#accountPopover').textContent.includes('Bảng điều khiển'), role);
  }
});

test('(d) mustChangePassword giữ như cũ: avatar chỉ Đổi mật khẩu + Đăng xuất, nav không dựng nhóm', () => {
  for (const role of ['vet', 'provider', 'admin', 'customer']) {
    const page = open('change-password.html', role, { mustChangePassword: true });
    assert.deepEqual(popoverShape(page).items, [['Đổi mật khẩu', 'change-password.html'], ['Đăng xuất', null]], role);
    assert.equal(page.$$('.nav-group').length, 0, `${role}: không nhóm`);
    assert.ok(!page.$('.header-cta'), `${role}: không nút Đặt lịch`);
  }
});

test('(d) nút Đặt lịch chỉ cho chủ nuôi', () => {
  assert.ok(open('account.html', 'customer').$('.header-cta'));
  for (const role of ['provider', 'vet', 'admin']) assert.equal(open('account.html', role).$('.header-cta'), null, role);
});

test('(d) menu avatar vẫn mở/đóng bằng click và Esc (không bị nhóm menu làm hỏng)', () => {
  const page = open('account.html', 'provider');
  const trigger = page.$('#accountTrigger');
  const pop = page.$('#accountPopover');
  const [ops] = page.$$('.nav-group-btn');
  page.click(ops);
  page.click(trigger);
  assert.equal(pop.hidden, false);
  assert.equal(ops.getAttribute('aria-expanded'), 'false', 'mở avatar đóng nhóm đang mở');
  page.click(ops);
  assert.equal(pop.hidden, true, 'mở nhóm đóng avatar');
  assert.equal(ops.getAttribute('aria-expanded'), 'true');
});

test('(e) ngăn kéo cùng cấu trúc với menu chính; phần tài khoản chỉ 3 việc', () => {
  for (const role of ['provider', 'vet', 'admin', 'customer']) {
    const page = open('account.html', role);
    const drawer = page.$('#mobileDrawer');
    assert.ok(drawer, `${role}: có ngăn kéo`);
    const nav = drawer.querySelector('.mobile-nav-links');
    const shape = nav.children.map((el) => (el.tagName === 'A'
      ? { link: el.textContent, href: el.getAttribute('href') }
      : { group: el.querySelector('summary').textContent, items: el.querySelectorAll('a').map((a) => [a.textContent, a.getAttribute('href')]) }));
    assert.deepEqual(shape, navShape(page), `${role}: ngăn kéo khớp menu chính`);
    for (const g of nav.querySelectorAll('details')) assert.ok(g.classList.contains('drawer-group'));

    const auth = drawer.querySelector('[data-drawer-auth]');
    assert.deepEqual(auth.querySelectorAll('a, button').map((el) => el.textContent), ['Tài khoản của tôi', 'Đổi mật khẩu', 'Đăng xuất'], role);
  }
  const guest = open('booking.html', null);
  assert.deepEqual(guest.$('#mobileDrawer .mobile-nav-links').querySelectorAll('a').map((a) => a.textContent), DEFAULT_LINKS.map((l) => l.link));
});

test('(e) ngăn kéo: nhóm chứa trang hiện tại mở sẵn, mục hiện hành có aria-current', () => {
  const page = open('provider-schedule.html', 'provider');
  const groups = page.$$('#mobileDrawer details');
  const open_ = groups.filter((g) => g.hasAttribute('open'));
  assert.equal(open_.length, 1);
  assert.equal(open_[0].querySelector('summary').textContent, 'Vận hành');
  assert.equal(page.$$('#mobileDrawer a[aria-current="page"]').map((a) => a.textContent).join(), 'Giờ làm việc');
});

test('(e) chân trang rút gọn: Bảng điều khiển + Tài khoản của tôi + Đổi mật khẩu + Đăng xuất', () => {
  const DASH = { customer: 'customer-dashboard.html', provider: 'provider-dashboard.html', vet: 'vet-dashboard.html', admin: 'admin-dashboard.html' };
  for (const role of Object.keys(DASH)) {
    const page = open('account.html', role);
    const items = page.$('[data-auth-slot="footer-account"]').querySelectorAll('a, button').map((el) => [el.textContent, el.getAttribute('href')]);
    assert.deepEqual(items, [
      ['Bảng điều khiển', DASH[role]],
      ['Tài khoản của tôi', 'account.html'],
      ['Đổi mật khẩu', 'change-password.html'],
      ['Đăng xuất', null]
    ], role);
  }
  const must = open('change-password.html', 'vet', { mustChangePassword: true });
  assert.deepEqual(must.$('[data-auth-slot="footer-account"]').querySelectorAll('a, button').map((e) => e.textContent), ['Đổi mật khẩu', 'Đăng xuất']);
});

test('(e) đổi trạng thái đăng nhập dựng lại menu (không nhóm dư, không nghe sự kiện hai lần)', () => {
  const page = open('account.html', 'provider');
  page.authChanged();
  page.authChanged();
  assert.equal(page.$$('.nav-group').length, 3);
  assert.equal(page.$$('#mobileDrawer').length, 1, 'chỉ một ngăn kéo');
  const [ops] = page.$$('.nav-group-btn');
  page.click(ops);
  assert.equal(ops.getAttribute('aria-expanded'), 'true');
});

function walk(dir, out = []) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    if (fs.statSync(full).isDirectory()) walk(full, out); else out.push(full);
  }
  return out;
}

test('(f) không còn tham chiếu provider-vets.html trong frontend/; tệp trang đã xóa', () => {
  assert.ok(!fs.existsSync(path.join(FRONTEND, 'pages/provider-vets.html')));
  assert.ok(!fs.existsSync(path.join(FRONTEND, 'js/pages/provider-vets.js')));
  const hits = walk(FRONTEND)
    .filter((f) => /\.(html|js|css)$/.test(f))
    .filter((f) => /provider-vets/.test(fs.readFileSync(f, 'utf8')))
    .map((f) => path.relative(FRONTEND, f));
  assert.deepEqual(hits, []);
});

test('(f) các trang đối tác không còn liên kết "Quản lý bác sĩ" trong HTML tĩnh', () => {
  const pagesDir = path.join(FRONTEND, 'pages');
  for (const f of fs.readdirSync(pagesDir).filter((n) => /^provider-.*\.html$/.test(n))) {
    assert.ok(!/Quản lý bác sĩ/i.test(fs.readFileSync(path.join(pagesDir, f), 'utf8')), f);
  }
});

test('(g) XSS: tên/email có HTML được escape ở menu avatar, ngăn kéo và nhãn', () => {
  const evil = '<img src=x onerror=alert(1)>';
  const page = open('account.html', 'provider', { fullName: evil, email: `a"${evil}@x.vn` });
  const html = page.$('#accountPopover').innerHTML + page.$('[data-drawer-auth]').innerHTML + page.$('.header-account').innerHTML;
  assert.ok(!html.includes('<img src=x'), 'không chèn thẻ từ tên');
  assert.ok(html.includes('&lt;img src=x'), 'tên được escape');
  assert.equal(page.$$('img').length, 0);
});

test('(h) tĩnh: header.js không có style=/onclick/console; lớp CSS của nhóm đã được định nghĩa', () => {
  const js = fs.readFileSync(path.join(FRONTEND, 'js/components/header.js'), 'utf8');
  assert.ok(!/\sstyle\s*=/.test(js) && !/\son[a-z]+\s*=/.test(js) && !/console\./.test(js));
  const css = fs.readdirSync(path.join(FRONTEND, 'css')).filter((f) => f.endsWith('.css'))
    .map((f) => fs.readFileSync(path.join(FRONTEND, 'css', f), 'utf8')).join('\n');
  for (const cls of ['nav-group', 'nav-group-btn', 'nav-group-caret', 'nav-group-list', 'nav-group-item', 'drawer-group', 'drawer-group-summary', 'drawer-group-items']) {
    assert.ok(new RegExp(`\\.${cls}(?![\\w-])`).test(css), `thiếu .${cls}`);
  }
  assert.ok(/\.nav-group-list\[hidden\]/.test(css), 'danh sách ẩn bằng thuộc tính hidden phải thắng display');
  assert.ok(!/:hover\s*[>+~ ]\s*\.nav-group-list/.test(css), 'không hover-only');
});
