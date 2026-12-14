/* A profile page: /u/<username>. */
(function (root) {
  'use strict';
  var A = root.BEVAcct, $ = A.$, el = A.el, doc = root.document;
  var name = decodeURIComponent((root.location.pathname.match(/^\/u\/([^/]+)/) || [])[1] || '');
  var BLUR = { none: 0, soft: 8, strong: 22 };

  function avatarNode(url, label, cls) {
    if (url) { var i = el('img', cls); i.src = url; i.alt = ''; i.decoding = 'async'; return i; }
    return el('span', cls, (String(label || '?').trim().charAt(0) || '?').toUpperCase());
  }
  function linkIcon(url) {
    var host = '';
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { host = ''; }
    var map = { 'youtube.com': '▶️', 'youtu.be': '▶️', 'twitch.tv': '🎮', 'x.com': '𝕏', 'twitter.com': '𝕏', 'tiktok.com': '🎵', 'instagram.com': '📸',
      'github.com': '💻', 'discord.gg': '💬', 'discord.com': '💬', 'reddit.com': '👽', 'steamcommunity.com': '🕹️', 'spotify.com': '🎧', 'open.spotify.com': '🎧' };
    return [map[host] || '🔗', host];
  }
  function since(ms) {
    var days = Math.floor((Date.now() - ms) / 86400000);
    if (days < 1) return 'New';
    if (days < 30) return days + (days === 1 ? ' day' : ' days');
    if (days < 365) { var m = Math.floor(days / 30); return m + (m === 1 ? ' month' : ' months'); }
    var y = Math.floor(days / 365); return y + (y === 1 ? ' year' : ' years');
  }
  function compact(n) {
    try { return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(n); } catch (e) { return String(n); }
  }

  // The page behind the card: their background (blurred and darkened as they chose), or their theme's colours.
  function backdrop(p) {
    var body = doc.body;
    body.style.setProperty('--accent', p.accent || '#2563eb');
    body.classList.add('t-' + (p.theme || 'midnight'));
    var img = $('pfbgimg'), shade = $('pfbgshade'), bg = p.bg || {};
    if (p.background) {
      body.classList.add('pfhasbg');
      img.style.backgroundImage = 'url("' + p.background + '")';
      img.style.backgroundPosition = 'center ' + (bg.pos || 'center');
      var blur = BLUR[bg.blur] || 0;
      img.style.filter = blur ? 'blur(' + blur + 'px)' : '';
      img.style.transform = blur ? 'scale(1.08)' : '';
      shade.style.opacity = String((typeof bg.dim === 'number' ? bg.dim : 35) / 100);
    }
  }

  function draw(p) {
    doc.title = 'BEV | ' + p.display_name + ' (@' + p.username + ')';
    $('pfload').hidden = true;
    $('pf').hidden = false;
    backdrop(p);
    var card = $('pfcard');
    card.classList.add('t-' + (p.theme || 'midnight'));
    var banner = $('pfbanner');
    if (p.banner) { banner.style.backgroundImage = 'url("' + p.banner + '")'; banner.classList.add('img'); }
    var av = avatarNode(p.avatar, p.display_name, 'pfav'); av.id = 'pfav'; $('pfav').replaceWith(av);
    $('pfname').textContent = p.display_name;
    $('pfuser').textContent = '@' + p.username;
    $('pfedit').hidden = !p.self;
    $('pfshare').addEventListener('click', share);
    if (p.private) {
      $('pfprivate').hidden = false;
      $('pfmore').hidden = true;
      return;
    }
    if (p.self && !p.public) $('pfselfprivate').hidden = false;
    if (p.pronouns) { $('pfpron').hidden = false; $('pfpron').textContent = p.pronouns; }

    var st = $('pfstatus');
    st.hidden = !(p.status && (p.status.text || p.status.emoji));
    if (!st.hidden) st.textContent = [p.status.emoji, p.status.text].filter(Boolean).join(' ');

    var badges = $('pfbadges'); badges.replaceChildren();
    (p.badges || []).forEach(function (b) { var i = A.badgeIcon(b); i.setAttribute('role', 'listitem'); badges.append(i); });
    $('pftray').hidden = !(p.badges || []).length;

    // About me
    var bio = $('pfbio');
    bio.hidden = !p.bio;
    bio.textContent = p.bio || '';
    var tags = $('pftags'); tags.replaceChildren();
    (p.tags || []).forEach(function (t) { tags.append(el('span', 'pftag notr', '#' + t)); });
    $('pfabout').hidden = !p.bio && !(p.tags || []).length;

    // Links
    var links = $('pflinks'); links.replaceChildren();
    (p.links || []).forEach(function (l) {
      var a = el('a', 'pflink');
      a.href = l.url; a.target = '_blank'; a.rel = 'noopener noreferrer nofollow ugc';
      var ic = linkIcon(l.url);
      var txt = el('span', 'pflinktx');
      txt.append(el('b', 'notr', l.label || ic[1]), el('span', 'notr', ic[1]));
      a.append(el('span', 'pflinkic', ic[0]), txt, el('span', 'pflinkgo', '↗'));
      links.append(a);
    });
    $('pflinkswrap').hidden = !(p.links || []).length;

    // Servers
    var feat = $('pffeat');
    feat.hidden = !p.featured;
    if (p.featured) feat.replaceChildren(el('h2', 'pfh', '⭐ Featured server'), serverCard(p.featured, true));
    var servers = p.servers || [];
    var list = $('pfservers'); list.replaceChildren();
    servers.forEach(function (s, i) { list.append(serverCard(s, false, i + 1)); });
    $('pfserverswrap').hidden = !servers.length;
    $('pfservcount').textContent = servers.length ? String(servers.length) : '';

    // At a glance
    var stats = $('pfstats'); stats.replaceChildren();
    function stat(icon, value, label) {
      var d = el('div', 'pfstat');
      d.append(el('dt', null, label), el('dd', null), el('span', 'pfstatic', icon));
      d.querySelector('dd').textContent = value;
      stats.append(d);
    }
    if (p.created) stat('📅', since(p.created), since(p.created) === 'New' ? 'Joined today' : 'Member for');
    if (servers.length) stat('🏠', String(servers.length), servers.length === 1 ? 'Server' : 'Servers');
    var members = servers.reduce(function (n, s) { return n + (Number(s.members) || 0); }, 0);
    if (members) stat('👥', compact(members), 'Members');
    if (p.views !== null && p.views !== undefined) stat('👁️', compact(Number(p.views)), Number(p.views) === 1 ? 'Profile view' : 'Profile views');
    if ((p.badges || []).length) stat('🏅', String(p.badges.length), p.badges.length === 1 ? 'Badge' : 'Badges');
    $('pfstatsbox').hidden = !stats.children.length;

    // Details
    var bits = $('pfbits'); bits.replaceChildren();
    function bit(icon, node) { var li = el('li', 'pfbit'); li.append(el('span', 'pfbitic', icon), node); bits.append(li); }
    if (p.created) bit('📅', el('span', null, 'Joined ' + new Date(p.created).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })));
    if (p.location) bit('📍', el('span', 'notr', p.location));
    if (p.tz) {
      var t = el('span');
      var tick = function () {
        try { t.textContent = new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: p.tz }) + ' their time'; } catch (e) { t.textContent = ''; }
      };
      tick(); root.setInterval(tick, 30000);
      bit('🕒', t);
    }
    if (p.discord) {
      var d = el('span');
      d.append(el('span', 'notr', '@' + (p.discord.username || p.discord.name)), el('span', null, ' on Discord'));
      bit('💬', d);
    }
    $('pfbitsbox').hidden = !bits.children.length;
    $('pfmore').classList.toggle('one', $('pfstatsbox').hidden && $('pfbitsbox').hidden);
  }

  // Share: the phone's share sheet where there is one, otherwise copy the link.
  function share() {
    var btn = $('pfshare'), url = root.location.origin + '/u/' + encodeURIComponent(name.toLowerCase());
    var done = function (text) { btn.textContent = text; root.setTimeout(function () { btn.textContent = '🔗 Share'; }, 2200); };
    if (root.navigator.share && root.matchMedia('(pointer: coarse)').matches) {
      root.navigator.share({ title: doc.title, url: url }).catch(function () {});
      return;
    }
    if (root.navigator.clipboard) root.navigator.clipboard.writeText(url).then(function () { done('✅ Link copied'); }, function () { done(url); });
    else done(url);
  }

  function serverCard(s, big, place) {
    var li = el(big ? 'div' : 'li', 'pfserver' + (big ? ' big' : ''));
    if (place) li.append(el('span', 'pfplace mono', '#' + place));
    li.append(avatarNode(s.icon, s.name, 'av'));
    var info = el('div', 'pfsinfo');
    info.append(el('b', 'notr', s.name), el('span', 'acsub', '👥 ' + Number(s.members).toLocaleString() + ' member' + (s.members === 1 ? '' : 's')));
    li.append(info);
    if (s.invite) {
      var a = el('a', 'mini join', 'Join');
      a.href = /^https:\/\//.test(s.invite) ? s.invite : 'https://discord.gg/' + s.invite; a.target = '_blank'; a.rel = 'noopener noreferrer';
      a.setAttribute('aria-label', 'Join ' + s.name);
      li.append(a);
    }
    return li;
  }

  if (!/^[A-Za-z0-9_.]{3,20}$/.test(name)) { $('pfload').textContent = 'That isn’t a profile address.'; return; }
  A.api('/api/profile?u=' + encodeURIComponent(name)).then(function (r) {
    if (r.status === 404) { $('pfload').hidden = true; $('pfnone').hidden = false; $('pfnonename').textContent = '@' + name.toLowerCase(); return; }
    if (r.status !== 200) { $('pfload').textContent = A.errorText(r); return; }
    draw(r.data);
  });
})(window);
