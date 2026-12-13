/* Breach Plus keys: payments to check, the keys, who may manage them, and a log of who did what.
 * Everything comes from this site's own backend (/api/licenses). The bot decides who may see or do anything, by their
 * Discord ID, so this page only hides what wouldn't work anyway. Full keys never reach the website: BEV DMs them.
 * On the dashboard this file only shows the link to the page, for people who can use it.
 */
(function (root) {
  'use strict';
  var doc = root.document;
  var ERRORS = {
    signed_out: 'You were signed out. Sign in again to keep going.',
    discord_relink: 'Connect your Discord account again on the account page, then come back.',
    discord_not_linked: 'Connect your Discord account on the account page first.',
    bot_outdated: 'The bot needs updating before this works.',
    maintenance: 'The website is in maintenance. Try again later.',
    network: 'The BEV site could not be reached. Check your connection and try again.'
  };
  var STATES = { unused: ['Not used yet', ''], used: ['On', 'good'], disabled: ['Disabled', 'bad'], ended: ['Ran out', 'warn'] };
  var ORDERS = { pending: ['To check', 'warn'], approved: ['Approved, key not sent', 'good'], sending: ['Sending', ''], sent: ['Key sent', 'good'], denied: ['Denied', 'bad'] };
  var state = { data: null, tab: null, busy: false };

  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function day(seconds) { return new Date(seconds * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }); }

  function request(body) {
    var opts = { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } };
    if (body) { opts.method = 'POST'; opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return root.fetch('/api/licenses', opts).then(function (res) {
      return res.json().then(function (d) { return d; }, function () { return {}; }).then(function (d) { return { status: res.status, data: d || {} }; });
    }, function () { return { status: 0, data: { error: 'network' } }; });
  }
  function errorText(r) { return r.data.message || ERRORS[r.data.error] || "The bot didn't answer. It may be restarting. Try again in a minute."; }

  function note(text, bad) {
    var n = $('lknote');
    n.hidden = !text;
    n.className = 'fnote ' + (bad ? 'no' : 'ok');
    n.textContent = text || '';
  }

  function act(body, done) {
    if (state.busy) return;
    state.busy = true;
    note('Working on it…');
    draw();
    request(body).then(function (r) {
      state.busy = false;
      if (r.status === 200 && r.data.can) { state.data = r.data; note(r.data.message); if (done) done(); } else note(errorText(r), true);
      draw();
      if (r.status !== 200) load(true);
    });
  }

  function button(label, body, cls, ask) {
    var b = el('button', 'mini' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    b.disabled = state.busy;
    b.addEventListener('click', function () { if (!ask || root.confirm(ask)) act(body); });
    return b;
  }
  function row(name, id, chip, lines, buttons) {
    var li = el('li', 'lkrow'), text = el('div'), head = el('div', 'lkname', name);
    if (id) head.append(el('code', null, id));
    if (chip) head.append(el('span', 'lkchip ' + chip[1], chip[0]));
    text.append(head);
    lines.forEach(function (l) { if (l) text.append(el('p', l.cls, l.text || l)); });
    li.append(text);
    if (buttons && buttons.length) { var box = el('div', 'lkbtns'); buttons.forEach(function (b) { box.append(b); }); li.append(box); }
    return li;
  }

  function orderRow(o) {
    var buttons = [];
    if (o.status === 'pending') buttons.push(button('Approve', { action: 'approve', id: String(o.id) }, 'go'));
    if (o.status === 'approved') buttons.push(button('Send key', { action: 'send', id: String(o.id) }, 'go'));
    if (o.status === 'pending' || o.status === 'approved') buttons.push(button('Deny', { action: 'deny', id: String(o.id) }, 'danger'));
    return row(o.user_name, o.user_id, ORDERS[o.status], [{ cls: 'lknote', text: o.note },
      'Sent ' + day(o.created) + (o.decided_by ? ' • ' + (o.status === 'denied' ? 'denied' : 'approved') + ' by ' + o.decided_by : '')], buttons);
  }
  function keyRow(k) {
    var can = state.data.can, on = k.state === 'used' || k.state === 'unused', buttons = [];
    if (can.manage && k.used_at) buttons.push(button('Reset PC', { action: 'reset', id: k.id }, '', 'Let ' + k.name + "'s key be used on a new PC? It stops working on the current one."));
    if (can.grant && on) buttons.push(button('Send a new key', { action: 'replace', id: k.id }, '', 'Send ' + k.name + ' a new key? The one they have now stops working.'));
    if (can.manage) buttons.push(k.state === 'disabled' ? button('Turn back on', { action: 'enable', id: k.id }, 'go') : button('Disable', { action: 'disable', id: k.id }, 'danger'));
    return row(k.name, '…' + k.tail, STATES[k.state], ['Sent ' + day(k.created) + ' by ' + k.by + (k.ends ? ' • runs out ' + day(k.ends) : ''),
      k.used_at ? 'On a PC since ' + day(k.used_at) + (k.seen ? ' • last checked in ' + day(k.seen) + ' with version ' + k.version : '') : '',
      k.resets ? 'Reset ' + k.resets + (k.resets === 1 ? ' time' : ' times') : ''], buttons);
  }
  function personRow(m) {
    var can = [m.grant ? 'approve payments and send keys' : '', m.manage ? 'reset and disable keys' : ''].filter(Boolean).join(', and ');
    return row(m.name, m.user_id, null, ['Can ' + can + '.'], [button('Remove', { action: 'manager', user: m.user_id, grant: false, manage: false }, 'danger')]);
  }

  function draw() {
    var d = state.data, t = state.tab, can = d.can;
    var shown = { orders: can.grant, keys: true, give: can.grant, people: can.owner, log: true };
    if (!shown[t]) t = state.tab = can.grant ? 'orders' : 'keys';
    doc.querySelectorAll('#lktabs button').forEach(function (b) {
      var key = b.getAttribute('data-t');
      b.hidden = !shown[key];
      b.setAttribute('aria-pressed', key === t ? 'true' : 'false');
      if (key === 'orders') { var n = d.orders.filter(function (o) { return o.status === 'pending'; }).length; b.textContent = 'Payments' + (n ? ' (' + n + ')' : ''); }
    });
    $('lkready').hidden = d.ready;
    $('lkfind').hidden = t !== 'keys';
    $('lkgive').hidden = t !== 'give';
    $('lkallow').hidden = t !== 'people';
    doc.querySelectorAll('.lkform button').forEach(function (b) { b.disabled = state.busy; });
    var rows = [], empty = '';
    if (t === 'orders') { rows = d.orders.map(orderRow); empty = 'No payments yet. They show up here when someone presses "I\'ve paid" in Discord.'; }
    if (t === 'keys') {
      var q = $('lkfind').value.trim().replace(/^@/, '').toLowerCase();
      rows = d.licenses.filter(function (k) { return !q || k.name.toLowerCase().indexOf(q) >= 0 || k.user_id === q || k.tail.toLowerCase().indexOf(q) >= 0; }).map(keyRow);
      empty = q ? 'No key matches that.' : 'No keys yet.';
    }
    if (t === 'people') { rows = d.managers.map(personRow); empty = 'Nobody but you can manage keys.'; }
    if (t === 'log') { rows = d.log.map(function (x) { return row(x.what, null, null, [x.actor + ' • ' + day(x.at)]); }); empty = 'Nothing yet.'; }
    $('lklist').replaceChildren.apply($('lklist'), rows);
    $('lkempty').hidden = rows.length > 0 || !empty;
    $('lkempty').textContent = empty;
  }

  function only(which) { ['lkbusy', 'lkerr', 'lkbox'].forEach(function (id) { $(id).hidden = id !== which; }); }
  function load(quiet) {
    return request().then(function (r) {
      if (r.status === 401) { root.location.assign('/login?back=/licenses'); return; }
      var ok = r.status === 200 && r.data.can && (r.data.can.grant || r.data.can.manage);
      if (!ok) {
        if (quiet && r.status !== 200) return;
        $('lkerrmsg').textContent = r.status === 200 ? "You haven't been given permission to manage Breach Plus keys. Only BEV's owner can give it." : errorText(r);
        only('lkerr');
        return;
      }
      if (state.busy) return;
      state.data = r.data;
      only('lkbox');
      draw();
    });
  }

  function boot() {
    doc.querySelectorAll('#lktabs button').forEach(function (b) {
      b.addEventListener('click', function () { state.tab = b.getAttribute('data-t'); note(''); draw(); });
    });
    $('lkfind').addEventListener('input', draw);
    $('lkgive').addEventListener('submit', function (e) {
      e.preventDefault();
      act({ action: 'grant', user: $('lkgiveuser').value.trim(), days: $('lkgivedays').value.trim() }, function () { $('lkgive').reset(); });
    });
    $('lkallow').addEventListener('submit', function (e) {
      e.preventDefault();
      if (!$('lkallowgrant').checked && !$('lkallowmanage').checked) { note('Tick what they can do.', true); return; }
      act({ action: 'manager', user: $('lkallowuser').value.trim(), grant: $('lkallowgrant').checked, manage: $('lkallowmanage').checked }, function () { $('lkallow').reset(); });
    });
    load(false);
    root.setInterval(function () { if (!state.busy && !doc.hidden && state.data) load(true); }, 30000);
  }

  if (!doc) return;
  if ($('lkbox')) boot();
  else if ($('lkopen')) {
    request().then(function (r) { $('lkopen').hidden = !(r.status === 200 && r.data.can && (r.data.can.grant || r.data.can.manage)); });
  }
})(window);
