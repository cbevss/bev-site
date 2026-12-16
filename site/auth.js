/* Sign in, sign up, forgot password, reset password and confirm email. Which one runs depends on the page. */
(function (root) {
  'use strict';
  var A = root.BEVAcct, $ = A.$, doc = root.document;
  var page = doc.body.getAttribute('data-page');
  var params = new URLSearchParams(root.location.search);

  var SIGNIN_ERRORS = {
    signin_first: 'Sign in to your BEV account first, then link Discord.',
    disabled: A.errorText({ data: { error: 'account_disabled' } }),
    setup: 'Sign-in isn’t set up on the website yet.',
    cancelled: 'Discord sign-in was cancelled.', state: 'That sign-in link expired. Try again.', discord: 'Discord didn’t answer. Try again in a minute.',
  };

  function go(r) { root.location.assign(r.data.back || A.back() || '/servers.html'); }

  /* ---------- sign in ---------- */
  function signIn() {
    var form = $('sform'), step2 = $('s2'), msg = $('smsg'), msg2 = $('s2msg');
    var ticket = null, methods = [];
    if (params.get('error') === 'banned') {
      A.note(msg, A.errorText({ data: { error: 'account_banned', until: Number(params.get('until')) || null, reason: (params.get('reason') || '').slice(0, 300) || null } }), false);
    } else if (params.get('error') && SIGNIN_ERRORS[params.get('error')]) A.note(msg, SIGNIN_ERRORS[params.get('error')], false);
    A.showToggle($('spw'), $('spwshow'));
    var discord = $('sdiscord');
    if (discord && A.back()) discord.href = '/auth/login?next=' + encodeURIComponent(A.back());

    function second(d) {
      ticket = d.ticket; methods = d.methods || [];
      form.hidden = true; step2.hidden = false;
      ['totp', 'email', 'passkey', 'recovery'].forEach(function (m) {
        var b = $('m-' + m);
        if (b) b.hidden = methods.indexOf(m) < 0 || (m === 'passkey' && !A.passkeysWork);
      });
      if (d.email_hint) $('s2email').textContent = d.email_hint;
      pick(methods.indexOf('totp') >= 0 ? 'totp' : methods.indexOf('email') >= 0 ? 'email' : methods[0]);
    }
    var current = 'totp';
    function pick(m) {
      current = m;
      ['totp', 'email', 'recovery'].forEach(function (x) { var p = $('p-' + x); if (p) p.hidden = x !== m; });
      doc.querySelectorAll('#s2tabs button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.id === 'm-' + m)); });
      A.note(msg2, '');
      if (m === 'passkey') usePasskey(true);
      var input = $('c-' + m);
      if (input) input.focus();
    }
    doc.querySelectorAll('#s2tabs button').forEach(function (b) { b.addEventListener('click', function () { pick(b.id.slice(2)); }); });

    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = $('sgo');
      A.busy(btn, true, 'Signing in…');
      A.note(msg, '');
      A.api('/api/account/login', { login: $('slogin').value, password: $('spw').value, back: A.back() }).then(function (r) {
        A.busy(btn, false);
        if (r.status !== 200) return A.note(msg, A.errorText(r), false);
        if (r.data.two_step) return second(r.data);
        go(r);
      });
    });
    function finish(method, code, extra) {
      var btn = $('s2go');
      A.busy(btn, true, 'Checking…');
      A.api('/api/account/login/2fa', Object.assign({ ticket: ticket, method: method, code: code }, extra || {})).then(function (r) {
        A.busy(btn, false);
        if (r.status === 200) return go(r);
        if (r.data.error === 'expired') { step2.hidden = true; form.hidden = false; A.note(msg, A.errorText(r), false); return; }
        A.note(msg2, A.errorText(r), false);
      });
    }
    $('s2go').addEventListener('click', function () {
      var input = $('c-' + current);
      if (!input || !input.value.trim()) return A.note(msg2, 'Type the code first.', false);
      finish(current, input.value.trim());
    });
    ['totp', 'email', 'recovery'].forEach(function (m) {
      var input = $('c-' + m);
      if (input) input.addEventListener('keydown', function (e) { if (e.key === 'Enter') $('s2go').click(); });
      if (input && m !== 'recovery') input.addEventListener('input', function () { if (/^\d{6}$/.test(input.value.trim())) $('s2go').click(); });
    });
    $('s2send').addEventListener('click', function () {
      var btn = $('s2send');
      A.busy(btn, true, 'Sending…');
      A.api('/api/account/login/2fa/email', { ticket: ticket }).then(function (r) {
        A.busy(btn, false);
        A.note(msg2, r.status === 200 ? 'Code sent. Check your email (and your spam folder).' : A.errorText(r), r.status === 200);
        if (r.status === 200) { btn.textContent = 'Send another code'; $('c-email').focus(); }
      });
    });

    function usePasskey(asSecond) {
      var out = asSecond ? msg2 : msg;
      A.note(out, 'Waiting for your passkey…');
      A.api('/api/account/passkey/options', asSecond ? { ticket: ticket } : {}).then(function (o) {
        if (o.status !== 200) throw o;
        return A.getPasskey(o.data).then(function (cred) {
          if (asSecond) return finish('passkey', null, { state: o.data.state, credential: cred });
          return A.api('/api/account/passkey/login', { state: o.data.state, credential: cred, back: A.back() }).then(function (r) {
            if (r.status !== 200) return A.note(out, A.errorText(r), false);
            if (r.data.two_step) return second(r.data);
            go(r);
          });
        });
      }).catch(function (e) { A.note(out, e && e.data ? A.errorText(e) : A.passkeyError(e), false); });
    }
    var pkBtn = $('spasskey');
    if (pkBtn) {
      pkBtn.hidden = !A.passkeysWork;
      pkBtn.addEventListener('click', function () { usePasskey(false); });
    }
    $('s2back').addEventListener('click', function () { step2.hidden = true; form.hidden = false; ticket = null; });

    // Coming back from Discord to finish two-step sign-in.
    if (params.get('step') === '2' && params.get('ticket')) {
      second({ ticket: params.get('ticket'), methods: (params.get('methods') || '').split(',').filter(Boolean) });
      root.history.replaceState(null, '', '/login');
    }
    // Already signed in? Go straight on.
    A.api('/api/me').then(function (r) { if (r.status === 200 && !params.get('step')) $('salready').hidden = false; });
  }

  /* ---------- sign up ---------- */
  function signUp() {
    var form = $('uform'), msg = $('umsg');
    var user = $('uuser'), userNote = $('uusernote'), display = $('udisplay'), pw = $('upw');
    A.showToggle(pw, $('upwshow'));
    A.meter(pw, $('umeter'), $('umeterlab'));
    var timer = 0, asked = 0;
    function clean(v) { return String(v || '').trim().toLowerCase().replace(/^@/, ''); }
    user.addEventListener('input', function () {
      root.clearTimeout(timer);
      var v = clean(user.value);
      if (!v) return A.note(userNote, '');
      timer = root.setTimeout(function () {
        var n = ++asked;
        A.api('/api/account/username-free?u=' + encodeURIComponent(v)).then(function (r) {
          if (n !== asked) return;
          if (r.data.problem) return A.note(userNote, A.errorText({ data: { error: r.data.problem } }), false);
          A.note(userNote, r.data.free ? '✓ @' + v + ' is free' : '✗ @' + v + ' is taken. Usernames are first come, first served.', !!r.data.free);
        });
      }, 300);
    });
    display.addEventListener('input', function () { if (!user.dataset.touched && !user.value) user.placeholder = clean(display.value).replace(/[^a-z0-9_.]/g, '').slice(0, 20) || 'yourname'; });
    user.addEventListener('focus', function () { user.dataset.touched = '1'; });
    A.api('/api/account/pending').then(function (r) {
      var p = r.data && r.data.pending;
      if (!p) return;
      $('upending').hidden = false;
      $('upendname').textContent = p.name || p.username || 'your Discord account';
      if (p.avatar) { var img = $('upendav'); img.src = p.avatar; img.hidden = false; }
      if (!display.value) display.value = p.name || '';
      if (!user.value && p.username) { user.value = clean(p.username).replace(/[^a-z0-9_.]/g, '').slice(0, 20); user.dispatchEvent(new Event('input')); }
    });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (!$('uagree').checked) return A.note(msg, 'Agree to the Terms of Service and Privacy Policy to create an account.', false);
      var btn = $('ugo');
      A.busy(btn, true, 'Creating your account…');
      A.api('/api/account/signup', { username: clean(user.value) || user.placeholder, display_name: display.value, email: $('uemail').value, password: pw.value,
        lang: doc.documentElement.lang || 'en' }).then(function (r) {
        A.busy(btn, false);
        if (r.status !== 200) return A.note(msg, A.errorText(r), false);
        root.location.assign(r.data.back || '/account?welcome=1');
      });
    });
  }

  /* ---------- forgot / reset / verify ---------- */
  function forgot() {
    $('fform').addEventListener('submit', function (e) {
      e.preventDefault();
      var btn = $('fgo');
      A.busy(btn, true, 'Sending…');
      A.api('/api/account/forgot', { login: $('flogin').value }).then(function (r) {
        A.busy(btn, false);
        if (r.status !== 200) return A.note($('fmsg'), A.errorText(r), false);
        A.note($('fmsg'), r.data.email_ready === false ? 'Emails aren’t set up on the website yet, so a reset link can’t be sent. Email support@bevbotdiscord.com for help.'
          : 'If that account exists, a reset link is on its way to its email address. It works for 1 hour.', r.data.email_ready !== false);
      });
    });
  }
  function reset() {
    var token = params.get('token') || '';
    root.history.replaceState(null, '', '/reset');
    var pw = $('rpw');
    A.showToggle(pw, $('rpwshow'));
    A.meter(pw, $('rmeter'), $('rmeterlab'));
    $('rform').addEventListener('submit', function (e) {
      e.preventDefault();
      if (pw.value !== $('rpw2').value) return A.note($('rmsg'), 'The two passwords don’t match.', false);
      var btn = $('rgo');
      A.busy(btn, true, 'Saving…');
      A.api('/api/account/reset', { token: token, password: pw.value }).then(function (r) {
        A.busy(btn, false);
        if (r.status !== 200) return A.note($('rmsg'), A.errorText(r), false);
        $('rform').hidden = true;
        $('rdone').hidden = false;
      });
    });
  }
  function verify() {
    var token = params.get('token') || '';
    root.history.replaceState(null, '', '/verify');
    if (!token) return A.note($('vmsg'), 'This link is missing its code. Open the link from the email again.', false);
    A.api('/api/account/verify', { token: token }).then(function (r) {
      $('vbusy').hidden = true;
      if (r.status === 200) {
        A.note($('vmsg'), r.data.kind === 'email_change' ? '✅ Your new email address is confirmed.' : '✅ Your email address is confirmed. Thanks!', true);
        $('vnext').hidden = false;
      } else A.note($('vmsg'), A.errorText(r), false);
    });
  }

  if (page === 'login') signIn();
  else if (page === 'signup') signUp();
  else if (page === 'forgot') forgot();
  else if (page === 'reset') reset();
  else if (page === 'verify') verify();
})(window);
