/* The account page: profile, account details, security (password, two-step sign-in, passkeys, devices), Discord, servers, data. */
(function (root) {
  'use strict';
  var A = root.BEVAcct, $ = A.$, el = A.el, doc = root.document;
  var params = new URLSearchParams(root.location.search);
  var me = null, servers = [], data = null;
  var LANGS = { en: 'English', es: 'Español', fr: 'Français', de: 'Deutsch', pt: 'Português', it: 'Italiano', nl: 'Nederlands', pl: 'Polski', tr: 'Türkçe', ja: '日本語' };
  var THEMES = { midnight: 'Midnight', aurora: 'Aurora', ember: 'Ember', forest: 'Forest', ocean: 'Ocean', rose: 'Rose', gold: 'Gold', mono: 'Mono' };
  var EVENTS = { created: '🎉 Account made', sign_in: '🔓 Signed in', sign_in_failed: '⚠️ Sign-in attempt failed', password_changed: '🔑 Password changed',
    password_reset: '🔑 Password reset', email_verified: '✉️ Email confirmed', email_changed: '✉️ Email changed', username_changed: '🏷️ Username changed',
    '2fa_on': '🛡️ Two-step sign-in on', '2fa_off': '🛡️ Two-step sign-in off', recovery_code_used: '🧾 Recovery code used', recovery_codes_new: '🧾 New recovery codes',
    passkey_added: '🔐 Passkey added', passkey_removed: '🔐 Passkey removed', discord_linked: '🔗 Discord linked', discord_unlinked: '🔗 Discord unlinked',
    signed_out_device: '🚪 Signed out a device', admin_disable: '⛔ Switched off by the BEV team', admin_enable: '✅ Switched back on by the BEV team',
    admin_signout: '🚪 Signed out by the BEV team', admin_clear_profile: '🧹 Profile cleared by the BEV team', admin_clear_avatar: '🧹 Picture removed by the BEV team',
    admin_clear_banner: '🧹 Banner removed by the BEV team', badge_given: '🏅 Badge given by the BEV team', badge_taken: '🏅 Badge taken away by the BEV team',
    admin_ban: '🔨 Banned by the BEV team', admin_unban: '✅ Ban lifted by the BEV team' };
  var METHODS = { password: 'Password', passkey: 'Passkey', discord: 'Discord', totp: 'Password + app code', recovery: 'Password + recovery code', email: 'Password + email code' };

  function when(t) { return t ? new Date(t).toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) : 'never'; }
  function day(t) { return new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' }); }
  function ago(t) {
    var s = Math.max(0, (Date.now() - t) / 1000);
    if (s < 120) return 'just now';
    if (s < 3600) return Math.round(s / 60) + ' minutes ago';
    if (s < 86400) return Math.round(s / 3600) + ' hours ago';
    return Math.round(s / 86400) + ' days ago';
  }
  function avatarNode(url, name, cls) {
    if (url) { var i = el('img', cls); i.src = url; i.alt = ''; return i; }
    return el('span', cls, (String(name || '?').trim().charAt(0) || '?').toUpperCase());
  }
  function sens(path, body) { return A.sensitive(path, body, me); }

  function load() {
    return A.api('/api/account').then(function (r) {
      if (r.status === 401) { root.location.assign('/login?back=/account'); return; }
      if (r.status !== 200) { $('acload').textContent = A.errorText(r); return; }
      data = r.data; me = r.data.account; servers = r.data.servers || [];
      $('acload').hidden = true;
      $('acmain').hidden = false;
      draw();
    });
  }

  function draw() {
    $('achello').textContent = me.display_name;
    $('acuser').textContent = '@' + me.username;
    $('acview').href = '/u/' + me.username;
    var fresh = avatarNode(me.avatar || me.avatar_fallback, me.display_name, 'acavbig');
    fresh.id = 'acav';
    $('acav').replaceWith(fresh);
    drawProfile(); drawAccount(); drawSecurity(); drawConnections(); drawServers();
    var b = $('acbadges'); b.replaceChildren();
    (data.badges || []).forEach(function (x) { b.append(A.badgeIcon(x)); });
    drawBadges();
  }

  /* ---------- notices on arrival ---------- */
  function arrival() {
    if (params.get('welcome')) A.note($('acwelcome'), '🎉 Your account is ready! We sent a link to confirm your email address. Link your Discord account below to use the dashboard.', true);
    if (params.get('linked')) A.note($('acwelcome'), '✅ Discord is linked. You can use the dashboard now.', true);
    if (params.get('need') === 'discord') A.note($('acwelcome'), 'Link your Discord account to use the dashboard: BEV needs it to see which servers you manage.', null);
    var err = { discord_taken: 'That Discord account is already linked to another BEV account. Unlink it there first.', unlink_first: 'Unlink your current Discord account before linking a different one.' }[params.get('error')];
    if (err) A.note($('acwelcome'), err, false);
    if (params.toString()) root.history.replaceState(null, '', '/account' + root.location.hash);
  }

  /* ---------- profile ---------- */
  function drawProfile() {
    var p = me.profile;
    $('pdisplay').value = me.display_name;
    $('ppronouns').value = p.pronouns || '';
    $('plocation').value = p.location || '';
    $('pstatusemoji').value = p.status.emoji || '';
    $('pstatus').value = p.status.text || '';
    $('pbio').value = p.bio || '';
    $('pbiocount').textContent = (p.bio || '').length + ' / 600';
    $('paccent').value = p.accent || '#2563eb';
    $('ptags').value = (p.tags || []).join(', ');
    $('ppublic').checked = !!me.public;
    ['joined', 'servers', 'discord', 'badges', 'localtime', 'views'].forEach(function (k) { $('pshow-' + k).checked = !!p.show[k]; });
    var tz = $('ptz');
    if (!tz.options.length) {
      var zones = [];
      try { zones = Intl.supportedValuesOf('timeZone'); } catch (e) { zones = []; }
      var here = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (zones.indexOf(here) < 0 && here) zones.unshift(here);
      tz.append(new Option('Not shown', ''));
      zones.forEach(function (z) { tz.append(new Option(z.replace(/_/g, ' '), z)); });
    }
    tz.value = p.tz || '';
    var themes = $('pthemes');
    themes.replaceChildren();
    Object.keys(THEMES).forEach(function (k) {
      var lab = el('label', 'acswatch t-' + k);
      var r = el('input'); r.type = 'radio'; r.name = 'ptheme'; r.value = k; r.checked = p.theme === k;
      lab.append(r, el('span', null, THEMES[k]));
      themes.append(lab);
    });
    drawLinks(p.links || []);
    var feat = $('pfeatured');
    feat.replaceChildren(new Option('None', ''));
    servers.forEach(function (s) { feat.append(new Option(s.name + ' (' + s.members.toLocaleString() + ' members)', s.id)); });
    feat.value = p.featured || '';
    drawImages();
  }
  function drawImages() {
    var a = $('pavatar'); a.replaceChildren(avatarNode(me.avatar || me.avatar_fallback, me.display_name, 'acavbig'));
    $('pavremove').hidden = !me.avatar;
    $('pavdiscord').hidden = !(me.discord && me.discord.avatar_url);
    var b = $('pbanner');
    b.style.backgroundImage = me.banner ? 'url("' + me.banner + '")' : '';
    b.className = 'acbanner t-' + (me.profile.theme || 'midnight') + (me.banner ? ' img' : '');
    $('pbanremove').hidden = !me.banner;
    drawBackground();
  }
  // The background preview: their picture with the blur and darkness they picked, behind a little card.
  var bgSettings = null;
  function drawBackground() {
    var p = me.profile || {};
    if (!bgSettings) bgSettings = Object.assign({ blur: 'none', dim: 35, pos: 'center' }, p.bg || {});
    var prev = $('pbgprev'), img = $('pbgimg');
    prev.className = 'acbgprev t-' + (p.theme || 'midnight') + (me.background ? ' img' : '');
    prev.style.setProperty('--accent', p.accent || '#2563eb');
    img.style.backgroundImage = me.background ? 'url("' + me.background + '")' : '';
    img.style.backgroundPosition = 'center ' + bgSettings.pos;
    var blur = { none: 0, soft: 3, strong: 8 }[bgSettings.blur] || 0;
    img.style.filter = me.background && blur ? 'blur(' + blur + 'px)' : '';
    $('pbgshade').style.opacity = me.background ? String(bgSettings.dim / 100) : '0';
    $('pbgremove').hidden = !me.background;
    $('pbgopts').hidden = !me.background;
    segSet($('pbgblur'), bgSettings.blur);
    segSet($('pbgpos'), bgSettings.pos);
    $('pbgdim').value = String(bgSettings.dim);
    $('pbgdimv').textContent = bgSettings.dim + '%';
  }
  function segSet(box, value) {
    box.querySelectorAll('button').forEach(function (b) {
      var on = b.getAttribute('data-v') === value;
      b.setAttribute('aria-checked', String(on)); b.setAttribute('aria-pressed', String(on)); b.tabIndex = on ? 0 : -1;
    });
  }
  function segWire(box, key) {
    box.addEventListener('click', function (e) {
      var b = e.target.closest('button'); if (!b) return;
      bgSettings[key] = b.getAttribute('data-v'); drawBackground();
    });
    box.addEventListener('keydown', function (e) {
      if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].indexOf(e.key) < 0) return;
      e.preventDefault();
      var list = Array.prototype.slice.call(box.querySelectorAll('button'));
      var i = list.findIndex(function (b) { return b.getAttribute('aria-checked') === 'true'; });
      var n = list[(i + (e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 1) + list.length) % list.length];
      bgSettings[key] = n.getAttribute('data-v'); drawBackground(); n.focus();
    });
  }
  function drawLinks(links) {
    var box = $('plinks');
    box.replaceChildren();
    links.forEach(function (l) { box.append(linkRow(l)); });
    $('padd').disabled = links.length >= 6;
  }
  function linkRow(l) {
    var row = el('div', 'aclink');
    var label = el('input', 'field'); label.placeholder = 'Label, like YouTube'; label.maxLength = 30; label.value = l.label || ''; label.setAttribute('aria-label', 'Link label');
    var url = el('input', 'field'); url.placeholder = 'https://…'; url.maxLength = 200; url.value = l.url || ''; url.type = 'url'; url.setAttribute('aria-label', 'Link address');
    var x = el('button', 'mini danger', 'Remove'); x.type = 'button';
    x.addEventListener('click', function () { row.remove(); $('padd').disabled = $('plinks').children.length >= 6; });
    row.append(label, url, x);
    return row;
  }
  function wireProfile() {
    $('padd').addEventListener('click', function () { $('plinks').append(linkRow({})); $('padd').disabled = $('plinks').children.length >= 6; });
    $('pbio').addEventListener('input', function () { $('pbiocount').textContent = $('pbio').value.length + ' / 600'; });
    $('psave').addEventListener('click', function () {
      var links = Array.prototype.map.call($('plinks').children, function (row) {
        var i = row.querySelectorAll('input');
        return { label: i[0].value, url: i[1].value.trim() };
      }).filter(function (l) { return l.url; });
      var theme = doc.querySelector('input[name="ptheme"]:checked');
      var show = {};
      ['joined', 'servers', 'discord', 'badges', 'localtime', 'views'].forEach(function (k) { show[k] = $('pshow-' + k).checked; });
      var btn = $('psave');
      A.busy(btn, true, 'Saving…');
      A.api('/api/account/profile', { display_name: $('pdisplay').value, public: $('ppublic').checked, profile: {
        pronouns: $('ppronouns').value, location: $('plocation').value, status: { emoji: $('pstatusemoji').value, text: $('pstatus').value },
        bio: $('pbio').value, accent: $('paccent').value, theme: theme ? theme.value : 'midnight', links: links,
        tags: $('ptags').value.split(',').map(function (t) { return t.trim(); }).filter(Boolean), tz: $('ptz').value, featured: $('pfeatured').value, show: show,
        bg: bgSettings || undefined } }).then(function (r) {
        A.busy(btn, false);
        if (r.status !== 200) return A.note($('pmsg'), A.errorText(r), false);
        data = r.data; me = r.data.account; servers = r.data.servers || servers; bgSettings = null;
        draw();
        A.note($('pmsg'), '✅ Profile saved.', true);
      });
    });
    picture('a', $('pavfile'), $('pavupload'), $('pavremove'), $('pavmsg'));
    picture('b', $('pbanfile'), $('pbanupload'), $('pbanremove'), $('pbanmsg'));
    picture('g', $('pbgfile'), $('pbgupload'), $('pbgremove'), $('pbgmsg'));
    segWire($('pbgblur'), 'blur');
    segWire($('pbgpos'), 'pos');
    $('pbgdim').addEventListener('input', function () { bgSettings.dim = Number($('pbgdim').value); drawBackground(); });
    $('pavdiscord').addEventListener('click', function () {
      var btn = $('pavdiscord');
      A.busy(btn, true, 'Importing…');
      A.api('/api/account/avatar', { import: 'discord' }).then(function (r) {
        A.busy(btn, false);
        if (r.status !== 200) return A.note($('pavmsg'), A.errorText(r), false);
        me.avatar = r.data.url; drawImages(); A.note($('pavmsg'), '✅ Imported your Discord picture.', true);
      });
    });
  }
  // Pictures are cropped and shrunk here before upload: avatars to a 256×256 square, banners to 1200×400.
  function picture(kind, file, upload, remove, msg) {
    upload.addEventListener('click', function () { file.click(); });
    remove.addEventListener('click', function () {
      A.api('/api/account/' + PIC_PATH[kind], { remove: true }).then(function (r) {
        if (r.status !== 200) return A.note(msg, A.errorText(r), false);
        me[PIC_KEY[kind]] = null;
        drawImages(); A.note(msg, 'Removed.', true);
      });
    });
    file.addEventListener('change', function () {
      var f = file.files && file.files[0];
      file.value = '';
      if (!f) return;
      if (!/^image\/(png|jpeg|webp|gif)$/.test(f.type)) return A.note(msg, A.errorText({ data: { error: 'image_type' } }), false);
      A.note(msg, 'Getting it ready…');
      shrink(f, kind).then(function (dataUrl) {
        return A.api('/api/account/' + PIC_PATH[kind], { image: dataUrl });
      }).then(function (r) {
        if (r.status !== 200) return A.note(msg, A.errorText(r), false);
        me[PIC_KEY[kind]] = r.data.url;
        drawImages(); A.note(msg, '✅ Saved.', true);
      }, function (e) {
        if (e && e.animated) return A.note(msg, 'Animated ' + ({ a: 'profile pictures can be up to 1.5 MB', b: 'banners can be up to 1.9 MB', g: 'backgrounds can be up to 1.9 MB' })[kind] + '. Try a shorter or smaller one.', false);
        A.note(msg, 'That picture couldn’t be opened. Try another one.', false);
      });
    });
  }
  var ANIM_MAX = { a: 1536 * 1024, b: 1900000, g: 1900000 };
  var PIC_PATH = { a: 'avatar', b: 'banner', g: 'background' }, PIC_KEY = { a: 'avatar', b: 'banner', g: 'background' };
  // Is this GIF, WebP or PNG animated? (More than one frame.)
  function isAnimated(f) {
    return f.arrayBuffer().then(function (buf) {
      var b = new Uint8Array(buf), i, n = 0;
      var ascii = function (at, len) { return String.fromCharCode.apply(null, b.subarray(at, at + len)); };
      if (ascii(0, 3) === 'GIF') {
        // Each frame has a graphic control block (21 F9 04).
        for (i = 13; i < b.length - 3 && n < 2; i++) if (b[i] === 0x21 && b[i + 1] === 0xf9 && b[i + 2] === 0x04) n++;
        return n > 1;
      }
      if (ascii(0, 4) === 'RIFF' && ascii(8, 4) === 'WEBP') return ascii(12, 4) === 'VP8X' && (b[20] & 0x02) === 0x02;
      if (b[0] === 0x89 && ascii(1, 3) === 'PNG') {
        // An animated PNG has an acTL chunk before its image data.
        for (i = 8; i + 8 < b.length;) {
          var len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0, type = ascii(i + 4, 4);
          if (type === 'acTL') return true;
          if (type === 'IDAT' || type === 'IEND') return false;
          i += 12 + len;
        }
      }
      return false;
    });
  }
  function shrink(f, kind) {
    // Animated pictures are kept exactly as they are, so they stay animated.
    return isAnimated(f).then(function (animated) {
      if (!animated) return still(f, kind);
      if (f.size > ANIM_MAX[kind]) {
        var e = new Error('animated_big'); e.animated = true; throw e;
      }
      return readUrl(f);
    });
  }
  function still(f, kind) {
    return root.createImageBitmap(f).then(function (img) {
      if (kind === 'g') {
        var k = Math.min(1, 1920 / img.width, 1080 / img.height);
        var cw = Math.max(1, Math.round(img.width * k)), ch = Math.max(1, Math.round(img.height * k));
        var cv = doc.createElement('canvas'); cv.width = cw; cv.height = ch;
        cv.getContext('2d').drawImage(img, 0, 0, cw, ch);
        var o = cv.toDataURL('image/webp', 0.84);
        if (o.indexOf('data:image/webp') !== 0) o = cv.toDataURL('image/jpeg', 0.86);
        return o;
      }
      var w = kind === 'a' ? 256 : 1200, h = kind === 'a' ? 256 : 400;
      var c = doc.createElement('canvas'); c.width = w; c.height = h;
      var ratio = w / h, sw = img.width, sh = img.height;
      if (sw / sh > ratio) sw = sh * ratio; else sh = sw / ratio;
      c.getContext('2d').drawImage(img, (img.width - sw) / 2, (img.height - sh) / 2, sw, sh, 0, 0, w, h);
      var out = c.toDataURL('image/webp', 0.86);
      if (out.indexOf('data:image/webp') !== 0) out = c.toDataURL('image/jpeg', 0.88);
      return out;
    });
  }
  function readUrl(f) {
    return new Promise(function (ok, no) { var r = new FileReader(); r.onload = function () { ok(r.result); }; r.onerror = no; r.readAsDataURL(f); });
  }

  /* ---------- badges ---------- */
  var GROUPS = { team: 'BEV team', special: 'Special (given by the BEV team)', first: 'Firsts', age: 'Account age', community: 'Your servers',
    security: 'Security', popular: 'Profile views', profile: 'Your profile' };
  function drawBadges() {
    var box = $('pbadges'); if (!box) return;
    box.replaceChildren();
    var cat = data.badge_catalog || [];
    var got = cat.filter(function (x) { return x.earned; }).length;
    $('pbadgecount').textContent = got + ' of ' + cat.length + ' badges';
    Object.keys(GROUPS).forEach(function (g) {
      var list = cat.filter(function (x) { return x.group === g; });
      if (!list.length) return;
      if (g === 'team' && !list.some(function (x) { return x.earned; })) return;
      box.append(el('h4', 'bdggroup', GROUPS[g]));
      var ul = el('ul', 'bdglist');
      list.forEach(function (x) {
        var li = el('li', 'bdgrow' + (x.earned ? ' got' : ''));
        li.append(A.badgeIcon({ icon: x.icon, label: x.name, desc: x.earned ? x.desc : x.how, group: x.group }, !x.earned));
        var t = el('div');
        t.append(el('b', null, x.name), el('span', 'acsub', x.earned ? '✓ ' + x.desc : x.how));
        li.append(t);
        ul.append(li);
      });
      box.append(ul);
    });
  }

  /* ---------- account ---------- */
  function drawAccount() {
    $('aname').value = me.username;
    $('anamenote').textContent = me.username_next > Date.now() ? 'You can change it again on ' + day(me.username_next) + '.' : 'Usernames are first come, first served. You can change yours once a week.';
    $('aemail').textContent = me.email || 'No email';
    $('aemailok').textContent = me.email_verified ? '✓ Confirmed' : 'Not confirmed';
    $('aemailok').className = 'acpill ' + (me.email_verified ? 'ok' : 'no');
    $('aresend').hidden = !!me.email_verified;
    var lang = $('alang');
    if (!lang.options.length) Object.keys(LANGS).forEach(function (k) { lang.append(new Option(LANGS[k], k)); });
    lang.value = me.lang || doc.documentElement.lang || 'en';
    $('aalerts').checked = !!me.login_alerts;
    $('aemailwarn').hidden = data.email_ready !== false;
  }
  function wireAccount() {
    var timer = 0;
    $('aname').addEventListener('input', function () {
      root.clearTimeout(timer);
      var v = $('aname').value.trim().toLowerCase().replace(/^@/, '');
      if (!v || v === me.username) return A.note($('anamemsg'), '');
      timer = root.setTimeout(function () {
        A.api('/api/account/username-free?u=' + encodeURIComponent(v)).then(function (r) {
          if (r.data.problem) return A.note($('anamemsg'), A.errorText({ data: { error: r.data.problem } }), false);
          A.note($('anamemsg'), r.data.free ? '✓ @' + v + ' is free' : '✗ @' + v + ' is taken', !!r.data.free);
        });
      }, 300);
    });
    $('anamego').addEventListener('click', function () {
      var btn = $('anamego');
      A.busy(btn, true, 'Saving…');
      A.api('/api/account/username', { username: $('aname').value }).then(function (r) {
        A.busy(btn, false);
        if (r.status !== 200) return A.note($('anamemsg'), A.errorText(r), false);
        A.note($('anamemsg'), r.data.username ? '✅ Your username is now @' + r.data.username + '.' : 'That’s already your username.', !!r.data.username);
        load();
      });
    });
    $('aresend').addEventListener('click', function () {
      A.api('/api/account/verify/resend', {}).then(function (r) { A.note($('aemailmsg'), r.status === 200 ? 'Sent! Check your email (and spam folder).' : A.errorText(r), r.status === 200); });
    });
    $('aemailgo').addEventListener('click', function () {
      var v = $('anewemail').value.trim();
      if (!v) return A.note($('aemailmsg'), 'Type your new email address.', false);
      sens('/api/account/email', { email: v }).then(function (r) {
        if (r.cancelled) return;
        A.note($('aemailmsg'), r.status === 200 ? 'We sent a link to ' + v + '. Press it to switch to that address.' : A.errorText(r), r.status === 200);
      });
    });
    $('alang').addEventListener('change', function () {
      var v = $('alang').value;
      A.api('/api/account/profile', { lang: v }).then(function () {
        try { root.localStorage.setItem('bev_lang', JSON.stringify({ l: v })); } catch (e) { /* fine */ }
        root.location.reload();
      });
    });
    $('aalerts').addEventListener('change', function () { A.api('/api/account/profile', { login_alerts: $('aalerts').checked }); });
  }

  /* ---------- security ---------- */
  function drawSecurity() {
    var tf = me.two_factor;
    $('stotpstate').textContent = tf.totp ? 'On' : 'Off';
    $('stotpstate').className = 'acpill ' + (tf.totp ? 'ok' : '');
    $('stotpon').hidden = !tf.totp;
    $('stotpoff').hidden = !!tf.totp;
    $('stotpsetup').hidden = true;
    $('srecleft').textContent = tf.recovery_left + ' of 10 recovery codes left';
    $('semail2fa').checked = !!tf.email;
    var list = $('skeys'); list.replaceChildren();
    if (!me.passkeys.length) list.append(el('li', 'acempty', 'No passkeys yet.'));
    me.passkeys.forEach(function (k) {
      var li = el('li', 'acitem');
      var info = el('div');
      info.append(el('b', null, '🔐 ' + k.name), el('span', 'acsub', 'Added ' + day(k.created) + ' • last used ' + (k.last_used ? ago(k.last_used) : 'never')));
      var ren = el('button', 'mini', 'Rename'); ren.type = 'button';
      ren.addEventListener('click', function () {
        var n = root.prompt('Name this passkey', k.name);
        if (n) A.api('/api/account/passkeys/rename', { id: k.id, name: n }).then(load);
      });
      var rm = el('button', 'mini danger', 'Remove'); rm.type = 'button';
      rm.addEventListener('click', function () {
        if (!root.confirm('Remove the passkey "' + k.name + '"? It won’t be able to sign in any more.')) return;
        sens('/api/account/passkeys/remove', { id: k.id }).then(function (r) { if (!r.cancelled) load(); });
      });
      li.append(info, ren, rm);
      list.append(li);
    });
    $('skeyadd').hidden = !A.passkeysWork;
    $('skeyno').hidden = A.passkeysWork;
    var ses = $('ssessions'); ses.replaceChildren();
    data.sessions.forEach(function (x) {
      var li = el('li', 'acitem');
      var info = el('div');
      var top = el('b', null, x.device || 'A device');
      if (x.current) top.append(el('span', 'acpill ok', 'This device'));
      info.append(top, el('span', 'acsub', [x.place, METHODS[x.method] || x.method, 'active ' + ago(x.last_seen), 'signed in ' + day(x.created)].filter(Boolean).join(' • ')));
      var out = el('button', 'mini danger', 'Sign out'); out.type = 'button';
      out.addEventListener('click', function () {
        A.api('/api/account/sessions/revoke', { id: x.id }).then(function (r) {
          if (r.data && r.data.signed_out_here) root.location.assign('/login'); else load();
        });
      });
      li.append(info, out);
      ses.append(li);
    });
    $('sothers').hidden = data.sessions.length < 2;
    var ev = $('sevents'); ev.replaceChildren();
    if (!data.events.length) ev.append(el('li', 'acempty', 'Nothing yet.'));
    data.events.forEach(function (e) {
      var li = el('li', 'acitem small');
      var info = el('div');
      info.append(el('b', null, EVENTS[e.kind] || e.kind), el('span', 'acsub', [when(e.at), e.kind === 'sign_in' ? (METHODS[e.detail] || e.detail) : e.detail, e.place].filter(Boolean).join(' • ')));
      li.append(info);
      if (e.kind === 'sign_in_failed') li.classList.add('warn');
      ev.append(li);
    });
  }
  function showCodes(codes) {
    var box = $('scodes');
    box.hidden = false;
    var list = $('scodelist'); list.replaceChildren();
    codes.forEach(function (c) { list.append(el('li', 'mono', c)); });
    $('scodecopy').onclick = function () { root.navigator.clipboard.writeText(codes.join('\n')).then(function () { $('scodecopy').textContent = 'Copied!'; }); };
    $('scodesave').onclick = function () {
      var blob = new Blob(['BEV recovery codes for @' + me.username + '\nEach one works once. Keep them somewhere safe.\n\n' + codes.join('\n') + '\n'], { type: 'text/plain' });
      var a = el('a'); a.href = URL.createObjectURL(blob); a.download = 'bev-recovery-codes.txt'; a.click();
    };
    $('scodedone').onclick = function () { box.hidden = true; load(); };
  }
  function wireSecurity() {
    var pw = $('spw');
    A.showToggle(pw, $('spwshow'));
    A.meter(pw, $('smeter'), $('smeterlab'));
    $('spwgo').addEventListener('click', function () {
      if (pw.value !== $('spw2').value) return A.note($('spwmsg'), 'The two passwords don’t match.', false);
      sens('/api/account/password', { password: pw.value, sign_out_others: $('spwout').checked }).then(function (r) {
        if (r.cancelled) return;
        if (r.status !== 200) return A.note($('spwmsg'), A.errorText(r), false);
        pw.value = ''; $('spw2').value = '';
        A.note($('spwmsg'), '✅ Password changed.' + ($('spwout').checked ? ' Your other devices were signed out.' : ''), true);
        load();
      });
    });
    $('stotpbegin').addEventListener('click', function () {
      sens('/api/account/2fa/totp/setup', {}).then(function (r) {
        if (r.cancelled) return;
        if (r.status !== 200) return A.note($('stotpmsg'), A.errorText(r), false);
        $('stotpsetup').hidden = false;
        $('stotpoff').hidden = true;
        var qr = root.qrcode(0, 'M');
        qr.addData(r.data.uri);
        qr.make();
        var img = $('sqr'); img.src = qr.createDataURL(6, 12); img.alt = 'QR code to scan with your authenticator app';
        $('ssecret').textContent = r.data.secret.replace(/(.{4})/g, '$1 ').trim();
        $('ssecretcopy').onclick = function () { root.navigator.clipboard.writeText(r.data.secret).then(function () { $('ssecretcopy').textContent = 'Copied!'; }); };
        $('stotpcode').value = '';
        $('stotpcode').focus();
      });
    });
    $('stotpcancel').addEventListener('click', function () { $('stotpsetup').hidden = true; $('stotpoff').hidden = false; });
    $('stotpenable').addEventListener('click', function () {
      var btn = $('stotpenable');
      A.busy(btn, true, 'Checking…');
      A.api('/api/account/2fa/totp/enable', { code: $('stotpcode').value }).then(function (r) {
        A.busy(btn, false);
        if (r.status !== 200) return A.note($('stotpmsg2'), A.errorText(r), false);
        $('stotpsetup').hidden = true;
        showCodes(r.data.recovery);
      });
    });
    $('stotpcode').addEventListener('input', function () { if (/^\d{6}$/.test($('stotpcode').value.trim())) $('stotpenable').click(); });
    $('stotpremove').addEventListener('click', function () {
      if (!root.confirm('Remove your authenticator app? Signing in will only need your password (and email codes, if they’re on).')) return;
      sens('/api/account/2fa/totp/disable', {}).then(function (r) { if (!r.cancelled) load(); });
    });
    $('srecnew').addEventListener('click', function () {
      if (!root.confirm('Make 10 new recovery codes? The old ones stop working.')) return;
      sens('/api/account/2fa/recovery', {}).then(function (r) { if (!r.cancelled && r.status === 200) showCodes(r.data.recovery); });
    });
    $('semail2fa').addEventListener('change', function () {
      var on = $('semail2fa').checked;
      sens('/api/account/2fa/email', { on: on }).then(function (r) {
        if (r.cancelled || r.status !== 200) { $('semail2fa').checked = !on; if (!r.cancelled) A.note($('semailmsg'), A.errorText(r), false); return; }
        A.note($('semailmsg'), on ? '✅ BEV will email you a code when you sign in.' : 'Email codes are off.', true);
        load();
      });
    });
    $('skeyadd').addEventListener('click', function () {
      var btn = $('skeyadd');
      sens('/api/account/passkeys/options', {}).then(function (o) {
        if (o.cancelled) return;
        if (o.status !== 200) return A.note($('skeymsg'), A.errorText(o), false);
        A.busy(btn, true, 'Follow your browser’s steps…');
        return A.createPasskey(o.data).then(function (cred) {
          return A.api('/api/account/passkeys/add', { state: o.data.state, credential: cred, name: '' });
        }).then(function (r) {
          A.busy(btn, false);
          if (r.status !== 200) return A.note($('skeymsg'), A.errorText(r), false);
          A.note($('skeymsg'), '✅ Passkey added. You can sign in with it now.', true);
          load();
        }, function (e) { A.busy(btn, false); A.note($('skeymsg'), A.passkeyError(e), false); });
      });
    });
    $('sothers').addEventListener('click', function () {
      if (!root.confirm('Sign out every other device?')) return;
      A.api('/api/account/sessions/revoke', { id: 'others' }).then(load);
    });
  }

  /* ---------- connections ---------- */
  function drawConnections() {
    var d = me.discord, box = $('cdiscord');
    box.replaceChildren();
    if (!d) {
      box.append(el('p', null, 'Not linked. Link Discord to use the dashboard: BEV uses it to see which servers you manage, and to show your servers on your profile.'));
      var a = el('a', 'act save', 'Link Discord'); a.href = '/auth/login?link=1';
      box.append(a);
      return;
    }
    var top = el('div', 'acdc');
    top.append(avatarNode(d.avatar_url, d.name, 'av'));
    var who = el('div');
    who.append(el('b', null, d.name), el('span', 'acsub', '@' + (d.username || '') + (d.working ? ' • linked' : ' • needs reconnecting')));
    top.append(who);
    box.append(top);
    if (!d.working) {
      box.append(el('p', 'fnote no', 'Discord stopped letting BEV see your servers (the link expired or was removed in Discord). Reconnect it to use the dashboard.'));
      var re = el('a', 'act save', 'Reconnect Discord'); re.href = '/auth/login?link=1';
      box.append(re);
    }
    box.append(el('p', 'fnote', 'Discord stays linked to your BEV account, even when you sign out, until you unlink it here.'));
    var un = el('button', 'act', 'Unlink Discord'); un.type = 'button';
    un.addEventListener('click', function () {
      if (!root.confirm('Unlink Discord? You won’t be able to use the dashboard until you link it again.')) return;
      sens('/api/account/discord/unlink', {}).then(function (r) { if (!r.cancelled) load(); });
    });
    box.append(un);
  }

  /* ---------- servers on the profile ---------- */
  function drawServers() {
    var list = $('vservers'); list.replaceChildren();
    var empty = $('vempty');
    empty.hidden = servers.length > 0;
    empty.replaceChildren();
    if (!servers.length) {
      var a = el('a', 'inl', me.discord ? 'Add BEV to a server' : 'Link your Discord account');
      a.href = me.discord ? '/servers.html' : '#connections';
      empty.append(me.discord ? 'BEV isn’t in any server you own yet. ' : 'Your servers show up here once Discord is linked. ', a, '.');
    }
    servers.forEach(function (s) {
      var li = el('li', 'acitem');
      li.append(avatarNode(s.icon, s.name, 'av'));
      var info = el('div');
      info.append(el('b', 'notr', s.name), el('span', 'acsub', s.members.toLocaleString() + ' members' + (s.invite ? ' • on Find a server' : '')));
      var lab = el('label', 'actoggle');
      var cb = el('input'); cb.type = 'checkbox'; cb.checked = !s.hidden; cb.setAttribute('data-id', s.id);
      lab.append(cb, el('span', null, 'Show on my profile'));
      li.append(info, lab);
      list.append(li);
    });
  }
  function wireServers() {
    $('vsave').addEventListener('click', function () {
      var hidden = Array.prototype.filter.call(doc.querySelectorAll('#vservers input[type=checkbox]'), function (c) { return !c.checked; }).map(function (c) { return c.getAttribute('data-id'); });
      A.api('/api/account/profile', { profile: { hidden_servers: hidden } }).then(function (r) {
        if (r.status !== 200) return A.note($('vmsg'), A.errorText(r), false);
        data = r.data; me = r.data.account; servers = r.data.servers || servers;
        A.note($('vmsg'), '✅ Saved.', true);
      });
    });
  }

  /* ---------- your data ---------- */
  function wireData() {
    $('ddelete').addEventListener('click', function () {
      var typed = $('dconfirm').value.trim().toLowerCase().replace(/^@/, '');
      if (typed !== me.username) return A.note($('dmsg'), 'Type your username (' + me.username + ') to confirm.', false);
      if (!root.confirm('Delete your BEV account for good? This can’t be undone.')) return;
      sens('/api/account/delete', { confirm: typed }).then(function (r) {
        if (r.cancelled) return;
        if (r.status !== 200) return A.note($('dmsg'), A.errorText(r), false);
        root.location.assign('/?deleted=1');
      });
    });
  }

  /* ---------- the menu on the left ---------- */
  function wireNav() {
    function show() {
      var id = (root.location.hash || '#profile').slice(1);
      if (!$('sec-' + id)) id = 'profile';
      doc.querySelectorAll('.acsec').forEach(function (s) { s.hidden = s.id !== 'sec-' + id; });
      doc.querySelectorAll('.acnav a').forEach(function (a) { a.setAttribute('aria-current', a.getAttribute('href') === '#' + id ? 'page' : 'false'); });
    }
    root.addEventListener('hashchange', show);
    show();
    $('acout').addEventListener('click', function () {
      A.api('/api/account/logout', {}).then(function () { root.location.assign('/'); });
    });
  }

  wireNav(); wireProfile(); wireAccount(); wireSecurity(); wireServers(); wireData();
  arrival();
  load();
})(window);
