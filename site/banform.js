/*
 * The ban form on the admin pages (Website accounts and Support chats): a reason, how long, and a two-step Ban button.
 * BEVBan.form({ target, name, reason, onDone }) returns the form. `target` is { id } or { discord_id }.
 */
(function (root) {
  'use strict';
  var doc = root.document;
  var LENGTHS = [[1, '1 day'], [3, '3 days'], [7, '7 days'], [30, '30 days'], [90, '90 days'], [365, '1 year'], [0, 'For good']];
  var ERRORS = {
    no_account_for_discord: 'Their Discord isn’t linked to a BEV account, so there’s no account to ban.',
    not_yourself: 'You can’t ban yourself.',
    not_main_admin: 'Main admins can’t be banned.',
    need_main_admin: 'Only main admins can ban accounts.',
    bad_request: 'Something was missing. Try again.',
  };
  var seq = 0;

  function el(tag, cls, text) { var n = doc.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }

  function form(opts) {
    var id = 'ban' + (++seq);
    var box = el('div', 'banform');

    var why = el('div', 'fld');
    var label = el('label', 'flabel', 'Reason');
    label.htmlFor = id + 'r';
    var input = el('input', 'field');
    input.id = id + 'r';
    input.type = 'text';
    input.maxLength = 300;
    input.autocomplete = 'off';
    input.value = opts.reason || '';
    input.placeholder = 'For example: abusive language in a support chat';
    var help = el('p', 'help', 'They see this when they try to sign in, and in the email BEV sends them.');
    help.id = id + 'rh';
    input.setAttribute('aria-describedby', help.id);
    why.append(label, input, help);

    var len = el('div', 'fld');
    var lenLabel = el('span', 'flabel', 'How long');
    lenLabel.id = id + 'l';
    var seg = el('div', 'seg banlen');
    seg.setAttribute('role', 'radiogroup');
    seg.setAttribute('aria-labelledby', lenLabel.id);
    var days = 7;
    var buttons = LENGTHS.map(function (L) {
      var b = el('button', null, L[1]);
      b.type = 'button';
      b.setAttribute('role', 'radio');
      b.dataset.days = String(L[0]);
      b.addEventListener('click', function () { pick(L[0]); });
      seg.append(b);
      return b;
    });
    function pick(d, focus) {
      days = d;
      buttons.forEach(function (b) {
        var on = Number(b.dataset.days) === d;
        b.setAttribute('aria-checked', String(on));
        b.setAttribute('aria-pressed', String(on));
        b.tabIndex = on ? 0 : -1;
        if (on && focus) b.focus();
      });
      reset();
    }
    // Arrow keys move between the lengths, like any radio group.
    seg.addEventListener('keydown', function (e) {
      var i = LENGTHS.findIndex(function (L) { return L[0] === days; });
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); pick(LENGTHS[(i + 1) % LENGTHS.length][0], true); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); pick(LENGTHS[(i - 1 + LENGTHS.length) % LENGTHS.length][0], true); }
    });
    len.append(lenLabel, seg);

    var row = el('div', 'row banrow');
    var go = el('button', 'act stop', '🔨 Ban ' + (opts.name || 'this account'));
    go.type = 'button';
    var cancel = el('button', 'act', 'Cancel');
    cancel.type = 'button';
    cancel.hidden = true;
    var out = el('p', 'fnote');
    out.setAttribute('role', 'status');
    out.hidden = true;
    row.append(go, cancel);

    var armed = false;
    function lengthText() { var L = LENGTHS.find(function (x) { return x[0] === days; }); return days ? 'for ' + L[1] : 'for good'; }
    function reset() {
      armed = false;
      go.textContent = '🔨 Ban ' + (opts.name || 'this account');
      cancel.hidden = true;
    }
    cancel.addEventListener('click', function () { reset(); go.focus(); });
    input.addEventListener('input', reset);
    go.addEventListener('click', function () {
      // First press asks; second press bans.
      if (!armed) {
        armed = true;
        go.textContent = 'Yes, ban ' + lengthText();
        cancel.hidden = false;
        out.hidden = false;
        out.className = 'fnote';
        out.textContent = 'They’ll be signed out everywhere and can’t sign in ' + (days ? 'until it ends' : 'again') + '. Press again to confirm.';
        return;
      }
      go.disabled = true;
      cancel.hidden = true;
      var body = Object.assign({ action: 'ban', days: days, reason: input.value.trim() }, opts.target);
      root.fetch('/api/admin/accounts/act', {
        method: 'POST', credentials: 'same-origin', cache: 'no-store',
        headers: { accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body),
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, data: d || {} }; });
      }, function () { return { ok: false, data: { error: 'network' } }; }).then(function (r) {
        go.disabled = false;
        reset();
        out.hidden = false;
        if (r.ok) {
          out.className = 'fnote ok';
          out.textContent = '✅ Banned ' + lengthText() + '. They’ve been signed out' + (opts.emailed === false ? '.' : ' and emailed (if their email is confirmed).');
          if (opts.onDone) opts.onDone();
        } else {
          out.className = 'fnote no';
          out.textContent = ERRORS[r.data.error] || (r.data.error === 'network' ? 'The site couldn’t be reached. Try again.' : 'That didn’t work. Try again.');
        }
      });
    });

    box.append(why, len, row, out);
    pick(7);
    return box;
  }

  root.BEVBan = { form: form };
})(window);
