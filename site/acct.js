/*
 * Shared by the sign-in, sign-up, account and profile pages: talking to /api/account, friendly error messages,
 * passkeys (WebAuthn) and the "confirm it's you" box for sensitive changes.
 */
(function (root) {
  'use strict';
  var doc = root.document;

  var ERRORS = {
    signed_out: 'You were signed out. Sign in again to carry on.',
    wrong_login: 'That username or email and password don’t match an account.',
    wrong_code: 'That code didn’t work. Check it and try again.',
    wrong_password: 'That password isn’t right.',
    slow_down: 'Too many tries. Wait a few minutes, then try again.',
    expired: 'That took too long. Start signing in again.',
    username_taken: 'That username is already taken. Usernames are first come, first served.',
    username_format: 'Usernames are 3 to 20 characters: letters, numbers, dots and underscores, not starting or ending with a dot or underscore.',
    username_reserved: 'That username is reserved. Pick another one.',
    username_too_soon: 'You can change your username once a week.',
    email_format: 'That doesn’t look like an email address.',
    email_taken: 'An account already uses that email address.',
    email_failed: 'The email couldn’t be sent right now. Try again in a minute.',
    email_unverified: 'Confirm your email address first.',
    email_not_ready: 'Emails aren’t set up on the website yet, so this can’t be switched on.',
    password_short: 'Use at least 10 characters for your password.',
    password_long: 'That password is too long (200 characters at most).',
    password_personal: 'Don’t use your username or email in your password.',
    password_weak: 'That password is too easy to guess.',
    password_breached: 'That password has shown up in data breaches, so it isn’t safe. Pick a different one.',
    display_name_empty: 'Your display name can’t be empty.',
    link_format: 'Links have to start with https:// and be a real web address.',
    link_expired: 'That link has expired or was already used. Ask for a new one.',
    confirm_needed: 'Confirm it’s you first.',
    confirm_username: 'Type your username exactly to confirm.',
    setup_expired: 'Setting up took too long. Start again.',
    passkey_failed: 'The passkey didn’t work. Try again, or use another way to sign in.',
    passkey_exists: 'That passkey is already on your account.',
    too_many_passkeys: 'You can have up to 10 passkeys.',
    no_passkeys: 'There are no passkeys on this account.',
    image_type: 'Use a PNG, JPEG, WebP or GIF picture.',
    image_big: 'That picture is too big even after shrinking it. Try a smaller one.',
    no_discord_avatar: 'Your Discord account doesn’t have a profile picture to import.',
    import_failed: 'Discord didn’t send the picture. Try again in a minute.',
    account_disabled: 'This account has been switched off by the BEV team. Email support@bevbotdiscord.com if you think that’s a mistake.',
    no_database: 'Accounts aren’t set up on the website yet.',
    not_configured: 'Sign-in isn’t set up on the website yet.',
    bad_origin: 'Reload the page and try again.',
    maintenance: 'The website is down for maintenance. Try again soon.',
    network: 'Couldn’t reach BEV. Check your connection and try again.',
  };

  function errorText(r) {
    var e = r && r.data && r.data.error;
    if (e === 'password_breached' && r.data.count) return 'That password has appeared in ' + Number(r.data.count).toLocaleString() + ' data breaches, so it isn’t safe. Pick a different one.';
    if (e === 'account_banned') {
      return 'This account is banned ' + (r.data.until ? 'until ' + new Date(r.data.until).toLocaleString(undefined, { dateStyle: 'long', timeStyle: 'short' }) : 'for good') + '.' +
        (r.data.reason ? ' Reason: ' + r.data.reason : '') + ' Email support@bevbotdiscord.com if you think that’s a mistake.';
    }
    if (e === 'username_too_soon' && r.data.next) return 'You can change your username again on ' + new Date(r.data.next).toLocaleDateString(undefined, { day: 'numeric', month: 'long' }) + '.';
    return ERRORS[e] || (r && r.status === 0 ? ERRORS.network : 'Something went wrong. Try again.');
  }

  function api(path, body, method) {
    var opts = { method: method || (body ? 'POST' : 'GET'), credentials: 'same-origin', cache: 'no-store', headers: { accept: 'application/json' } };
    if (body) { opts.headers['content-type'] = 'application/json'; opts.body = JSON.stringify(body); }
    return root.fetch(path, opts).then(function (res) {
      return res.json().then(function (d) { return d; }, function () { return {}; }).then(function (data) { return { status: res.status, data: data || {} }; });
    }, function () { return { status: 0, data: { error: 'network' } }; });
  }

  function $(id) { return doc.getElementById(id); }
  function el(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined && text !== null) e.textContent = text;
    return e;
  }
  function note(node, text, ok) {
    if (!node) return;
    node.hidden = !text;
    node.textContent = text || '';
    node.className = node.className.replace(/\s*\b(ok|no)\b/g, '') + (ok === true ? ' ok' : ok === false ? ' no' : '');
  }
  function busy(btn, on, text) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.dataset.label || btn.textContent; btn.textContent = text || 'Working…'; btn.disabled = true; }
    else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
  }

  /* ---------- passkeys ---------- */
  function b64uToBuf(s) {
    s = String(s).replace(/-/g, '+').replace(/_/g, '/');
    while (s.length % 4) s += '=';
    var bin = root.atob(s), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  }
  function bufToB64u(buf) {
    var bytes = new Uint8Array(buf), s = '';
    for (var i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
    return root.btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  var passkeysWork = !!(root.PublicKeyCredential && root.navigator.credentials);

  function getPasskey(options) {
    var pk = options.publicKey;
    var req = { challenge: b64uToBuf(pk.challenge), rpId: pk.rpId, timeout: pk.timeout, userVerification: pk.userVerification,
      allowCredentials: (pk.allowCredentials || []).map(function (c) { return { type: 'public-key', id: b64uToBuf(c.id), transports: c.transports }; }) };
    return root.navigator.credentials.get({ publicKey: req }).then(function (cred) {
      return { id: cred.id, clientDataJSON: bufToB64u(cred.response.clientDataJSON), authenticatorData: bufToB64u(cred.response.authenticatorData),
        signature: bufToB64u(cred.response.signature), userHandle: cred.response.userHandle ? bufToB64u(cred.response.userHandle) : null };
    });
  }
  function createPasskey(options) {
    var pk = options.publicKey;
    var req = { challenge: b64uToBuf(pk.challenge), rp: pk.rp, user: { id: b64uToBuf(pk.user.id), name: pk.user.name, displayName: pk.user.displayName },
      pubKeyCredParams: pk.pubKeyCredParams, timeout: pk.timeout, attestation: pk.attestation, authenticatorSelection: pk.authenticatorSelection,
      excludeCredentials: (pk.excludeCredentials || []).map(function (c) { return { type: 'public-key', id: b64uToBuf(c.id) }; }) };
    return root.navigator.credentials.create({ publicKey: req }).then(function (cred) {
      return { id: cred.id, clientDataJSON: bufToB64u(cred.response.clientDataJSON), attestationObject: bufToB64u(cred.response.attestationObject),
        transports: typeof cred.response.getTransports === 'function' ? cred.response.getTransports() : [] };
    });
  }
  function passkeyError(e) {
    if (e && (e.name === 'NotAllowedError' || e.name === 'AbortError')) return 'The passkey request was cancelled or timed out.';
    if (e && e.name === 'InvalidStateError') return ERRORS.passkey_exists;
    return ERRORS.passkey_failed;
  }

  /* ---------- password strength (a rough guide; BEV also checks known breached passwords) ---------- */
  function strength(pw) {
    if (!pw) return { score: 0, label: '' };
    var kinds = [/[a-z]/, /[A-Z]/, /\d/, /[^A-Za-z0-9]/].filter(function (r) { return r.test(pw); }).length;
    var score = Math.min(4, Math.floor(pw.length / 6) + kinds - 1);
    if (pw.length < 10) score = Math.min(score, 1);
    return { score: Math.max(0, score), label: ['Too weak', 'Weak', 'Okay', 'Strong', 'Very strong'][Math.max(0, score)] };
  }
  function meter(input, bar, label) {
    function draw() {
      var s = strength(input.value);
      bar.style.setProperty('--w', (input.value ? (s.score + 1) * 20 : 0) + '%');
      bar.setAttribute('data-score', s.score);
      label.textContent = input.value ? s.label : '';
    }
    input.addEventListener('input', draw);
    draw();
  }
  function showToggle(input, btn) {
    btn.addEventListener('click', function () {
      var show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
      btn.setAttribute('aria-pressed', String(show));
    });
  }

  /* ---------- "confirm it's you", for sensitive changes ---------- */
  function confirmIt(me) {
    return new Promise(function (resolve) {
      var d = el('dialog', 'acbox');
      var h = el('h2', 'disp', 'Confirm it’s you');
      var p = el('p', 'fnote', 'For your safety, BEV asks again before changing security settings. This lasts 10 minutes.');
      var form = el('div', 'acstack');
      var lab = el('label', 'flabel', 'Password');
      var pw = el('input', 'field');
      pw.type = 'password'; pw.autocomplete = 'current-password'; pw.id = 'cf-pw'; lab.htmlFor = 'cf-pw';
      form.append(lab, pw);
      var code = null;
      if (me && me.two_factor && me.two_factor.totp) {
        var lab2 = el('label', 'flabel', 'Or a code from your authenticator app');
        code = el('input', 'field mono');
        code.inputMode = 'numeric'; code.autocomplete = 'one-time-code'; code.maxLength = 6; code.id = 'cf-code'; lab2.htmlFor = 'cf-code';
        form.append(lab2, code);
      }
      var msg = el('p', 'fnote no'); msg.hidden = true; msg.setAttribute('role', 'alert');
      var row = el('div', 'acrow');
      var go = el('button', 'act save', 'Confirm'); go.type = 'button';
      var pk = el('button', 'act', '🔑 Use a passkey'); pk.type = 'button';
      var cancel = el('button', 'act', 'Cancel'); cancel.type = 'button';
      row.append(go);
      if (passkeysWork && me && me.passkeys && me.passkeys.length) row.append(pk);
      row.append(cancel);
      d.append(h, p, form, msg, row);
      doc.body.append(d);
      function done(v) { d.close(); d.remove(); resolve(v); }
      cancel.addEventListener('click', function () { done(false); });
      d.addEventListener('cancel', function (e) { e.preventDefault(); done(false); });
      go.addEventListener('click', function () {
        var body = pw.value ? { password: pw.value } : code && code.value ? { code: code.value } : null;
        if (!body) { note(msg, 'Type your password' + (code ? ' or a code.' : '.'), false); return; }
        busy(go, true, 'Checking…');
        api('/api/account/reauth', body).then(function (r) {
          busy(go, false);
          if (r.status === 200) done(true); else note(msg, errorText(r), false);
        });
      });
      pk.addEventListener('click', function () {
        busy(pk, true, 'Waiting for your passkey…');
        api('/api/account/passkey/options', { confirm: true }).then(function (o) {
          if (o.status !== 200) throw o;
          return getPasskey(o.data).then(function (cred) { return api('/api/account/passkey/login', { state: o.data.state, credential: cred, confirm: true }); });
        }).then(function (r) {
          busy(pk, false);
          if (r.status === 200) done(true); else note(msg, errorText(r), false);
        }, function (e) { busy(pk, false); note(msg, e && e.data ? errorText(e) : passkeyError(e), false); });
      });
      [pw, code].forEach(function (i) { if (i) i.addEventListener('keydown', function (e) { if (e.key === 'Enter') go.click(); }); });
      if (typeof d.showModal === 'function') d.showModal(); else d.setAttribute('open', '');
      pw.focus();
    });
  }

  // Runs a sensitive call; if BEV asks to confirm it's you first, asks, then tries once more.
  function sensitive(path, body, me) {
    return api(path, body).then(function (r) {
      if (!(r.status === 403 && r.data.error === 'confirm_needed')) return r;
      return confirmIt(me).then(function (ok) { return ok ? api(path, body) : { status: 0, data: { error: 'cancelled' }, cancelled: true }; });
    });
  }

  function back() {
    var b = new URLSearchParams(root.location.search).get('back') || '';
    return /^\/[\w\-./?=&%#]*$/.test(b) && b.indexOf('//') !== 0 ? b : '';
  }

  // The badge label floats above the page, positioned against the window and kept on screen, so a card's edge
  // (which hides anything sticking out of it) can't cut it off.
  var tip = null, tipFor = null;
  function showTip(b) {
    if (!tip) {
      tip = el('div', 'bdgtip');
      tip.setAttribute('role', 'tooltip');
      tip.id = 'bdgtip';
      tip.hidden = true;
      doc.body.append(tip);
    }
    tipFor = b;
    tip.textContent = b.getAttribute('data-tip') || '';
    tip.hidden = false;
    var r = b.getBoundingClientRect(), vw = doc.documentElement.clientWidth;
    var w = tip.offsetWidth, h = tip.offsetHeight;
    var left = Math.min(Math.max(8, r.left + r.width / 2 - w / 2), vw - w - 8);
    var above = r.top - h - 10 >= 8;
    tip.style.left = left + 'px';
    tip.style.top = (above ? r.top - h - 10 : r.bottom + 10) + 'px';
    tip.style.setProperty('--arrow', (r.left + r.width / 2 - left) + 'px');
    tip.classList.toggle('below', !above);
    b.setAttribute('aria-describedby', 'bdgtip');
  }
  function hideTip() {
    if (tip) tip.hidden = true;
    if (tipFor) tipFor.removeAttribute('aria-describedby');
    tipFor = null;
  }
  var tipsWired = false;
  function wireTips() {
    if (tipsWired) return;
    tipsWired = true;
    doc.addEventListener('pointerover', function (e) { var b = e.target.closest && e.target.closest('.bdg'); if (b) showTip(b); });
    doc.addEventListener('pointerout', function (e) {
      var b = e.target.closest && e.target.closest('.bdg');
      if (b && b === tipFor && doc.activeElement !== b && !(e.relatedTarget && b.contains(e.relatedTarget))) hideTip();
    });
    doc.addEventListener('focusin', function (e) { var b = e.target.closest && e.target.closest('.bdg'); if (b) showTip(b); else hideTip(); });
    doc.addEventListener('focusout', function (e) { if (e.target === tipFor) hideTip(); });
    doc.addEventListener('keydown', function (e) { if (e.key === 'Escape') hideTip(); });
    root.addEventListener('scroll', hideTip, { passive: true });
    root.addEventListener('resize', hideTip);
  }

  // One badge, like Discord's: an icon with its name (and what it's for) on hover, focus or tap.
  function badgeIcon(b, locked) {
    wireTips();
    var s = el('span', 'bdg g-' + (b.group || 'x') + (locked ? ' locked' : ''));
    s.tabIndex = 0;
    s.setAttribute('role', 'img');
    var tip = (b.label || b.name) + (b.desc ? ': ' + b.desc : '');
    s.setAttribute('aria-label', tip);
    s.setAttribute('data-tip', tip);
    s.textContent = b.icon || '🏅';
    return s;
  }

  root.BEVAcct = { badgeIcon: badgeIcon, api: api, errorText: errorText, $: $, el: el, note: note, busy: busy, getPasskey: getPasskey, createPasskey: createPasskey,
    passkeyError: passkeyError, passkeysWork: passkeysWork, meter: meter, showToggle: showToggle, sensitive: sensitive, confirmIt: confirmIt, back: back };
})(window);
