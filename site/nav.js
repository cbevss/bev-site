/*
 * Top bar behaviour shared by every page.
 *
 * Once someone has signed in with Discord, this adds a Dashboard tab between Features and Support
 * and turns the "Sign in with Discord" button into the account pill: their Discord picture, "Signed in as <name>"
 * and Sign out. Site admins also get an Admin tab.
 * It only ever asks this site's own backend whether a session exists (/api/me). No token or secret is involved.
 *
 * The backend sets a plain "bev_in" flag when you sign in, so the tab can appear immediately.
 * The flag is only a hint for the top bar. Every page and every API call still checks the real,
 * encrypted session, so clearing or forging the flag (or the admin hint) changes nothing but what the top bar shows.
 *
 * It also lets visitors close the announcement banner: a "bev_banner" cookie remembers which one they closed.
 */
(function (root) {
  'use strict';

  var doc = root.document;
  if (!doc) return;

  // Inside the BEV Windows app: hide the "Install the app" buttons.
  if (/\bBEVDesktop\//.test((root.navigator && root.navigator.userAgent) || '')) doc.documentElement.classList.add('inapp');
  // On phones and tablets: hide the Windows app download too, since it can't be installed there.
  (function () {
    var nav = root.navigator || {};
    var ua = nav.userAgent || '';
    var ipadAsMac = /Macintosh/.test(ua) && (nav.maxTouchPoints || 0) > 1;
    if (/Android|iPhone|iPad|iPod|Mobile|Silk|Kindle|BlackBerry|Opera Mini|IEMobile/i.test(ua) || ipadAsMac) doc.documentElement.classList.add('mobile');
  })();

  var FLAG = /(?:^|;\s*)bev_in=1(?:;|$)/;
  var secure = root.location.protocol === 'https:' ? '; Secure' : '';

  function flagged() { return FLAG.test(doc.cookie); }

  // Normally set by the backend at sign-in. This covers a session that began before the flag existed.
  function setFlag() {
    if (!flagged()) doc.cookie = 'bev_in=1; Path=/; SameSite=Lax; Max-Age=7200' + secure;
  }

  function clearFlag() {
    doc.cookie = 'bev_in=; Path=/; SameSite=Lax; Max-Age=0' + secure;
  }

  function supportTab(tabs) {
    return Array.prototype.find.call(tabs.children, function (n) { return n.textContent.trim() === 'Support'; }) || null;
  }

  function show(signedIn) {
    var tabs = doc.querySelector('.tabs');
    if (tabs) {
      var tab = tabs.querySelector('[data-dash]');
      if (signedIn && !tab) {
        tab = doc.createElement('a');
        tab.className = 'tab';
        tab.href = '/dashboard';
        tab.textContent = 'Dashboard';
        tab.setAttribute('data-dash', '');
        // Order: Home, Features, Dashboard, Status, (Admin), Support.
        tabs.insertBefore(tab, tabs.querySelector('[data-status]') || supportTab(tabs));
      } else if (!signedIn && tab && !tab.hasAttribute('data-static')) {
        tab.remove();
      }
    }
    var inBtn = doc.getElementById('navin');
    var acct = doc.getElementById('acct') || doc.getElementById('navout');
    if (inBtn) inBtn.hidden = signedIn;
    if (acct) acct.hidden = !signedIn;
    if (!signedIn) {
      adminTab(false);
      rememberMe(null);
      showMe(null);
    }
  }

  /* ---------- "Signed in as" with the person's Discord picture ---------- */

  // Remembered for this browser tab only, so the name appears straight away on the next page.
  function cachedMe() {
    try { return JSON.parse(root.sessionStorage.getItem('bev_me') || 'null'); } catch (e) { return null; }
  }
  function rememberMe(user) {
    try {
      if (user) root.sessionStorage.setItem('bev_me', JSON.stringify({ id: String(user.id), name: String(user.name), avatar: user.avatar || null,
        picture: user.picture || null, username: user.username || null, account: !!user.account }));
      else root.sessionStorage.removeItem('bev_me');
    } catch (e) { /* storage blocked: the name still appears once /api/me answers */ }
  }

  function pictureUrl(user) {
    // A BEV account's own picture first (served by this site), then the linked Discord picture.
    if (typeof user.picture === 'string' && /^\/img\/a\/[A-Za-z0-9_-]+\?v=\d+$/.test(user.picture)) return user.picture;
    var ok = /^\d{5,25}$/.test(String(user.id)) && typeof user.avatar === 'string' && /^(a_)?[0-9a-f]{32}$/.test(user.avatar);
    return ok ? 'https://cdn.discordapp.com/avatars/' + user.id + '/' + user.avatar + '.png?size=64' : null;
  }

  function letter(name) {
    var span = doc.createElement('span');
    span.className = 'av xs';
    span.id = 'navav';
    span.setAttribute('aria-hidden', 'true');
    span.textContent = (String(name || '?').trim().charAt(0) || '?').toUpperCase();
    return span;
  }

  // The top bar's account button: just the profile picture. Clicking it opens a small menu
  // (profile, settings, dashboard, sign out) instead of going straight to a page.
  function meLink() {
    var me = doc.getElementById('navme');
    if (!me || me.tagName === 'BUTTON') return me;
    var box = doc.getElementById('acct');
    var btn = doc.createElement('button');
    btn.type = 'button';
    btn.className = 'acctpic';
    btn.id = 'navme';
    btn.hidden = me.hidden;
    btn.setAttribute('aria-haspopup', 'menu');
    btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-controls', 'acctmenu');
    btn.setAttribute('aria-label', 'Your account');
    var pic = doc.getElementById('navav');
    btn.appendChild(pic);
    // On phones (inside the opened menu) the button is a full-width row: picture, name and @username.
    var rowtx = doc.createElement('span');
    rowtx.className = 'acctrowtx';
    rowtx.setAttribute('aria-hidden', 'true');
    var rowname = doc.createElement('b');
    rowname.id = 'navrowname';
    rowname.setAttribute('translate', 'no');
    var rowhandle = doc.createElement('span');
    rowhandle.id = 'navrowhandle';
    rowhandle.setAttribute('translate', 'no');
    rowtx.appendChild(rowname);
    rowtx.appendChild(rowhandle);
    var chev = doc.createElement('span');
    chev.className = 'acctchev';
    chev.setAttribute('aria-hidden', 'true');
    chev.textContent = '▾';
    btn.appendChild(rowtx);
    btn.appendChild(chev);
    var name = doc.getElementById('navname');

    var menu = doc.createElement('div');
    menu.className = 'acctmenu';
    menu.id = 'acctmenu';
    menu.setAttribute('role', 'menu');
    menu.hidden = true;
    var head = doc.createElement('div');
    head.className = 'amhead';
    var who = doc.createElement('div');
    who.className = 'amwho';
    who.appendChild(name);
    var handle = doc.createElement('span');
    handle.id = 'navhandle';
    handle.className = 'amhandle';
    handle.setAttribute('translate', 'no');
    who.appendChild(handle);
    head.appendChild(who);
    menu.appendChild(head);
    function item(id, icon, label, href) {
      var a = doc.createElement(href ? 'a' : 'button');
      if (href) a.href = href; else a.type = 'button';
      a.id = id;
      a.className = 'amitem';
      a.setAttribute('role', 'menuitem');
      a.tabIndex = -1;
      var i = doc.createElement('span'); i.className = 'amicon'; i.setAttribute('aria-hidden', 'true'); i.textContent = icon;
      var t = doc.createElement('span'); t.textContent = label;
      a.appendChild(i); a.appendChild(t);
      menu.appendChild(a);
      return a;
    }
    item('amprofile', '👤', 'Your profile', '/account');
    item('amedit', '✏️', 'Edit profile', '/account#profile');
    item('amsettings', '⚙️', 'Account settings', '/account#account');
    item('amsecurity', '🔒', 'Sign-in & security', '/account#security');
    item('amdash', '🧭', 'Dashboard', '/dashboard');
    var line = doc.createElement('hr'); line.className = 'amline'; menu.appendChild(line);
    var out = doc.getElementById('navout');
    out.className = 'amitem amout';
    out.setAttribute('role', 'menuitem');
    out.tabIndex = -1;
    out.textContent = '';
    var oi = doc.createElement('span'); oi.className = 'amicon'; oi.setAttribute('aria-hidden', 'true'); oi.textContent = '🚪';
    var ot = doc.createElement('span'); ot.id = 'navouttx'; ot.textContent = 'Sign out';
    out.appendChild(oi); out.appendChild(ot);
    menu.appendChild(out);

    box.replaceChildren(btn, menu);
    box.classList.add('acctwrap');

    var items = function () { return [].slice.call(menu.querySelectorAll('.amitem')).filter(function (x) { return !x.hidden; }); };
    // The menu is placed against the window (not inside the header, which cuts off anything that sticks out of it),
    // under the picture, right edges lined up, and always fully on screen.
    function place() {
      var b = btn.getBoundingClientRect(), vw = doc.documentElement.clientWidth;
      var wide = b.width > 120;              // the full-width row on phones
      menu.style.width = wide ? b.width + 'px' : '';
      var w = menu.offsetWidth || 240;
      var left = Math.min(Math.max(8, b.right - w), vw - w - 8);
      menu.style.left = Math.max(8, left) + 'px';
      // Below the button, or above it when there isn't room below (and there is above).
      var h = menu.scrollHeight, below = root.innerHeight - b.bottom - 20, above = b.top - 20;
      var up = h > below && above > below;
      menu.style.top = (up ? Math.max(8, b.top - 10 - Math.min(h, above)) : b.bottom + 10) + 'px';
      menu.style.maxHeight = Math.max(160, up ? above : below) + 'px';
    }
    root.addEventListener('resize', function () { if (!menu.hidden) place(); });
    root.addEventListener('scroll', function () { if (!menu.hidden) place(); }, { passive: true });
    function open(focusFirst) {
      menu.hidden = false;
      btn.setAttribute('aria-expanded', 'true');
      place();
      if (focusFirst) { var f = items()[0]; if (f) f.focus(); }
    }
    function close(back) {
      if (menu.hidden) return;
      menu.hidden = true;
      btn.setAttribute('aria-expanded', 'false');
      if (back) btn.focus();
    }
    btn.addEventListener('click', function () { if (menu.hidden) open(false); else close(false); });
    btn.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open(true); }
    });
    menu.addEventListener('keydown', function (e) {
      var list = items(), i = list.indexOf(doc.activeElement);
      if (e.key === 'Escape') { e.preventDefault(); close(true); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); list[(i + 1) % list.length].focus(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); list[(i - 1 + list.length) % list.length].focus(); }
      else if (e.key === 'Home') { e.preventDefault(); list[0].focus(); }
      else if (e.key === 'End') { e.preventDefault(); list[list.length - 1].focus(); }
      else if (e.key === 'Tab') close(false);
    });
    menu.addEventListener('click', function (e) { if (e.target.closest('a.amitem')) close(false); });
    doc.addEventListener('click', function (e) { if (!box.contains(e.target)) close(false); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape') close(true); });
    return btn;
  }

  // The top bar's Sign in button goes to the BEV account sign-in page.
  function signInButton() {
    var b = doc.getElementById('navin');
    if (!b) return;
    if (b.getAttribute('href') === '/auth/login') b.setAttribute('href', '/login');
    if (/Sign in with Discord/.test(b.textContent)) b.textContent = 'Sign in';
    var here = root.location.pathname + root.location.search;
    if (!/^\/(login|signup|forgot|reset|verify)?$/.test(root.location.pathname) && here !== '/') b.setAttribute('href', '/login?back=' + encodeURIComponent(here));
  }

  // What /api/me says, as the top bar shows it: the account's display name and picture.
  function fromMe(d) {
    if (d && d.account) return { id: d.user && d.user.id ? String(d.user.id) : 'acct:' + d.account.username, name: d.account.display_name,
      username: d.account.username, picture: d.account.avatar || null, avatar: d.user ? d.user.avatar : null, account: true };
    return d && d.user && d.user.name ? d.user : null;
  }

  function showMe(user) {
    var me = meLink();
    if (!me) return;
    if (!user || typeof user.name !== 'string' || !user.name) { me.hidden = true; return; }
    var name = doc.getElementById('navname');
    name.textContent = user.name;
    name.setAttribute('translate', 'no');
    name.title = user.name;   // the whole name on hover, when a long one is cut short
    var handle = doc.getElementById('navhandle');
    if (handle) { handle.textContent = user.username ? '@' + user.username : ''; handle.hidden = !user.username; }
    var rowname = doc.getElementById('navrowname'), rowhandle = doc.getElementById('navrowhandle');
    if (rowname) rowname.textContent = user.name;
    if (rowhandle) rowhandle.textContent = user.username ? '@' + user.username : 'Your account';
    var prof = doc.getElementById('amprofile');
    if (prof) prof.href = user.username ? '/u/' + encodeURIComponent(user.username) : '/account';
    me.setAttribute('aria-label', 'Your account: ' + user.name);
    me.title = user.name;
    var old = doc.getElementById('navav');
    var url = pictureUrl(user);
    if (!(url && old.tagName === 'IMG' && old.getAttribute('src') === url)) {
      var pic = letter(user.name);
      if (url) {
        pic = doc.createElement('img');
        pic.className = 'av xs';
        pic.id = 'navav';
        pic.alt = '';
        pic.width = 36;
        pic.height = 36;
        pic.addEventListener('error', function () { pic.replaceWith(letter(user.name)); });
        pic.src = url;
      }
      old.replaceWith(pic);
    }
    me.hidden = false;
  }

  // The Admin tab, for site admins only. Remembered for this browser tab so it appears straight away.
  function adminTab(isAdmin) {
    try {
      if (isAdmin) root.sessionStorage.setItem('bev_admin', '1');
      else root.sessionStorage.removeItem('bev_admin');
    } catch (e) { /* storage blocked: the tab still appears after /api/me answers */ }
    var tabs = doc.querySelector('.tabs');
    if (!tabs) return;
    var tab = tabs.querySelector('[data-admin]');
    if (isAdmin && !tab) {
      tab = doc.createElement('a');
      tab.className = 'tab';
      tab.href = '/admin';
      tab.setAttribute('data-admin', '');
      tab.textContent = 'Admin';
      tabs.insertBefore(tab, supportTab(tabs));
    } else if (!isAdmin && tab && !tab.hasAttribute('data-static')) {
      tab.remove();
    }
  }

  function adminHint() {
    try { return root.sessionStorage.getItem('bev_admin') === '1'; } catch (e) { return false; }
  }

  function signOut() {
    var btn = doc.getElementById('navout');
    btn.disabled = true;
    root.fetch('/auth/logout', { method: 'POST', credentials: 'same-origin' })
      .then(function (r) {
        if (!r.ok) throw new Error('sign-out failed');
        clearFlag();
        btn.disabled = false;
        doc.dispatchEvent(new root.Event('bev:signedout'));
        if (/^\/(dashboard|account|admin)/.test(root.location.pathname)) root.location.assign('/');
      })
      .catch(function () {
        // Still signed in, so say so instead of pretending otherwise.
        btn.disabled = false;
        var tx = doc.getElementById('navouttx') || btn;
        tx.textContent = 'Try again';
        root.setTimeout(function () { tx.textContent = 'Sign out'; }, 4000);
      });
  }

  // The announcement banner (added by the site's backend) can be closed. The cookie tells the backend
  // not to add this banner again; a new or changed banner has a new id, so it shows again.
  function banner() {
    var box = doc.getElementById('sitebanner');
    var close = doc.getElementById('sbclose');
    if (!box || !close) return;
    var id = box.getAttribute('data-id') || '';
    close.hidden = !/^[0-9a-f]{12}$/.test(id);
    close.addEventListener('click', function () {
      doc.cookie = 'bev_banner=' + id + '; Path=/; SameSite=Lax; Max-Age=31536000' + secure;
      box.remove();
    });
  }

  // What's new: after an update, people who are signed in get a popup listing every change since the last one they
  // saw (the list is in updates.js). "Got it" is saved to their account, so it doesn't show again on any device
  // until the next update. The browser keeps a copy too, so pages don't have to ask each time.
  var newsShown = false;
  function seenKey(user) { return 'bev_seen_update_' + user.id; }
  function seenHere(user) { try { return root.localStorage.getItem(seenKey(user)); } catch (e) { return null; } }
  function rememberSeen(user, id) { try { root.localStorage.setItem(seenKey(user), id); } catch (e) { /* storage blocked */ } }

  function unseenUpdates(list, seen) {
    if (!seen) return list.slice(0, 1);                  // never pressed Got it: just the latest update
    // Compared by place in the full list, so an update this reader doesn't get (admin-only) still counts as a marker.
    var all = (root.BEV_UPDATES || []).map(function (u) { return u.id; });
    var stop = all.indexOf(seen);
    var out = [];
    for (var i = 0; i < list.length && out.length < 10; i++) {
      if (list[i].id === seen || (stop >= 0 && all.indexOf(list[i].id) >= stop)) break;
      out.push(list[i]);
    }
    return out;
  }

  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function newsDialog(updates, onGotIt) {
    var box = el('dialog', 'askbox newsbox');
    box.setAttribute('aria-labelledby', 'newstitle');
    var head = el('h2', 'disp', "What's new on BEV");
    head.id = 'newstitle';
    box.appendChild(head);
    var count = updates.reduce(function (n, u) { return n + u.changes.length; }, 0);
    box.appendChild(el('p', 'newssub', count === 1 ? 'There is 1 change since you last visited.' : 'There are ' + count + ' changes since you last visited.'));
    var list = el('div', 'newslist');
    list.id = 'newslist';
    list.tabIndex = 0;
    updates.forEach(function (u) {
      list.appendChild(el('h3', 'newsver', 'Update ' + u.id + (u.date ? ' · ' + u.date : '')));
      u.changes.forEach(function (c) {
        var item = el('div', 'newsitem');
        item.appendChild(el('b', 'newsname', c.title));
        item.appendChild(el('p', null, c.text));
        list.appendChild(item);
      });
    });
    box.appendChild(list);
    var row = el('div', 'newsrow');
    var ok = el('button', 'newsok', '✅ Got it');
    ok.type = 'button';
    ok.id = 'newsok';
    row.appendChild(ok);
    box.appendChild(row);
    // Nothing else on the page works until Got it is pressed: no Escape, no clicking or scrolling behind it.
    var page = doc.documentElement;
    ok.addEventListener('click', function () { onGotIt(); box.close(); box.remove(); page.classList.remove('newsopen'); });
    box.addEventListener('cancel', function (e) { e.preventDefault(); });
    page.classList.add('newsopen');
    doc.body.appendChild(box);
    if (typeof box.showModal === 'function') box.showModal(); else box.setAttribute('open', '');
    ok.focus();
    return box;
  }

  // Changes marked admin: true are only for site admins: everyone else never sees them, and an update with
  // nothing else in it doesn't make the popup appear for them at all.
  function forReader(list, isAdmin) {
    if (!Array.isArray(list)) return [];
    return list.map(function (u) {
      var changes = (u.changes || []).filter(function (c) { return isAdmin || !c.admin; });
      return (u.admin && !isAdmin) || !changes.length ? null : { id: u.id, date: u.date, changes: changes };
    }).filter(Boolean);
  }

  function whatsNew(user, isAdmin) {
    var guess = forReader(root.BEV_UPDATES, !!isAdmin);
    if (newsShown || !user || !user.id || !guess.length) return;
    if (seenHere(user) === guess[0].id) return;
    newsShown = true;
    root.fetch('/api/updates', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (!d) { newsShown = false; return; }
        // The site says whether they're a site admin, so admin-only changes go only to admins.
        var list = forReader(root.BEV_UPDATES, d.admin === true);
        if (!list.length) return;
        var latest = list[0].id;
        var seen = d.seen || seenHere(user);
        if (seen === latest) { rememberSeen(user, latest); return; }
        var updates = unseenUpdates(list, seen);
        if (!updates.length) return;
        newsDialog(updates, function () {
          rememberSeen(user, latest);
          root.fetch('/api/updates', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' },
                                       body: JSON.stringify({ version: latest }) }).catch(function () { /* the browser still remembers */ });
        });
      })
      .catch(function () { newsShown = false; });
  }

  /* ---------- Christmas: 1 to 26 December (UK time), then back to normal by itself ----------
     ?xmas=1 shows it any day (to preview it), ?xmas=0 hides it. */
  function christmasNow() {
    try {
      var q = new URLSearchParams(root.location.search).get('xmas');
      if (q === '1') return true;
      if (q === '0') return false;
    } catch (e) { /* old browsers */ }
    var parts;
    try {
      parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', month: 'numeric', day: 'numeric' }).formatToParts(new Date());
    } catch (e) { parts = null; }
    var month = parts ? Number(parts.find(function (p) { return p.type === 'month'; }).value) : new Date().getMonth() + 1;
    var day = parts ? Number(parts.find(function (p) { return p.type === 'day'; }).value) : new Date().getDate();
    return month === 12 && day >= 1 && day <= 26;
  }
  function snowOn() { try { return root.localStorage.getItem('bev-snow') !== 'off'; } catch (e) { return true; } }
  function christmas() {
    if (!christmasNow()) return;
    doc.documentElement.classList.add('xmas');
    // The page's scrollbar becomes a candy cane: a hook at the top and red-and-white stripes that turn as you scroll.
    // Chrome only uses page-wide scrollbar rules for the page's own scrollbar, so they're added only while it's Christmas.
    var cane = doc.createElement('style');
    cane.id = 'xmascane';
    cane.textContent = '   (nav.js moves them). Chrome, Edge and Safari on computers; Firefox gets red and white; phones hide scrollbars. */\n::-webkit-scrollbar{width:16px}\n::-webkit-scrollbar-track{background:#0B1020;border-left:1px solid rgba(255,255,255,.06)}\n::-webkit-scrollbar-thumb{border:3px solid #0B1020;border-radius:999px;\n  background:repeating-linear-gradient(-45deg,#E11D2E 0 5px,#FFFFFF 5px 10px);\n  box-shadow:inset -2px 0 3px rgba(0,0,0,.25),inset 2px 0 2px rgba(255,255,255,.35)}\n::-webkit-scrollbar-thumb:hover{background:repeating-linear-gradient(-45deg,#F43F5E 0 5px,#FFFFFF 5px 10px)}\n::-webkit-scrollbar-button:single-button:vertical:decrement{display:block;width:16px;height:28px;background:#0B1020 url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 16 28\'%3E%3Cdefs%3E%3Cpattern id=\'s\' width=\'6\' height=\'6\' patternUnits=\'userSpaceOnUse\' patternTransform=\'rotate(45)\'%3E%3Crect width=\'6\' height=\'6\' fill=\'%23fff\'/%3E%3Crect width=\'3\' height=\'6\' fill=\'%23E11D2E\'/%3E%3C/pattern%3E%3C/defs%3E%3Cpath d=\'M12.5 28V9.5a4.5 4.5 0 0 0-9 0v1.5\' fill=\'none\' stroke=\'url(%23s)\' stroke-width=\'5\' stroke-linecap=\'round\'/%3E%3C/svg%3E") no-repeat center/14px 26px}\n::-webkit-scrollbar-button:single-button:vertical:increment{display:none}' +
      '@supports not selector(::-webkit-scrollbar){html{scrollbar-color:#E11D2E #F8FAFC}}' +
      '\n::-webkit-scrollbar-thumb,::-webkit-scrollbar-thumb:hover{background-position:0 0px}';
    doc.head.appendChild(cane);
    // The last rule is the stripes' position. Only that one rule is changed while scrolling, which costs almost nothing;
    // a variable on the page would make the browser restyle every element on every scroll frame.
    var caneRule = null;
    try { caneRule = cane.sheet.cssRules[cane.sheet.cssRules.length - 1]; } catch (e) { /* no stylesheet access */ }
    // Chrome only restyles the page's scrollbar (the candy cane) when it's redrawn, so redraw it once now.
    var html = doc.documentElement;
    html.style.overflow = 'hidden';
    void html.offsetHeight;
    html.style.overflow = '';
    // A garland of lights along the top, and a festive line under the top bar.
    var lights = doc.createElement('div');
    lights.className = 'xmaslights';
    lights.setAttribute('aria-hidden', 'true');
    // Four layers, one per colour, so the browser fades 4 things instead of 40.
    for (var g = 0; g < 4; g++) {
      var strand = doc.createElement('span');
      for (var i = 0; i < 40; i++) strand.appendChild(doc.createElement('i'));
      lights.appendChild(strand);
    }
    doc.body.insertBefore(lights, doc.body.firstChild);
    var nav = doc.querySelector('header.nav');
    if (nav) {
      var hello = doc.createElement('p');
      hello.className = 'xmashello wrap';
      hello.innerHTML = '<span aria-hidden="true">🎄</span> Merry Christmas from BEV! <span aria-hidden="true">🎁</span>';
      nav.insertAdjacentElement('afterend', hello);
    }
    // Snow: light, stops when the tab is hidden, never for people who prefer less motion, and can be switched off.
    var reduce = root.matchMedia && root.matchMedia('(prefers-reduced-motion: reduce)').matches;
    var toggle = doc.createElement('button');
    toggle.type = 'button';
    toggle.className = 'xmassnowbtn';
    doc.body.appendChild(toggle);
    // The snow is three sheets of flakes that the browser slides down by itself (on the graphics card), so no code runs
    // per frame and the page isn't redrawn. It stops by itself when the tab is hidden.
    var canvas = null;
    function sheet(count, min, max) {
      var dots = '';
      for (var k = 0; k < count; k++) {
        dots += "<circle cx='" + (12 + Math.random() * 476).toFixed(0) + "' cy='" + (12 + Math.random() * 476).toFixed(0) + "' r='" + (min + Math.random() * (max - min)).toFixed(1) + "'/>";
      }
      return 'url("data:image/svg+xml,' + encodeURIComponent("<svg xmlns='http://www.w3.org/2000/svg' width='500' height='500' fill='#fff' fill-opacity='.85'>" + dots + '</svg>') + '")';
    }
    function start() {
      if (reduce || canvas) return;
      canvas = doc.createElement('div');
      canvas.className = 'xmassnow';
      canvas.setAttribute('aria-hidden', 'true');
      [[6, 1, 1.7], [5, 1.6, 2.6], [4, 2.4, 3.6]].forEach(function (kind) {
        var sway = doc.createElement('i'), fall = doc.createElement('b');
        fall.style.backgroundImage = sheet(kind[0], kind[1], kind[2]);
        sway.appendChild(fall);
        canvas.appendChild(sway);
      });
      doc.body.appendChild(canvas);
    }
    function stop() { if (canvas) canvas.remove(); canvas = null; }
    function label() {
      var on = !!canvas;
      toggle.textContent = on ? '❄️ Snow: on' : '❄️ Snow: off';
      toggle.setAttribute('aria-pressed', String(on));
      toggle.hidden = reduce;
    }
    toggle.addEventListener('click', function () {
      if (canvas) { stop(); try { root.localStorage.setItem('bev-snow', 'off'); } catch (e) { /* private mode */ } }
      else { try { root.localStorage.removeItem('bev-snow'); } catch (e) { /* private mode */ } start(); }
      label();
    });
    // The candy-cane scrollbar's stripes move with the page, so it looks like the cane turns as you scroll.
    var caneTick = 0;
    if (caneRule && !(root.matchMedia && root.matchMedia('(pointer: coarse)').matches)) root.addEventListener('scroll', function () {   // phones hide scrollbars
      if (caneTick) return;
      caneTick = root.requestAnimationFrame(function () {
        caneTick = 0;
        if (caneRule) caneRule.style.backgroundPosition = '0 ' + ((root.scrollY * 0.6) % 14.14).toFixed(1) + 'px';
      });
    }, { passive: true });
    if (snowOn()) start();
    label();
  }

  function boot() {
    christmas();
    banner();
    signInButton();
    meLink();
    var out = doc.getElementById('navout');
    if (out) out.addEventListener('click', signOut);

    // Pages that learn the sign-in state themselves (My servers, the dashboard) tell the top bar, with who it is.
    doc.addEventListener('bev:signedin', function (e) {
      setFlag();
      show(true);
      var user = e && e.detail && e.detail.user;
      var cached = cachedMe();
      if (cached && cached.account) user = cached;      // the account's name and picture, not Discord's
      if (user && user.name) { rememberMe(user); showMe(user); whatsNew(user, adminHint()); }
    });
    doc.addEventListener('bev:signedout', function () { clearFlag(); show(false); });

    // Visitors who never signed in cost nothing: no flag, no request. (The dashboard and admin pages are
    // only ever sent to people who are signed in, so they always ask.)
    var acct = doc.getElementById('acct');
    if (!flagged() && !(acct && !acct.hidden)) { adminTab(false); return; }
    show(true);
    showMe(cachedMe());
    if (adminHint()) adminTab(true);
    root.fetch('/api/me', { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } })
      .then(function (r) {
        if (r.status === 401) { clearFlag(); show(false); return null; }
        return r.ok ? r.json() : null;
      })
      .then(function (d) {
        if (!d) return;
        if (typeof d.admin === 'boolean') adminTab(d.admin);
        var me = fromMe(d);
        if (me && me.name) { setFlag(); rememberMe(me); showMe(me); whatsNew(me, d.admin === true); }
      })
      .catch(function () { /* offline or backend not reachable: leave the top bar as it is */ });
  }

  /* ---------- the top bar follows you down the page, a ☰ menu on phones, and Back to top ---------- */

  // Scroll animations: things below the fold fade in, grow slightly and rise as they come into view.
  function scrollReveal() {
    var path = location.pathname;
    if (!('IntersectionObserver' in window)) return;
    if (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var SEL = '.sec .card, .cards > *, .showgrid > *, .shead, .sec h2, .faq, .fig, .grid > *, .tabs, .note, .st, .sd, article, .srv, .dcard, .upd, .pvsection, .sec table, .sec .pill, footer .wrap > *';
    var seen = new WeakSet();
    var jumping = 0;
    // In view: fade, grow and sharpen in. Scrolled away: fade back out, ready to come in again next time.
    var io = new IntersectionObserver(function (entries) {
      var shown = 0;
      // Things coming in together cascade in reading order: top to bottom, then left to right.
      entries = entries.slice().sort(function (a, b) {
        return (a.boundingClientRect.top - b.boundingClientRect.top) || (a.boundingClientRect.left - b.boundingClientRect.left);
      });
      entries.forEach(function (e) {
        var el = e.target;
        // Hysteresis: a block comes in once 8% of it is on screen, but only goes back out when none of it is. Otherwise a
        // block sitting right at the edge flips between the two states for ever (each state moves it a little, which
        // flips the check again), flickering and never holding still.
        var inView = e.isIntersecting && (e.intersectionRatio >= 0.08 || el.classList.contains('rv-in'));
        if (e.isIntersecting && !inView) return;
        if (inView) {
          if (!el.classList.contains('rv-in')) el.style.transitionDelay = jumping ? '' : Math.min(shown++ * 60, 360) + 'ms';
          el.classList.add('rv-in');
        } else {
          el.style.transitionDelay = '';
          // Left through the top: it slides up and out (away from the screen), so it can't bounce back into view.
          el.classList.toggle('rv-up', e.boundingClientRect.top < (e.rootBounds ? e.rootBounds.top : 0));
          el.classList.remove('rv-in');
        }
      });
    }, { rootMargin: '-4% 0px -8% 0px', threshold: [0, 0.08] });
    var SKIP = 'header.nav, header, .hero, .skip, .modal, noscript, #news, dialog, .totop, .navholder, script, style, template, br';
    // Every page: walk down the page and animate blocks that fit on screen (big wrappers are split into their parts).
    function blocks(root, out) {
      var fold = innerHeight;
      for (var i = 0; i < root.children.length; i++) {
        var el = root.children[i];
        if (el.matches(SKIP) || el.classList.contains('rv')) continue;
        if (el.matches('button, input, select, textarea, label, .act, .mini, .seg, .row')) continue;   // controls stay put so clicks always land
        var cs = getComputedStyle(el);
        if (cs.display === 'none' || cs.position === 'fixed' || cs.position === 'sticky' || cs.position === 'absolute') continue;
        var r = el.getBoundingClientRect();
        if (!r.height || !r.width) continue;
        var many = el.tagName === 'MAIN' || el.tagName === 'FORM' || el.children.length >= 3 && (cs.display.indexOf('grid') > -1 || (cs.display.indexOf('flex') > -1 && cs.flexWrap === 'wrap') || el.tagName === 'UL' || el.tagName === 'OL');
        if ((r.height > fold * 0.6 || many) && el.children.length) { blocks(el, out); continue; }
        if (el.matches(SEL) || r.height > 24 || el.children.length) out.push(el);
      }
      return out;
    }
    function scan() {
      var fold = innerHeight;
      // Something that was small when first seen (like the dashboard before it loads) can grow far taller than the screen.
      // It can't fade in as one block then, so it stops being one, and its parts are picked up below instead.
      doc.querySelectorAll('.rv').forEach(function (el) {
        if (el.getBoundingClientRect().height > fold * 1.5) {
          io.unobserve(el);
          el.classList.remove('rv', 'rv-in', 'rv-up', 'rv-snap');
          el.style.transitionDelay = '';
        }
      });
      blocks(doc.body, []).forEach(function (el) {
        if (seen.has(el) || el.closest(SKIP)) return;
        seen.add(el);
        if (el.parentElement && el.parentElement.closest('.rv')) return;
        var r = el.getBoundingClientRect();
        if (r.height > fold * 1.5) return;      // too tall to fade in as one block (see above)
        if (r.top < fold * 0.92 && r.bottom > 0) el.classList.add('rv-snap', 'rv-in');   // already on screen: no flash
        el.classList.add('rv');
        io.observe(el);
      });
      requestAnimationFrame(function () { doc.querySelectorAll('.rv-snap').forEach(function (el) { if (!jumping) el.classList.remove('rv-snap'); }); });
    }
    scan();
    // Jumping to a section (an 'On this page' link, or a link with #) shows what's there at once so the target is in place.
    function showAll() {
      jumping++;
      doc.querySelectorAll('.rv').forEach(function (el) { el.style.transitionDelay = ''; el.classList.add('rv-snap', 'rv-in'); });
      setTimeout(function () {
        jumping--;
        doc.querySelectorAll('.rv-snap').forEach(function (el) { el.classList.remove('rv-snap'); });
      }, 900);
    }
    doc.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('a[href*="#"]');
      if (a && a.hash && a.pathname === location.pathname) showAll();
    }, true);
    addEventListener('hashchange', showAll);
    if (location.hash) showAll();
    // The faster you scroll, the quicker things fade in and out (and the slower, the gentler).
    var lastY = scrollY, lastT = performance.now(), speed = 0, shownD = -1, settle = 0;
    function setDuration(d) {
      d = Math.round(d * 20) / 20;                      // steps of 0.05s, so the page isn't restyled on every frame
      if (d !== shownD) { shownD = d; doc.documentElement.style.setProperty('--rvd', d + 's'); }
    }
    addEventListener('scroll', function () {
      var now = performance.now(), dt = Math.max(now - lastT, 1);
      var v = Math.abs(scrollY - lastY) / dt;          // pixels per millisecond
      speed = speed * 0.6 + v * 0.4;
      lastY = scrollY; lastT = now;
      setDuration(Math.max(0.15, Math.min(0.9, 0.9 - speed * 0.25)));
      clearTimeout(settle);
      settle = setTimeout(function () { speed = 0; setDuration(0.6); }, 250);
    }, { passive: true });
    var queued = false;
    new MutationObserver(function () {
      if (queued) return;
      queued = true;
      setTimeout(function () { requestAnimationFrame(function () { queued = false; scan(); }); }, 120);
    }).observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'open'] });
    addEventListener('resize', function () { requestAnimationFrame(scan); });
  }


  // Popups ease out before they close (and before they're removed), instead of vanishing.
  function smoothDialogs() {
    var D = root.HTMLDialogElement;
    if (!D || D.prototype._bevSmooth) return;
    if (root.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    D.prototype._bevSmooth = true;
    var close = D.prototype.close;
    // The popup really closes straight away (so the page works again at once); a copy of how it looked fades out on top, without catching clicks.
    D.prototype.close = function (value) {
      var d = this;
      if (!d.open || !d.classList.contains('askbox')) return close.call(d, value);
      var r = d.getBoundingClientRect();
      var cs = getComputedStyle(d);
      var ghost = doc.createElement('div');          // a plain copy, so nothing on the page mistakes it for the real popup
      ghost.innerHTML = d.innerHTML;
      ghost.querySelectorAll('[id]').forEach(function (n) { n.removeAttribute('id'); });
      ghost.setAttribute('aria-hidden', 'true');
      ghost.setAttribute('inert', '');
      ghost.className = 'dlgghost';
      ghost.style.cssText = 'position:fixed;left:' + r.left + 'px;top:' + r.top + 'px;width:' + r.width + 'px;height:' + r.height + 'px;margin:0;z-index:1000;pointer-events:none;overflow:hidden;box-sizing:border-box;display:' + cs.display +
        ';flex-direction:' + cs.flexDirection + ';padding:' + cs.padding + ';border:' + cs.border + ';border-radius:' + cs.borderRadius + ';background:' + cs.backgroundColor + ';box-shadow:' + cs.boxShadow + ';color:' + cs.color;
      var shade = doc.createElement('div');
      shade.className = 'dlgshade';
      doc.body.append(shade, ghost);
      ghost.scrollTop = d.scrollTop;
      ['.pvlist', '.newslist'].forEach(function (sel) {        // keep the list scrolled where it was
        var from = d.querySelector(sel), to = ghost.querySelector(sel);
        if (from && to) to.scrollTop = from.scrollTop;
      });
      close.call(d, value);
      setTimeout(function () { ghost.remove(); shade.remove(); }, 190);
    };
  }

  // The home page's moving background pauses when it's scrolled out of view.
  function pauseOffscreen() {
    if (!('IntersectionObserver' in root)) return;
    var io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { e.target.classList.toggle('offscreen', !e.isIntersecting); });
    });
    doc.querySelectorAll('.hero, .ticker').forEach(function (el) { io.observe(el); });
  }

  // The hover glow on cards follows the mouse.
  function hoverGlow() {
    var SEL = '.card, .cmd, .srv, .mod, a.cardlink, .lbsrv, .feat, .showitem, .dcard';
    var x = -1, y = -1, queued = false;
    function place() {
      queued = false;
      if (x < 0) return;
      var hit = doc.elementFromPoint(x, y);
      var el = hit && hit.closest && hit.closest(SEL);
      if (!el) return;
      var r = el.getBoundingClientRect();
      el.style.setProperty('--mx', (x - r.left) + 'px');
      el.style.setProperty('--my', (y - r.top) + 'px');
    }
    function later() { if (!queued) { queued = true; requestAnimationFrame(place); } }
    doc.addEventListener('pointermove', function (e) { x = e.clientX; y = e.clientY; later(); }, { passive: true });
    // Scrolling moves the page under a still mouse, so the glow is moved to stay under the cursor.
    addEventListener('scroll', later, { passive: true, capture: true });
    doc.documentElement.addEventListener('pointerleave', function () { x = y = -1; });
  }

  function navExtras() {
    var nav = doc.querySelector('header.nav');
    if (!nav || nav.getAttribute('data-extras')) return;
    nav.setAttribute('data-extras', '1');
    var page = doc.documentElement;

    // Phones: the tabs and buttons fold into a menu, so the bar is one short row.
    var menu = doc.createElement('button');
    menu.type = 'button';
    menu.className = 'navmenu';
    menu.id = 'navmenu';
    menu.setAttribute('aria-expanded', 'false');
    menu.setAttribute('aria-label', 'Menu');
    menu.innerHTML = '<span aria-hidden="true"></span><span aria-hidden="true"></span><span aria-hidden="true"></span>';
    var logo = nav.querySelector('.logo');
    if (logo && logo.nextSibling) nav.insertBefore(menu, logo.nextSibling); else nav.appendChild(menu);
    function setOpen(open) {
      nav.classList.toggle('open', open);
      menu.setAttribute('aria-expanded', open ? 'true' : 'false');
      menu.setAttribute('aria-label', open ? 'Close the menu' : 'Menu');
    }
    menu.addEventListener('click', function () { setOpen(!nav.classList.contains('open')); });
    nav.addEventListener('click', function (e) { if (e.target.closest && e.target.closest('a[href]')) setOpen(false); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && nav.classList.contains('open')) { setOpen(false); menu.focus(); } });
    doc.addEventListener('click', function (e) { if (nav.classList.contains('open') && !nav.contains(e.target)) setOpen(false); });

    // Once the bar has scrolled out of view it comes back, pinned to the top, so the tabs are always one click away.
    // A placeholder keeps its space on the page, so nothing jumps.
    var holder = doc.createElement('div');
    holder.className = 'navholder';
    holder.hidden = true;
    nav.parentNode.insertBefore(holder, nav);
    var bottom = 0;
    function measure() {
      if (nav.classList.contains('fixed')) return;
      var r = nav.getBoundingClientRect();
      bottom = r.bottom + root.pageYOffset;
      holder.style.height = r.height + 'px';
    }

    // Back to top, on long pages once you've scrolled a while.
    var up = doc.createElement('button');
    up.type = 'button';
    up.className = 'totop';
    up.id = 'totop';
    up.setAttribute('aria-label', 'Back to top');
    up.title = 'Back to top';
    up.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
    up.hidden = true;
    doc.body.appendChild(up);
    up.addEventListener('click', function () {
      root.scrollTo({ top: 0, behavior: 'smooth' });
      var skip = doc.querySelector('.logo');
      if (skip) skip.focus({ preventScroll: true });
    });

    var ticking = false;
    var closedHeight = 0;
    function update() {
      ticking = false;
      if (page.classList.contains('newsopen')) return;
      var y = root.pageYOffset;
      var fix = y > bottom + 40;
      if (fix !== nav.classList.contains('fixed')) {
        holder.hidden = !fix;
        nav.classList.toggle('fixed', fix);
        if (!fix) setOpen(false);
      }
      page.style.setProperty('--navh', fix ? nav.offsetHeight + 'px' : '0px');
      // How tall the pinned bar is (or will be), so a link to a section never hides its heading under the bar.
      // The ☰ menu closes when a link is followed, so the closed bar's height is the one that counts.
      if (!nav.classList.contains('open')) closedHeight = nav.offsetHeight;
      var barHeight = closedHeight || nav.offsetHeight;
      page.style.setProperty('--navfix', (fix ? barHeight : Math.max(0, barHeight - 20)) + 'px');
      var long = doc.documentElement.scrollHeight > root.innerHeight * 2.5;
      up.hidden = !(long && y > root.innerHeight * 0.8);
    }
    function onScroll() { if (!ticking) { ticking = true; root.requestAnimationFrame(update); } }
    measure();
    update();
    root.addEventListener('scroll', onScroll, { passive: true });
    root.addEventListener('resize', function () { if (!nav.classList.contains('fixed')) measure(); onScroll(); });
    root.addEventListener('load', function () { measure(); update(); });
    // The top bar can change height when the account pill or Admin tab appears.
    // (and when the ☰ menu opens or closes), so the space kept for it under section links is always up to date.
    if (root.ResizeObserver) new root.ResizeObserver(function () { measure(); onScroll(); }).observe(nav);
  }

  /* ---------- 4.64: the Premium tab, only once BEV's owner has switched Premium on ---------- */
  function premiumTab() {
    var tabs = doc.querySelector('.tabs');
    if (!tabs) return;
    function put(on) {
      var tab = tabs.querySelector('[data-premium]');
      if (on && !tab) {
        tab = doc.createElement('a');
        tab.className = 'tab ptab';
        tab.href = '/premium';
        tab.textContent = '💎 Premium';
        tab.setAttribute('data-premium', '');
        if (/^\/premium\/?$/.test(root.location.pathname)) tab.setAttribute('aria-current', 'page');
        tabs.insertBefore(tab, tabs.firstChild ? tabs.firstChild.nextSibling : null);
      } else if (!on && tab) tab.remove();
    }
    var cached = null;
    try { cached = JSON.parse(root.sessionStorage.getItem('bev_premium') || 'null'); } catch (e) { cached = null; }
    if (cached && Date.now() - cached.at < 300000) { put(cached.on); return; }
    root.fetch('/api/premium', { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(function (r) { return r.ok ? r.json() : { enabled: false }; })
      .then(function (d) {
        var on = !!(d && d.enabled);
        try { root.sessionStorage.setItem('bev_premium', JSON.stringify({ on: on, at: Date.now() })); } catch (e) { /* private mode */ }
        put(on);
      }, function () { /* offline: no tab */ });
  }

  navExtras();
  premiumTab();
  scrollReveal();
  hoverGlow();
  smoothDialogs();
  pauseOffscreen();
  boot();
})(window);

