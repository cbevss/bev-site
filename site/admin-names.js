/* Name cleanup: lists members with obvious bot-looking names in a server you're an admin in, and gives the ticked ones a
 * random nickname. Everything goes through this site's backend (/api/admin/names). The bot decides who counts, checks you're
 * an admin there, and only renames members it listed itself.
 */
(function (root) {
  'use strict';
  var doc = root.document;
  var ERRORS = {
    signed_out: 'You were signed out. Sign in again to keep going.',
    forbidden: 'Only site admins can use this.',
    bot_outdated: 'The bot needs updating before this works.',
    maintenance: 'The website is in maintenance. Try again later.',
    network: 'The BEV site could not be reached. Check your connection and try again.'
  };
  var state = { servers: [], found: [], busy: false };

  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) {
    var n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function request(body) {
    return root.fetch('/api/admin/names', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
      headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(function (res) {
      return res.json().then(function (d) { return d; }, function () { return {}; }).then(function (d) { return { status: res.status, data: d || {} }; });
    }, function () { return { status: 0, data: { error: 'network' } }; });
  }
  function errorText(r) { return r.data.message || ERRORS[r.data.error] || "The bot didn't answer. It may be restarting. Try again in a minute."; }
  function note(text, bad) {
    var n = $('ncnote');
    n.hidden = !text; n.textContent = text || ''; n.classList.toggle('no', !!bad);
  }
  function busy(on) {
    state.busy = on;
    ['ncscan', 'ncgo', 'ncundo', 'ncall', 'ncnone'].forEach(function (id) { $(id).disabled = on; });
    $('ncserver').disabled = on;
  }
  function server() { return $('ncserver').value; }
  function plural(n, word) { return n + ' ' + word + (n === 1 ? '' : 's'); }

  function showUndo(count) {
    $('ncundobox').hidden = !count;
    $('ncundotext').textContent = 'BEV remembers ' + plural(count, 'name') + " it changed in this server. Putting them back skips anyone who has changed their name again since.";
  }

  function ticked() {
    return Array.prototype.map.call(doc.querySelectorAll('#nclist input:checked'), function (box) { return box.value; });
  }
  function count() { $('ncgo').textContent = 'Change the ' + plural(ticked().length, 'ticked name'); }

  function drawFound(data) {
    state.found = data.found || [];
    $('ncfound').hidden = false; $('ncdone').hidden = true; $('ncprog').textContent = '';
    $('ncsummary').textContent = state.found.length
      ? 'BEV checked ' + plural(data.checked, 'member') + ' and found ' + plural(data.total, 'bot-looking name') + '. Untick anyone who should keep theirs.'
      : 'BEV checked ' + plural(data.checked, 'member') + ' and found no bot-looking names.';
    var rows = state.found.map(function (m) {
      var li = el('li'), box = el('input'), who = el('span');
      box.type = 'checkbox'; box.checked = true; box.value = m.id; box.id = 'ncm' + m.id;
      box.addEventListener('change', count);
      var label = el('label'); label.htmlFor = box.id; label.append(el('b', null, m.name));
      who.append(label, el('small', null, '@' + m.user + (m.joined ? ' • joined ' + new Date(m.joined * 1000).toLocaleDateString('en-GB', { dateStyle: 'medium' }) : '')));
      li.setAttribute('data-find', (m.name + ' ' + m.user).toLowerCase());
      li.append(box, who, el('span', 'why', m.why));
      return li;
    });
    $('nclist').replaceChildren.apply($('nclist'), rows);
    $('ncgo').hidden = !rows.length;
    showUndo(data.undo || 0);
    count();
  }

  function scan() {
    if (state.busy || !server()) return;
    busy(true); note('Looking through the members…');
    request({ action: 'preview', guild: server() }).then(function (r) {
      busy(false);
      if (r.status !== 200) { note(errorText(r), true); return; }
      note('');
      drawFound(r.data);
    });
  }

  // Renames in small batches so the bot can answer quickly, showing progress as it goes.
  function apply() {
    var ids = ticked();
    if (state.busy || !ids.length) return;
    if (!root.confirm('Give ' + plural(ids.length, 'member') + ' a random nickname? You can undo it afterwards.')) return;
    var total = ids.length, results = [], guild = server();
    busy(true);
    (function next() {
      if (!ids.length) return finish();
      $('ncprog').textContent = 'Changed ' + results.filter(function (d) { return d.ok; }).length + ' of ' + total + '…';
      request({ action: 'apply', guild: guild, ids: ids.splice(0, 20) }).then(function (r) {
        if (r.status !== 200) { note(errorText(r), true); return finish(); }
        results = results.concat(r.data.done || []);
        next();
      });
    })();
    function finish() {
      busy(false);
      var good = results.filter(function (d) { return d.ok; });
      $('ncprog').textContent = 'Done: changed ' + good.length + ' of ' + total + '.';
      $('ncdone').hidden = !results.length;
      $('ncresults').replaceChildren.apply($('ncresults'), results.map(function (d) {
        var li = el('li'), who = el('span');
        who.append(el('b', null, d.old));
        li.append(el('span', null, d.ok ? '✅' : '❌'), who, d.ok ? el('span', 'new', d.new) : el('span', 'bad', d.error || "Couldn't change it"));
        return li;
      }));
      request({ action: 'preview', guild: guild }).then(function (r) { if (r.status === 200) drawFound(r.data); $('ncdone').hidden = !results.length; });
    }
  }

  function undo() {
    if (state.busy || !server()) return;
    if (!root.confirm('Put back the names BEV changed in this server?')) return;
    var guild = server(), back = 0;
    busy(true);
    (function next() {
      request({ action: 'undo', guild: guild }).then(function (r) {
        if (r.status !== 200) { busy(false); note(errorText(r), true); return; }
        back += r.data.back || 0;
        if (r.data.left > 0) { note('Putting names back… ' + back + ' so far.'); return next(); }
        busy(false);
        note('Put ' + plural(back, 'name') + ' back.');
        showUndo(0); $('ncfound').hidden = true; $('ncdone').hidden = true;
      });
    })();
  }

  function start() {
    request({ action: 'servers' }).then(function (r) {
      $('ncbusy').hidden = true;
      if (r.status !== 200) { $('ncerr').hidden = false; $('ncerrmsg').textContent = errorText(r); return; }
      state.servers = r.data.servers || [];
      $('ncbox').hidden = false;
      if (!state.servers.length) { note("BEV isn't in any server where your Discord account is an admin.", true); $('ncscan').disabled = true; return; }
      $('ncserver').replaceChildren.apply($('ncserver'), state.servers.map(function (g) {
        var o = el('option', null, g.name + '  (' + plural(g.members, 'member') + ')' + (g.ready ? '' : '  • BEV needs Manage Nicknames'));
        o.value = g.id; o.disabled = !g.ready; return o;
      }));
      function picked() {
        var g = state.servers.filter(function (x) { return x.id === server(); })[0];
        $('ncfound').hidden = true; $('ncdone').hidden = true; note('');
        showUndo(g ? g.undo : 0);
      }
      $('ncserver').addEventListener('change', picked);
      picked();
    });
    $('ncscan').addEventListener('click', scan);
    $('ncgo').addEventListener('click', apply);
    $('ncundo').addEventListener('click', undo);
    $('ncall').addEventListener('click', function () { doc.querySelectorAll('#nclist li:not([hidden]) input').forEach(function (b) { b.checked = true; }); count(); });
    $('ncnone').addEventListener('click', function () { doc.querySelectorAll('#nclist li:not([hidden]) input').forEach(function (b) { b.checked = false; }); count(); });
    $('ncfind').addEventListener('input', function () {
      var q = this.value.trim().toLowerCase();
      doc.querySelectorAll('#nclist li').forEach(function (li) { li.hidden = !!q && li.getAttribute('data-find').indexOf(q) < 0; });
    });
  }
  if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', start); else start();
})(window);
