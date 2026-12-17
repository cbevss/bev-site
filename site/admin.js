/*
 * The Admin page: maintenance mode, the Discord alert, the announcement banner, visits, the connection check and
 * the admin list. Everything here goes through /api/admin/*, which the site's backend only answers for site admins.
 * Text from the server (names, messages, page names) is always put on the page with textContent, never as HTML.
 */
(function (root) {
  'use strict';
  var doc = root.document;
  if (!doc || !doc.getElementById('board')) return;

  var $ = function (id) { return doc.getElementById(id); };
  var SVG = 'http://www.w3.org/2000/svg';
  var state = null;
  var metric = 'visits';
  var bannerStyle = 'info';
  var armTimer = null;
  var chart = { index: -1, slot: 0, padL: 0, bars: [], data: [] };

  var DURATIONS = { 0: 'Until I turn it off', 15: '15 minutes', 30: '30 minutes', 60: '1 hour', 120: '2 hours', 240: '4 hours',
    480: '8 hours', 720: '12 hours', 1440: '24 hours' };
  var ERRORS = {
    bad_request: "That wasn't accepted. Check the boxes and try again.",
    no_database: "The site database isn't connected yet, so this can't be saved. The steps are at the top of the page.",
    database_error: "The site database didn't answer. Try again in a minute.",
    bad_origin: 'Refused for safety. Reload the page and try again.',
    forbidden: 'Your Discord account is not one of the site admins.',
    not_configured: "Sign-in isn't set up in Cloudflare yet.",
  };
  var ALERT_ERRORS = {
    bot_not_configured: "The site can't reach BEV: BOT_API_BASE or BOT_API_KEY is missing in Cloudflare. The connection check below shows what to fix.",
    bot_unreachable: "BEV didn't answer. It may be offline or restarting. Try again in a minute.",
    bot_rejected_key: 'BEV refused the site’s key. BOT_API_KEY must be exactly the same in Cloudflare and in the bot’s settings.',
    bot_outdated: "BEV doesn't have the alert code yet. Upload the newest bev_bot.py, wait for the bot to restart, then press Check again.",
    bot_starting: 'BEV is still starting up. Try again in a moment.',
    bot_error: 'BEV answered with an error. Try again in a minute.',
    busy: 'An alert is already being sent. Wait for it to finish.',
    no_servers: 'No servers have BEV Status Alerts switched on, so there’s nobody to send to.',
    bad_request: 'Write a message of up to 1000 characters first.',
  };
  var alertInfo = null;     // { servers, missingChannel, job } from BEV, or null when BEV couldn't be asked
  var alertTimer = null;
  var alertPolls = 0;
  var alertReady = false;

  /* ---------- small helpers ---------- */

  function make(tag, cls, value) {
    var el = doc.createElement(tag);
    if (cls) el.className = cls;
    if (value !== undefined && value !== null) el.textContent = value;
    return el;
  }
  function svg(tag, attrs) {
    var el = doc.createElementNS(SVG, tag);
    Object.keys(attrs || {}).forEach(function (k) { el.setAttribute(k, attrs[k]); });
    return el;
  }
  function num(n) { return Number(n || 0).toLocaleString(); }
  function plural(n, one, many) { return num(n) + ' ' + (Number(n) === 1 ? one : many); }
  function when(ms) {
    return new Date(ms).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  }
  function clock(ms) {
    var d = new Date(ms);
    var today = d.toDateString() === new Date().toDateString();
    return d.toLocaleString(undefined, today ? { hour: 'numeric', minute: '2-digit' } : { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  }
  function dayName(day, long) {
    var p = day.split('-').map(Number);
    var d = new Date(Date.UTC(p[0], p[1] - 1, p[2], 12));
    return d.toLocaleDateString(undefined, long ? { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' } : { day: 'numeric', month: 'short', timeZone: 'UTC' });
  }
  // "Name (123456789012345678)" from the server becomes just the name.
  function person(by) { return String(by || '').replace(/\s*\(\d{5,25}\)$/, '') || 'a site admin'; }
  function toast(message) { var t = $('toast'); t.textContent = message || ''; t.hidden = !message; }
  function say(message) { $('live').textContent = message; }

  function avatar(el, url, name) {
    el.textContent = '';
    if (url) {
      var img = make('img');
      img.src = url; img.alt = ''; img.width = 36; img.height = 36; img.className = 'av sm';
      el.replaceWith(img);
      img.id = el.id;
      return img;
    }
    el.textContent = (name || '?').trim().charAt(0).toUpperCase() || '?';
    return el;
  }
  function meAvatar(me) {
    var ok = me && typeof me.avatar === 'string' && /^(a_)?[0-9a-f]{32}$/.test(me.avatar);
    return ok ? 'https://cdn.discordapp.com/avatars/' + me.id + '/' + me.avatar + '.png?size=64' : null;
  }

  function call(path, body) {
    var opts = { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } };
    if (body !== undefined) {
      opts.method = 'POST';
      opts.headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    return root.fetch(path, opts).then(function (r) {
      if (r.status === 401) { root.location.assign('/login?back=/admin'); throw new Error('signed out'); }
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, status: r.status, data: d || {} }; });
    });
  }

  // "Click again to confirm" for actions every visitor would notice.
  function arm(button, label) {
    if (button.classList.contains('armed')) { disarm(); return true; }
    disarm();
    button.setAttribute('data-label', button.textContent);
    button.textContent = label;
    button.classList.add('armed');
    armTimer = root.setTimeout(disarm, 6000);
    return false;
  }
  function disarm() {
    root.clearTimeout(armTimer);
    Array.prototype.forEach.call(doc.querySelectorAll('.act.armed'), function (b) {
      b.classList.remove('armed');
      b.textContent = b.getAttribute('data-label');
    });
    updateSend();
  }
  function busy(on) {
    Array.prototype.forEach.call(doc.querySelectorAll('#board .act'), function (b) { b.disabled = on; });
    if (!on) updateSend();
  }

  /* ---------- loading ---------- */

  function fail(title, message) {
    $('errh').textContent = title;
    $('errmsg').textContent = message;
    $('err').hidden = false;
  }

  function load() {
    $('busy').hidden = false;
    $('err').hidden = true;
    call('/api/admin/state').then(function (res) {
      $('busy').hidden = true;
      if (!res.ok) {
        fail(res.status === 403 ? 'This page is for site admins' : 'Something went wrong', ERRORS[res.data.error] || 'The admin tools could not be loaded. Try again.');
        return;
      }
      render(res.data, true);
      $('board').hidden = false;
      if (!inbox) loadInbox();
      drawChart();
      if (!alertReady) {
        alertReady = true;
        $('amsg').value = res.data.defaults.alert || '';
        alertPreview();
        loadAlert(false);
      }
    }, function () {
      $('busy').hidden = true;
      fail('Something went wrong', 'The admin tools could not be loaded. Check your connection and try again.');
    });
  }

  function render(d, fillForms) {
    state = d;
    $('who').textContent = (d.me && d.me.name) || 'a site admin';
    avatar($('meav'), meAvatar(d.me), d.me && d.me.name);
    $('nodb').hidden = !!(d.database && d.database.connected);
    renderMaintenance(fillForms);
    renderBanner(fillForms);
    renderVisits();
    renderAdmins();
    renderData();
    applyPerms();
  }

  /* ---------- 4.64: what this admin may see and do (the admin managers choose, under Site admins) ---------- */

  var LEVEL_WORDS = { off: 'Hidden', view: 'View only', full: 'Can change' };
  function applyPerms() {
    var mine = state.myPerms || {};
    (state.sections || []).forEach(function (sec) {
      var box = $(sec.key);
      if (!box) return;
      var level = mine[sec.key] || 'full';
      box.hidden = level === 'off';
      box.classList.toggle('aview', level === 'view');
      var head = box.querySelector('.ahead');
      var pill = head && head.querySelector('.viewonly');
      if (level === 'view' && head && !pill) head.appendChild(make('span', 'stat viewonly', 'View only'));
      if (level !== 'view' && pill) pill.remove();
    });
    if (mine.premium && mine.premium !== 'off' && !premium) loadPremium();
  }

  function permEditor(a) {
    var wrap = make('div', 'permgrid');
    wrap.appendChild(make('p', 'flabel', 'What they can see and do here'));
    var mine = (state.allPerms || {})[a.id] || {};
    (state.sections || []).forEach(function (sec) {
      var row = make('label', 'permrow');
      row.appendChild(make('span', null, sec.name));
      var sel = make('select', 'field');
      ['off', 'view', 'full'].forEach(function (lv) {
        var o = make('option', null, LEVEL_WORDS[lv]);
        o.value = lv;
        o.selected = (mine[sec.key] || 'full') === lv;
        sel.appendChild(o);
      });
      sel.setAttribute('aria-label', sec.name + ' for ' + (a.name || a.id));
      sel.addEventListener('change', function () {
        var change = {};
        change[sec.key] = sel.value;
        sel.disabled = true;
        call('/api/admin/perms', { id: a.id, perms: change }).then(function (res) {
          sel.disabled = false;
          if (!res.ok) { toast(ADMIN_ERRORS[res.data.error] || 'That didn\'t save. Try again.'); return; }
          state.allPerms = res.data.allPerms;
          toast((a.name || a.id) + ': ' + sec.name + ' is now ' + LEVEL_WORDS[sel.value].toLowerCase() + '.');
        }, function () { sel.disabled = false; toast('That didn\'t save. Check your connection and try again.'); });
      });
      row.appendChild(sel);
      wrap.appendChild(row);
    });
    return wrap;
  }

  /* ---------- 4.64: Premium ---------- */

  var premium = null, tierDraft = {}, premiumBusy = false;
  var PREMIUM_ERRORS = {
    no_permission: 'You can\'t change this. An admin manager can give you access under Site admins.',
    paypal_not_set_up: 'Add PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET in Cloudflare first, then redeploy.',
    paypal_login_failed: 'PayPal refused the client ID and secret. Check them, and PAYPAL_MODE.',
    paypal_error: 'PayPal didn\'t make the plans. Try again in a minute.',
    bot_outdated: 'The bot needs updating before this works.', bad_request: 'Check the user ID and the number of days.'
  };
  function pErr(res) { return PREMIUM_ERRORS[res.data && res.data.error] || 'BEV didn\'t answer. Try again in a minute.'; }

  function loadPremium() {
    if (premiumBusy) return;
    premiumBusy = true;
    $('pstate').textContent = 'Checking';
    call('/api/admin/premium').then(function (res) {
      premiumBusy = false;
      if (!res.ok) { $('pstate').textContent = 'Not loaded'; $('ponnote').textContent = pErr(res); return; }
      premium = res.data; tierDraft = {};
      renderPremium();
    }, function () { premiumBusy = false; $('pstate').textContent = 'Not loaded'; });
  }

  function tick(id, ok) { var n = $(id); if (n) n.classList.toggle('done', !!ok); }

  function renderPremium() {
    var p = premium;
    $('pstate').textContent = p.enabled ? 'On' : 'Off';
    $('pstate').className = 'stat' + (p.enabled ? ' goodon' : '');
    $('pon').hidden = p.enabled; $('poff').hidden = !p.enabled;
    $('ponnote').textContent = p.enabled ? 'Premium is on. ' + p.premiumCount + ' features and settings need it.'
      : 'Premium is off, so everything is free. ' + p.premiumCount + ' features and settings would need it.';
    var pr = p.providers || { stripe: {}, paypal: {} };
    $('pshook').textContent = pr.stripe.webhookUrl || '';
    $('pphook').textContent = pr.paypal.webhookUrl || '';
    tick('ps2', pr.stripe.key); tick('ps3', pr.stripe.webhook);
    tick('pp2', pr.paypal.id && pr.paypal.secret); tick('pp3', pr.paypal.webhook);
    tick('pp4', p.paypalPlans && p.paypalPlans.month && p.paypalPlans.mode === pr.paypal.mode);
    renderTiers();
    var list = $('ppeople');
    list.textContent = '';
    var active = (p.people || []).filter(function (x) { return x.active; });
    $('pcount').textContent = '(' + active.length + ' now)';
    (p.people || []).forEach(function (x) {
      var li = make('li', 'adm');
      var forever = x.until >= 253402300000;
      var when = forever ? 'you take it away' : x.until ? new Date(x.until * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—';
      li.appendChild(make('b', null, x.user_id));
      li.appendChild(make('span', null, ' ' + (x.active ? '✅ until ' : 'ended ') + when + ' • ' + (x.plan || '') + (x.source ? ' via ' + x.source : '') + (x.note ? ' • ' + x.note : '')));
      if (x.active) {
        var del = make('button', 'pdel', '✕');
        del.type = 'button';
        del.title = 'Take Premium away';
        del.setAttribute('aria-label', 'Take Premium away from ' + x.user_id);
        del.addEventListener('click', function () {
          if (!del.classList.contains('armed')) {
            del.classList.add('armed'); del.textContent = 'Click again to take it away';
            root.setTimeout(function () { del.classList.remove('armed'); del.textContent = '✕'; }, 6000);
            return;
          }
          premiumPost('/api/admin/premium/gift', { user_id: x.user_id, days: 0 }, 'pgnote', '✅ Taken away from ' + x.user_id + '.');
        });
        li.appendChild(del);
      }
      list.appendChild(li);
    });
    if (!(p.people || []).length) list.appendChild(make('li', 'empty', 'Nobody yet.'));
  }

  function renderTiers() {
    var box = $('ptiers');
    box.textContent = '';
    var q = ($('ptq').value || '').trim().toLowerCase();
    var cats = {};
    (premium.categories || []).forEach(function (c) { cats[c.key] = c; });
    var groups = {};
    premium.features.forEach(function (f) { (groups[f.category] = groups[f.category] || []).push(f); });
    Object.keys(groups).forEach(function (ck) {
      var shown = groups[ck].filter(function (f) {
        return !q || f.name.toLowerCase().indexOf(q) >= 0 || f.settings.some(function (x) { return x.label.toLowerCase().indexOf(q) >= 0; });
      });
      if (!shown.length) return;
      var c = cats[ck] || { icon: '', name: ck };
      box.appendChild(make('h3', 'ptcat', c.icon + ' ' + c.name));
      shown.forEach(function (f) {
        var det = make('details', 'ptfeat');
        var sum = make('summary');
        var fk = 'features:' + f.key;
        var cb = make('input');
        cb.type = 'checkbox';
        cb.checked = tierDraft[fk] !== undefined ? tierDraft[fk] : f.premium;
        cb.setAttribute('aria-label', f.name + ' needs Premium');
        cb.addEventListener('click', function (e) { e.stopPropagation(); });
        cb.addEventListener('change', function () { tierDraft[fk] = cb.checked; if (cb.checked === f.premium) delete tierDraft[fk]; tierCount(); });
        sum.append(cb, make('span', null, ' ' + f.icon + ' ' + f.name));
        var paidSettings = f.settings.filter(function (x) { return x.premium; }).length;
        if (paidSettings && !f.premium) sum.appendChild(make('span', 'badge', paidSettings + ' setting' + (paidSettings === 1 ? '' : 's')));
        det.appendChild(sum);
        if (q && f.settings.some(function (x) { return x.label.toLowerCase().indexOf(q) >= 0; })) det.open = true;
        f.settings.forEach(function (x) {
          var row = make('label', 'ptset');
          var sk = 'settings:' + x.key;
          var scb = make('input');
          scb.type = 'checkbox';
          scb.checked = tierDraft[sk] !== undefined ? tierDraft[sk] : x.premium;
          scb.addEventListener('change', function () { tierDraft[sk] = scb.checked; if (scb.checked === x.premium) delete tierDraft[sk]; tierCount(); });
          row.append(scb, make('span', null, ' ' + x.label));
          det.appendChild(row);
        });
        if (!f.settings.length) det.appendChild(make('p', 'adesc', 'No settings.'));
        box.appendChild(det);
      });
    });
    tierCount();
  }
  function tierCount() {
    var n = Object.keys(tierDraft).length;
    $('ptsave').disabled = !n;
    $('ptsave').textContent = n ? 'Save ' + n + ' change' + (n === 1 ? '' : 's') : 'Save';
  }
  function premiumPost(path, body, note, done) {
    $(note).textContent = 'Saving…';
    return call(path, body).then(function (res) {
      if (!res.ok) { $(note).textContent = '❌ ' + pErr(res); return; }
      premium = res.data; tierDraft = {};
      renderPremium();
      $(note).textContent = done;
      say(done);
    }, function () { $(note).textContent = '❌ That didn\'t save. Check your connection.'; });
  }
  $('prefresh').addEventListener('click', loadPremium);
  $('pon').addEventListener('click', function () {
    if (!arm($('pon'), 'Click again: switch Premium on for everyone')) return;
    premiumPost('/api/admin/premium/set', { enabled: true }, 'ponnote', '✅ Premium is on.');
  });
  $('poff').addEventListener('click', function () {
    if (!arm($('poff'), 'Click again: make everything free')) return;
    premiumPost('/api/admin/premium/set', { enabled: false }, 'ponnote', '✅ Premium is off. Everything is free again.');
  });
  $('ptq').addEventListener('input', function () { if (premium) renderTiers(); });
  $('ptsave').addEventListener('click', function () {
    var tiers = { features: {}, settings: {} };
    Object.keys(tierDraft).forEach(function (k) { var parts = k.split(':'); tiers[parts[0]][parts[1]] = tierDraft[k]; });
    premiumPost('/api/admin/premium/set', { tiers: tiers }, 'ptnote', '✅ Saved what needs Premium.');
  });
  $('ptreset').addEventListener('click', function () {
    if (!arm($('ptreset'), 'Click again to undo your changes')) return;
    premiumPost('/api/admin/premium/set', { reset_tiers: true }, 'ptnote', '✅ Back to BEV\'s suggested split.');
  });
  function giftId() {
    var id = $('pgid').value.trim();
    if (!/^\d{5,25}$/.test(id)) { $('pgnote').textContent = 'Paste their Discord user ID (only numbers).'; return null; }
    return id;
  }
  $('pgforever').addEventListener('change', function () {
    $('pgdays').disabled = this.checked;
    $('pgdays').hidden = $('pgdaysl').hidden = this.checked;
  });
  $('pgive').addEventListener('click', function () {
    var id = giftId();
    if (!id) return;
    if ($('pgforever').checked) {
      premiumPost('/api/admin/premium/gift', { user_id: id, forever: true }, 'pgnote', '✅ Given until you take it away.');
      return;
    }
    var days = parseInt($('pgdays').value, 10);
    if (!(days >= 1 && days <= 3660)) { $('pgnote').textContent = 'Pick 1 to 3660 days, or tick Until I take it away.'; return; }
    premiumPost('/api/admin/premium/gift', { user_id: id, days: days }, 'pgnote', '✅ Given for ' + days + ' day' + (days === 1 ? '' : 's') + '.');
  });

  $('ppplans').addEventListener('click', function () {
    premiumPost('/api/admin/premium/paypal-plans', {}, 'pchecknote', '✅ PayPal plans made: £5 a month and £54 a year.');
  });
  $('pcheck').addEventListener('click', function () {
    $('pchecknote').textContent = 'Checking…';
    call('/api/admin/premium/check', {}).then(function (res) {
      if (!res.ok) { $('pchecknote').textContent = '❌ ' + pErr(res); return; }
      $('pchecknote').textContent = '';
      var ul = $('pchecks');
      ul.textContent = '';
      res.data.checks.forEach(function (c) {
        var li = make('li', c.ok ? 'good' : 'bad');
        var body = make('div');
        body.append(make('b', null, c.label + (c.ok ? ': working' : ': needs setting up')), make('p', null, c.detail));
        li.append(make('span', 'ic', c.ok ? '✅' : '❌'), body);
        ul.appendChild(li);
      });
      ul.hidden = false;
    }, function () { $('pchecknote').textContent = '❌ Check your connection.'; });
  });
  function copyText(id, btn) {
    var text = $(id).textContent;
    if (root.navigator.clipboard) root.navigator.clipboard.writeText(text).then(function () { btn.textContent = 'Copied'; root.setTimeout(function () { btn.textContent = 'Copy'; }, 2000); });
  }
  $('pscopy').addEventListener('click', function () { copyText('pshook', $('pscopy')); });
  $('ppcopy').addEventListener('click', function () { copyText('pphook', $('ppcopy')); });

  /* ---------- maintenance mode ---------- */

  function renderMaintenance(fillForms) {
    var m = state.maintenance;
    var pill = $('mstate');
    pill.className = 'stat' + (m.active ? ' warnon' : '');
    pill.textContent = m.active ? (m.until ? 'On until ' + clock(m.until) : 'On') : 'Off';
    if (fillForms) {
      $('mmsg').value = m.message || state.defaults.message;
      var select = $('mdur');
      select.textContent = '';
      var chosen = m.minutes || (m.active ? 0 : 60);
      state.defaults.durations.forEach(function (minutes) {
        var o = make('option', null, DURATIONS[minutes] || minutes + ' minutes');
        o.value = String(minutes);
        o.selected = minutes === chosen;
        select.appendChild(o);
      });
      $('mshow').checked = m.showUntil !== false;
    }
    $('mon').hidden = m.active;
    $('msave').hidden = !m.active;
    $('moff').hidden = !m.active;
    var last = '';
    if (m.active) last = 'Turned on by ' + person(m.by) + ', ' + when(m.at) + '.' + (m.until ? ' It switches itself off at ' + clock(m.until) + '.' : '');
    else if (m.on && m.until) last = 'It switched itself off at ' + when(m.until) + '. It was turned on by ' + person(m.by) + '.';
    else if (m.at) last = 'Turned off by ' + person(m.by) + ', ' + when(m.at) + '.';
    $('mlast').textContent = last;
    disarm();
    maintenancePreview();
  }

  function maintenancePreview() {
    var minutes = Number($('mdur').value || 0);
    var m = state.maintenance;
    $('mcount').textContent = $('mmsg').value.length + ' / 600';
    $('mprevtext').textContent = $('mmsg').value.trim() || state.defaults.message;
    $('mshow').disabled = minutes === 0;
    var until = m.active && m.until && Number(m.minutes) === minutes ? m.until : Date.now() + minutes * 60000;
    $('mprevback').hidden = !(minutes > 0 && $('mshow').checked);
    $('mprevbacktext').textContent = 'Expected back by ' + clock(until) + ' (your time)';
  }

  function saveMaintenance(on) {
    var body = { on: on, message: $('mmsg').value.trim(), minutes: Number($('mdur').value || 0), showUntil: $('mshow').checked };
    busy(true);
    call('/api/admin/maintenance', body).then(function (res) {
      busy(false);
      if (!res.ok) { toast(ERRORS[res.data.error] || 'Saving failed. Try again.'); return; }
      toast('');
      render(res.data, true);
      drawChart();
      say(on ? 'Maintenance mode is on. Visitors now see the maintenance page.' : 'Maintenance mode is off. Everyone can see the website again.');
    }, function () { busy(false); toast("Saving failed. Check your connection and try again."); });
  }

  /* ---------- the Discord alert ---------- */

  function alertMax() { return (state && state.defaults && state.defaults.alertMax) || 1000; }

  function alertPreview() {
    var text = $('amsg').value;
    $('acount').textContent = text.length + ' / ' + alertMax();
    $('aprevtext').textContent = text.trim() || 'Type the message to see it here.';
    $('atime').textContent = 'Today at ' + new Date().toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    updateSend();
  }

  function alertError(code, retryAfter) {
    var text = !code ? ''
      : code === 'cooldown' ? 'An alert was sent less than a minute ago. Wait ' + plural(retryAfter || 60, 'second', 'seconds') + ' before sending another.'
        : ALERT_ERRORS[code] || ERRORS[code] || 'Something went wrong. Try again.';
    $('aerr').textContent = text;
    $('aerr').hidden = !text;
  }

  function sending() { return !!(alertInfo && alertInfo.job && alertInfo.job.state === 'sending'); }

  function updateSend() {
    var b = $('asend');
    if (!b) return;
    var n = alertInfo ? alertInfo.servers : 0;
    if (!b.classList.contains('armed')) b.textContent = sending() ? 'Sending…' : n ? 'Send to ' + plural(n, 'server', 'servers') : 'Send the alert';
    b.disabled = !alertInfo || sending() || !n || !$('amsg').value.trim();
  }

  function renderAlert() {
    var info = alertInfo;
    var job = info && info.job;
    var pill = $('astate');
    pill.className = 'stat' + (sending() ? ' warnon' : info && info.servers ? ' here' : '');
    pill.textContent = !info ? 'Unavailable' : sending() ? 'Sending' : plural(info.servers, 'server', 'servers');
    var reach = '';
    if (info) {
      reach = info.servers ? 'This goes to ' + plural(info.servers, 'server', 'servers') + '.'
        : 'No servers have switched on BEV Status Alerts yet. Switch it on for your own server in the dashboard, under Utility.';
      if (info.missingChannel) {
        reach += ' ' + plural(info.missingChannel, 'more server has', 'more servers have') + ' alerts on, but '
          + (info.missingChannel === 1 ? 'its' : 'their') + ' alert channel was deleted.';
      }
    }
    $('areach').textContent = reach;
    $('areach').hidden = !info;
    $('aprog').hidden = !sending();
    if (sending()) {
      $('abarfill').style.width = (job.total ? Math.round((job.done / job.total) * 100) : 0) + '%';
      $('aprogtext').textContent = 'Sending… ' + num(job.done) + ' of ' + plural(job.total, 'server', 'servers') + ' done.';
    }
    var done = job && job.state === 'done' ? job : null;
    $('alast').textContent = done ? 'Last alert: sent by ' + person(done.by) + ', ' + when(done.started) + '. It reached ' + num(done.sent)
      + ' of ' + plural(done.total, 'server', 'servers') + '.' : '';
    var list = $('afail');
    list.textContent = '';
    (done ? done.failed || [] : []).forEach(function (f) {
      var li = make('li', 'bad');
      var icon = make('span', 'ic', '❌');
      icon.setAttribute('aria-hidden', 'true');
      var body = make('div');
      body.appendChild(make('b', null, f.server || 'A server'));
      body.appendChild(make('p', null, f.reason || 'It couldn’t be posted there.'));
      li.appendChild(icon);
      li.appendChild(body);
      list.appendChild(li);
    });
    list.hidden = !list.children.length;
    updateSend();
  }

  function loadAlert(quietly) {
    root.clearTimeout(alertTimer);
    if (!quietly) { $('areach').hidden = false; $('areach').textContent = 'Checking which servers have alerts switched on…'; }
    $('arefresh').disabled = true;
    call('/api/admin/alert').then(function (res) {
      $('arefresh').disabled = false;
      alertInfo = res.ok ? res.data : null;
      alertError(res.ok ? null : res.data.error);
      renderAlert();
      if (sending()) pollAlert();
    }, function () {
      $('arefresh').disabled = false;
      alertInfo = null;
      alertError('bot_unreachable');
      renderAlert();
    });
  }

  // While BEV posts the notice, ask how far it got every second or so.
  function pollAlert() {
    root.clearTimeout(alertTimer);
    alertPolls = 0;
    function again() {
      alertTimer = root.setTimeout(function () {
        alertPolls++;
        call('/api/admin/alert').then(function (res) {
          if (res.ok) {
            alertInfo = res.data;
            renderAlert();
            var job = alertInfo.job;
            if (sending() && alertPolls < 300) return again();
            if (job && job.state === 'done') say('The alert reached ' + num(job.sent) + ' of ' + plural(job.total, 'server', 'servers') + '.');
            return;
          }
          if (alertPolls < 300) again();
        }, function () { if (alertPolls < 300) again(); });
      }, 1200);
    }
    again();
  }

  function sendAlert() {
    var text = $('amsg').value.trim();
    if (!text || !alertInfo || !alertInfo.servers) return;
    if (!arm($('asend'), 'Click again to send to ' + plural(alertInfo.servers, 'server', 'servers'))) return;
    $('asend').disabled = true;
    alertError(null);
    call('/api/admin/alert/send', { text: text }).then(function (res) {
      if (!res.ok) {
        alertError(res.data.error, res.data.retryAfter);
        if (res.data.error === 'busy' || res.data.error === 'no_servers') loadAlert(true); else updateSend();
        return;
      }
      alertInfo = Object.assign({}, alertInfo, { job: res.data.job });
      renderAlert();
      say('Sending the alert to ' + plural(alertInfo.servers, 'server', 'servers') + '.');
      if (sending()) pollAlert(); else loadAlert(true);
    }, function () { alertError('bot_unreachable'); updateSend(); });
  }

  /* ---------- the banner ---------- */

  function linkOk(link) {
    if (!link) return true;
    if (/^\/(?!\/)[\w\-./?=&#%]*$/.test(link)) return true;
    try {
      var u = new URL(link);
      return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
    } catch (e) {
      return false;
    }
  }

  function bannerValues() {
    return {
      text: $('btext').value.replace(/\s+/g, ' ').trim(),
      link: $('blink').value.trim(),
      linkText: $('blinktext').value.replace(/\s+/g, ' ').trim(),
      style: bannerStyle,
    };
  }

  function pickStyle(style) {
    bannerStyle = style;
    Array.prototype.forEach.call(doc.querySelectorAll('[data-style]'), function (b) {
      b.setAttribute('aria-pressed', String(b.getAttribute('data-style') === style));
    });
    bannerPreview();
  }

  function renderBanner(fillForms) {
    var b = state.banner;
    var on = !!b.on;
    var pill = $('bstate');
    pill.className = 'stat' + (on ? ' goodon' : '');
    pill.textContent = on ? 'Showing' : 'Hidden';
    if (fillForms) {
      $('btext').value = b.text || '';
      $('blink').value = b.link || '';
      $('blinktext').value = b.linkText || '';
      bannerStyle = b.style || 'info';
    }
    $('bon').hidden = on;
    $('bsave').hidden = !on;
    $('boff').hidden = !on;
    $('blast').textContent = b.at ? (on ? 'Shown by ' : 'Hidden by ') + person(b.by) + ', ' + when(b.at) + '.' : '';
    pickStyle(bannerStyle);
  }

  function bannerPreview() {
    var v = bannerValues();
    $('bcount').textContent = $('btext').value.length + ' / 200';
    var bad = !!v.link && !linkOk(v.link);
    $('berr').hidden = !bad;
    $('berr').textContent = bad ? 'The link must start with https:// or be a page on this site, like /status.' : '';
    var box = $('bprev');
    box.textContent = '';
    if (!v.text) { box.appendChild(make('p', 'empty', 'Type the banner text to see it here.')); return; }
    var outer = make('div', 'sitebanner sb-' + v.style);
    var inner = make('div', 'sbw');
    var p = make('p', null, v.text);
    if (v.link && !bad) {
      p.appendChild(doc.createTextNode(' '));
      var a = make('a', null, v.linkText || 'Find out more');
      a.href = v.link;
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
      p.appendChild(a);
    }
    var x = make('span', 'sbx', '×');
    x.setAttribute('aria-hidden', 'true');
    inner.appendChild(p);
    inner.appendChild(x);
    outer.appendChild(inner);
    box.appendChild(outer);
  }

  function saveBanner(on) {
    var b = state.banner;
    var v = on ? bannerValues() : { text: b.text || '', link: b.link || '', linkText: b.linkText || '', style: b.style || 'info' };
    if (on && !v.text) { toast('Type the banner text first.'); $('btext').focus(); return; }
    if (on && !linkOk(v.link)) { toast('Fix the link first: it must start with https:// or be a page on this site, like /status.'); $('blink').focus(); return; }
    v.on = on;
    busy(true);
    call('/api/admin/banner', v).then(function (res) {
      busy(false);
      if (!res.ok) { toast(ERRORS[res.data.error] || 'Saving failed. Try again.'); return; }
      toast('');
      render(res.data, true);
      drawChart();
      say(on ? 'The banner is showing on every page.' : 'The banner is hidden.');
    }, function () { busy(false); toast('Saving failed. Check your connection and try again.'); });
  }

  /* ---------- visits ---------- */

  function renderVisits() {
    var v = state.visits;
    var broken = !v || v.error;
    $('verr').hidden = !(v && v.error);
    $('vbody').hidden = !!broken;
    if (broken) return;
    var tiles = $('tiles');
    tiles.textContent = '';
    [['Today', v.today], ['Yesterday', v.yesterday], ['Last 7 days', v.week], ['Last 30 days', v.month], ['All time', v.all]].forEach(function (t) {
      var tile = make('div', 'tile');
      tile.appendChild(make('p', 'lab mono', t[0]));
      tile.appendChild(make('p', 'val', num(t[1].visits)));
      tile.appendChild(make('p', 'sub', (Number(t[1].visits) === 1 ? 'visit' : 'visits') + ' · ' + plural(t[1].views, 'page view', 'page views')));
      tiles.appendChild(tile);
    });
    var since = v.since ? ' Counting started on ' + dayName(v.since, false) + '.' : ' Numbers appear here as people visit the site.';
    $('vnote').textContent = 'A visit is someone arriving from another website, an app or a typed address. Page views count every page they open. '
      + 'Counted without cookies; bots and site admins aren\'t counted. Days follow UK time.' + since;

    var body = $('dtable').tBodies[0];
    body.textContent = '';
    v.daily.slice().reverse().forEach(function (d) {
      var tr = make('tr');
      tr.appendChild(make('td', null, dayName(d.day, true)));
      tr.appendChild(make('td', 'n', num(d.visits)));
      tr.appendChild(make('td', 'n', num(d.views)));
      body.appendChild(tr);
    });
    var pages = $('ptable').tBodies[0];
    pages.textContent = '';
    if (!v.pages.length) {
      var empty = make('tr');
      var cell = make('td', null, 'No page views yet.');
      cell.colSpan = 3;
      empty.appendChild(cell);
      pages.appendChild(empty);
    }
    v.pages.forEach(function (p) {
      var tr = make('tr');
      tr.appendChild(make('td', null, p.name));
      tr.appendChild(make('td', 'n', num(p.visits)));
      tr.appendChild(make('td', 'n', num(p.views)));
      pages.appendChild(tr);
    });
  }

  function niceTop(max) {
    if (max <= 4) return 4;
    var pow = Math.pow(10, Math.floor(Math.log10(max)));
    var steps = [1, 2, 4, 6, 8, 10];
    for (var i = 0; i < steps.length; i++) if (steps[i] * pow >= max) return steps[i] * pow;
    return 10 * pow;
  }
  function compact(n) {
    if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 ? 1 : 0) + 'M';
    if (n >= 1000) return (n / 1000).toFixed(n % 1000 ? 1 : 0) + 'K';
    return String(n);
  }
  // A column with a 4px rounded top and a square foot on the baseline.
  function column(x, y, w, h, r) {
    r = Math.min(r, w / 2, h);
    return 'M' + x + ',' + (y + h) + 'V' + (y + r) + 'Q' + x + ',' + y + ' ' + (x + r) + ',' + y + 'H' + (x + w - r)
      + 'Q' + (x + w) + ',' + y + ' ' + (x + w) + ',' + (y + r) + 'V' + (y + h) + 'Z';
  }

  function drawChart() {
    var v = state && state.visits;
    var box = $('chart');
    var old = box.querySelector('svg');
    if (old) old.remove();
    if (!v || v.error) return;
    var label = metric === 'visits' ? 'Visits' : 'Page views';
    $('ctitle').textContent = label + ' per day, last 30 days';
    box.setAttribute('aria-label', label + ' per day for the last 30 days. Use the left and right arrow keys to read each day.');
    box.setAttribute('role', 'group');
    var data = v.daily.map(function (d) { return { day: d.day, value: d[metric], visits: d.visits, views: d.views }; });
    var W = Math.max(300, Math.round(box.clientWidth || 600));
    var H = 230;
    var padL = 44, padR = 6, padT = 24, padB = 30;
    var plotW = W - padL - padR, plotH = H - padT - padB;
    var max = Math.max.apply(null, data.map(function (d) { return d.value; }));
    var top = niceTop(max);
    var slot = plotW / data.length;
    var bw = Math.max(3, Math.min(24, slot - 2));
    var s = svg('svg', { viewBox: '0 0 ' + W + ' ' + H, width: W, height: H, 'aria-hidden': 'true', focusable: 'false' });
    var grid = svg('g', { class: 'grid' });
    var axis = svg('g', { class: 'axis' });
    [0, top / 2, top].forEach(function (t) {
      var y = padT + plotH - (t / top) * plotH;
      grid.appendChild(svg('line', { x1: padL, x2: W - padR, y1: y, y2: y }));
      var tick = svg('text', { x: padL - 8, y: y + 4, 'text-anchor': 'end' });
      tick.textContent = compact(t);
      axis.appendChild(tick);
    });
    s.appendChild(grid);
    var bars = [];
    data.forEach(function (d, i) {
      var h = (d.value / top) * plotH;
      var x = padL + i * slot + (slot - bw) / 2;
      var path = svg('path', { class: 'bar', d: h > 0 ? column(x, padT + plotH - h, bw, h, 4) : '' });
      bars.push(path);
      s.appendChild(path);
    });
    [0, 14, 29].forEach(function (i) {
      var t = svg('text', { x: padL + i * slot + slot / 2, y: H - 8, 'text-anchor': i === 0 ? 'start' : i === 29 ? 'end' : 'middle' });
      t.textContent = i === 29 ? 'Today' : dayName(data[i].day, false);
      axis.appendChild(t);
    });
    if (max > 0) {
      // Label only the busiest day; the tooltip and the table carry the rest.
      var peak = data.map(function (d) { return d.value; }).lastIndexOf(max);
      var px = padL + peak * slot + slot / 2;
      var label2 = svg('text', { class: 'peak', x: Math.min(Math.max(px, padL + 10), W - padR - 10), y: padT + plotH - (max / top) * plotH - 7, 'text-anchor': 'middle' });
      label2.textContent = num(max);
      s.appendChild(label2);
    }
    s.appendChild(axis);
    box.insertBefore(s, $('tip'));
    chart = { index: -1, slot: slot, padL: padL, bars: bars, data: data, W: W, padT: padT, plotH: plotH, top: top };
  }

  function showDay(i, announce) {
    if (!chart.data.length) return;
    i = Math.max(0, Math.min(chart.data.length - 1, i));
    chart.bars.forEach(function (b, n) { b.classList.toggle('on', n === i); });
    chart.index = i;
    var d = chart.data[i];
    var tip = $('tip');
    tip.textContent = '';
    tip.appendChild(make('span', 'd', dayName(d.day, true)));
    var lines = metric === 'visits' ? [['visits', d.visits, 'visit', 'visits'], ['views', d.views, 'page view', 'page views']]
      : [['views', d.views, 'page view', 'page views'], ['visits', d.visits, 'visit', 'visits']];
    lines.forEach(function (l, n) {
      var row = make('div');
      if (n === 0) row.appendChild(make('span', 'k'));
      row.appendChild(make('b', null, num(l[1])));
      row.appendChild(doc.createTextNode(' ' + (Number(l[1]) === 1 ? l[2] : l[3])));
      tip.appendChild(row);
    });
    tip.hidden = false;
    var box = $('chart');
    var scale = box.clientWidth / chart.W;
    var x = (chart.padL + i * chart.slot + chart.slot / 2) * scale;
    var left = Math.min(Math.max(0, x - tip.offsetWidth / 2), box.clientWidth - tip.offsetWidth);
    var barTop = (chart.padT + chart.plotH - (d[metric] / chart.top) * chart.plotH) * scale;
    tip.style.left = left + 'px';
    tip.style.top = Math.max(0, barTop - tip.offsetHeight - 10) + 'px';
    if (announce) say(dayName(d.day, true) + ': ' + plural(d.visits, 'visit', 'visits') + ', ' + plural(d.views, 'page view', 'page views') + '.');
  }

  function hideDay() {
    if (doc.activeElement === $('chart')) return;
    $('tip').hidden = true;
    chart.bars.forEach(function (b) { b.classList.remove('on'); });
    chart.index = -1;
  }

  /* ---------- inbox: what still needs setting up ---------- */

  var BOT_NOTES = {
    unreachable: "BEV didn't answer, so its side of the inbox couldn't be checked. Press Check again in a minute.",
    rejected: "BEV refused the site's key, so its side of the inbox couldn't be checked. Run the connection check below.",
    not_configured: "The site isn't connected to BEV yet, so only the website's side is checked.",
    error: 'BEV answered with an error, so its side of the inbox couldn’t be checked. Try again in a minute.',
  };
  var WHERE = { site: 'Website (Cloudflare)', bot: 'Bot' };
  var inbox = null;
  var inboxBusy = false;

  function loadInbox() {
    if (inboxBusy) return;
    inboxBusy = true;
    $('irefresh').disabled = true;
    $('inote').textContent = 'Checking what needs setting up…';
    call('/api/admin/inbox').then(function (res) {
      inboxBusy = false;
      $('irefresh').disabled = false;
      if (!res.ok) { $('inote').textContent = ERRORS[res.data.error] || 'The inbox could not be loaded. Press Check again.'; return; }
      inbox = res.data;
      renderInbox();
    }, function () {
      inboxBusy = false;
      $('irefresh').disabled = false;
      $('inote').textContent = 'The inbox could not be loaded. Check your connection and press Check again.';
    });
  }

  function inboxItem(item) {
    var li = make('li', 'iitem ' + (item.done ? 'done' : item.level));
    li.setAttribute('data-key', item.key);
    var top = make('div', 'itop');
    var badge = make('span', 'ibadge ' + (item.done ? 'ok' : item.level), item.done ? 'Done' : item.level === 'needed' ? 'Needs doing' : 'Optional');
    top.appendChild(badge);
    top.appendChild(make('span', 'iwhere', WHERE[item.where] || 'Bot'));
    li.appendChild(top);
    li.appendChild(make('h3', null, item.title));
    if (item.detail && !item.done) li.appendChild(make('p', 'idetail', item.detail));
    if (item.how && !item.done) {
      var how = make('p', 'ihow');
      how.appendChild(make('b', null, 'How: '));
      how.appendChild(doc.createTextNode(item.how));
      li.appendChild(how);
    }
    if (item.done) {
      li.appendChild(make('p', 'imeta', 'Marked done by ' + person(item.done.by) + (item.done.at ? ', ' + when(item.done.at) : '') + '.'
        + (item.fixed ? ' BEV doesn’t report it any more.' : '')));
      if (!item.fixed) li.appendChild(make('p', 'istill', '⚠️ BEV still reports this. If you’ve fixed it, the bot or site may need a restart or a new upload.'));
    }
    var b = make('button', 'mini ' + (item.done ? 'iundo' : 'imark'), item.done ? 'Move back to the inbox' : 'Mark as done');
    b.type = 'button';
    b.addEventListener('click', function () { markItem(item, !item.done, b); });
    var row = make('div', 'irow');
    row.appendChild(b);
    li.appendChild(row);
    return li;
  }

  function renderInbox() {
    var open = inbox.items.filter(function (i) { return !i.done; });
    var done = inbox.items.filter(function (i) { return i.done; });
    var needed = open.filter(function (i) { return i.level === 'needed'; }).length;
    var pill = $('istate');
    pill.className = 'stat' + (needed ? ' warnon' : open.length ? '' : ' goodon');
    pill.textContent = open.length ? open.length + ' to do' : 'All done';
    var list = $('ilist');
    list.textContent = '';
    open.forEach(function (i) { list.appendChild(inboxItem(i)); });
    var note = open.length ? '' : '✅ Nothing needs setting up right now.';
    if (BOT_NOTES[inbox.bot]) note = (note ? note + ' ' : '') + BOT_NOTES[inbox.bot];
    if (!inbox.database) note = (note ? note + ' ' : '') + 'Ticks can’t be saved until the site database is connected.';
    $('inote').textContent = note;
    $('inote').hidden = !note;
    $('idone').hidden = !done.length;
    $('idonesum').textContent = 'Done (' + done.length + ')';
    var dlist = $('idonelist');
    dlist.textContent = '';
    done.forEach(function (i) { dlist.appendChild(inboxItem(i)); });
  }

  function markItem(item, done, button) {
    button.disabled = true;
    call('/api/admin/inbox/mark', { key: item.key, done: done, title: item.title, where: item.where }).then(function (res) {
      button.disabled = false;
      if (!res.ok) { toast(ERRORS[res.data.error] || 'That couldn’t be saved. Try again.'); return; }
      toast('');
      if (done) item.done = { at: Date.now(), by: (state && state.me && state.me.name) || '' };
      else {
        item.done = null;
        if (item.fixed) inbox.items = inbox.items.filter(function (i) { return i !== item; });
      }
      renderInbox();
      say(done ? item.title + ' marked as done.' : item.title + ' moved back to the inbox.');
    }, function () {
      button.disabled = false;
      toast('That couldn’t be saved. Check your connection and try again.');
    });
  }

  /* ---------- connection check ---------- */

  function runCheck() {
    var button = $('crun');
    button.disabled = true;
    $('cnote').textContent = 'Checking… this can take up to a minute if BEV is restarting.';
    call('/api/admin/check', {}).then(function (res) {
      button.disabled = false;
      $('cnote').textContent = '';
      if (!res.ok) { toast(ERRORS[res.data.error] || 'The check could not run. Try again.'); return; }
      var list = $('clist');
      list.textContent = '';
      list.hidden = false;
      var bad = 0;
      (res.data.checks || []).forEach(function (c) {
        var li = make('li', c.ok === true ? 'good' : c.ok === false ? 'bad' : '');
        var icon = make('span', 'ic', c.ok === true ? '✅' : c.ok === false ? '❌' : '➖');
        icon.setAttribute('aria-hidden', 'true');
        var body = make('div');
        body.appendChild(make('b', null, c.label + (c.ok === true ? ': working' : c.ok === false ? ': needs fixing' : ': not checked')));
        body.appendChild(make('p', null, c.detail));
        li.appendChild(icon);
        li.appendChild(body);
        list.appendChild(li);
        if (c.ok === false) bad++;
      });
      $('cnote').textContent = bad ? plural(bad, 'thing needs fixing.', 'things need fixing.') : 'Everything is working.';
      say($('cnote').textContent);
    }, function () {
      button.disabled = false;
      $('cnote').textContent = '';
      toast('The check could not run. Check your connection and try again.');
    });
  }

  /* ---------- admins ---------- */

  var adminOpen = {};
  function renderAdmins() {
    var manage = !!state.canManageAdmins;
    $('anote').textContent = manage
      ? 'Open a person’s Settings to make them a main or regular admin, or remove them. You can’t change yourself.'
      : 'Only the people who manage admins can add, remove or change site admins.';
    $('aadd').hidden = !manage;
    var list = $('alist');
    list.textContent = '';
    (state.admins || []).forEach(function (a) {
      var li = make('li', 'adm');
      var head = make('div', 'admhead');
      var pic = make('span', 'av sm');
      head.appendChild(pic);
      avatar(pic, a.site_avatar || a.avatar, a.site_name || a.name);
      var nm = make('div', 'nm');
      nm.appendChild(make('b', null, a.site_name || a.name || 'Name not found'));
      if (a.site_username) {
        var prof = make('a', 'handle', '@' + a.site_username);
        prof.href = '/u/' + a.site_username;
        nm.appendChild(prof);
      } else nm.appendChild(make('span', 'handle', 'No website account linked yet'));
      nm.appendChild(make('span', null, 'Discord: ' + (a.username ? '@' + a.username + ' • ' : '') + a.id));
      head.appendChild(nm);
      var me = state.me && state.me.id === a.id;
      if (me) head.appendChild(make('span', 'badge you', 'You'));
      head.appendChild(make('span', a.main ? 'badge main' : 'badge', a.main ? 'Main' : 'Regular'));
      li.appendChild(head);
      if (manage && !me) {
        var det = make('details', 'fset admset');
        det.open = !!adminOpen[a.id];
        det.addEventListener('toggle', function () { if (det.open) adminOpen[a.id] = 1; else delete adminOpen[a.id]; });
        det.appendChild(make('summary', null, 'Settings'));
        var row = make('div', 'admbtns');
        var sw = make('button', 'mini act arm-sw', a.main ? 'Make regular' : 'Make main');
        sw.type = 'button';
        sw.setAttribute('aria-label', 'Make ' + (a.name || a.id) + (a.main ? ' a regular admin' : ' a main admin'));
        sw.addEventListener('click', function () { if (arm(sw, 'Click again to confirm')) changeAdmin('set', a.id, sw, a.main ? 'regular' : 'main'); });
        var rm = make('button', 'mini act arm-rm', 'Remove');
        rm.type = 'button';
        rm.setAttribute('aria-label', 'Remove ' + (a.name || a.id) + ' as a site admin');
        rm.addEventListener('click', function () { if (arm(rm, 'Click again to remove')) changeAdmin('remove', a.id, rm); });
        row.append(sw, rm);
        det.appendChild(row);
        if (!a.manager) det.appendChild(permEditor(a));
        li.appendChild(det);
      }
      list.appendChild(li);
    });
  }

  var ADMIN_ERRORS = {
    already_admin: 'They\'re already a site admin.', cant_remove_self: 'You can\'t remove yourself.', cant_change_self: 'You can\'t change your own kind of admin.',
    need_main_admin: 'There has to be at least one main admin.', not_admin: 'They aren\'t a site admin.',
    not_manager: 'Only the people who manage admins can change this.', manager_has_all: 'People who manage admins can always use everything.', cant_change_manager: 'The people who manage admins can\'t be changed here.', too_many_admins: 'That\'s the most admins you can add.',
    no_database: 'The site\'s database isn\'t connected, so this can\'t be saved.', bad_request: 'That didn\'t work. Check the username.',
    no_such_account: 'There\'s no website account with that username.', account_no_discord: 'That account hasn\'t linked Discord yet. Ask them to link it on their account page first.'
  };
  function changeAdmin(action, id, button, role, username) {
    if (button) button.disabled = true;
    call('/api/admin/admins', { action: action, id: id || undefined, username: username || undefined, role: role }).then(function (res) {
      if (button) button.disabled = false;
      if (!res.ok) { toast(ADMIN_ERRORS[res.data.error] || 'That didn\'t save. Try again.'); return; }
      state.admins = res.data.admins; state.canManageAdmins = res.data.canManageAdmins;
      renderAdmins();
      if (action === 'add') $('aid').value = '';
      toast(action === 'add' ? 'Added as a ' + (role === 'main' ? 'main' : 'regular') + ' admin.' : action === 'set' ? 'Changed to a ' + role + ' admin.' : 'Removed as a site admin.');
    }, function () {
      if (button) button.disabled = false;
      toast('That didn\'t save. Check your connection and try again.');
    });
  }
  $('aaddbtn').addEventListener('click', function () {
    var name = $('aid').value.trim().replace(/^@/, '').toLowerCase();
    if (!/^[a-z0-9_.]{3,20}$/.test(name)) { toast('Type their website username.'); return; }
    changeAdmin('add', null, $('aaddbtn'), $('arole').value, name);
  });
  $('aid').addEventListener('keydown', function (e) { if (e.key === 'Enter') $('aaddbtn').click(); });

  /* ---------- wiring ---------- */

  $('retry').addEventListener('click', load);
  ['mmsg', 'mdur', 'mshow'].forEach(function (id) {
    $(id).addEventListener(id === 'mmsg' ? 'input' : 'change', function () { disarm(); maintenancePreview(); });
  });
  $('mreset').addEventListener('click', function () { $('mmsg').value = state.defaults.message; maintenancePreview(); });
  $('mon').addEventListener('click', function () { if (arm($('mon'), 'Click again to turn it on')) saveMaintenance(true); });
  $('msave').addEventListener('click', function () { saveMaintenance(true); });
  $('moff').addEventListener('click', function () { saveMaintenance(false); });

  $('amsg').addEventListener('input', function () { disarm(); alertPreview(); });
  $('areset').addEventListener('click', function () { $('amsg').value = state.defaults.alert; disarm(); alertPreview(); });
  $('asend').addEventListener('click', sendAlert);
  $('arefresh').addEventListener('click', function () { disarm(); alertError(null); loadAlert(false); });

  ['btext', 'blink', 'blinktext'].forEach(function (id) { $(id).addEventListener('input', bannerPreview); });
  Array.prototype.forEach.call(doc.querySelectorAll('[data-style]'), function (b) {
    b.addEventListener('click', function () { pickStyle(b.getAttribute('data-style')); });
  });
  $('bon').addEventListener('click', function () { saveBanner(true); });
  $('bsave').addEventListener('click', function () { saveBanner(true); });
  $('boff').addEventListener('click', function () { saveBanner(false); });

  Array.prototype.forEach.call(doc.querySelectorAll('[data-metric]'), function (b) {
    b.addEventListener('click', function () {
      metric = b.getAttribute('data-metric');
      Array.prototype.forEach.call(doc.querySelectorAll('[data-metric]'), function (o) { o.setAttribute('aria-pressed', String(o === b)); });
      var at = chart.index;
      drawChart();
      if (at >= 0) showDay(at, false);
    });
  });

  var box = $('chart');
  box.addEventListener('pointermove', function (e) {
    if (!chart.data.length) return;
    var rect = box.getBoundingClientRect();
    var x = (e.clientX - rect.left) * (chart.W / rect.width);
    var i = Math.floor((x - chart.padL) / chart.slot);
    if (i < 0 || i >= chart.data.length) { hideDay(); return; }
    if (i !== chart.index) showDay(i, false);
  });
  box.addEventListener('pointerleave', hideDay);
  box.addEventListener('focus', function () { showDay(chart.index >= 0 ? chart.index : chart.data.length - 1, true); });
  box.addEventListener('blur', function () { $('tip').hidden = true; chart.bars.forEach(function (b) { b.classList.remove('on'); }); chart.index = -1; });
  box.addEventListener('keydown', function (e) {
    var moves = { ArrowLeft: -1, ArrowRight: 1, Home: -1000, End: 1000 };
    if (!(e.key in moves)) return;
    e.preventDefault();
    showDay((chart.index >= 0 ? chart.index : chart.data.length - 1) + moves[e.key], true);
  });
  $('crun').addEventListener('click', runCheck);

  /* ---------- bot health ---------- */
  function ago(t) {
    if (!t) return 'never';
    var s = Math.max(0, Math.round(Date.now() / 1000 - t));
    if (s < 90) return s + 's ago';
    if (s < 5400) return Math.round(s / 60) + ' min ago';
    if (s < 129600) return Math.round(s / 3600) + 'h ago';
    return Math.round(s / 86400) + ' days ago';
  }
  function every(sec) { return sec >= 3600 ? 'every ' + Math.round(sec / 3600) + 'h' : sec >= 60 ? 'every ' + Math.round(sec / 60) + ' min' : 'every ' + sec + 's'; }
  function runHealth() {
    var button = $('hrun');
    button.disabled = true;
    $('hnote').textContent = 'Asking BEV…';
    call('/api/admin/health').then(function (res) {
      button.disabled = false;
      $('hnote').textContent = '';
      if (!res.ok) {
        $('hstate').textContent = 'Not available';
        toast(res.data.error === 'bot_outdated' ? 'The bot needs updating before this works.' : 'BEV didn’t answer. Try again in a minute.');
        return;
      }
      var d = res.data;
      $('hbody').hidden = false;
      var late = d.jobs.filter(function (x) { return x.late || x.ok === false; }).length;
      $('hstate').textContent = d.errors_24h ? plural(d.errors_24h, 'error today', 'errors today') : late ? plural(late, 'job needs a look', 'jobs need a look') : 'Healthy';
      $('hstate').className = 'stat' + (d.errors_24h || late ? ' warnstat' : ' here');
      var facts = $('hfacts'); facts.textContent = '';
      function line(name, value) { var row = make('div'); row.append(make('dt', null, name), make('dd', null, value)); facts.append(row); }
      line('Version', 'BEV ' + d.version + (d.online ? ' • online' : ' • offline'));
      line('Up for', d.uptime_s === null ? 'Unknown' : (d.uptime_s >= 86400 ? Math.floor(d.uptime_s / 86400) + 'd ' : '') + Math.floor((d.uptime_s % 86400) / 3600) + 'h');
      line('Ping', d.latency_ms === null ? 'Unknown' : d.latency_ms + ' ms');
      line('Servers', String(d.servers));
      line('Database', d.db_bytes === null ? 'Unknown' : (d.db_bytes / 1048576).toFixed(1) + ' MB');
      line('Last offsite backup', d.backup ? (d.backup.ok ? '✅ ' : '❌ ') + ago(d.backup.at) + (d.backup.ok ? '' : ': ' + d.backup.note) : 'None yet');
      var areas = $('hareas'); areas.textContent = '';
      d.areas.forEach(function (a) {
        var li = make('li', 'bad');
        li.append(make('b', null, a.area + ': ' + plural(a.errors_24h, 'error', 'errors')), make('span', null, 'Latest ' + ago(a.last_at) + ': ' + a.last_message));
        areas.append(li);
      });
      if (!d.areas.length) areas.append(make('li', 'good', '✅ No errors in the last 24 hours.'));
      $('hareas-d').open = d.areas.length > 0;
      var jobs = $('hjobs'); jobs.textContent = '';
      d.jobs.forEach(function (x) {
        var li = make('li', x.ok === false || x.late ? 'bad' : x.ok ? 'good' : '');
        var state = x.ok === false ? '❌ failed: ' + (x.error || 'unknown error') : x.late ? '⏰ hasn’t run for a while' : x.ok ? '✅ worked' : '➖ hasn’t run yet';
        li.append(make('b', null, x.name), make('span', null, every(x.every) + ' • last ran ' + ago(x.last_run) + (x.seconds !== null ? ' (' + x.seconds + 's)' : '') + ' • ' + state));
        jobs.append(li);
      });
      $('hjobs-d').open = late > 0;
      var recent = $('hrecent'); recent.textContent = '';
      d.recent.forEach(function (r) {
        var li = make('li');
        li.append(make('b', null, r.area + ' • ' + r.kind), make('span', null, ago(r.at) + ': ' + r.message));
        recent.append(li);
      });
      if (!d.recent.length) recent.append(make('li', 'good', 'No errors kept.'));
      say($('hstate').textContent);
    }, function () {
      button.disabled = false;
      $('hnote').textContent = '';
      toast('BEV didn’t answer. Check your connection and try again.');
    });
  }
  $('hrun').addEventListener('click', runHealth);

  // ---------- BEV's servers: the list, and join DMs ----------
  var serversLoaded = false;
  function loadServers() {
    if (serversLoaded) return;
    serversLoaded = true;
    $('srvstate').textContent = 'Loading…';
    call('/api/admin/servers').then(function (res) {
      if (!res.ok) {
        serversLoaded = false;
        $('srvstate').textContent = 'Not available';
        $('srvsum').textContent = res.data && res.data.error === 'bot_outdated' ? 'The bot needs updating before this works' : 'BEV didn’t answer. Open this again to retry';
        return;
      }
      var list = res.data.servers || [];
      $('srvnotify').checked = !!res.data.notify;
      $('srvnotify').disabled = false;
      var withLink = list.filter(function (g) { return g.vanity; }).length;
      $('srvstate').textContent = plural(list.length, 'server', 'servers');
      $('srvstate').className = 'stat here';
      $('srvsum').textContent = 'Show all ' + plural(list.length, 'server', 'servers') + (withLink ? ' (' + withLink + ' with a custom link)' : '');
      var rows = $('srvrows'); rows.textContent = '';
      list.forEach(function (g) {
        var li = make('li', 'srvrow');
        li.dataset.q = (g.name + ' ' + (g.vanity || '') + ' ' + g.id + ' ' + (g.owner_name || '') + ' ' + (g.owner_user || '')).toLowerCase();
        var pic = make('span', 'srvicon');
        if (g.icon) { var img = make('img'); img.src = g.icon; img.alt = ''; img.loading = 'lazy'; img.width = 32; img.height = 32; pic.append(img); }
        else pic.textContent = (g.name.trim().split(/\s+/).slice(0, 2).map(function (w) { return Array.from(w)[0] || ''; }).join('') || '?').toUpperCase();
        var text = make('span', 'srvtext');
        var top = make('span', 'srvtop');
        top.append(make('b', 'notr', g.name));
        if (g.owner_name || g.owner_user) {
          top.append(make('span', 'srvdot', '•'));
          if (g.owner_name) top.append(make('span', 'srvowner notr', g.owner_name));
          if (g.owner_user) top.append(make('span', 'srvuser notr', '@' + g.owner_user));
        }
        text.append(top, make('small', null, plural(g.members, 'member', 'members') + (g.joined ? ' • joined ' + ago(g.joined) : '')));
        li.dataset.members = g.members || 0;
        li.dataset.joined = g.joined || 0;
        li.dataset.name = g.name.toLowerCase();
        li.append(pic, text);
        if (g.vanity) {
          var a = make('a', 'srvlink notr', g.vanity.replace('https://', ''));
          a.href = g.vanity; a.target = '_blank'; a.rel = 'noopener noreferrer';
          li.append(a);
        } else li.append(make('span', 'srvlink none', 'No custom link'));
        li.tabIndex = 0;
        li.setAttribute('role', 'button');
        li.setAttribute('aria-label', 'See ' + g.name + '’s stats');
        li.addEventListener('click', function (e) { if (!e.target.closest('a')) openServer(g); });
        li.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openServer(g); } });
        rows.append(li);
      });
      sortServers();
      filterServers();
    });
  }
  // Name, most or least members, most recently or longest ago joined (servers with no join date go last)
  function sortServers() {
    var how = $('srvsort').value, rows = $('srvrows');
    var items = Array.prototype.slice.call(rows.children);
    items.sort(function (a, b) {
      var am = +a.dataset.members, bm = +b.dataset.members, aj = +a.dataset.joined, bj = +b.dataset.joined;
      if (how === 'most') return bm - am || a.dataset.name.localeCompare(b.dataset.name);
      if (how === 'least') return am - bm || a.dataset.name.localeCompare(b.dataset.name);
      if (how === 'new') return (bj || -1) - (aj || -1);
      if (how === 'old') return (aj || Infinity) - (bj || Infinity);
      return a.dataset.name.localeCompare(b.dataset.name);
    });
    items.forEach(function (li) { rows.append(li); });
  }
  $('srvsort').addEventListener('change', sortServers);

  // ---------- one server's stats ----------
  function fill(list, items, line, empty) {
    var ol = $(list); ol.textContent = '';
    items.forEach(function (x, i) {
      var li = make('li');
      var parts = line(x);
      var cell = make('span', 'sswho notr');
      if (Array.isArray(parts[0])) {          // [display name, @username]
        cell.append(document.createTextNode(parts[0][0]));
        if (parts[0][1]) cell.append(make('span', 'ssuser', parts[0][1]));
      } else cell.textContent = parts[0];
      li.append(make('span', 'ssn', String(i + 1)), cell, make('span', 'ssval', parts[1]));
      ol.append(li);
    });
    if (!items.length) ol.append(make('li', 'ssempty', empty));
  }
  function openServer(g) {
    var box = $('srvstats');
    $('srvdrop').hidden = true;
    box.hidden = false;
    $('ssname').textContent = g.name;
    $('ssmeta').textContent = 'Loading…';
    $('ssfacts').textContent = '';
    ['sslevels', 'sscmds', 'sstalk', 'sscoins', 'ssfeats'].forEach(function (k) { $(k).textContent = ''; });
    var icon = $('ssicon'); icon.textContent = '';
    if (g.icon) { var img = make('img'); img.src = g.icon; img.alt = ''; icon.append(img); } else icon.textContent = (Array.from(g.name.trim())[0] || '?').toUpperCase();
    box.focus();
    box.scrollIntoView({ block: 'start', behavior: 'smooth' });
    call('/api/admin/servers/stats?guild=' + encodeURIComponent(g.id)).then(function (res) {
      if (!res.ok) {
        $('ssmeta').textContent = res.data.error === 'not_found' ? 'BEV isn’t in this server any more.' : res.data.error === 'bot_outdated' ? 'The bot needs updating before this works.' : 'BEV didn’t answer. Try again in a minute.';
        return;
      }
      var d = res.data;
      $('ssmeta').textContent = [d.owner_name ? 'Owner ' + d.owner_name + (d.owner_user ? ' (@' + d.owner_user + ')' : '') : '', d.joined ? 'BEV joined ' + ago(d.joined) : '', d.vanity ? d.vanity.replace('https://', '') : ''].filter(Boolean).join(' • ');
      var facts = $('ssfacts');
      function fact(label, value) { var c = make('div', 'ssfact'); c.append(make('b', null, value), make('span', null, label)); facts.append(c); }
      fact('Members', num(d.members));
      fact('Commands used (7 days)', num(d.commands.week));
      fact('Commands used (all)', num(d.commands.total));
      fact('Messages (7 days)', num(d.activity.messages_week));
      fact('Active members (7 days)', num(d.activity.active_week));
      fact('Voice hours (30 days)', String(d.activity.voice_hours_month));
      fact('Joined / left (30 days)', '+' + num(d.joins_month) + ' / −' + num(d.leaves_month));
      fact('Features on', d.features_on.length + ' of ' + d.features_total);
      var cases = d.moderation.cases_month || {}, total = Object.keys(cases).reduce(function (a, k) { return a + cases[k]; }, 0);
      fact('Moderation actions (30 days)', num(total));
      fact('Tickets open / all time', num(d.tickets.open) + ' / ' + num(d.tickets.total));
      fact('Songs played (30 days)', num(d.music_month));
      fact('Boosts', num(d.boosts));
      function who(x) { return [x.name, x.user && x.user.toLowerCase() !== String(x.name).toLowerCase() ? '@' + x.user : '']; }
      fill('sslevels', d.levels, function (x) { return [who(x), 'Level ' + x.level + ' • ' + num(x.xp) + ' XP total']; }, 'Nobody has XP yet (Leveling may be off).');
      fill('sscmds', d.commands.top, function (x) { return ['/' + x.command, num(x.uses) + '×']; }, 'No commands counted yet.');
      $('sscmdnote').textContent = d.commands.since ? 'Counted since ' + d.commands.since + '.' : 'BEV started counting commands with this update.';
      fill('sstalk', d.activity.top, function (x) { return [who(x), num(x.messages)]; }, 'No messages counted in the last 30 days.');
      fill('sscoins', d.coins, function (x) { return [who(x), num(x.coins) + ' 🪙']; }, 'Nobody has coins yet (Economy may be off).');
      $('ssfeatsum').textContent = 'Features switched on (' + d.features_on.length + ')';
      d.features_on.forEach(function (f) { $('ssfeats').append(make('span', 'pill', f.icon + ' ' + f.name)); });
    });
  }
  $('ssback').addEventListener('click', function () {
    $('srvstats').hidden = true;
    $('srvdrop').hidden = false;
    $('srvsum').focus();
  });
  function filterServers() {
    var q = $('srvfind').value.trim().toLowerCase(), any = false;
    Array.prototype.forEach.call($('srvrows').children, function (li) { var ok = !q || li.dataset.q.indexOf(q) >= 0; li.hidden = !ok; any = any || ok; });
    $('srvnone').hidden = any || !$('srvrows').children.length;
  }
  $('srvfind').addEventListener('input', filterServers);
  $('srvdrop').addEventListener('toggle', function () { if ($('srvdrop').open) loadServers(); });
  $('srvnotify').addEventListener('change', function () {
    var box = $('srvnotify'), want = box.checked;
    box.disabled = true;
    call('/api/admin/servers/notify', { notify: want }).then(function (res) {
      box.disabled = false;
      if (!res.ok) { box.checked = !want; toast('Couldn’t change that. Try again in a minute.'); return; }
      box.checked = !!res.data.notify;
      toast(box.checked ? 'BEV will DM you when it joins a server.' : 'BEV won’t DM you when it joins a server.');
    });
  });
  loadServers();

  /* ---------- BEV's data: download, upload and look through it (main admins) ---------- */
  var bdata = { overview: null, guild: '', table: '', page: 0, total: 0 };
  var kodoAsked = false;
  function mb(n) { return n === null || n === undefined ? 'Unknown' : (n / 1048576).toFixed(1) + ' MB'; }
  function dataError(res) {
    var e = res.data && res.data.error;
    return e === 'need_main_admin' ? 'Only main admins can do this.' : e === 'not_manager' ? 'Only the 3 admin managers can upload a database.' :
      e === 'bot_outdated' ? 'The bot needs updating before this works.' : e === 'too_big' ? 'That file is over 95 MB.' :
      (res.data && res.data.detail) || 'BEV didn’t answer. Try again in a minute.';
  }
  function renderData() {
    var main = !!(state && state.isMainAdmin);
    $('dnomain').hidden = main;
    $('dmain').hidden = !main;
    $('dup-d').hidden = !(state && state.canManageAdmins);
    $('konomain').hidden = main;
    $('komain').hidden = !main;
    $('korefresh').hidden = !main;
    if (main && !kodoAsked) { kodoAsked = true; koLoad(true); }
  }
  function serverList() {
    var q = $('dserverq').value.trim().toLowerCase();
    var list = $('dservers'); list.textContent = '';
    var all = [{ id: '', name: 'All servers', rows: null }].concat(bdata.overview ? bdata.overview.servers : []);
    all.filter(function (g) { return !q || (g.name || '').toLowerCase().indexOf(q) >= 0 || g.id.indexOf(q) >= 0; }).slice(0, 100).forEach(function (g) {
      var li = make('li'); var b = make('button');
      b.type = 'button'; b.setAttribute('role', 'option'); b.setAttribute('aria-selected', String(g.id === bdata.guild));
      b.append(make('b', null, g.id ? (g.name || 'Server BEV has left') : g.name), make('span', null, g.id ? g.id + ' • ' + g.rows + ' rows' : ''));
      b.addEventListener('click', function () { bdata.guild = g.id; bdata.page = 0; serverList(); tableOptions(); loadRows(); });
      li.append(b); list.append(li);
    });
  }
  function tableOptions() {
    var sel = $('dtablesel'); sel.textContent = '';
    (bdata.overview ? bdata.overview.tables : []).filter(function (t) { return !bdata.guild || t.per_server; }).forEach(function (t) {
      var o = make('option', null, t.name + ' (' + t.rows + ')'); o.value = t.name; sel.append(o);
    });
    if (![].some.call(sel.options, function (o) { return o.value === bdata.table; })) bdata.table = sel.options.length ? sel.options[0].value : '';
    sel.value = bdata.table;
  }
  function loadData() {
    var b = $('dload'); b.disabled = true; $('dnote').textContent = 'Asking BEV…';
    call('/api/admin/data').then(function (res) {
      b.disabled = false; $('dnote').textContent = '';
      if (!res.ok) { $('dstate').textContent = 'Not available'; toast(dataError(res)); return; }
      var d = bdata.overview = res.data;
      $('dbody').hidden = false;
      var rows = d.tables.reduce(function (n, t) { return n + t.rows; }, 0);
      $('dstate').textContent = mb(d.db_bytes);
      var facts = $('dfacts'); facts.textContent = '';
      function line(name, value) { var row = make('div'); row.append(make('dt', null, name), make('dd', null, value)); facts.append(row); }
      line('Size', mb(d.db_bytes)); line('Tables', String(d.tables.length)); line('Rows', rows.toLocaleString());
      line('Servers with data', String(d.servers.length)); line('Kept on a disk', d.disk ? 'Yes' : 'No: set DB_PATH so it survives restarts');
      var tb = $('dtables').querySelector('tbody'); tb.textContent = '';
      d.tables.forEach(function (t) { var tr = make('tr'); tr.append(make('td', null, t.name), make('td', 'n', t.rows.toLocaleString())); tb.append(tr); });
      serverList(); tableOptions(); loadRows();
      say('Loaded BEV’s data');
    }, function () { b.disabled = false; $('dnote').textContent = ''; toast('BEV didn’t answer. Check your connection and try again.'); });
  }
  function loadRows() {
    if (!bdata.table) return;
    var path = '/api/admin/data/table?name=' + encodeURIComponent(bdata.table) + '&page=' + bdata.page + (bdata.guild ? '&guild=' + bdata.guild : '');
    $('dpage').textContent = 'Loading…';
    call(path).then(function (res) {
      if (!res.ok) { $('dpage').textContent = ''; toast(dataError(res)); return; }
      var d = res.data; bdata.total = d.total;
      var head = $('drows').querySelector('thead'), body = $('drows').querySelector('tbody');
      head.textContent = ''; body.textContent = '';
      var hr = make('tr'); d.columns.forEach(function (c) { var th = make('th', null, c); th.scope = 'col'; hr.append(th); }); head.append(hr);
      d.rows.forEach(function (r) { var tr = make('tr'); r.forEach(function (v) { tr.append(make('td', null, v === null ? '—' : String(v))); }); body.append(tr); });
      if (!d.rows.length) { var tr = make('tr'); var td = make('td', null, 'Nothing stored here.'); td.colSpan = d.columns.length || 1; tr.append(td); body.append(tr); }
      var pages = Math.max(1, Math.ceil(d.total / d.per_page));
      $('dpage').textContent = 'Page ' + (d.page + 1) + ' of ' + pages + ' • ' + d.total.toLocaleString() + ' rows';
      $('dprev').disabled = d.page <= 0; $('dnext').disabled = d.page + 1 >= pages;
      var g = bdata.guild && bdata.overview.servers.filter(function (x) { return x.id === bdata.guild; })[0];
      $('dpicked').textContent = bdata.table + (g ? ' for ' + (g.name || g.id) : ' for all servers');
    }, function () { $('dpage').textContent = ''; toast('BEV didn’t answer. Try again.'); });
  }
  function downloadData() {
    var b = $('ddown'); b.disabled = true; $('dnote').textContent = 'Making a copy… this can take a moment.';
    root.fetch('/api/admin/data/download', { credentials: 'same-origin', cache: 'no-store' }).then(function (r) {
      if (!r.ok) return r.json().catch(function () { return {}; }).then(function (d) { throw { data: d }; });
      var name = ((r.headers.get('content-disposition') || '').match(/filename="([^"]+)"/) || [])[1] || 'bev-data.db';
      return r.blob().then(function (blob) {
        var a = make('a'); a.href = URL.createObjectURL(blob); a.download = name; doc.body.append(a); a.click(); a.remove();
        root.setTimeout(function () { URL.revokeObjectURL(a.href); }, 4000);
        $('dnote').textContent = '✅ Downloaded ' + name + ' (' + mb(blob.size) + '). Keep it private: it has every server’s data.';
      });
    }).catch(function (e) { $('dnote').textContent = ''; toast(dataError(e && e.data ? e : { data: {} })); }).then(function () { b.disabled = false; });
  }
  function uploadData() {
    var file = $('dfile').files[0], b = $('dsend');
    if (!file) return;
    if (file.size > 95 * 1048576) { toast('That file is over 95 MB.'); return; }
    if (!arm(b, 'Click again: replace ALL of BEV’s data')) return;
    b.disabled = true; $('dupnote').textContent = 'Uploading ' + file.name + '…';
    root.fetch('/api/admin/data/upload', { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/octet-stream' }, body: file })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d || {} }; }); })
      .then(function (res) {
        if (!res.ok) { $('dupnote').textContent = '❌ ' + dataError(res); return; }
        $('dupnote').textContent = '✅ Done: ' + res.data.tables + ' tables and ' + res.data.servers + ' servers. The old data was kept as ' + res.data.backup +
          '. BEV is restarting and will be back in about a minute.';
        say('Database replaced');
      }, function () { $('dupnote').textContent = '❌ The upload didn’t finish. Check your connection and try again.'; })
      .then(function () { b.disabled = !$('dfile').files.length; });
  }
  // 4.63: how often BEV posts a database backup to Discord
  function bkSplit(min) {
    if (min % 1440 === 0) return [min / 1440, 1440];
    if (min % 60 === 0) return [min / 60, 60];
    return [min, 1];
  }
  function bkWords(min) {
    var p = bkSplit(min), unit = { 1: 'minute', 60: 'hour', 1440: 'day' }[p[1]];
    return p[0] + ' ' + unit + (p[0] === 1 ? '' : 's');
  }
  function bkShow(d) {
    var p = bkSplit(d.every_minutes || 1440);
    $('bk-n').value = p[0]; $('bk-u').value = String(p[1]);
    var last = d.last ? (d.last.ok ? '✅ Last backup ' : '❌ Last backup failed ') + ago(d.last.at) + (d.last.ok ? '' : ': ' + d.last.note) : 'No backup yet.';
    $('bk-note').textContent = (d.set_up ? 'Every ' + bkWords(d.every_minutes) + '. Backups are kept ' + d.keep_days + ' days. ' + last
      : '⚠️ BACKUP_CHANNEL_ID isn’t set on the bot, so nothing is posted yet. The timing is saved for when it is.');
  }
  function bkError(res) {
    var e = res.data && res.data.error;
    return e === 'bad_interval' ? 'Pick between 30 minutes and 30 days.' : dataError(res);
  }
  function bkLoad() {
    $('bk-note').textContent = 'Loading…';
    call('/api/admin/backup').then(function (res) { if (res.ok) bkShow(res.data); else $('bk-note').textContent = '❌ ' + bkError(res); },
      function () { $('bk-note').textContent = '❌ BEV didn’t answer. Try again.'; });
  }
  function bkSave() {
    var n = Number($('bk-n').value), min = Math.round(n * Number($('bk-u').value));
    if (!Number.isFinite(n) || n <= 0 || min < 30 || min > 43200) { $('bk-note').textContent = '❌ Pick between 30 minutes and 30 days.'; return; }
    var b = $('bk-save'); b.disabled = true;
    call('/api/admin/backup/set', { every_minutes: min }).then(function (res) {
      if (res.ok) { bkShow(res.data); toast('✅ Backups every ' + bkWords(min)); say('Backup timing saved'); } else $('bk-note').textContent = '❌ ' + bkError(res);
    }, function () { $('bk-note').textContent = '❌ BEV didn’t answer. Try again.'; }).then(function () { b.disabled = false; });
  }
  $('bk-save').addEventListener('click', bkSave);
  $('bk-load').addEventListener('click', bkLoad);

  // 5.10: Kodo's database backups to Discord (how often, how long they're kept, pause, back up now)
  var kodo = null;
  function koSize(n) { return n === null || n === undefined ? 'Unknown size' : n < 1048576 ? Math.max(1, Math.round(n / 1024)) + ' KB' : (n / 1048576).toFixed(1) + ' MB'; }
  function koError(res) {
    var e = res.data && res.data.error;
    return e === 'bad_interval' ? 'Pick between 30 minutes and 30 days.' : e === 'bad_keep' ? 'Keep copies for 1 to 365 days.' :
      e === 'not_configured' ? 'KODO_SUPABASE_URL and KODO_SUPABASE_SERVICE_KEY aren’t set on the bot yet.' :
      e === 'no_channel' ? 'No backup channel is set on the bot (KODO_BACKUP_CHANNEL_ID or BACKUP_CHANNEL_ID).' :
      e === 'still_running' ? 'The backup is taking a while. It carries on by itself: press Refresh in a minute.' :
      e === 'no_permission' ? 'You can look at this section but not change it.' : dataError(res);
  }
  function koFact(list, label, value) {
    var box = make('div'); box.appendChild(make('dt', '', label)); box.appendChild(make('dd', '', value)); list.appendChild(box);
  }
  function koShow(d) {
    kodo = d;
    var ready = d.configured && d.has_channel;
    $('kostate').textContent = !d.configured ? 'Not set up' : !d.has_channel ? 'No channel' : !d.on ? 'Paused' : d.last && !d.last.ok ? 'Last one failed' : 'On';
    $('kostate').classList.toggle('warnon', ready && d.on && !!d.last && !d.last.ok);
    $('konote').textContent = !d.configured ? '⚠️ Kodo isn’t connected yet. Add KODO_SUPABASE_URL and KODO_SUPABASE_SERVICE_KEY to the bot’s environment variables, then restart the bot. The settings below are saved for when it is.'
      : !d.has_channel ? '⚠️ No backup channel is set on the bot. Add KODO_BACKUP_CHANNEL_ID (or BACKUP_CHANNEL_ID) with the ID of a private channel.'
        : d.on ? 'BEV backs Kodo up every ' + bkWords(d.every_minutes) + ' and deletes its own copies after ' + d.keep_days + ' day' + (d.keep_days === 1 ? '' : 's') + '.'
          : 'Automatic backups are paused. Back up now still works.';
    $('kobody').hidden = false;
    var facts = $('kofacts'); facts.textContent = '';
    koFact(facts, 'Last backup', d.last ? (d.last.ok ? '✅ ' : '❌ ') + ago(d.last.at) : 'None yet');
    koFact(facts, 'Rows in it', d.last && d.last.ok && d.last.rows !== null ? String(d.last.rows) : '—');
    koFact(facts, 'Size', d.last && d.last.ok ? koSize(d.last.bytes) : '—');
    koFact(facts, 'Posted to', d.own_channel ? 'Kodo’s own channel' : d.has_channel ? 'BEV’s backup channel' : 'Nowhere yet');
    koFact(facts, 'Tables', d.tables.length ? d.tables.join(', ') : '—');
    var p = bkSplit(d.every_minutes || 1440);
    $('ko-on').checked = d.on; $('ko-n').value = p[0]; $('ko-u').value = String(p[1]); $('ko-keep').value = d.keep_days || 14;
    $('ko-run').disabled = !ready;
    var list = $('koruns'); list.textContent = '';
    if (!d.runs.length) list.appendChild(make('li', '', 'No backups yet.'));
    d.runs.forEach(function (r) {
      var li = make('li', r.ok ? 'good' : 'bad');
      li.appendChild(make('b', '', (r.ok ? '✅ ' : '❌ ') + new Date(r.at * 1000).toLocaleString() + ' (' + ago(r.at) + ')'));
      li.appendChild(make('span', 'note', r.ok ? (r.rows !== null ? r.rows + ' rows, ' : '') + koSize(r.bytes) + (r.parts ? ', ' + r.parts + ' part' + (r.parts === 1 ? '' : 's') : '') + '. ' + r.note : r.note));
      list.appendChild(li);
    });
  }
  function koLoad(quiet) {
    if (!(state && state.isMainAdmin)) return;
    if (!quiet) $('konote').textContent = 'Loading…';
    call('/api/admin/kodo').then(function (res) {
      if (res.ok) koShow(res.data); else { $('kostate').textContent = 'Not loaded'; $('konote').textContent = '❌ ' + koError(res); }
    }, function () { $('konote').textContent = '❌ BEV didn’t answer. Try again.'; });
  }
  function koSave() {
    var n = Number($('ko-n').value), min = Math.round(n * Number($('ko-u').value)), keep = Number($('ko-keep').value);
    if (!Number.isFinite(n) || n <= 0 || min < 30 || min > 43200) { $('ko-msg').textContent = '❌ Pick between 30 minutes and 30 days.'; return; }
    if (!Number.isInteger(keep) || keep < 1 || keep > 365) { $('ko-msg').textContent = '❌ Keep copies for 1 to 365 days.'; return; }
    var b = $('ko-save'); b.disabled = true; $('ko-msg').textContent = 'Saving…';
    call('/api/admin/kodo/set', { on: $('ko-on').checked, every_minutes: min, keep_days: keep }).then(function (res) {
      if (res.ok) { koShow(res.data); $('ko-msg').textContent = ''; toast('✅ Kodo backups saved'); say('Kodo backup settings saved'); } else $('ko-msg').textContent = '❌ ' + koError(res);
    }, function () { $('ko-msg').textContent = '❌ BEV didn’t answer. Try again.'; }).then(function () { b.disabled = false; });
  }
  function koRun() {
    var b = $('ko-run'); b.disabled = true; $('ko-msg').textContent = 'Backing up Kodo… this can take a minute.';
    call('/api/admin/kodo/run', {}).then(function (res) {
      if (res.ok) {
        koShow(res.data);
        $('ko-msg').textContent = (res.data.ok ? '✅ ' : '❌ The backup failed: ') + (res.data.message || '');
        say(res.data.ok ? 'Kodo backed up' : 'Kodo backup failed');
      } else $('ko-msg').textContent = '❌ ' + koError(res);
    }, function () { $('ko-msg').textContent = '❌ BEV didn’t answer. Press Refresh in a minute to see if the backup finished.'; })
      .then(function () { b.disabled = !(kodo && kodo.configured && kodo.has_channel); });
  }
  $('ko-save').addEventListener('click', koSave);
  $('ko-run').addEventListener('click', koRun);
  $('korefresh').addEventListener('click', function () { koLoad(false); });
  $('dload').addEventListener('click', loadData);
  $('ddown').addEventListener('click', downloadData);
  $('dsend').addEventListener('click', uploadData);
  $('dfile').addEventListener('change', function () { $('dsend').disabled = !this.files.length; $('dupnote').textContent = ''; });
  $('dserverq').addEventListener('input', serverList);
  $('dtablesel').addEventListener('change', function () { bdata.table = this.value; bdata.page = 0; loadRows(); });
  $('dprev').addEventListener('click', function () { if (bdata.page > 0) { bdata.page--; loadRows(); } });
  $('dnext').addEventListener('click', function () { bdata.page++; loadRows(); });
  $('irefresh').addEventListener('click', loadInbox);

  /* ---------- Dashboard settings: a row per feature; On, Off everywhere, or Off everywhere except some servers ---------- */
  var owner = { features: [], categories: [], servers: [], busy: {}, open: {}, find: {}, timers: {} };
  var MODES = [['on', 'On'], ['off', 'Off everywhere'], ['except', 'Off everywhere except…']];
  function modeText(f) {
    if (f.mode === 'except') return f.keep.length ? 'Off except ' + f.keep.length + (f.keep.length === 1 ? ' server' : ' servers') : 'Off, with no exceptions yet';
    return f.mode === 'off' ? 'Off everywhere' : 'On';
  }
  function serverPicker(f) {
    var box = make('div', 'ofkeep');
    box.append(make('label', 'flabel sm', 'Keep ' + f.name + ' on for these servers'));
    var q = make('input', 'field');
    q.type = 'search'; q.placeholder = 'Search servers'; q.autocomplete = 'off';
    q.setAttribute('aria-label', 'Search servers for ' + f.name);
    q.value = owner.find[f.key] || '';
    var count = make('span', 'stat');
    var list = make('ul', 'ofservers');
    function paint() {
      var term = q.value.trim().toLowerCase();
      owner.find[f.key] = q.value;
      list.replaceChildren();
      var n = 0;
      owner.servers.forEach(function (g) {
        if (term && (g.name + ' ' + g.id).toLowerCase().indexOf(term) === -1) return;
        n++;
        var li = make('li');
        var lab = make('label', 'ofsrv');
        var cb = make('input'); cb.type = 'checkbox';
        cb.checked = f.keep.indexOf(g.id) !== -1;
        cb.addEventListener('change', function () {
          var at = f.keep.indexOf(g.id);
          if (cb.checked && at === -1) f.keep.push(g.id);
          if (!cb.checked && at !== -1) f.keep.splice(at, 1);
          count.textContent = f.keep.length + ' picked';
          queueKeep(f);
        });
        lab.append(cb, make('span', 'ofsn', g.name), make('span', 'ofsm', Number(g.members).toLocaleString() + ' members'));
        li.append(lab); list.append(li);
      });
      if (!n) list.append(make('li', 'ofnone', owner.servers.length ? 'No server matches.' : 'BEV isn’t in any server yet.'));
    }
    count.textContent = f.keep.length + ' picked';
    q.addEventListener('input', paint);
    paint();
    box.append(q, count, list);
    return box;
  }
  function drawOwner() {
    var box = $('flist');
    box.replaceChildren();
    var q = ($('ffind').value || '').trim().toLowerCase();
    var off = owner.features.filter(function (f) { return f.mode !== 'on'; }).length;
    $('fstate').textContent = off ? off + ' switched off' : 'Everything on';
    $('fstate').className = 'stat' + (off ? ' warnstat' : ' here');
    var shown = 0;
    owner.categories.forEach(function (cat) {
      var feats = owner.features.filter(function (f) { return f.category === cat.key && (!q || (f.name + ' ' + f.about).toLowerCase().indexOf(q) !== -1); });
      if (!feats.length) return;
      var group = make('div', 'ofgroup');
      group.append(make('h3', 'ofcat', cat.icon + ' ' + cat.name));
      var ul = make('ul', 'oflist2');
      feats.forEach(function (f) {
        shown++;
        var li = make('li', 'ofrow' + (f.mode !== 'on' ? ' isoff' : '') + (f.mode === 'except' ? ' isexcept' : ''));
        li.setAttribute('data-key', f.key);
        var head = make('div', 'ofhead');
        var text = make('div', 'oftext');
        text.append(make('b', null, f.icon + ' ' + f.name), make('span', 'ofabout', f.about));
        var pill = make('span', 'ofmode ' + (f.mode === 'on' ? 'on' : 'off'), modeText(f));
        head.append(text, pill);
        var det = make('details', 'fset ofset');
        det.open = !!owner.open[f.key];
        det.addEventListener('toggle', function () { if (det.open) owner.open[f.key] = 1; else delete owner.open[f.key]; });
        det.append(make('summary', null, 'Settings'));
        var inner = make('div', 'ofinner');
        var lab = make('label', 'flabel sm', 'Where ' + f.name + ' is on');
        var sel = make('select', 'field ofmodesel');
        sel.id = 'ofm-' + f.key;
        lab.htmlFor = sel.id;
        MODES.forEach(function (m) { var o = make('option', null, m[1]); o.value = m[0]; if (m[0] === f.mode) o.selected = true; sel.append(o); });
        sel.disabled = !!owner.busy[f.key];
        sel.addEventListener('change', function () {
          var mode = sel.value;
          if (mode === 'on') return saveOwner(f, 'on', []);
          if (mode === 'off' && !root.confirm('Switch ' + f.name + ' off for every server? It disappears from every dashboard and its commands leave Discord.')) { sel.value = f.mode; return; }
          if (mode === 'except') { f.mode = 'except'; return saveOwner(f, 'except', f.keep, true); }
          saveOwner(f, 'off', []);
        });
        inner.append(lab, sel);
        if (f.mode === 'except') inner.append(serverPicker(f));
        det.append(inner);
        li.append(head, det);
        ul.append(li);
      });
      group.append(ul);
      box.append(group);
    });
    $('fcount').textContent = shown + ' of ' + owner.features.length + ' features';
    if (q && !$('fdet').open) $('fdet').open = true;
  }
  // The whole list sits under a Features dropdown (closed = you scroll straight past it). It remembers how you left it,
  // and opens by itself while you're searching.
  function featsOpenSaved() { try { return root.localStorage.getItem('bev-admin-features') === '1'; } catch (e) { return false; } }
  function featsOpenSave(on) { try { root.localStorage.setItem('bev-admin-features', on ? '1' : '0'); } catch (e) { /* private window */ } }
  function queueKeep(f) {                 // ticking servers saves a moment after the last tick
    root.clearTimeout(owner.timers[f.key]);
    owner.timers[f.key] = root.setTimeout(function () { saveOwner(f, 'except', f.keep, true); }, 600);
  }
  function saveOwner(f, mode, keep, quiet) {
    owner.busy[f.key] = true;
    $('fnote').textContent = 'Saving ' + f.name + '…';
    call('/api/admin/features/set', { key: f.key, mode: mode, keep: keep }).then(function (res) {
      delete owner.busy[f.key];
      if (!res.ok) { $('fnote').textContent = 'That didn’t save (' + (res.data.error || res.status) + '). Try again.'; loadOwner(); return; }
      owner.features = res.data.features || owner.features;
      owner.categories = res.data.categories || owner.categories;
      owner.servers = res.data.servers || owner.servers;
      var now = owner.features.filter(function (x) { return x.key === f.key; })[0];
      $('fnote').textContent = f.name + (mode === 'on' ? ' is back on. Servers have what they had before.' : mode === 'off' ? ' is now off for every server.'
        : ' is off everywhere except ' + (now && now.keep.length ? now.keep.length + (now.keep.length === 1 ? ' server.' : ' servers.') : 'the servers you pick.'));
      say($('fnote').textContent);
      var focusKey = doc.activeElement && doc.activeElement.id;
      drawOwner();
      var back = focusKey && $(focusKey);
      if (back) back.focus();
    }, function () { delete owner.busy[f.key]; $('fnote').textContent = 'Saving failed. Check your connection.'; loadOwner(); });
  }
  function loadOwner() {
    call('/api/admin/features').then(function (res) {
      if (!res.ok) {
        $('fstate').textContent = 'Not available';
        $('fnote').textContent = res.data.error === 'bot_outdated' ? 'The bot needs updating before this works.' : 'BEV didn\u2019t answer, so the switches can\u2019t be shown. Try again in a minute.';
        return;
      }
      owner.features = res.data.features || [];
      owner.categories = res.data.categories || [];
      owner.servers = res.data.servers || [];
      $('fnote').textContent = '';
      drawOwner();
    }, function () { $('fstate').textContent = 'Not available'; });
  }
  $('ffind').addEventListener('input', drawOwner);
  $('fdet').open = featsOpenSaved();
  $('fdet').addEventListener('toggle', function () { if (!($('ffind').value || '').trim()) featsOpenSave($('fdet').open); });
  loadOwner();

  // Suggestions: how many are waiting. The list itself has its own page.
  call('/api/admin/suggestions').then(function (res) {
    if (!res.ok) { $('sgstate').textContent = res.data.error === 'bot_outdated' ? 'Bot needs updating' : 'Not available'; return; }
    var n = Number(res.data.waiting) || 0;
    $('sgwait').textContent = String(n);
    $('sgwait').className = 'jrn' + (n ? '' : ' zero');
    $('sgwait').setAttribute('aria-label', n === 1 ? '1 waiting' : n + ' waiting');
    $('sgstate').textContent = n ? n + ' waiting' : 'All answered';
  }, function () { $('sgstate').textContent = 'Not available'; });

  // Keys: only for the bot's owner and the people they picked. Otherwise this stays hidden.
  call('/api/admin/keys').then(function (res) {
    if (!res.ok || !res.data.can) return;
    var d = res.data, n = d.orders.filter(function (o) { return o.status === 'pending'; }).length;
    $('keys-h').textContent = d.name + ' keys';
    $('knote').textContent = 'Check payments, and send, reset or disable keys.' + (d.can.owner ? ' You also choose there who can see this.' : '');
    $('kwait').textContent = String(n);
    $('kwait').className = 'jrn' + (n ? '' : ' zero');
    $('kwait').setAttribute('aria-label', n === 1 ? '1 payment to check' : n + ' payments to check');
    $('kstate').textContent = n ? n + ' to check' : d.licenses.length + (d.licenses.length === 1 ? ' key' : ' keys');
    $('keys').hidden = false;
    if (root.location.hash === '#keys') $('keys').scrollIntoView();
  }, function () { /* leaves it hidden */ });

  var RANK = { strong: 1, aggressive: 2, offensive: 3, threat: 4 };
  // Support chats: how many are waiting for someone. The chats themselves have their own page.
  call('/api/admin/support').then(function (res) {
    if (!res.ok) { $('spstate').textContent = res.data.error === 'bot_outdated' ? 'Bot needs updating' : 'Not available'; return; }
    var n = Number(res.data.waiting) || 0;
    $('spwait').textContent = String(n);
    $('spwait').className = 'jrn' + (n ? '' : ' zero');
    $('spwait').setAttribute('aria-label', n === 1 ? '1 waiting' : n + ' waiting');
    $('spstate').textContent = n ? n + ' waiting' : 'Nobody waiting';
    // Chats where someone used strong, aggressive or offensive language: an alert at the top of the page.
    var f = Number(res.data.flagged) || 0, alert = $('flagalert');
    if (alert) {
      alert.hidden = !f;
      if (f) {
        var worst = (res.data.tickets || []).filter(function (t) { return t.flag && !t.flag.reviewed; })
          .map(function (t) { return t.flag; }).sort(function (a, b) { return RANK[b.level] - RANK[a.level]; })[0];
        $('flagalerth').textContent = f === 1 ? '1 support chat needs a look' : f + ' support chats need a look';
        $('flagalertt').textContent = worst ? worst.label + ': ' + worst.reason : 'Someone used strong, aggressive or offensive language.';
        alert.className = 'flagalert lvl-' + (worst ? worst.level : 'aggressive');
        $('spstate').textContent = f + ' flagged' + (n ? ' • ' + n + ' waiting' : '');
      }
    }
  }, function () { $('spstate').textContent = 'Not available'; });

  var resizeTimer = null;
  root.addEventListener('resize', function () {
    root.clearTimeout(resizeTimer);
    resizeTimer = root.setTimeout(function () { if (state) { drawChart(); } }, 150);
  });

  load();
})(window);

/* ---------- website accounts ---------- */
(function () {
  'use strict';
  var doc = document;
  var find = doc.getElementById('accfind'), go = doc.getElementById('accgo'), list = doc.getElementById('acclist'), state = doc.getElementById('accstate');
  if (!find) return;
  function el(tag, cls, text) { var n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function day(t) { return t ? new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : 'never'; }
  function call(path, body) {
    var o = { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } };
    if (body) { o.method = 'POST'; o.headers['content-type'] = 'application/json'; o.body = JSON.stringify(body); }
    return fetch(path, o).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d || {} }; }); });
  }
  // Ban an account: a reason and how long. Banned accounts can't sign in, are signed out everywhere and get an email.
  function banBox(a, days, after) {
    var box = el('div', 'acban');
    if (a.ban) {
      box.append(el('p', 'fhelp', '🔨 Banned ' + (a.ban.until ? 'until ' + new Date(a.ban.until).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'for good') +
        (a.ban.by ? ' by ' + a.ban.by : '') + (a.ban.reason ? '. Reason: ' + a.ban.reason : '.')));
      var un = el('button', 'mini', 'Lift the ban'); un.type = 'button';
      un.addEventListener('click', function () {
        if (!confirm('Lift the ban on @' + a.username + '?')) return;
        call('/api/admin/accounts/act', { id: a.id, action: 'unban' }).then(function (res) { if (res.ok) after(); else state.textContent = 'That didn\'t work'; });
      });
      box.append(un);
      return box;
    }
    var det = el('details', 'fset');
    det.append(el('summary', null, '🔨 Ban this account'));
    det.append(window.BEVBan.form({ target: { id: a.id }, name: '@' + a.username, emailed: !!a.email, onDone: function () { window.setTimeout(after, 1200); } }));
    box.append(det);
    return box;
  }
  var WORDS = { disable: 'Switch off', enable: 'Switch on', signout: 'Sign out everywhere', clear_profile: 'Clear profile', clear_avatar: 'Remove picture', clear_banner: 'Remove banner' };
  function load() {
    state.textContent = 'Loading…';
    call('/api/admin/accounts?q=' + encodeURIComponent(find.value.trim())).then(function (r) {
      if (!r.ok) { state.textContent = r.data.error === 'no_permission' ? 'Hidden for you' : 'Couldn\'t load'; return; }
      state.textContent = r.data.total.toLocaleString() + ' account' + (r.data.total === 1 ? '' : 's');
      list.replaceChildren();
      if (!r.data.accounts.length) list.append(el('li', 'acempty', 'No accounts match.'));
      r.data.accounts.forEach(function (a) {
        var li = el('li', 'acitem');
        var info = el('div');
        var top = el('b');
        var link = el('a', 'notr', a.display_name + ' (@' + a.username + ')'); link.href = '/u/' + a.username; link.target = '_blank';
        top.append(link);
        if (a.disabled) top.append(el('span', 'acpill no', 'Switched off'));
        if (a.ban) top.append(el('span', 'acpill no', '🔨 Banned ' + (a.ban.until ? 'until ' + day(a.ban.until) : 'for good')));
        info.append(top, el('span', 'acsub', [a.email + (a.email_verified ? ' ✓' : ''), a.discord ? 'Discord @' + (a.discord.username || a.discord.id) : 'no Discord',
          'made ' + day(a.created), 'last sign-in ' + day(a.last_login), a.two_step ? 'two-step on' : '', a.public ? 'public' : 'private'].filter(Boolean).join(' • ')));
        li.append(info);
        var acts = el('div', 'acrow');
        (a.disabled ? ['enable'] : ['disable', 'signout', 'clear_profile', 'clear_avatar', 'clear_banner']).forEach(function (k) {
          var b = el('button', 'mini' + (k === 'disable' ? ' danger' : ''), WORDS[k]); b.type = 'button';
          b.addEventListener('click', function () {
            if (!confirm(WORDS[k] + ' for @' + a.username + '?')) return;
            call('/api/admin/accounts/act', { id: a.id, action: k }).then(function (res) {
              if (!res.ok) { state.textContent = res.data.error === 'need_main_admin' ? 'Only main admins can do that' : 'That didn\'t work'; return; }
              load();
            });
          });
          acts.append(b);
        });
        li.append(acts);
        li.append(banBox(a, r.data.ban_days || [1, 3, 7, 30, 90, 365, 0], load));
        // Badges the BEV team gives by hand
        var give = el('div', 'acrow');
        var have = a.granted || [];
        (r.data.grantable || []).forEach(function (bd) {
          var on = have.indexOf(bd.key) >= 0;
          var b = el('button', 'mini' + (on ? ' on' : ''), bd.icon + ' ' + bd.name + (on ? ' ✓' : ''));
          b.type = 'button';
          b.title = on ? 'Take this badge away' : 'Give this badge';
          b.setAttribute('aria-pressed', String(on));
          b.addEventListener('click', function () {
            b.disabled = true;
            call('/api/admin/accounts/act', { id: a.id, action: on ? 'revoke_badge' : 'grant_badge', badge: bd.key }).then(function (res) {
              b.disabled = false;
              if (!res.ok) { state.textContent = res.data.error === 'need_main_admin' ? 'Only main admins can do that' : 'That didn\'t work'; return; }
              a.granted = res.data.granted; on = a.granted.indexOf(bd.key) >= 0;
              b.textContent = bd.icon + ' ' + bd.name + (on ? ' ✓' : ''); b.setAttribute('aria-pressed', String(on));
              b.classList.toggle('on', on);
            });
          });
          give.append(b);
        });
        if ((r.data.grantable || []).length) {
          var det = el('details', 'fset accbadges');
          det.append(el('summary', null, 'Badges' + (have.length ? ' (' + have.length + ' given)' : '')), give);
          li.append(det);
        }
        list.append(li);
      });
    });
  }
  go.addEventListener('click', load);
  find.addEventListener('keydown', function (e) { if (e.key === 'Enter') load(); });
  var once = false;
  var io = 'IntersectionObserver' in window ? new IntersectionObserver(function (es) { if (!once && es.some(function (x) { return x.isIntersecting; })) { once = true; load(); } }) : null;
  if (io) io.observe(doc.getElementById('accounts')); else load();
})();