/*
 * Language picker: a flag + 2-letter code button at the top right of every page.
 * The list shows countries with each language written in that language, and has a search box.
 * The choice is saved in this browser. Translations live in /lang.js (made by tools/build_lang.py)
 * and are only downloaded when a language other than English is picked.
 */
(function (root) {
  'use strict';
  var doc = root.document;
  if (!doc) return;
  var LANG_V = '235b198a45';
  var NAMES = { en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch', pt: 'Português', it: 'Italiano', nl: 'Nederlands', pl: 'Polski', tr: 'Türkçe', ja: '日本語' };
  // One row per language: [flag country code, language, words people might search for]
  var C = [
    ['gb', 'en', 'english anglais inglés englisch united kingdom uk britain usa america'],
    ['es', 'es', 'spanish espagnol spanisch spain mexico argentina colombia latino'],
    ['fr', 'fr', 'french français francés französisch france belgique canada'],
    ['de', 'de', 'german allemand alemán germany deutschland austria österreich schweiz'],
    ['pt', 'pt', 'portuguese portugais portugués portugal brasil brazil'],
    ['it', 'it', 'italian italien italiano italy italia'],
    ['nl', 'nl', 'dutch néerlandais holländisch netherlands nederland belgië flemish'],
    ['pl', 'pl', 'polish polonais polnisch poland polska'],
    ['tr', 'tr', 'turkish turc türkisch turkey türkiye'],
    ['jp', 'ja', 'japanese japonais japanisch japan nihongo 日本']
  ];
  function flag(cc) { return cc.toUpperCase().replace(/./g, function (ch) { return String.fromCodePoint(127397 + ch.charCodeAt(0)); }); }
  function load() { try { return JSON.parse(root.localStorage.getItem('bev_lang') || 'null'); } catch (e) { return null; } }
  function save(v) { try { root.localStorage.setItem('bev_lang', JSON.stringify(v)); } catch (e) {} }
  var pick = load() || { l: 'en' };
  if (!NAMES[pick.l]) pick = { l: 'en' };
  pick.c = (C.filter(function (r) { return r[1] === pick.l; })[0] || C[0])[0];   // each language has one flag
  doc.documentElement.lang = pick.l;

  /*
   * Translating the page. Each paragraph, heading, button or label is one piece of text. Bold words, links and the like
   * inside it become markers (⟦0⟧…⟦/0⟧), and numbers become {0}, so a sentence is translated as a whole and the same
   * sentence with another number is still the same piece. Translations come from /lang.js (built in) and from
   * /api/i18n (made once by BEV, then kept), and are remembered in this browser.
   * Anything marked translate="no" or data-notr (names, server descriptions, messages people wrote) is left alone.
   */
  var dict = null, attrs = ['placeholder', 'title', 'aria-label'];
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEXTAREA: 1, CODE: 1, PRE: 1, KBD: 1, SVG: 1, svg: 1, TEMPLATE: 1, IFRAME: 1, CANVAS: 1 };
  var INLINE = { B: 1, STRONG: 1, I: 1, EM: 1, A: 1, SPAN: 1, SMALL: 1, CODE: 1, KBD: 1, MARK: 1, U: 1, S: 1, SUP: 1, SUB: 1, BR: 1, IMG: 1, ABBR: 1, TIME: 1 };
  var KEEP = { CODE: 1, KBD: 1, BR: 1, IMG: 1 };              // shown as they are
  var cache = {}, outputs = {}, queue = [], queued = {}, tries = {}, busy = 0, timer = 0, saveTimer = 0, done = {};
  var CACHE_KEY = 'bev_i18n_' + pick.l + '_v1';
  // Things people wrote or named themselves: previews of BEV's messages, member, role, emoji and server names, chat messages.
  var NOTR = ['dprev', 'mprev', 'pvprev', 'mname', 'roname', 'ename', 'bcbub', 'dtag', 'ddesc', 'notr'];
  function skipEl(e) {
    if (e.nodeType !== 1) return false;
    if (SKIP[e.tagName] || e.getAttribute('translate') === 'no' || e.hasAttribute('data-notr') || e.isContentEditable) return true;
    for (var i = 0; i < NOTR.length; i++) if (e.classList.contains(NOTR[i])) return true;
    if (e.tagName === 'OPTION' && /^\d{15,}$/.test(e.value)) return true;      // channel and role names
    return false;
  }
  function letters(t) { return /[A-Za-z]{2}/.test(t); }
  function boring(t) {   // nothing to translate: slash commands, links, emails, codes, names
    return t === 'BEV' || /^BEV( \d[\d.]*)?$/.test(t) || /^[@#:]/.test(t) || /^\/[\w-]+( [\w-]+)?$/.test(t) || /^(https?:\/\/|www\.)\S+$/.test(t) || /^\S+@\S+\.\S+$/.test(t) || /^[#@]?[\w.-]+#?\d*$/.test(t) && !/\s/.test(t) && t.length < 3;
  }
  // "4 of 96 features" -> ["{0} of {1} features", ["4", "96"]]
  function template(t) {
    var nums = [];
    var tpl = t.replace(/⟦\/?\d+\/?⟧|\d[\d,.:]*/g, function (m) {
      if (m.charAt(0) === '⟦') return m;                // markers stay as they are
      var tail = /[.,:]$/.test(m) ? m.slice(-1) : '';
      if (tail) m = m.slice(0, -1);
      nums.push(m);
      return '{' + (nums.length - 1) + '}' + tail;
    });
    return [tpl, nums];
  }
  function fill(tpl, nums) { return tpl.replace(/\{(\d+)\}/g, function (m, i) { return nums[+i] != null ? nums[+i] : m; }); }
  function norm(t) { return t.replace(/\s+/g, ' ').trim(); }

  // An element whose children are only text and simple inline tags is translated as one piece.
  // A row of links or buttons with no words of its own between them (a menu) isn't one sentence: each is done alone.
  function asUnit(e) {
    var own = false, wordy = 0;
    for (var c = e.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) { if (letters(c.nodeValue)) own = true; continue; }
      if (c.nodeType !== 1) continue;
      if (!INLINE[c.tagName]) return false;
      if (KEEP[c.tagName] || skipEl(c)) continue;
      for (var g = c.firstChild; g; g = g.nextSibling) if (g.nodeType === 1) return false;
      if (letters(c.textContent)) wordy++;
    }
    return own || wordy === 1;
  }
  function unitSource(e) {
    var parts = [], kids = [], k = 0;
    for (var c = e.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) parts.push(c.nodeValue);
      else if (c.nodeType === 1) {
        kids.push(c);
        parts.push(KEEP[c.tagName] || skipEl(c) || !letters(c.textContent) && !/\S/.test(c.textContent) ? '⟦' + k + '/⟧' : '⟦' + k + '⟧' + c.textContent + '⟦/' + k + '⟧');
        k++;
      }
    }
    return { text: norm(parts.join('')), kids: kids };
  }
  function applyUnit(e, kids, out) {
    var lead = /^\s/.test(e.firstChild && e.firstChild.nodeType === 3 ? e.firstChild.nodeValue : '') ? ' ' : '';
    var frag = doc.createDocumentFragment(), re = /⟦(\d+)(\/?)⟧(?:([\s\S]*?)⟦\/\1⟧)?/g, last = 0, m;
    while ((m = re.exec(out))) {
      if (m.index > last) frag.appendChild(doc.createTextNode(out.slice(last, m.index)));
      var kid = kids[+m[1]];
      if (kid) {
        if (!m[2] && m[3] != null && !KEEP[kid.tagName] && !skipEl(kid)) kid.textContent = m[3];
        frag.appendChild(kid);
      }
      last = re.lastIndex;
    }
    if (last < out.length) frag.appendChild(doc.createTextNode(out.slice(last)));
    while (e.firstChild) e.removeChild(e.firstChild);
    if (lead) e.appendChild(doc.createTextNode(lead));
    e.appendChild(frag);
  }
  function lookup(tpl) { return cache[tpl] || (dict && dict[tpl]) || null; }
  function want(tpl) {
    if (queued[tpl] || done[tpl] || (tries[tpl] || 0) >= 2) return;
    queued[tpl] = 1; queue.push(tpl);
    if (!timer) timer = root.setTimeout(flush, 120);
  }
  // One piece: translated already (leave it), known (put it in), or new (ask for it).
  function handle(text, put) {
    if (!letters(text) || boring(text)) return;
    var t = template(text), tpl = t[0];
    if (!/[A-Za-z]{2}/.test(tpl.replace(/\b[AP]M\b/g, ''))) return;     // only numbers and times
    if (outputs[tpl]) return;
    var out = lookup(tpl);
    if (out) {
      var shown = put(fill(out, t[1]));            // what the page now says, so it's never sent off to be translated again
      outputs[template(shown == null ? fill(out, t[1]) : shown)[0]] = 1;
    }
    else want(tpl);
  }
  // The outermost element around this one that is translated as one piece (or null).
  function unitAbove(e) {
    var top = null;
    while (e && e.nodeType === 1 && e !== doc.body && !skipEl(e) && asUnit(e)) { top = e; e = e.parentNode; }
    return top;
  }
  function walk(node) {
    if (!dict) return;
    var p = node.nodeType === 3 ? node.parentNode : node.parentNode;
    var up = p && p.nodeType === 1 ? unitAbove(p) : null;
    if (up && up !== node) { if (inside(up)) walkUnit(up); return; }
    if (node.nodeType === 3) {
      var raw = node.nodeValue, text = norm(raw);
      handle(text, function (v) { node.nodeValue = raw.replace(raw.trim(), v); return v; });
      return;
    }
    if (node.nodeType !== 1) return;
    if (skipEl(node) && !(node.tagName === 'TEXTAREA' && node.getAttribute('translate') !== 'no')) return;   // a text box's hint is still translated
    for (var i = 0; i < attrs.length; i++) {
      (function (name) {
        var v = node.getAttribute(name);
        if (v) handle(norm(v), function (x) { node.setAttribute(name, x); return x; });
      })(attrs[i]);
    }
    if (node.tagName === 'TEXTAREA') return;
    if (node.tagName === 'INPUT' && /^(button|submit)$/i.test(node.type) && node.value) handle(norm(node.value), function (x) { node.value = x; return x; });
    if (node !== doc.body && asUnit(node)) { walkUnit(node); return; }
    for (var c = node.firstChild; c; c = c.nextSibling) walk(c);
  }
  function inside(e) {     // not in a part of the page that's left alone
    for (var x = e; x && x !== doc.body; x = x.parentNode) if (x.nodeType === 1 && skipEl(x)) return false;
    return true;
  }
  function walkUnit(node) {
    for (var i = 0; i < attrs.length; i++) {
      (function (name) {
        var v = node.getAttribute(name);
        if (v) handle(norm(v), function (x) { node.setAttribute(name, x); return x; });
      })(attrs[i]);
    }
    var u = unitSource(node);
    handle(u.text, function (v) { applyUnit(node, u.kids, v); return unitSource(node).text; });
  }
  function remember() {
    root.clearTimeout(saveTimer);
    saveTimer = root.setTimeout(function () {
      try { root.localStorage.setItem(CACHE_KEY, JSON.stringify(cache)); } catch (e) {
        try { root.localStorage.removeItem(CACHE_KEY); } catch (e2) {}
      }
    }, 400);
  }
  var note = null;
  var WAIT = { es: 'Traduciendo…', fr: 'Traduction…', de: 'Wird übersetzt…', pt: 'Traduzindo…', it: 'Traduzione…', nl: 'Vertalen…', pl: 'Tłumaczenie…', tr: 'Çevriliyor…', ja: '翻訳中…' };
  function showBusy(on) {
    if (on && !note) {
      note = doc.createElement('div'); note.className = 'i18nbusy'; note.setAttribute('role', 'status'); note.setAttribute('translate', 'no');
      note.textContent = WAIT[pick.l] || '…';
      doc.body.appendChild(note);
    }
    if (note) note.hidden = !on;
  }
  function flush() {
    timer = 0;
    while (queue.length && busy < 3) {
      var batch = queue.splice(0, 40);
      busy++; showBusy(true);
      batch.forEach(function (t) { tries[t] = (tries[t] || 0) + 1; });
      (function (batch) {
        root.fetch('/api/i18n', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang: pick.l, strings: batch }) })
          .then(function (r) { return r.ok ? r.json() : { t: {} }; }, function () { return { t: {} }; })
          .then(function (data) {
            var got = (data && data.t) || {}, anyNew = false;
            batch.forEach(function (t) {
              delete queued[t];
              if (typeof got[t] === 'string') { cache[t] = got[t]; done[t] = 1; anyNew = true; }
              else if ((tries[t] || 0) < 2) root.setTimeout(function () { want(t); }, 6000);
            });
            busy--;
            if (anyNew) { remember(); walk(doc.body); if (doc.title) handleTitle(); }
            if (!busy && !queue.length) showBusy(false);
            if (queue.length) flush();
          });
      })(batch);
    }
  }
  function handleTitle() { handle(norm(doc.title), function (v) { doc.title = v; return v; }); }
  function start() {
    dict = (root.BEV_LANG_DATA || {})[pick.l] || {};
    try { cache = JSON.parse(root.localStorage.getItem(CACHE_KEY) || '{}') || {}; } catch (e) { cache = {}; }
    Object.keys(cache).forEach(function (k) { done[k] = 1; });
    walk(doc.body);
    handleTitle();
    if (root.MutationObserver) new root.MutationObserver(function (ms) {
      ms.forEach(function (m) {
        if (m.type === 'characterData') walk(m.target);
        else if (m.type === 'attributes') walk(m.target);
        else {
          m.addedNodes.forEach(walk);
          if (m.target && m.target.nodeType === 1 && m.target !== doc.body && asUnit(m.target)) walk(m.target);
        }
      });
    }).observe(doc.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: attrs });
  }

  function el(tag, cls, text) { var e = doc.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function build() {
    var host = doc.querySelector('.navbtns');
    if (!host || doc.getElementById('langbtn')) return;
    var wrap = el('div', 'lang'); wrap.setAttribute('data-notr', '');
    var btn = el('button', 'mini langbtn', flag(pick.c) + ' ' + pick.l.toUpperCase());
    btn.id = 'langbtn'; btn.type = 'button';
    btn.setAttribute('aria-haspopup', 'listbox'); btn.setAttribute('aria-expanded', 'false');
    btn.setAttribute('aria-label', 'Language: ' + NAMES[pick.l]);
    var box = el('div', 'langbox'); box.hidden = true;
    var q = el('input', 'langq'); q.type = 'search';
    q.placeholder = (dict && dict['Search languages']) || 'Search languages';
    q.setAttribute('aria-label', q.placeholder);
    var list = el('ul', 'langlist'); list.setAttribute('role', 'listbox');
    C.forEach(function (r) {
      var li = el('li', 'langopt'); li.setAttribute('role', 'option'); li.tabIndex = 0;
      if (r[1] === pick.l) { li.classList.add('on'); li.setAttribute('aria-selected', 'true'); }
      li.appendChild(el('span', 'langflag', flag(r[0])));
      var t = el('span', 'langtx'); t.appendChild(el('b', null, NAMES[r[1]]));
      li.appendChild(t); li.appendChild(el('span', 'langcode', r[1].toUpperCase()));
      li.setAttribute('data-q', (NAMES[r[1]] + ' ' + r[1] + ' ' + r[2]).toLowerCase());
      function choose() { if (r[1] === pick.l) { open(false); return; } save({ l: r[1] }); root.location.reload(); }
      li.addEventListener('click', choose);
      li.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(); } });
      list.appendChild(li);
    });
    var none = el('p', 'langnone', '—'); none.hidden = true;
    q.addEventListener('input', function () {
      var s = q.value.trim().toLowerCase(), any = false;
      Array.prototype.forEach.call(list.children, function (li) { var ok = !s || li.getAttribute('data-q').indexOf(s) >= 0; li.hidden = !ok; any = any || ok; });
      none.hidden = any;
    });
    // While the list is open only the list scrolls: the page behind it stays still (wheel, touch and keys).
    function blockScroll(e) {
      if (box.hidden) return;
      var inList = list.contains(e.target);
      if (!inList) { e.preventDefault(); return; }
      var dy = e.deltaY != null ? e.deltaY : 0;
      if (e.type === 'wheel' && ((dy < 0 && list.scrollTop <= 0) || (dy > 0 && list.scrollTop + list.clientHeight >= list.scrollHeight - 1))) e.preventDefault();
    }
    var touchY = 0;
    function touchStart(e) { touchY = e.touches && e.touches[0] ? e.touches[0].clientY : 0; }
    function touchMove(e) {
      if (box.hidden) return;
      if (!list.contains(e.target)) { e.preventDefault(); return; }
      var y = e.touches && e.touches[0] ? e.touches[0].clientY : touchY, up = y > touchY;
      if ((up && list.scrollTop <= 0) || (!up && list.scrollTop + list.clientHeight >= list.scrollHeight - 1)) e.preventDefault();
    }
    function lockPage(on) {
      doc.documentElement.classList.toggle('langlock', on);
      var f = on ? 'addEventListener' : 'removeEventListener';
      doc[f]('wheel', blockScroll, { passive: false });
      doc[f]('touchstart', touchStart, { passive: true });
      doc[f]('touchmove', touchMove, { passive: false });
    }
    function open(v) { box.hidden = !v; btn.setAttribute('aria-expanded', v ? 'true' : 'false'); lockPage(!!v); if (v) { q.value = ''; q.dispatchEvent(new Event('input')); if (!root.matchMedia || root.matchMedia('(pointer: fine)').matches) q.focus(); if (box.scrollIntoView) box.scrollIntoView({ block: 'nearest' }); } }
    btn.addEventListener('click', function (e) { e.stopPropagation(); open(box.hidden); });
    box.addEventListener('click', function (e) { e.stopPropagation(); });
    doc.addEventListener('click', function () { open(false); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !box.hidden) { open(false); btn.focus(); } });
    box.appendChild(q); box.appendChild(list); box.appendChild(none);
    wrap.appendChild(btn); wrap.appendChild(box);
    host.appendChild(wrap);
  }
  function ready() {
    if (pick.l === 'en') { build(); return; }
    var s = doc.createElement('script');
    s.src = '/lang.js?v=' + LANG_V;
    s.onload = function () { start(); build(); };
    s.onerror = build;
    doc.head.appendChild(s);
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', ready); else ready();
})(typeof window !== 'undefined' ? window : this);
