/* Keys: payments to check, the keys, who may see this, and a log of who did what.
 * Everything comes from this site's own backend (/api/admin/keys). The bot decides who may see or do anything, by their
 * Discord ID, so this page only hides what wouldn't work anyway. Full keys never reach the website: BEV DMs them.
 */
(function (root) {
  'use strict';
  var doc = root.document;
  var ERRORS = {
    signed_out: 'You were signed out. Sign in again to keep going.',
    not_found: "You can't use this any more.",
    bot_outdated: 'The bot needs updating before this works.',
    maintenance: 'The website is in maintenance. Try again later.',
    network: 'The BEV site could not be reached. Check your connection and try again.'
  };
  var STATES = { unused: ['Not used yet', ''], used: ['On', 'good'], disabled: ['Disabled', 'bad'], ended: ['Ran out', 'warn'] };
  var ORDERS = { pending: ['To check', 'warn'], approved: ['Approved, key not sent', 'good'], sending: ['Sending', ''], sent: ['Key sent', 'good'], denied: ['Denied', 'bad'] };
  var state = { data: null, tab: null, busy: false, openTrails: {} };

  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function stamp(seconds) { return new Date(seconds * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'medium' }); }
  function day(seconds) { return new Date(seconds * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }); }

  function request(body) {
    var opts = { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } };
    if (body) { opts.method = 'POST'; opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return root.fetch('/api/admin/keys', opts).then(function (res) {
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
    var li = row(o.user_name, o.user_id, ORDERS[o.status], [{ cls: 'lknote', text: (o.ref ? o.ref + ' • ' : '') + o.note },
      'Made ' + stamp(o.created) + (o.decided_by ? ' • ' + (o.status === 'denied' ? 'closed' : 'approved') + ' by ' + o.decided_by : ''),
      o.paypal_order ? 'PayPal order ' + o.paypal_order + (o.paypal_capture ? ' • payment ' + o.paypal_capture : '') + (o.amount ? ' • ' + o.amount + ' ' + o.currency : '') +
        (o.paid_at ? ' • paid ' + stamp(o.paid_at) : ' • not paid') : ''], buttons);
    if (o.trail && o.trail.length) {
      var open = !!state.openTrails[o.id], more = el('button', 'mini ghost', (open ? 'Hide' : 'Show') + ' every step (' + o.trail.length + ')');
      more.type = 'button';
      more.addEventListener('click', function () { state.openTrails[o.id] = !open; draw(); });
      (li.querySelector('.lkbtns') || li.appendChild(el('div', 'lkbtns'))).append(more);
      if (open) {
        var list = el('ol', 'lktrail');
        o.trail.forEach(function (t) {
          var item = el('li'), what = el('span');
          what.append(el('b', null, t.kind), t.actor ? ' (' + t.actor + ')' : '');
          Object.keys(t.detail || {}).forEach(function (k) { what.append(el('br'), k.replace(/_/g, ' ') + ': ', el('code', null, String(t.detail[k]))); });
          item.append(el('span', null, stamp(t.at)), what);
          list.append(item);
        });
        li.append(list);
      }
    }
    return li;
  }
  function keyRow(k) {
    var can = state.data.can, on = k.state === 'used' || k.state === 'unused', buttons = [];
    if (can.manage && k.used_at) buttons.push(button('Reset PC', { action: 'reset', id: k.id }, '', 'Let ' + k.name + "'s key be used on a new PC? It stops working on the current one."));
    if (can.grant && on) buttons.push(button('Send a new key', { action: 'replace', id: k.id }, '', 'Send ' + k.name + ' a new key? The one they have now stops working.'));
    if (can.manage) buttons.push(k.state === 'disabled' ? button('Turn back on', { action: 'enable', id: k.id }, 'go') : button('Disable', { action: 'disable', id: k.id }, 'danger'));
    if (can.owner) {
      // Two warnings before a key is gone for good: what deleting does, then exactly whose key it is.
      var del = el('button', 'mini danger', 'Delete');
      del.type = 'button';
      del.disabled = state.busy;
      del.addEventListener('click', function () {
        if (!root.confirm('Delete this key for good?\n\nIt stops working straight away and can\'t be brought back. To switch a key off for a while, use Disable instead.')) return;
        if (!root.confirm('You are deleting the key that belongs to:\n\n' + k.name + '  (Discord ID ' + k.user_id + ')\nKey ending ' + k.tail + '\n\nDelete ' + k.name + "'s key?")) return;
        act({ action: 'delete', id: k.id, user: k.user_id });
      });
      buttons.push(del);
    }
    return row(k.name, '…' + k.tail, STATES[k.state], ['Sent ' + day(k.created) + ' by ' + k.by + (k.ends ? ' • runs out ' + day(k.ends) : ''),
      k.used_at ? 'On a PC since ' + day(k.used_at) + (k.seen ? ' • last checked in ' + day(k.seen) + ' with version ' + k.version : '') : '',
      k.resets ? 'Reset ' + k.resets + (k.resets === 1 ? ' time' : ' times') : ''], buttons);
  }
  function personRow(m) {
    var can = [m.grant ? 'approve payments and send keys' : '', m.manage ? 'reset and disable keys' : ''].filter(Boolean).join(', and ');
    return row(m.name, m.user_id, null, [can ? 'Can ' + can + '.' : 'Can only look.'], [button('Remove', { action: 'manager', user: m.user_id, see: false, grant: false, manage: false }, 'danger', 'Hide this page from ' + m.name + '?')]);
  }

  function ownerRow(o) { return row(o.name, o.user_id, ['Owner', 'good'], ['Always sees everything here.']); }

  function draw() {
    var d = state.data, t = state.tab, can = d.can;
    var shown = { orders: can.grant, keys: true, give: can.grant, shop: can.owner, people: can.owner, log: true };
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
    $('lkshop').hidden = t !== 'shop';
    if (t === 'shop') drawShop();
    doc.querySelectorAll('.lkform button').forEach(function (b) { b.disabled = state.busy; });
    var rows = [], empty = '';
    if (t === 'orders') { rows = d.orders.map(orderRow); empty = 'No payments yet. They show up here when someone presses "I\'ve paid" in Discord.'; }
    if (t === 'keys') {
      var q = $('lkfind').value.trim().replace(/^@/, '').toLowerCase();
      rows = d.licenses.filter(function (k) { return !q || k.name.toLowerCase().indexOf(q) >= 0 || k.user_id === q || k.tail.toLowerCase().indexOf(q) >= 0; }).map(keyRow);
      empty = q ? 'No key matches that.' : 'No keys yet.';
    }
    if (t === 'people') { rows = (d.owners || []).map(ownerRow).concat(d.managers.map(personRow)); empty = 'Nobody but you can see this.'; }
    if (t === 'log') { rows = d.log.map(function (x) { return row(x.what, null, null, [x.actor + ' • ' + day(x.at)]); }); empty = 'Nothing yet.'; }
    $('lklist').replaceChildren.apply($('lklist'), rows);
    $('lkempty').hidden = rows.length > 0 || !empty;
    $('lkempty').textContent = empty;
  }

  /* ----- the buy message: its wording is the owner's, set here ----- */
  var DEFAULT_AFTER = 'Pick how you want to pay below. BEV opens a private ticket for you.';
  function methodRow(m) {
    var auto = !!(m && m.kind === 'paypal'), box = el('div', 'lkmethod' + (auto ? ' auto' : ''));
    box.setAttribute('data-kind', auto ? 'paypal' : 'ticket');
    var name = el('input', 'field'); name.maxLength = 40; name.placeholder = 'PayPal'; name.value = (m && m.name) || ''; name.setAttribute('aria-label', 'Way to pay');
    var details = el('input', 'field'); details.maxLength = 200; details.placeholder = 'Where to send it (only shown in their ticket)'; details.value = (m && m.details) || ''; details.setAttribute('aria-label', 'Details');
    var del = el('button', 'mini ghost', 'Remove'); del.type = 'button';
    del.addEventListener('click', function () { box.remove(); preview(); });
    if (auto) { details.hidden = true; box.append(name, details, el('span', 'lkauto', 'Automatic: no ticket, key sent when paid'), del); } else box.append(name, details, del);
    return box;
  }
  function shopNow() {
    var methods = [];
    doc.querySelectorAll('#lksmethods .lkmethod').forEach(function (b) {
      var f = b.querySelectorAll('input');
      if (f[0].value.trim()) methods.push({ name: f[0].value.trim(), details: f[1].value.trim(), kind: b.getAttribute('data-kind') });
    });
    return { title: $('lkstitle').value.trim(), price: $('lksprice').value.trim(), about: $('lksabout').value.trim(), perks: $('lksperks').value.trim(),
      after: $('lksafter').value.trim(), amount: $('lksamount').value.trim(), currency: $('lkscurrency').value, methods: methods };
  }
  function preview() {
    var s = shopNow(), box = $('lkspreview'), parts = [];
    parts.push(el('h3', null, (s.title || 'Breach Plus') + (s.price ? '  •  ' + s.price : '')));
    if (s.about) parts.push(el('p', null, s.about));
    var perks = s.perks.split('\n').map(function (l) { return l.replace(/^[\s•*-]+/, '').trim(); }).filter(Boolean);
    if (perks.length) parts.push(el('p', null, perks.map(function (l) { return '• ' + l; }).join('\n')));
    parts.push(el('small', null, s.after || DEFAULT_AFTER));
    box.replaceChildren.apply(box, parts);
    var pp = state.data.paypal || {}, usesPaypal = s.methods.some(function (m) { return m.kind === 'paypal'; });
    $('lkspp').hidden = !usesPaypal;
    $('lkspphook').textContent = pp.webhook || '';
    $('lksppstate').textContent = !pp.ready ? "PayPal isn't connected yet: add PAYPAL_CLIENT_ID, PAYPAL_SECRET and PAYPAL_WEBHOOK_ID to the bot on Render. Until then this option tells buyers to pick another."
      : (pp.live ? 'PayPal is connected, taking real payments.' : 'PayPal is connected in sandbox (test) mode: no real money moves. Set PAYPAL_MODE=live on Render when ready.');
    var menu = $('lkspmenu'), opts = s.methods.map(function (m) { return el('span', null, m.name); });
    menu.replaceChildren.apply(menu, opts.length ? opts : [el('span', 'none', 'Add a way to pay')]);
  }
  function fillShop() {
    var s = state.data.shop || {};
    $('lkstitle').value = s.title || ''; $('lksprice').value = s.price || ''; $('lksabout').value = s.about || '';
    $('lksperks').value = s.perks || ''; $('lksafter').value = s.after || '';
    $('lksamount').value = s.amount || ''; $('lkscurrency').value = s.currency || 'GBP';
    var rows = (s.methods || []).map(methodRow);
    if (!rows.length) rows = [methodRow()];
    $('lksmethods').replaceChildren.apply($('lksmethods'), rows);
    var sel = $('lkschannel'), opts = (state.data.channels || []).map(function (c) {
      var o = el('option', null, c.name + '  (' + c.server + ')'); o.value = c.id; return o;
    });
    sel.replaceChildren.apply(sel, opts);
    if (s.channel_id) sel.value = s.channel_id;
    state.shopFilled = true;
  }
  function drawShop() {
    if (!state.shopFilled) fillShop();            // never over what's being typed when the page refreshes itself
    var s = state.data.shop || {}, where = (state.data.channels || []).filter(function (c) { return c.id === s.channel_id; })[0];
    $('lksposted').hidden = !(s.message_id && where);
    if (where) $('lksposted').textContent = 'Posted in ' + where.name + '. Saving updates that message.';
    $('lkspost').textContent = s.message_id && where ? 'Post again' : 'Post in Discord';
    preview();
  }

  function only(which) { ['lkbusy', 'lkerr', 'lkbox'].forEach(function (id) { $(id).hidden = id !== which; }); }
  function load(quiet) {
    return request().then(function (r) {
      if (r.status === 401) { root.location.assign('/login?back=/admin-keys'); return; }
      var ok = r.status === 200 && r.data.can;
      if (!ok) {
        if (quiet && r.status !== 404) return;
        $('lkerrmsg').textContent = errorText(r);
        only('lkerr');
        return;
      }
      if (state.busy) return;
      state.data = r.data;
      if (r.data.name) { $('lktitle').textContent = r.data.name + ' keys'; doc.title = 'BEV | ' + r.data.name + ' keys'; }
      only('lkbox');
      draw();
    });
  }

  function boot() {
    doc.querySelectorAll('#lktabs button').forEach(function (b) {
      b.addEventListener('click', function () { state.tab = b.getAttribute('data-t'); note(''); draw(); });
    });
    $('lkfind').addEventListener('input', draw);
    $('lkshop').addEventListener('input', preview);
    $('lksadd').addEventListener('click', function () {
      if (doc.querySelectorAll('#lksmethods .lkmethod').length < 8) { $('lksmethods').append(methodRow()); }
    });
    $('lkspaypal').addEventListener('click', function () {
      if (doc.querySelectorAll('#lksmethods .lkmethod').length >= 8 || doc.querySelector('#lksmethods .lkmethod.auto')) return;
      $('lksmethods').prepend(methodRow({ name: 'PayPal', details: '', kind: 'paypal' }));
      preview();
    });
    $('lksrewarble').addEventListener('click', function () {
      if (doc.querySelectorAll('#lksmethods .lkmethod').length >= 8) return;
      var price = $('lksprice').value.trim();
      $('lksmethods').append(methodRow({ name: 'Rewarble gift card', details: 'Buy a Rewarble Super voucher (Global, GBP)' + (price ? ' worth ' + price : '') +
        ' and post its 16-digit code in this ticket. Only post it here, never anywhere else.' }));
      preview();
    });
    $('lkshop').addEventListener('submit', function (e) {
      e.preventDefault();
      act({ action: 'shop_save', shop: shopNow() });
    });
    $('lkspost').addEventListener('click', function () {
      var channel = $('lkschannel').value;
      if (!channel) { note('BEV has no channel it can post in. Check its permissions in your server.', true); return; }
      act({ action: 'shop_save', shop: shopNow() }, function () { act({ action: 'shop_post', channel: channel }); });
    });

    $('lkgive').addEventListener('submit', function (e) {
      e.preventDefault();
      act({ action: 'grant', user: $('lkgiveuser').value.trim(), days: $('lkgivedays').value.trim() }, function () { $('lkgive').reset(); });
    });
    $('lkallow').addEventListener('submit', function (e) {
      e.preventDefault();
      act({ action: 'manager', user: $('lkallowuser').value.trim(), see: true, grant: $('lkallowgrant').checked, manage: $('lkallowmanage').checked }, function () { $('lkallow').reset(); });
    });
    load(false);
    // Only site admins have an admin panel to go back to.
    root.fetch('/api/me', { credentials: 'same-origin' }).then(function (r) { return r.json(); }).then(function (d) { $('lkback').hidden = !d.admin; }, function () {});
    root.setInterval(function () { if (!state.busy && !doc.hidden && state.data) load(true); }, 30000);
  }

  if (doc && $('lkbox')) boot();
})(window);
