/* Padloom bugs: where BEV posts the bug reports sent from the Padloom app, who it pings and what each post shows.
 * Everything goes through this site's backend (/api/admin/padloom). The bot decides who may use it, by their Discord ID, and
 * checks every choice again, so this page only hides what wouldn't work anyway.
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
  var state = { data: null, busy: false, on: false };

  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function request(body) {
    var opts = { credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } };
    if (body) { opts.method = 'POST'; opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return root.fetch('/api/admin/padloom', opts).then(function (res) {
      return res.json().then(function (d) { return d; }, function () { return {}; }).then(function (d) { return { status: res.status, data: d || {} }; });
    }, function () { return { status: 0, data: { error: 'network' } }; });
  }
  function errorText(r) { return r.data.message || ERRORS[r.data.error] || "The bot didn't answer. It may be restarting. Try again in a minute."; }
  function note(text, bad) {
    var n = $('plnote');
    n.hidden = !text; n.textContent = text || ''; n.className = 'fnote ' + (bad ? 'no' : 'ok');
  }

  function channel() { return state.data.channels.filter(function (c) { return c.id === $('plchannel').value; })[0]; }
  function kindBoxes() { return Array.prototype.slice.call(doc.querySelectorAll('#plkinds input')); }
  function choices() {
    return { on: state.on, channel: $('plchannel').value, role: $('plrole').value,
      kinds: kindBoxes().filter(function (b) { return b.checked; }).map(function (b) { return b.value; }),
      picture: $('plpicture').checked, details: $('pldetails').checked, contact: $('plcontact').checked };
  }

  // The roles are the chosen channel's server's, keeping the one that was picked when it's there too.
  function drawRoles(keep) {
    var c = channel(), none = el('option', null, "Don't ping anyone");
    none.value = '';
    var list = c ? state.data.roles.filter(function (r) { return r.guild === c.guild; }) : [];
    $('plrole').replaceChildren.apply($('plrole'), [none].concat(list.map(function (r) { var o = el('option', null, '@' + r.name); o.value = r.id; return o; })));
    $('plrole').value = list.some(function (r) { return r.id === keep; }) ? keep : '';
    $('plrole').disabled = !c;
  }

  // The switch, the notes and the preview, from what's picked right now.
  function draw() {
    var c = channel(), now = choices(), open = !!(c && c.open);
    $('plon').setAttribute('aria-checked', String(state.on));
    $('plon').querySelector('.slab').textContent = state.on ? 'On' : 'Off';
    $('plsays').textContent = state.on ? (c ? 'BEV posts new reports in #' + c.name + '.' : 'Pick a channel below.')
      : "BEV isn't posting. Reports wait for up to a week, and get posted within half an hour of you switching this on.";
    var warn = c && c.missing ? c.missing : open ? 'Everyone in the server can read #' + c.name + '. Padloom tells people their report is private, so pick a private channel. BEV leaves out how to reach them here.' : '';
    $('plopen').hidden = !warn; $('plopen').textContent = warn;
    var role = $('plrole').value ? $('plrole').selectedOptions[0].textContent : '';
    $('plpping').hidden = !role; $('plprole').textContent = role;
    $('plpcontact').hidden = !now.contact || open;
    $('plpdetails').hidden = !now.details;
    $('plppicture').hidden = !now.picture;
    ['plsave', 'pltest', 'plon'].forEach(function (id) { $(id).disabled = state.busy; });
  }

  // Fills the form from what's saved.
  function fill() {
    var d = state.data, set = d.settings, groups = {}, order = [];
    state.on = set.on;
    d.channels.forEach(function (c) { if (!groups[c.guild]) { groups[c.guild] = el('optgroup'); groups[c.guild].label = c.server; order.push(groups[c.guild]); }
      var o = el('option', null, '#' + c.name); o.value = c.id; groups[c.guild].append(o); });
    var pick = el('option', null, d.channels.length ? 'Pick a channel' : "BEV isn't in a server you own"); pick.value = '';
    $('plchannel').replaceChildren.apply($('plchannel'), [pick].concat(order));
    $('plchannel').value = d.channels.some(function (c) { return c.id === set.channel; }) ? set.channel : '';
    drawRoles(set.role);
    $('plkinds').replaceChildren.apply($('plkinds'), d.kinds.map(function (k) {
      var l = el('label', 'chk'), b = el('input'); b.type = 'checkbox'; b.value = k.key; b.checked = set.kinds.indexOf(k.key) >= 0;
      l.append(b, k.icon + ' ' + k.name);
      return l;
    }));
    $('plpicture').checked = set.picture; $('pldetails').checked = set.details; $('plcontact').checked = set.contact;
    $('plptitle').textContent = '🐛 Bug';
  }

  // What changes by itself: the reports posted, and anything in the way.
  function drawPosted() {
    var d = state.data;
    $('plproblem').hidden = !d.problem;
    if (d.problem) $('plproblem').textContent = d.problem.text + ' The report is kept and tried again until it works.';
    $('plempty').hidden = d.posted.length > 0;
    $('pllist').replaceChildren.apply($('pllist'), d.posted.map(function (r) {
      var li = el('li'), what = el('span'), link = el('a', 'mini', 'Open in Discord');
      what.append(el('b', null, r.icon + ' ' + r.name + ' #' + r.id), ' ', el('small', null, new Date(r.at * 1000).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })));
      link.href = 'https://discord.com/channels/' + r.guild + '/' + r.channel + '/' + r.message; link.target = '_blank'; link.rel = 'noopener noreferrer';
      li.append(what, link);
      return li;
    }));
  }

  function act(action, after) {
    if (state.busy) return;
    state.busy = true; note('Working on it…'); draw();
    request({ action: action, settings: choices() }).then(function (r) {
      state.busy = false;
      if (r.status === 200 && r.data.can) {
        state.data = r.data;
        if (action === 'save') fill();
        drawPosted(); draw(); note(r.data.message);
        if (after) after();
      } else { draw(); note(errorText(r), true); }
    });
  }

  function load(quiet) {
    return request().then(function (r) {
      if (r.status === 401) { root.location.assign('/login?back=/admin-padloom'); return; }
      var ok = r.status === 200 && r.data.can;
      if (quiet && (!ok || state.busy)) return;
      $('plbusy').hidden = true; $('plerr').hidden = ok; $('plbox').hidden = !ok;
      if (!ok) { $('plerrmsg').textContent = errorText(r); return; }
      state.data = r.data;
      if (!quiet) fill();                        // never over choices that aren't saved yet
      drawPosted(); draw();
    });
  }

  function start() {
    $('plon').addEventListener('click', function () { state.on = !state.on; note('Press Save changes to keep this.'); draw(); });
    $('plchannel').addEventListener('change', function () { drawRoles($('plrole').value); });
    $('plform').addEventListener('change', function () { note('Press Save changes to keep this.'); draw(); });
    $('plform').addEventListener('submit', function (e) { e.preventDefault(); act('save'); });
    $('pltest').addEventListener('click', function () { act('save', function () { act('test'); }); });
    load(false);
    root.setInterval(function () { if (!state.busy && !doc.hidden && state.data) load(true); }, 30000);
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(window);
