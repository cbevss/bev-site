/* A profile page: /u/<username>. */
(function (root) {
  'use strict';
  var A = root.BEVAcct, $ = A.$, el = A.el, doc = root.document;
  var name = decodeURIComponent((root.location.pathname.match(/^\/u\/([^/]+)/) || [])[1] || '');
  var BADGE_ICONS = { team: '🛡️', staff: '🧰', owner: '👑', secure: '🔒', verified: '✉️', early: '🌱', discord: '🔗' };

  function avatarNode(url, label, cls) {
    if (url) { var i = el('img', cls); i.src = url; i.alt = ''; return i; }
    return el('span', cls, (String(label || '?').trim().charAt(0) || '?').toUpperCase());
  }
  function linkIcon(url) {
    var host = '';
    try { host = new URL(url).hostname.replace(/^www\./, ''); } catch (e) { host = ''; }
    var map = { 'youtube.com': '▶️', 'youtu.be': '▶️', 'twitch.tv': '🎮', 'x.com': '𝕏', 'twitter.com': '𝕏', 'tiktok.com': '🎵', 'instagram.com': '📸',
      'github.com': '💻', 'discord.gg': '💬', 'discord.com': '💬', 'reddit.com': '👽', 'steamcommunity.com': '🕹️', 'spotify.com': '🎧', 'open.spotify.com': '🎧' };
    return [map[host] || '🔗', host];
  }

  function draw(p) {
    doc.title = 'BEV | ' + p.display_name + ' (@' + p.username + ')';
    $('pfload').hidden = true;
    $('pf').hidden = false;
    var card = $('pfcard');
    card.className = 'pfcard t-' + (p.theme || 'midnight');
    card.style.setProperty('--accent', p.accent || '#2563eb');
    var banner = $('pfbanner');
    if (p.banner) { banner.style.backgroundImage = 'url("' + p.banner + '")'; banner.classList.add('img'); }
    var av = avatarNode(p.avatar, p.display_name, 'pfav'); av.id = 'pfav'; $('pfav').replaceWith(av);
    $('pfname').textContent = p.display_name;
    $('pfuser').textContent = '@' + p.username;
    $('pfedit').hidden = !p.self;
    if (p.private) {
      $('pfprivate').hidden = false;
      $('pfmore').hidden = true;
      return;
    }
    if (p.self && !p.public) $('pfselfprivate').hidden = false;
    var bits = $('pfbits'); bits.replaceChildren();
    if (p.pronouns) bits.append(el('span', 'pfbit', p.pronouns));
    if (p.location) bits.append(el('span', 'pfbit', '📍 ' + p.location));
    if (p.created) bits.append(el('span', 'pfbit', '📅 Joined ' + new Date(p.created).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })));
    if (p.tz) {
      var t = el('span', 'pfbit');
      var tick = function () {
        try { t.textContent = '🕒 ' + new Date().toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', timeZone: p.tz }) + ' their time'; } catch (e) { t.textContent = ''; }
      };
      tick(); root.setInterval(tick, 30000);
      bits.append(t);
    }
    if (p.views !== null && p.views !== undefined) bits.append(el('span', 'pfbit', '👁️ ' + Number(p.views).toLocaleString() + ' profile view' + (p.views === 1 ? '' : 's')));
    if (p.discord) {
      var d = el('span', 'pfbit');
      d.append(el('span', null, '💬 '), el('span', 'notr', '@' + (p.discord.username || p.discord.name)), el('span', null, ' on Discord'));
      bits.append(d);
    }
    var st = $('pfstatus');
    st.hidden = !(p.status && (p.status.text || p.status.emoji));
    if (!st.hidden) st.textContent = [p.status.emoji, p.status.text].filter(Boolean).join(' ');
    var badges = $('pfbadges'); badges.replaceChildren();
    (p.badges || []).forEach(function (b) { badges.append(el('span', 'acbadge b-' + b.key, (BADGE_ICONS[b.key] || '🏅') + ' ' + b.label)); });
    var bio = $('pfbio');
    bio.hidden = !p.bio;
    bio.textContent = p.bio || '';
    var tags = $('pftags'); tags.replaceChildren();
    (p.tags || []).forEach(function (t) { tags.append(el('span', 'pftag notr', '#' + t)); });
    var links = $('pflinks'); links.replaceChildren();
    (p.links || []).forEach(function (l) {
      var a = el('a', 'pflink');
      a.href = l.url; a.target = '_blank'; a.rel = 'noopener noreferrer nofollow ugc';
      var ic = linkIcon(l.url);
      a.append(el('span', 'pflinkic', ic[0]), el('span', 'notr', l.label || ic[1]));
      links.append(a);
    });
    $('pflinkswrap').hidden = !(p.links || []).length;
    var feat = $('pffeat');
    feat.hidden = !p.featured;
    if (p.featured) { feat.replaceChildren(el('h2', 'disp pfh', '⭐ Featured server'), serverCard(p.featured, true)); }
    var list = $('pfservers'); list.replaceChildren();
    (p.servers || []).forEach(function (s, i) { list.append(serverCard(s, false, i + 1)); });
    $('pfserverswrap').hidden = !(p.servers || []).length;
    $('pfservcount').textContent = (p.servers || []).length ? '(' + p.servers.length + ')' : '';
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
