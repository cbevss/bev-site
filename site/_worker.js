/*
 * BEV backend for Cloudflare Pages (advanced mode).
 *
 * All secrets live in the Pages project's Settings > Variables and Secrets, never in the site files:
 *   DISCORD_CLIENT_SECRET  secret    Discord application client secret (sign-in)
 *   DISCORD_BOT_TOKEN      secret    bot token, only used to list the servers BEV is in
 *   SESSION_SECRET         secret    32+ random characters, encrypts the sign-in cookie
 *   BOT_API_KEY            secret    must be exactly the same as BOT_API_KEY in the bot's settings
 *   BOT_API_BASE           variable  https://your-service.onrender.com
 *   DISCORD_CLIENT_ID      variable  optional, defaults to BEV's client ID
 *   SITE_ADMIN_IDS         variable  optional: Discord user IDs (separated by commas) that get the Admin tab.
 *                                    When set, it replaces the built-in list (DEFAULT_ADMIN_IDS below).
 * And one binding (Settings > Bindings > D1 database):
 *   SITE_DB                D1 database for maintenance mode, the announcement banner and visit counts.
 *                          Without it the site still works, just without those three.
 * For the Discord and session settings, template text that starts with YOUR_ counts as "not set".
 *
 * Every administrator (or owner) of a server BEV is in can open that server's dashboard, and only that
 * server's: every request names one server, and this file checks the signed-in person administers it.
 * Site admins (the Discord accounts listed below) also get /admin: maintenance mode, the Discord alert, the
 * banner, visits and a connection check. That is checked here on every request, so hiding the tab is not the protection.
 *
 * Routes: /auth/login /auth/callback /auth/logout   (Discord: signing in with a linked account, and linking one)
 *         /login /signup /forgot /reset /verify /account /u/<username>   (BEV accounts; see ACCOUNTS below)
 *         /api/account/* /api/profile /img/a|b/<account>   (accounts, profiles and their pictures)
 *         /api/me /api/servers /api/config /api/level-roles (GET and POST) /api/messages (POST)   (signed in)
 *         /api/leaderboard /api/status                        (public: the bot decides what is public)
 *         /api/link/* /api/owner/*                           (BEV app PC link: passed to the bot, which checks the device token)
 *         /api/admin/state /api/admin/maintenance /api/admin/banner /api/admin/check
 *         /api/admin/alert /api/admin/alert/send                                       (site admins)
 *         /dashboard (signed in) and /admin (site admins)
 * Every other page is served as a normal file, with maintenance mode, the banner and visit counting on top.
 */

const DISCORD = 'https://discord.com/api/v10';
const CLIENT_ID_DEFAULT = '1562204643755429980';
const ADMINISTRATOR = 0x8n;
const SESSION_TTL = 2 * 60 * 60; // seconds
const STATE_TTL = 10 * 60;
const ID_RE = /^\d{5,25}$/;
const KEY_RE = /^[a-z0-9_]{1,64}$/;
const MAX_BODY = 1024 * 1024; // the whole dashboard of one server, long designed messages included
const te = new TextEncoder();
const td = new TextDecoder();

// The Discord accounts that get the Admin tab. A SITE_ADMIN_IDS setting in Cloudflare replaces this list.
const DEFAULT_ADMIN_IDS = ['1218359974757924934', '382429959886602265', '1492355672988450857'];
// Built-in regular admins: they can use /admin but can't add or remove admins. (Main admins can still remove them there.)
const DEFAULT_REGULAR_ADMIN_IDS = ['1443919792435363900'];
// The only accounts that can add, remove or change site admins on /admin. Fixed here on purpose: nobody can add
// themselves to it from the page. They can remove or change each other (never themselves).
const ADMIN_MANAGER_IDS = ['1218359974757924934', '382429959886602265', '1492355672988450857'];
const STATS_ZONE = 'Europe/London';  // visit counts are grouped by UK days
const SETTINGS_TTL = 10 * 1000;     // each Cloudflare copy of this file re-reads maintenance and banner settings this often
const DURATIONS = [0, 15, 30, 60, 120, 240, 480, 720, 1440]; // maintenance lengths in minutes; 0 = until an admin turns it off
const DEFAULT_MESSAGE = "We're carrying out scheduled maintenance to improve bevbotdiscord.com, so the website is temporarily unavailable. "
  + "The BEV bot isn't affected and keeps running in Discord as normal. Thank you for your patience. We'll be back shortly.";
// The pages visits are counted for, with the names the admin page shows.
const PAGES = { '/appeal': 'Ban appeal', '/suggest': 'Suggest an idea', '/discover': 'Find a server', '/': 'Home', '/features': 'Features', '/support': 'Support', '/status': 'Bot status', '/leaderboard': 'Leaderboard',
  '/servers': 'My servers', '/dashboard': 'Dashboard', '/terms': 'Terms of Service', '/privacy': 'Privacy Policy' };
// Link previews, crawlers, uptime monitors and scripts don't count as visits.
const NOT_A_PERSON = /bot|crawl|spider|slurp|preview|monitor|uptime|curl|wget|python|httpclient|headless|lighthouse|facebookexternalhit|embedly|whatsapp/i;
const STATIC_FILE = /^\/[\w.-]+\.(?:css|js|png|jpe?g|gif|svg|ico|webp|txt|xml|webmanifest|woff2?)$/;
const DASHBOARD_PATHS = new Set(['/dashboard', '/dashboard/', '/dashboard.html', '/jail-requests', '/jail-requests/', '/jail-requests.html']);
const ADMIN_PATHS = new Set(['/admin', '/admin/', '/admin.html', '/admin-suggestions', '/admin-suggestions/', '/admin-suggestions.html', '/admin-support', '/admin-support/', '/admin-support.html', '/admin-names', '/admin-names/', '/admin-names.html']);
const KEYS_PATHS = new Set(['/admin-keys', '/admin-keys/', '/admin-keys.html']);   // only for people the bot's owner picked
const PADLOOM_PATHS = new Set(['/admin-padloom', '/admin-padloom/', '/admin-padloom.html']);   // only for the bot's owner
const BANNER_STYLES = ['info', 'warning', 'success'];

class Upstream extends Error {
  constructor(status) { super('upstream ' + status); this.status = status; }
}

// The bot API address must be a full https address with a real host, e.g. https://bev-api.onrender.com
function botBase(value) {
  try {
    const u = new URL(value);
    if (u.protocol !== 'https:' || !u.hostname.includes('.') || u.hostname === 'onrender.com') return '';
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return '';
  }
}

function config(env) {
  const raw = (k) => String(env[k] ?? '').trim();
  // Template text such as YOUR_..._HERE counts as "not set" for everything that protects sign-in.
  const get = (k) => {
    const v = raw(k);
    return v && !/^YOUR_/i.test(v) ? v : '';
  };
  const sessionSecret = get('SESSION_SECRET');
  return {
    clientId: get('DISCORD_CLIENT_ID') || CLIENT_ID_DEFAULT,
    clientSecret: get('DISCORD_CLIENT_SECRET'),
    botToken: get('DISCORD_BOT_TOKEN'),
    sessionSecret: sessionSecret.length >= 32 ? sessionSecret : '',
    sessionSecretShort: sessionSecret.length > 0 && sessionSecret.length < 32,
    botApiBase: botBase(raw('BOT_API_BASE')),
    // Sent as-is: it has to match the text the bot checks, including a value you chose yourself.
    botApiKey: raw('BOT_API_KEY'),
    ...adminList(raw('SITE_ADMIN_IDS')),
  };
}

// SITE_ADMIN_IDS (any IDs in it, separated by commas or spaces) replaces the built-in list.
function adminList(value) {
  const ids = [...new Set(value.split(/[\s,;]+/).filter((id) => ID_RE.test(id)))];
  return ids.length ? { adminIds: ids, adminFromSetting: true } : { adminIds: DEFAULT_ADMIN_IDS, adminFromSetting: false };
}

/* ---------- encrypted session cookie (AES-GCM) ---------- */

const toB64u = (bytes) => {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};
const fromB64u = (str) => Uint8Array.from(atob(str.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));

async function aesKey(secret) {
  const hash = await crypto.subtle.digest('SHA-256', te.encode(secret));
  return crypto.subtle.importKey('raw', hash, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

async function seal(obj, secret) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(secret), te.encode(JSON.stringify(obj))));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv);
  out.set(ct, 12);
  return toB64u(out);
}

async function unseal(token, secret) {
  try {
    const raw = fromB64u(token);
    const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.slice(0, 12) }, await aesKey(secret), raw.slice(12));
    return JSON.parse(td.decode(pt));
  } catch {
    return null;
  }
}

const cookieNames = (secure) => ({
  session: (secure ? '__Host-' : '') + 'bev_session',
  state: (secure ? '__Host-' : '') + 'bev_state',
});

function readCookies(request) {
  const out = {};
  (request.headers.get('cookie') || '').split(/;\s*/).forEach((part) => {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i)] = part.slice(i + 1);
  });
  return out;
}

const setCookie = (name, value, maxAge, secure) =>
  `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

// A plain flag the pages read so the Dashboard tab can show straight away. It holds no secret and
// grants nothing: every page and API call still checks the real, encrypted session.
const hintCookie = (on, secure, maxAge = SESSION_TTL) =>
  `bev_in=${on ? '1' : ''}; Path=/; SameSite=Lax; Max-Age=${on ? maxAge : 0}${secure ? '; Secure' : ''}`;

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/* ---------- responses ---------- */

function json(data, status = 200, cookies = []) {
  const h = new Headers({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
  cookies.forEach((c) => h.append('set-cookie', c));
  return new Response(JSON.stringify(data), { status, headers: h });
}

// Moderation Logs and Full Server Logs became part of Logs (bot 5.9).
const MOVED_PAGES = { '/features/mod-logs': '/features/log-channels', '/features/server-logs': '/features/log-channels' };

function redirect(location, cookies = []) {
  const h = new Headers({ location, 'cache-control': 'no-store' });
  cookies.forEach((c) => h.append('set-cookie', c));
  return new Response(null, { status: 302, headers: h });
}

/* ---------- Discord ---------- */

async function discord(path, authorization) {
  const r = await fetch(DISCORD + path, { headers: { authorization } });
  if (!r.ok) throw new Upstream(r.status);
  return r.json();
}

function isAdmin(g) {
  if (g.owner === true) return true;
  try {
    return (BigInt(g.permissions) & ADMINISTRATOR) === ADMINISTRATOR;
  } catch {
    return false;
  }
}

// The servers BEV is in, from Discord with the bot token. Cached for a minute.
let botCache = { at: 0, ids: null };
async function botGuildIds(c) {
  if (!c.botToken) return null;
  if (botCache.ids && Date.now() - botCache.at < 60000) return botCache.ids;
  const ids = new Set();
  let after = '';
  for (let page = 0; page < 50; page++) {
    const list = await discord('/users/@me/guilds?limit=200' + (after ? '&after=' + after : ''), 'Bot ' + c.botToken);
    list.forEach((g) => ids.add(g.id));
    if (list.length < 200) break;
    after = list[list.length - 1].id;
  }
  botCache = { at: Date.now(), ids };
  return ids;
}

// Servers the user administers, whether BEV is in each, and which dashboards they may open:
// every one they administer that BEV is in. Unknown bot presence opens nothing.
async function buildView(guilds, c, userId) {
  let botIds = null;
  try { botIds = await botGuildIds(c); } catch { botIds = null; }
  const valid = guilds.filter((g) => g && ID_RE.test(String(g.id)));
  const servers = valid
    .filter((g) => isAdmin(g))
    .map((g) => ({
      id: g.id,
      name: String(g.name ?? ''),
      icon: g.icon || null,
      owner: g.owner === true,
      botPresent: botIds ? botIds.has(g.id) : null,
      dashboard: !!botIds && botIds.has(g.id),
      access: 'full',
    }));
  // Servers where they aren't an admin but were given Dashboard Access (the bot decides, from their roles).
  const others = botIds && userId ? valid.filter((g) => !isAdmin(g) && botIds.has(g.id)).slice(0, 200) : [];
  if (others.length) {
    const res = await bot(c, '/api/access', { method: 'POST', body: JSON.stringify({ user_id: String(userId), guild_ids: others.map((g) => String(g.id)) }) });
    const access = res.status === 200 && res.data && typeof res.data.access === 'object' && res.data.access ? res.data.access : {};
    for (const g of others) {
      if (!Array.isArray(access[g.id]) || !access[g.id].length) continue;
      servers.push({ id: g.id, name: String(g.name ?? ''), icon: g.icon || null, owner: false, botPresent: true, dashboard: true, access: 'limited' });
    }
  }
  servers.sort((a, b) => a.name.localeCompare(b.name));
  return {
    servers,
    botKnown: !!botIds,
    canDashboard: servers.some((s) => s.dashboard),
  };
}

const viewCache = new Map();
async function loadView(session, c, fresh) {
  const hit = viewCache.get(session.user.id);
  if (!fresh && hit && hit.tok === session.tok && Date.now() - hit.at < 60000) return hit.view;
  const guilds = await discord('/users/@me/guilds', 'Bearer ' + session.tok);
  const view = await buildView(guilds, c, session.user.id);
  if (viewCache.size > 500) viewCache.clear();
  viewCache.set(session.user.id, { at: Date.now(), tok: session.tok, view });
  return view;
}

/* ---------- auth routes ---------- */

// Pages sign-in may come back to: a tournament bracket, or a ban appeal page.
const BACK_RE = /^(?:\/bracket\/\d{15,25}\/\d{1,10}|\/appeal\?guild=\d{5,25})$/;

function login(c, url, secure) {
  if (!c.clientSecret || !c.sessionSecret) return redirect('/servers.html?error=' + (c.sessionSecretShort ? 'secret_short' : 'setup'));
  const state = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  const target = 'https://discord.com/oauth2/authorize?client_id=' + c.clientId +
    '&response_type=code&scope=identify%20guilds&state=' + state +
    '&redirect_uri=' + encodeURIComponent(url.origin + '/auth/callback');
  const next = url.searchParams.get('next') || '';
  const back = BACK_RE.test(next) ? next : '';
  const purpose = url.searchParams.get('link') === '1' ? 'link' : 'login';
  return redirect(target, [setCookie(cookieNames(secure).state, state + '|' + back + '|' + purpose, STATE_TTL, secure)]);
}

async function callback(request, env, c, url, secure, ctx) {
  const N = cookieNames(secure);
  const clearState = setCookie(N.state, '', 0, secure);
  const fail = (code) => redirect('/servers.html?error=' + code, [clearState]);
  if (!c.clientSecret || !c.sessionSecret) return fail(c.sessionSecretShort ? 'secret_short' : 'setup');

  if (url.searchParams.get('error')) return fail('cancelled');
  const state = url.searchParams.get('state') || '';
  const stored = readCookies(request)[N.state] || '';
  const expected = stored.split('|')[0];
  const back = BACK_RE.test(stored.split('|')[1] || '') ? stored.split('|')[1] : '';
  const purpose = stored.split('|')[2] === 'link' ? 'link' : 'login';
  if (!state || !expected || !safeEqual(state, expected)) return fail('state');
  const code = url.searchParams.get('code');
  if (!code) return fail('state');

  try {
    const tokenRes = await fetch(DISCORD + '/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: c.clientId,
        client_secret: c.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: url.origin + '/auth/callback',
      }),
    });
    if (!tokenRes.ok) {
      // Say which setting is wrong, so it can be fixed (never the secret itself).
      let reason = '';
      try { reason = String((await tokenRes.json()).error || ''); } catch { reason = ''; }
      return fail(reason === 'invalid_client' ? 'client' : reason === 'invalid_grant' ? 'grant' : 'token');
    }
    const token = await tokenRes.json();
    if (!token.access_token) return fail('token');

    const user = await discord('/users/@me', 'Bearer ' + token.access_token);
    if (!user || !ID_RE.test(String(user.id))) return fail('discord');
    const res = await discordArrived(env, c, request, url, secure, purpose, back, user, token, ctx);
    res.headers.append('set-cookie', clearState);
    return res;
  } catch {
    return fail('discord');
  }
}

// Signing out ends this sign-in only. Discord stays linked to the account (unlink it on the account page).
async function logout(request, env, c, url, secure) {
  if (request.headers.get('origin') !== url.origin) return json({ error: 'bad_origin' }, 403);
  const account = await readAccount(request, env, c, secure);
  if (account) {
    if (account.discord_id) viewCache.delete(String(account.discord_id));
    try { await (await accountDb(env)).prepare('DELETE FROM account_sessions WHERE id = ?').bind(account.sid).run(); } catch { /* the cookie is cleared either way */ }
  }
  return json({ ok: true }, 200, clearSessionCookies(secure));
}

/* ---------- talking to the bot ---------- */

// Calls the bot's own API. The X-API-Key never leaves this file. Returns { status, data }.
async function bot(c, path, init = {}) {
  if (!c.botApiBase || !c.botApiKey) return { status: 0, error: 'bot_not_configured' };
  const { timeout, ...rest } = init;
  try {
    const r = await fetch(c.botApiBase + path, {
      ...rest,
      headers: { 'content-type': 'application/json', 'x-api-key': c.botApiKey },
      // A bot that has just restarted can take close to a minute to answer. The bot answers its own slow jobs by 45s.
      signal: AbortSignal.timeout(timeout || 60000),
    });
    let data = null;
    try { data = await r.json(); } catch { data = null; }
    return { status: r.status, data };
  } catch {
    return { status: 0, error: 'bot_unreachable' };
  }
}

// Turns a bot answer into a response for the browser, without passing on anything unexpected.
function botAnswer(res) {
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 401) return json({ error: 'bot_rejected_key' }, 502);
  if (res.status === 403) return json({ error: 'no_access', message: str(res.data && res.data.error), problems: problems(res.data && res.data.problems) }, 403);
  if (res.status === 503) return json({ error: 'bot_starting' }, 503);
  if (res.status === 404) return json({ error: 'bot_not_in_server' }, 404);
  if (res.status === 400) return json({ error: 'invalid', message: str(res.data && res.data.error), problems: problems(res.data && res.data.problems) }, 400);
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') return json({ error: 'bot_error', status: res.status }, 502);
  return null;
}

const str = (v, max = 300) => (typeof v === 'string' ? v.slice(0, max) : '');
function problems(list) {
  return Array.isArray(list) ? list.slice(0, 50).map((p) => ({ key: str(p && p.key, 64), message: str(p && p.message) })) : [];
}

// Only the parts of a save the bot understands, checked for shape. The bot checks every value again.
function cleanSave(body, guildId, actor) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const features = {};
  const settings = {};
  const f = body.features ?? {};
  const s = body.settings ?? {};
  if (typeof f !== 'object' || Array.isArray(f) || typeof s !== 'object' || Array.isArray(s)) return null;
  for (const [k, v] of Object.entries(f)) {
    if (!KEY_RE.test(k) || typeof v !== 'boolean') return null;
    features[k] = v;
  }
  for (const [k, v] of Object.entries(s)) {
    if (!KEY_RE.test(k)) return null;
    settings[k] = v;
  }
  if (!Object.keys(features).length && !Object.keys(settings).length) return null;
  // Features being switched off whose channels, categories and roles should stay (the "Keep them instead" box).
  const k = body.keep ?? [];
  if (!Array.isArray(k) || k.length > 100) return null;
  const keep = [];
  for (const key of k) {
    if (typeof key !== 'string' || !KEY_RE.test(key)) return null;
    if (features[key] === false && !keep.includes(key)) keep.push(key);
  }
  return { guild_id: guildId, features, settings, actor, keep };
}

let statusCache = { at: 0, body: null };

let directoryCache = { at: 0, body: null };
const INVITE_RE = /^https:\/\/discord\.gg\/[A-Za-z0-9-]{2,32}$/;

// Find a server: only servers that switched on Server Listing. Cached for a minute, and every field is checked.
async function directoryList(c) {
  if (directoryCache.body && Date.now() - directoryCache.at < 60000) return directoryCache.body.servers;
  const res = await bot(c, '/api/directory');
  if (res.status !== 200 || !res.data || !Array.isArray(res.data.servers)) {
    if (directoryCache.body) return directoryCache.body.servers;
    throw new Error('bot_unreachable');
  }
  const servers = res.data.servers.slice(0, 300).map((s) => ({
    id: ID_RE.test(String(s && s.id)) ? String(s.id) : '', name: str(s && s.name, 100), icon: /^https:\/\/cdn\.discordapp\.com\//.test(str(s && s.icon, 300)) ? str(s.icon, 300) : null,
    members: Number(s && s.members) || 0, description: str(s && s.description, 300),
    tags: (Array.isArray(s && s.tags) ? s.tags : []).slice(0, 5).map((t) => str(t, 20).toLowerCase()).filter(Boolean),
    invite: INVITE_RE.test(str(s && s.invite, 60)) ? s.invite : null, bumped: Number(s && s.bumped) || 0,
    owner_id: ID_RE.test(String(s && s.owner_id)) ? String(s.owner_id) : null,
  })).filter((s) => s.id && s.name && s.invite);
  directoryCache = { at: Date.now(), body: { servers } };
  return servers;
}

// The public list, with each owner's profile when they have a public BEV account (never their Discord ID).
async function directoryApi(c, env) {
  let servers;
  try { servers = await directoryList(c); } catch { return json({ error: 'bot_unreachable' }, 503); }
  let owners = new Map();
  try { owners = await ownerProfiles(env, servers.map((s) => s.owner_id)); } catch { owners = new Map(); }
  return json({ servers: servers.map(({ owner_id: oid, ...rest }) => ({ ...rest, owner: (oid && owners.get(oid)) || null })) });
}

async function publicApi(request, c, url, env) {
  if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  if (url.pathname === '/api/directory') return directoryApi(c, env);
  if (url.pathname === '/api/status') {
    if (statusCache.body && Date.now() - statusCache.at < 30000) return json(statusCache.body);
    const res = await bot(c, '/api/status');
    const d = res.status === 200 && res.data ? res.data : null;
    const body = d
      ? { online: d.online === true, servers: Number(d.servers) || 0, latency_ms: Number.isFinite(d.latency_ms) ? d.latency_ms : null,
          uptime_s: Number(d.uptime_s) || 0, version: str(d.version, 20), commands: Number(d.commands) || 0, checked: Date.now(),
          history: (Array.isArray(d.history) ? d.history : []).slice(-168).map((v) => (typeof v === 'number' && v >= 0 && v <= 1 ? v : null)) }
      : { online: false, reachable: false, checked: Date.now() };
    statusCache = { at: Date.now(), body };
    return json(body);
  }
  const guildId = url.searchParams.get('guild_id') || '';
  if (!ID_RE.test(guildId)) return json({ error: 'bad_request' }, 400);
  if (env && await limited(await accountDb(env), `board:${clientIp(request)}`, 60, 60)) return json({ error: 'slow_down' }, 429);
  const res = await bot(c, '/api/leaderboard?guild_id=' + guildId);
  if (res.status === 403) return json({ error: 'private' }, 403);
  const problem = botAnswer(res);
  if (problem) return problem;
  const d = res.data;
  return json({
    guild: { id: str(d.guild && d.guild.id, 25), name: str(d.guild && d.guild.name, 100), icon: str(d.guild && d.guild.icon, 300) || null },
    members: (Array.isArray(d.members) ? d.members : []).slice(0, 100).map((m) => ({
      place: Number(m.place) || 0, name: str(m.name, 64), avatar: str(m.avatar, 300), level: Number(m.level) || 0,
      xp: Number(m.xp) || 0, needed: Number(m.needed) || 1, coins: Number(m.coins) || 0,
    })),
    week: (Array.isArray(d.week) ? d.week : []).slice(0, 10).map((m) => ({
      place: Number(m.place) || 0, name: str(m.name, 64), avatar: str(m.avatar, 300), gained: Number(m.gained) || 0, level: Number(m.level) || 0,
    })),
    week_from: Number.isFinite(d.week_from) ? d.week_from : null,
  });
}

const PRIVATE = { '/api/suggest': ['POST'], '/api/me': ['GET'], '/api/servers': ['GET'], '/api/config': ['GET', 'POST'], '/api/level-roles': ['GET', 'POST'], '/api/messages': ['POST'],
                  '/api/action': ['POST'], '/api/members': ['GET'], '/api/access-stamp': ['GET'], '/api/preview': ['POST'], '/api/bracket': ['GET'],
                  '/api/support/mine': ['GET'], '/api/support/new': ['POST'], '/api/support/ticket': ['GET'], '/api/support/topic': ['POST'],
                  '/api/support/send': ['POST'], '/api/support/close': ['POST'], '/api/appeal': ['GET', 'POST'] };

// The website in other languages: the browser sends the English text on the page, BEV answers with translations
// (made once with its AI, then kept). Kept here too, so busy pages don't ask the bot again.
const I18N_LANGS = new Set(['es', 'fr', 'de', 'pt', 'it', 'nl', 'pl', 'tr', 'ja']);
const i18nMemo = new Map();
async function i18nApi(request, c, url, env) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (request.headers.get('origin') !== url.origin) return json({ error: 'bad_origin' }, 403);
  const body = await readJson(request, 120000);
  if (!body || !I18N_LANGS.has(body.lang) || !Array.isArray(body.strings)) return json({ error: 'bad_request' }, 400);
  const lang = body.lang;
  const strings = [...new Set(body.strings.filter((x) => typeof x === 'string' && x.length > 1 && x.length <= 2000 && /[A-Za-z]/.test(x)))].slice(0, 60);
  const t = {};
  const ask = [];
  for (const x of strings) {
    const hit = i18nMemo.get(lang + '\u0000' + x);
    if (hit) t[x] = hit; else ask.push(x);
  }
  let pending = 0;
  // Only strings the site hasn't translated yet reach the bot's translator, so those are limited per visitor.
  if (ask.length && env && await limited(await accountDb(env), `i18n:${clientIp(request)}`, 20, 600)) return json({ lang, t, pending: ask.length });
  if (ask.length) {
    const res = await bot(c, '/api/i18n', { method: 'POST', body: JSON.stringify({ lang, strings: ask }) });
    const got = res.status === 200 && res.data && res.data.t && typeof res.data.t === 'object' ? res.data.t : {};
    for (const x of ask) {
      const out = typeof got[x] === 'string' ? got[x].slice(0, 8000) : null;
      if (out) {
        t[x] = out;
        if (i18nMemo.size > 20000) i18nMemo.clear();
        i18nMemo.set(lang + '\u0000' + x, out);
      } else pending++;
    }
  }
  return json({ lang, t, pending });
}

// The BEV assistant app's PC link: passed straight to the bot, which checks the device token itself.
// Only the Authorization header and the JSON body go through; no cookies and never BOT_API_KEY.
const LINK_PATH = /^\/api\/(?:link(?:\/(?:me|owners|unlink|inbox|reply|ask))?|owner\/(?:overview|config|features|actions|action|say|presence|leave|events))$/;
async function linkProxy(request, c, url) {
  if (!c.botApiBase) return json({ error: 'not_configured' }, 503);
  if (!['GET', 'POST'].includes(request.method)) return json({ error: 'method_not_allowed' }, 405);
  const headers = { accept: 'application/json' };
  const auth = request.headers.get('authorization');
  if (auth && auth.length < 200) headers.authorization = auth;
  let body;
  if (request.method === 'POST') {
    body = await request.text();
    if (body.length > 64 * 1024) return json({ error: 'too_big' }, 413);
    headers['content-type'] = 'application/json';
  }
  try {
    const r = await fetch(c.botApiBase + url.pathname + url.search, { method: request.method, headers, body });
    return new Response(await r.text(), { status: r.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  } catch {
    return json({ error: 'bot_unreachable' }, 502);
  }
}

/* ---------- app license keys ---------- */

// PayPal telling BEV about a payment. It's passed to the bot exactly as it arrived, with PayPal's signature headers: the bot
// asks PayPal whether it really sent it, and looks the payment up at PayPal itself, before anything happens.
const PAYPAL_HEADERS = ['paypal-auth-algo', 'paypal-cert-url', 'paypal-transmission-id', 'paypal-transmission-sig', 'paypal-transmission-time'];
async function paypalHook(request, c) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!c.botApiBase) return json({ error: 'not_configured' }, 503);
  if (Number(request.headers.get('content-length') || '0') > 100000) return json({ error: 'too_large' }, 413);
  const body = await request.text();
  if (body.length > 100000) return json({ error: 'too_large' }, 413);
  const headers = { 'content-type': 'application/json' };
  for (const h of PAYPAL_HEADERS) { const v = request.headers.get(h); if (v) headers[h] = v.slice(0, 2000); }
  // Anything without PayPal's signature headers, or with a certificate from somewhere else, is turned away here without waking the bot.
  if (PAYPAL_HEADERS.some((h) => !headers[h]) || !/^https:\/\/[a-z0-9.-]+\.paypal\.com\//.test(headers['paypal-cert-url'])) return json({ error: 'bad_request' }, 400);
  try {
    const r = await fetch(c.botApiBase + '/api/breach-paypal', { method: 'POST', body, headers, signal: AbortSignal.timeout(45000) });
    return new Response(await r.text(), { status: r.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  } catch {
    return json({ error: 'bot_unreachable' }, 502);        // PayPal sends it again later
  }
}

// The app asking about its license. It has no sign-in: the bot checks its license key and its PC's proof itself.
const BREACH_PATH = /^\/api\/breach\/(?:start|activate|check)$/;
async function breachProxy(request, c, url) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (!c.botApiBase) return json({ error: 'not_configured' }, 503);
  if (Number(request.headers.get('content-length') || '0') > 8192) return json({ error: 'too_large' }, 413);
  const body = await request.text();
  if (body.length > 8192) return json({ error: 'too_large' }, 413);
  try {
    const r = await fetch(c.botApiBase + url.pathname, {
      method: 'POST', body, signal: AbortSignal.timeout(70000),
      headers: { 'content-type': 'application/json', 'x-app-address': request.headers.get('cf-connecting-ip') || '' },
    });
    return new Response(await r.text(), { status: r.status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
  } catch {
    return json({ error: 'bot_unreachable' }, 502);
  }
}

// The key manager (/admin-keys and its part of the admin page). Who is asking comes from their sign-in, never the page. The bot
// decides who may see it: only its owner and the people they picked, so being a site admin or a server's admin isn't enough.
// For everyone else it doesn't exist: they get the same "not found" as for an address that was never there.
const KEY_ACTIONS = new Set(['approve', 'deny', 'send', 'grant', 'replace', 'reset', 'disable', 'enable', 'delete', 'manager', 'shop_save', 'shop_post']);
// The buy message's wording, cut to size here and again by the bot.
function keyShop(v) {
  if (!v || typeof v !== 'object') return null;
  const methods = (Array.isArray(v.methods) ? v.methods : []).slice(0, 8).map((m) => ({ name: str(m && m.name, 40), details: str(m && m.details, 200), kind: m && m.kind === 'paypal' ? 'paypal' : 'ticket' }));
  return { title: str(v.title, 80), about: str(v.about, 500), price: str(v.price, 60), perks: str(v.perks, 800), after: str(v.after, 300), amount: str(v.amount, 10), currency: str(v.currency, 3), methods };
}
async function keysFor(c, viewer) {
  const res = await bot(c, '/api/breach-admin?viewer_id=' + viewer);
  const can = res.status === 200 && res.data && res.data.can;
  return { res, down: !can, allowed: !!can && !!(can.see || can.grant || can.manage) };
}

async function keysApi(request, c, url, secure, s) {
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'not_found' }, 404);
  if (request.method === 'POST' && request.headers.get('origin') !== url.origin) return json({ error: 'bad_origin' }, 403);
  if (!s.session) return json({ error: 'signed_out' }, 401, [hintCookie(false, secure)]);
  const viewer = String(s.session.user.id);
  if (request.method === 'GET') {
    const { res, down, allowed } = await keysFor(c, viewer);
    if (down) return json({ error: 'bot_error' }, 503);
    return allowed ? json(res.data) : json({ error: 'not_found' }, 404);
  }
  const body = await readJson(request, 8000);
  if (!body || !KEY_ACTIONS.has(body.action)) return json({ error: 'not_found' }, 404);
  const res = await bot(c, '/api/breach-admin', { method: 'POST', body: JSON.stringify({
    viewer_id: viewer, viewer_name: s.session.user.username || s.session.user.name, action: body.action, id: str(body.id, 20), user: str(body.user, 100),
    days: str(body.days, 5), shop: keyShop(body.shop), channel: str(body.channel, 25), see: body.see === true, grant: body.grant === true, manage: body.manage === true }) });
  if (res.status === 403 || res.status === 404) return json({ error: 'not_found' }, 404);
  if (res.status === 502 && res.data) return json({ error: 'bot_error', message: str(res.data.error) }, 502);
  return botAnswer(res) || json(res.data);
}

// Completed Breach Plus sales, for the graph on /admin-keys. The bot tells the site about a sale only once it's complete (paid, approved
// and the key delivered), with the shared key that only the bot and this site hold. All that's kept is the order number and when it
// happened, in the site's own database, so nothing here says who bought or what they paid. Each order number counts once.
const SALE_REF = /^BRP-\d{6,12}$/;
const salesPrepared = new WeakMap();
async function salesDb(env) {
  const db = database(env);
  if (!db) return null;
  if (!salesPrepared.has(db)) {
    const p = db.prepare('CREATE TABLE IF NOT EXISTS breach_sales (ref TEXT PRIMARY KEY, at INTEGER NOT NULL)').run();
    salesPrepared.set(db, p);
    p.catch(() => salesPrepared.delete(db));
  }
  await salesPrepared.get(db);
  return db;
}
async function salesHook(request, env, c) {
  // Without the bot's key this address doesn't exist.
  if (!c.botApiKey || !safeEqual(String(request.headers.get('x-api-key') || ''), c.botApiKey)) return json({ error: 'not_found' }, 404);
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const body = await readJson(request, 20000);
  const list = body && Array.isArray(body.sales) ? body.sales : null;
  if (!list || !list.length || list.length > 200) return json({ error: 'bad_request' }, 400);
  const latest = Math.floor(Date.now() / 1000) + 300;
  const sales = list.filter((x) => x && typeof x.ref === 'string' && SALE_REF.test(x.ref) && Number.isSafeInteger(x.at) && x.at >= 1600000000 && x.at <= latest);
  try {
    const db = await salesDb(env);
    if (!db) return json({ error: 'no_database' }, 503);
    if (sales.length) await db.batch(sales.map((x) => db.prepare('INSERT OR IGNORE INTO breach_sales (ref, at) VALUES (?, ?)').bind(x.ref, x.at)));
  } catch {
    return json({ error: 'database_error' }, 503);         // the bot sends them again later
  }
  return json({ ok: true, saved: sales.length });
}
// The graph's numbers: only when each sale completed, for the same people the bot lets see the keys page.
async function salesApi(request, env, c, secure, s) {
  if (request.method !== 'GET') return json({ error: 'not_found' }, 404);
  if (!s.session) return json({ error: 'signed_out' }, 401, [hintCookie(false, secure)]);
  const { down, allowed } = await keysFor(c, String(s.session.user.id));
  if (down) return json({ error: 'bot_error' }, 503);
  if (!allowed) return json({ error: 'not_found' }, 404);
  try {
    const db = await salesDb(env);
    if (!db) return json({ error: 'no_database' }, 503);
    const rows = await db.prepare('SELECT at FROM breach_sales ORDER BY at LIMIT 50000').all();
    return json({ sales: (rows.results || []).map((r) => r.at), now: Math.floor(Date.now() / 1000) });
  } catch {
    return json({ error: 'database_error' }, 503);
  }
}

async function keysPage(request, env, ctx, c, url, secure, s) {
  if (!s.account) return withSecurity(redirect('/login?back=/admin-keys', [hintCookie(false, secure)]));
  const { down, allowed } = s.session ? await keysFor(c, String(s.session.user.id)) : { allowed: false };
  if (allowed) return servePage(request, env, ctx, s, { noStore: true, count: false });
  if (down) return htmlResponse(request.method === 'HEAD' ? null : messagePage({ title: 'BEV | Try again', tag: 'BEV', heading: "BEV isn't answering",
    text: 'It may be restarting. Try again in a minute.' }), 503);
  return servePage(new Request(new URL('/no-such-page', url), request), env, ctx, s, { count: false });
}

/* ---------- Padloom's bug reports ---------- */

// padloom.app saying there's a new report. Anyone could send this, so it's only a number and a code: the report itself is
// fetched from padloom.app with them, and a made-up one stops there without waking the bot. BEV posts it where its owner
// chose. Any answer but "ok" makes padloom.app try again later.
async function padloomReport(request, env, c) {
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  const told = await readJson(request, 300);
  if (!told || !Number.isSafeInteger(told.id) || told.id < 1 || typeof told.code !== 'string' || !/^[0-9a-f]{32}$/.test(told.code)) return json({ error: 'bad_request' }, 400);
  let report;
  try {
    const r = await fetch(`${str(env.PADLOOM_SITE) || 'https://padloom.app'}/api/report/handed?id=${told.id}`, {
      headers: { accept: 'application/json', 'x-padloom-code': told.code }, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    if (r.status === 404) return json({ error: 'not_found' }, 404);
    if (r.status !== 200) return json({ error: 'padloom_unreachable' }, 502);
    report = await r.json();
  } catch {
    return json({ error: 'padloom_unreachable' }, 502);
  }
  const res = await bot(c, '/api/padloom-report', { method: 'POST', body: JSON.stringify({ report, code: told.code }), timeout: 42000 });
  return res.status === 200 && res.data && res.data.ok === true ? json({ ok: true }) : json({ error: 'later' }, 503);
}

// Where those reports go, on /admin-padloom. The bot decides who may see and change it, by their Discord ID: only its owner,
// because reports hold people's contact details. For everyone else, site admins too, the page doesn't exist.
async function padloomFor(c, viewer) {
  const res = await bot(c, '/api/padloom-admin?viewer_id=' + viewer);
  return { res, down: res.status !== 200 || !res.data || typeof res.data.can !== 'boolean', allowed: res.status === 200 && !!res.data && res.data.can === true };
}

async function padloomApi(request, c, url, secure, s) {
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'not_found' }, 404);
  if (request.method === 'POST' && request.headers.get('origin') !== url.origin) return json({ error: 'bad_origin' }, 403);
  if (!s.session) return json({ error: 'signed_out' }, 401, [hintCookie(false, secure)]);
  const viewer = String(s.session.user.id);
  if (request.method === 'GET') {
    const { res, down, allowed } = await padloomFor(c, viewer);
    if (res.status === 404) return json({ error: 'bot_outdated' }, 501);
    if (down) return json({ error: 'bot_error' }, 503);
    return allowed ? json(res.data) : json({ error: 'not_found' }, 404);
  }
  const body = await readJson(request, 4000);
  if (!body || (body.action !== 'save' && body.action !== 'test')) return json({ error: 'bad_request' }, 400);
  const v = body.settings && typeof body.settings === 'object' ? body.settings : {};
  const settings = { on: v.on === true, channel: str(v.channel, 25), role: str(v.role, 25), kinds: (Array.isArray(v.kinds) ? v.kinds : []).slice(0, 20).map((k) => str(k, 20)),
    picture: v.picture === true, details: v.details === true, contact: v.contact === true };
  const res = await bot(c, '/api/padloom-admin', { method: 'POST', body: JSON.stringify({ viewer_id: viewer, action: body.action, settings }) });
  if (res.status === 403) return json({ error: 'not_found' }, 404);
  if (res.status === 404) return json({ error: 'bot_outdated' }, 501);
  if (res.status === 502 && res.data) return json({ error: 'bot_error', message: str(res.data.error) }, 502);
  return botAnswer(res) || json(res.data);
}

async function padloomPage(request, env, ctx, c, url, secure, s) {
  if (!s.account) return withSecurity(redirect('/login?back=/admin-padloom', [hintCookie(false, secure)]));
  const { down, allowed } = s.session ? await padloomFor(c, String(s.session.user.id)) : { allowed: false };
  if (allowed) return servePage(request, env, ctx, s, { noStore: true, count: false });
  if (down) return htmlResponse(request.method === 'HEAD' ? null : messagePage({ title: 'BEV | Try again', tag: 'BEV', heading: "BEV isn't answering",
    text: 'It may be restarting. Try again in a minute.' }), 503);
  return servePage(new Request(new URL('/no-such-page', url), request), env, ctx, s, { count: false });
}

async function api(request, c, url, secure, s, env) {
  const path = url.pathname;
  if (LINK_PATH.test(path)) return linkProxy(request, c, url);
  if (path === '/api/i18n') return i18nApi(request, c, url, env);
  if (path === '/api/premium' || path === '/api/premium/checkout' || path === '/api/premium/manage') return premiumApi(request, env, c, url, s, path);
  if (path === '/api/status' || path === '/api/leaderboard' || path === '/api/directory') return publicApi(request, c, url, env);
  if (!Object.prototype.hasOwnProperty.call(PRIVATE, path)) return json({ error: 'not_found' }, 404);
  if (!PRIVATE[path].includes(request.method)) return json({ error: 'method_not_allowed' }, 405);
  if (!c.sessionSecret || !c.clientSecret) return json({ error: 'not_configured' }, 503);
  if (request.method === 'POST' && request.headers.get('origin') !== url.origin) return json({ error: 'bad_origin' }, 403);

  const session = s.session;
  // Cheap on purpose: the top bar asks this on page loads, so it never calls Discord.
  // "admin" only decides whether the top bar shows the Admin tab; /admin and its API check again.
  if (path === '/api/me') {
    if (!s.account) return json({ error: 'signed_out' }, 401, [hintCookie(false, secure)]);
    const a = s.account;
    return json({ user: session ? session.user : null, admin: s.admin, account: { username: a.username, display_name: a.display_name, avatar: imageUrl('a', a),
      email_verified: !!a.email_verified, lang: a.lang || null, discord: !!a.discord_id, discord_ok: !!(session && session.tok) } });
  }
  if (!s.account) return json({ error: 'signed_out' }, 401, [hintCookie(false, secure)]);
  if (!session) return json({ error: 'discord_not_linked' }, 403);
  if (!session.tok && path !== '/api/suggest' && !path.startsWith('/api/support/') && path !== '/api/appeal' && path !== '/api/bracket') return json({ error: 'discord_relink' }, 403);
  if (path === '/api/suggest') return sendSuggestion(request, c, s);
  if (path === '/api/appeal') return banAppeal(request, c, url, s);
  if (path.startsWith('/api/support/')) return supportChat(request, c, url, s, path);
  // A tournament bracket: anyone signed in can ask, and the bot only answers members of that server.
  if (path === '/api/bracket') {
    const guildId = url.searchParams.get('guild_id') || '';
    const id = url.searchParams.get('id') || '';
    if (!ID_RE.test(guildId) || !/^\d{1,10}$/.test(id)) return json({ error: 'bad_request' }, 400);
    const res = await bot(c, '/api/bracket?guild_id=' + guildId + '&id=' + id + '&viewer_id=' + String(session.user.id));
    if (res.status === 403 || res.status === 404) return json(res.data || { error: 'not_found' }, res.status);
    return botAnswer(res) || json(res.data);
  }

  let view;
  try {
    view = await loadView(session, c, path === '/api/servers' && url.searchParams.get('fresh') === '1');
  } catch (e) {
    if (e instanceof Upstream && e.status === 401) return json({ error: 'discord_relink' }, 403);
    return json({ error: 'discord_unavailable' }, 502);
  }

  if (path === '/api/servers') {
    await rememberOwnedServers(env, s.account, view);
    return json({ user: session.user, ...view });
  }

  // Only a server this user administers (or was given Dashboard Access in) and BEV is in. The bot also checks it is in the server.
  const allowed = (id) => typeof id === 'string' && ID_RE.test(id) && view.servers.some((s) => s.id === id && s.dashboard);
  // Who is looking, for the bot: someone who isn't an admin there only gets the parts they were given.
  allowed.siteAdmin = !!s.admin;     // BEV's site admins: some bot actions (like Role Permissions) skip the server's own rules for them
  allowed.viewer = (id) => {
    const server = view.servers.find((s) => s.id === id);
    return { viewer_id: String(session.user.id), viewer_full: !!server && server.access !== 'limited', viewer_main: !!s.mainAdmin };
  };
  const viewerQuery = (id) => { const v = allowed.viewer(id); return '&viewer_id=' + v.viewer_id + '&viewer_full=' + (v.viewer_full ? '1' : '0') + '&viewer_main=' + (v.viewer_main ? '1' : '0'); };

  if (path === '/api/level-roles') return levelRoles(request, c, url, session, allowed);
  if (path === '/api/messages') return sendMessage(request, c, session, allowed);
  if (path === '/api/action') return webAction(request, c, session, allowed);
  if (path === '/api/preview') return previewApi(request, c, session, allowed);
  if (path === '/api/members') return findMembers(c, url, allowed);
  // Open dashboards ask this every few seconds: when the server's Dashboard Access changes, the stamp changes and they reload.
  if (path === '/api/access-stamp') {
    const guildId = url.searchParams.get('guild_id') || '';
    if (!ID_RE.test(guildId)) return json({ error: 'bad_request' }, 400);
    if (!allowed(guildId)) return json({ error: 'forbidden' }, 403);
    const res = await bot(c, '/api/access-stamp?guild_id=' + guildId);
    return botAnswer(res) || json(res.data);
  }

  if (request.method === 'GET') {
    const guildId = url.searchParams.get('guild_id') || '';
    if (!ID_RE.test(guildId)) return json({ error: 'bad_request' }, 400);
    if (!allowed(guildId)) return json({ error: 'forbidden' }, 403);
    const lang = /^[a-z]{2}$/.test(s.account.lang || '') ? s.account.lang : (/^[a-z]{2}$/.test(url.searchParams.get('lang') || '') ? url.searchParams.get('lang') : '');
    const tz = /^[A-Za-z_]+(?:\/[A-Za-z0-9_+-]+){0,2}$/.test(url.searchParams.get('tz') || '') ? url.searchParams.get('tz') : '';
    const res = await bot(c, '/api/config?guild_id=' + guildId + viewerQuery(guildId) + '&viewer_lang=' + lang + '&viewer_tz=' + encodeURIComponent(tz));
    return botAnswer(res) || json(res.data);
  }

  const length = Number(request.headers.get('content-length') || '0');
  if (length > MAX_BODY) return json({ error: 'too_large' }, 413);
  let text;
  try { text = await request.text(); } catch { return json({ error: 'bad_request' }, 400); }
  if (text.length > MAX_BODY) return json({ error: 'too_large' }, 413);
  let body;
  try { body = JSON.parse(text); } catch { return json({ error: 'bad_request' }, 400); }
  const guildId = body && body.guild_id;
  if (typeof guildId !== 'string' || !ID_RE.test(guildId)) return json({ error: 'bad_request' }, 400);
  if (!allowed(guildId)) return json({ error: 'forbidden' }, 403);
  const save = cleanSave(body, guildId, `${session.user.name} (${session.user.id}) on the website`);
  if (!save) return json({ error: 'bad_request' }, 400);
  const res = await bot(c, '/api/config', { method: 'POST', body: JSON.stringify({ ...save, ...allowed.viewer(guildId) }) });
  return botAnswer(res) || json({ ok: true, notes: (Array.isArray(res.data.notes) ? res.data.notes : []).slice(0, 80).map((n) => str(n, 500)), config: res.data.config });
}

/* ---------- making level roles (BEV creates roles named after levels, for a server you administer) ---------- */

async function levelRoles(request, c, url, session, allowed) {
  if (request.method === 'GET') {
    const guildId = url.searchParams.get('guild_id') || '';
    if (!ID_RE.test(guildId)) return json({ error: 'bad_request' }, 400);
    if (!allowed(guildId)) return json({ error: 'forbidden' }, 403);
    const v = allowed.viewer(guildId);
    const res = await bot(c, '/api/level-roles?guild_id=' + guildId + '&viewer_id=' + v.viewer_id + '&viewer_full=' + (v.viewer_full ? '1' : '0') + '&viewer_main=' + (v.viewer_main ? '1' : '0'));
    return levelRolesProblem(res) || json({ job: cleanLevelJob(res.data.job) });
  }
  const body = await readJson(request, 2000);
  const guildId = body && body.guild_id;
  const count = body && body.count;
  if (typeof guildId !== 'string' || !ID_RE.test(guildId) || !Number.isInteger(count) || count < 1 || count > 100) return json({ error: 'bad_request' }, 400);
  if (!allowed(guildId)) return json({ error: 'forbidden' }, 403);
  const res = await bot(c, '/api/level-roles', {
    method: 'POST', body: JSON.stringify({ guild_id: guildId, count, actor: `${session.user.name} (${session.user.id}) on the website`, ...allowed.viewer(guildId) }),
  });
  return levelRolesProblem(res) || json({ ok: true, job: cleanLevelJob(res.data.job) });
}

function levelRolesProblem(res) {
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 401) return json({ error: 'bot_rejected_key' }, 502);
  if (res.status === 403) return json({ error: 'no_access' }, 403);
  if (res.status === 404 && !(res.data && res.data.error)) return json({ error: 'bot_outdated' }, 501);
  if (res.status === 404) return json({ error: 'bot_not_in_server' }, 404);
  if (res.status === 503) return json({ error: 'bot_starting' }, 503);
  if (res.status === 409) return json({ error: 'busy' }, 409);
  if (res.status === 400) return json({ error: 'refused', message: str(res.data && res.data.error, 300) }, 400);
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') return json({ error: 'bot_error', status: res.status }, 502);
  return null;
}

function cleanLevelJob(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  return {
    state: j.state === 'running' ? 'running' : 'done',
    levels: (Array.isArray(j.levels) ? j.levels : []).filter((n) => Number.isInteger(n) && n >= 1 && n <= 100).slice(0, 100),
    total: whole(j.total), done: whole(j.done), created: whole(j.created), reused: whole(j.reused),
    failed: (Array.isArray(j.failed) ? j.failed : []).slice(0, 25).map((f) => ({ level: whole(f && f.level), reason: str(f && f.reason, 200) })),
    started: whole(j.started_at), finished: whole(j.finished_at) || null,
  };
}

/* ---------- the Message Designer: send a saved message, or update the copy sent before, in a server you administer ---------- */

const TEMPLATE_RE = /^[a-z0-9]{4,12}$/;
const MESSAGE_LINK_RE = /^https:\/\/discord\.com\/channels\/\d{5,25}\/\d{5,25}\/\d{5,25}$/;

async function sendMessage(request, c, session, allowed) {
  const body = await readJson(request, 2000);
  const guildId = body && body.guild_id;
  const templateId = body && body.template_id;
  const mode = body && body.mode;
  if (typeof guildId !== 'string' || !ID_RE.test(guildId) || typeof templateId !== 'string' || !TEMPLATE_RE.test(templateId)
      || (mode !== 'send' && mode !== 'update')) return json({ error: 'bad_request' }, 400);
  if (!allowed(guildId)) return json({ error: 'forbidden' }, 403);
  const res = await bot(c, '/api/custom-messages/send', {
    method: 'POST', body: JSON.stringify({ guild_id: guildId, template_id: templateId, mode, actor: `${session.user.name} (${session.user.id}) on the website`, ...allowed.viewer(guildId) }),
  });
  return levelRolesProblem(res) || json({ ok: true, posted: cleanPosted(res.data.posted) });
}

/* ---------- buttons on dashboard cards, and the member search, for a server you administer ---------- */

// What a button sends: a few simple values, like a member's id, an amount or a role.
function cleanValues(v) {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  const entries = Object.entries(v);
  if (entries.length > 20) return null;
  for (const [k, value] of entries) {
    if (!KEY_RE.test(k)) return null;
    if (typeof value === 'string') out[k] = value.slice(0, 500);
    else if (typeof value === 'number' && Number.isFinite(value)) out[k] = value;
    else if (typeof value === 'boolean') out[k] = value;
    else return null;
  }
  return out;
}

// The bot's extra answer (a member's numbers, scan results, the emoji list): plain values only, trimmed.
function cleanData(v, depth = 0) {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') return v.slice(0, 1000);
  if (depth > 4) return null;
  if (Array.isArray(v)) return v.slice(0, 250).map((x) => cleanData(x, depth + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 40)) if (KEY_RE.test(k)) out[k] = cleanData(x, depth + 1);
    return out;
  }
  return null;
}

// Preview buttons: the bot builds a feature's messages (with the card's unsaved settings) without sending them.
const PICTURE_DATA_RE = /^data:image\/(png|gif|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;
function cleanPreview(v, depth = 0, key = '') {
  if (v === null || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    if (key === 'data') return v.length <= 2100000 && PICTURE_DATA_RE.test(v) ? v : null;
    return v.slice(0, 6000);
  }
  if (depth > 12) return null;
  if (Array.isArray(v)) return v.slice(0, 100).map((x) => cleanPreview(x, depth + 1));
  if (typeof v === 'object') {
    const out = {};
    for (const [k, x] of Object.entries(v).slice(0, 60)) if (KEY_RE.test(k)) out[k] = cleanPreview(x, depth + 1, k);
    return out;
  }
  return null;
}

async function previewApi(request, c, session, allowed) {
  const body = await readJson(request, 150000);
  const guildId = body && body.guild_id;
  const feature = body && body.feature;
  const item = body && body.item;
  const draft = body && body.draft;
  if (typeof guildId !== 'string' || !ID_RE.test(guildId) || typeof feature !== 'string' || !KEY_RE.test(feature)
      || (item !== undefined && item !== null && (typeof item !== 'string' || !KEY_RE.test(item)))
      || (draft !== undefined && (draft === null || typeof draft !== 'object' || Array.isArray(draft)))) return json({ error: 'bad_request' }, 400);
  if (!allowed(guildId)) return json({ error: 'forbidden' }, 403);
  const res = await bot(c, '/api/preview', {
    method: 'POST',
    body: JSON.stringify({ guild_id: guildId, feature, item: item || null, draft: draft || {}, actor_id: session.user.id,
                          actor_name: str(session.user.username || session.user.name, 64) || null, ...allowed.viewer(guildId) }),
  });
  if (res.status === 404 && res.data && typeof res.data.error === 'string' && !/server/i.test(res.data.error)) return json({ error: 'invalid', message: str(res.data.error) }, 400);
  return botAnswer(res) || json(cleanPreview(res.data));
}

async function webAction(request, c, session, allowed) {
  const body = await readJson(request, 8000);
  const guildId = body && body.guild_id;
  const owner = body && body.owner;
  const action = body && body.action;
  const values = cleanValues(body && body.values);
  if (typeof guildId !== 'string' || !ID_RE.test(guildId) || typeof owner !== 'string' || !KEY_RE.test(owner)
      || typeof action !== 'string' || !KEY_RE.test(action) || values === null) return json({ error: 'bad_request' }, 400);
  if (!allowed(guildId)) return json({ error: 'forbidden' }, 403);
  const res = await bot(c, '/api/action', {
    method: 'POST',
    body: JSON.stringify({ guild_id: guildId, owner, action, values, actor: `${session.user.name} (${session.user.id}) on the website`, actor_id: session.user.id, site_admin: !!allowed.siteAdmin, ...allowed.viewer(guildId) }),
  });
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 401) return json({ error: 'bot_rejected_key' }, 502);
  if (res.status === 403) return json({ error: 'no_access' }, 403);
  if (res.status === 404) {
    // The bot says which: it isn't in that server, or (an older bot) it doesn't know this button yet.
    return res.data && res.data.error === 'BEV is not in that server' ? json({ error: 'bot_not_in_server' }, 404) : json({ error: 'bot_outdated' }, 501);
  }
  if (res.status === 503) return json({ error: 'bot_starting' }, 503);
  if ([400, 409, 504].includes(res.status)) return json({ error: 'refused', message: str(res.data && res.data.error, 400) }, res.status === 504 ? 504 : 400);
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') return json({ error: 'bot_error', status: res.status }, 502);
  return json({ ok: true, note: str(res.data.note, 1000) || null, reload: res.data.reload === true, data: cleanData(res.data.data) });
}

async function findMembers(c, url, allowed) {
  const guildId = url.searchParams.get('guild_id') || '';
  const q = (url.searchParams.get('q') || '').slice(0, 40);
  if (!ID_RE.test(guildId)) return json({ error: 'bad_request' }, 400);
  if (!allowed(guildId)) return json({ error: 'forbidden' }, 403);
  const v = allowed.viewer(guildId);
  const res = await bot(c, '/api/members?guild_id=' + guildId + '&q=' + encodeURIComponent(q) + '&viewer_id=' + v.viewer_id + '&viewer_full=' + (v.viewer_full ? '1' : '0') + '&viewer_main=' + (v.viewer_main ? '1' : '0'));
  const problem = levelRolesProblem(res);
  if (problem) return problem;
  return json({ members: (Array.isArray(res.data.members) ? res.data.members : []).slice(0, 20).map((m) => ({
    id: ID_RE.test(String(m && m.id)) ? String(m.id) : '', name: str(m && m.name, 64), display: str(m && m.display, 64), avatar: str(m && m.avatar, 300),
  })).filter((m) => m.id) });
}

function cleanPosted(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
  const url = str(p.url, 200);
  return { channel: ID_RE.test(String(p.channel)) ? String(p.channel) : null, channel_name: str(p.channel_name, 100) || null,
           at: whole(p.at), url: MESSAGE_LINK_RE.test(url) ? url : null };
}

/* ---------- security headers on everything this file sends ---------- */

const SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data: blob: https:; media-src 'self' blob: https:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-src 'none'; frame-ancestors 'none'",
  'strict-transport-security': 'max-age=31536000; includeSubDomains',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};

function withSecurity(res, extra = {}) {
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) if (!headers.has(k)) headers.set(k, v);
  for (const [k, v] of Object.entries(extra)) headers.set(k, v);
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

const esc = (s) => String(s).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);

/* ---------- site settings: maintenance mode and the banner (D1 database SITE_DB) ---------- */

const BLANK = {
  maintenance: { on: false, message: DEFAULT_MESSAGE, minutes: 0, until: null, showUntil: true, at: 0, by: '' },
  banner: { on: false, text: '', link: '', linkText: '', style: 'info', id: '', at: 0, by: '' },
  // Site admins added or removed on /admin, on top of the main list (SITE_ADMIN_IDS or the built-in one).
  admins: { added: [], mainAdded: [], demoted: [], removed: [], at: 0, by: '' },
  // 4.64: what each regular admin can see and do on /admin: { perms: { "<id>": { section: "off" | "view" | "full" } } }
  adminPerms: { perms: {}, at: 0, by: '' },
};

const ADMINS_MAX = 25;

// Who is a site admin right now, and which kind. Main and regular admins can both use /admin; only the accounts in
// ADMIN_MANAGER_IDS can change who is an admin and whether each is main or regular. The built-in/Cloudflare list is
// the starting point; what main admins change on /admin is saved as: added (regular), mainAdded, demoted, removed.
const idList = (v) => [...new Set((Array.isArray(v) ? v : []).map(String).filter((id) => ID_RE.test(id)))];

function deriveAdmins(baseMain, st) {
  const R = new Set(idList(st.removed)), D = new Set(idList(st.demoted)), MA = new Set(idList(st.mainAdded));
  const main = [...new Set([...baseMain, ...MA])].filter((id) => !D.has(id) && !R.has(id));
  const regular = [...new Set([...DEFAULT_REGULAR_ADMIN_IDS, ...idList(st.added), ...D])].filter((id) => !R.has(id) && !main.includes(id));
  return { main, regular };
}

function applyAdmins(c, site) {
  if (!c.baseMainIds) c.baseMainIds = c.adminIds.slice();
  const d = deriveAdmins(c.baseMainIds, (site && site.admins) || {});
  c.mainAdminIds = d.main.length ? d.main : c.baseMainIds.slice();      // never zero main admins
  c.addedAdminIds = d.regular.filter((id) => !c.mainAdminIds.includes(id));
  c.adminIds = [...c.mainAdminIds, ...c.addedAdminIds];
  return c;
}

// action: add (role main|regular), remove, set (role main|regular: change an existing admin's kind)
async function changeAdmins(request, env, c, s) {
  const body = await readJson(request, 2000);
  let id = body && String(body.id || '').trim();
  const action = body && body.action;
  const role = body && body.role === 'main' ? 'main' : 'regular';
  // Admins are picked by their website username; their linked Discord account is what the site checks.
  if (body && body.username && !id) {
    const db = await accountDb(env);
    const target = db ? await accountBy(db, 'username_lc', cleanUsername(body.username)) : null;
    if (!target) return json({ error: 'no_such_account' }, 404);
    if (!target.discord_id) return json({ error: 'account_no_discord' }, 400);
    id = String(target.discord_id);
  }
  if (!ID_RE.test(id || '') || !['add', 'remove', 'set'].includes(action)) return json({ error: 'bad_request' }, 400);
  const me = String(s.session.user.id);
  if (!ADMIN_MANAGER_IDS.includes(me)) return json({ error: 'not_manager' }, 403);
  if (!database(env)) return json({ error: 'no_database' }, 503);
  const base = config(env).adminIds;
  const baseRegular = DEFAULT_REGULAR_ADMIN_IDS;
  const cur = s.site.admins || {};
  const st = { added: new Set(idList(cur.added)), mainAdded: new Set(idList(cur.mainAdded)), demoted: new Set(idList(cur.demoted)), removed: new Set(idList(cur.removed)) };
  const isAdmin = c.adminIds.includes(id);
  const makeRole = (kind) => {
    st.removed.delete(id);
    if (kind === 'main') {
      st.demoted.delete(id); st.added.delete(id);
      if (!base.includes(id)) st.mainAdded.add(id);
    } else {
      st.mainAdded.delete(id);
      if (base.includes(id)) st.demoted.add(id);
      else if (!baseRegular.includes(id)) st.added.add(id);
    }
  };
  if (action === 'add') {
    if (isAdmin) return json({ error: 'already_admin' }, 400);
    makeRole(role);
    if (st.added.size + st.mainAdded.size > ADMINS_MAX) return json({ error: 'too_many_admins' }, 400);
  } else if (action === 'remove') {
    if (id === me) return json({ error: 'cant_remove_self' }, 400);
    if (!isAdmin) return json({ error: 'not_admin' }, 400);
    st.added.delete(id); st.mainAdded.delete(id); st.demoted.delete(id);
    if (base.includes(id) || baseRegular.includes(id)) st.removed.add(id);
  } else {
    if (id === me) return json({ error: 'cant_change_self' }, 400);
    if (!isAdmin) return json({ error: 'not_admin' }, 400);
    makeRole(role);
  }
  if (!deriveAdmins(base, Object.fromEntries(Object.entries(st).map(([k, v]) => [k, [...v]]))).main.length) return json({ error: 'need_main_admin' }, 400);
  try {
    await saveSetting(env, 'admins', { added: [...st.added], mainAdded: [...st.mainAdded], demoted: [...st.demoted], removed: [...st.removed] }, `${s.session.user.name} (${me})`);
  } catch {
    return json({ error: 'database_error' }, 503);
  }
  const site = await loadSite(env);
  const fresh = applyAdmins(config(env), site);
  return json(await adminState(env, fresh, { ...s, site }, site));
}

function database(env) {
  const db = env.SITE_DB;
  return db && typeof db.prepare === 'function' ? db : null;
}

// Creates the two tables the first time each copy of this file uses the database.
const prepared = new WeakMap();
async function ready(db) {
  if (!prepared.has(db)) {
    const p = db.batch([
      db.prepare('CREATE TABLE IF NOT EXISTS site_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT)'),
      db.prepare('CREATE TABLE IF NOT EXISTS page_views (day TEXT NOT NULL, path TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0, '
        + 'visits INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, path))'),
      db.prepare('CREATE TABLE IF NOT EXISTS update_seen (user_id TEXT PRIMARY KEY, version TEXT NOT NULL, seen_at INTEGER NOT NULL)'),
    ]);
    prepared.set(db, p);
    p.catch(() => prepared.delete(db));
  }
  await prepared.get(db);
  return db;
}

let siteCache = { db: null, at: 0, value: null };

// Maintenance and banner settings. Read at most every SETTINGS_TTL per copy. If the database can't be read
// (a Cloudflare problem, or the free daily limit), the last settings this copy knew are kept.
async function loadSite(env) {
  const db = database(env);
  if (!db) return { ...structuredClone(BLANK), database: false };
  if (siteCache.db === db && siteCache.value && Date.now() - siteCache.at < SETTINGS_TTL) return siteCache.value;
  try {
    await ready(db);
    const { results } = await db.prepare('SELECT key, value, updated_at, updated_by FROM site_settings').all();
    const value = { ...structuredClone(BLANK), database: true };
    for (const row of results || []) {
      if (!Object.prototype.hasOwnProperty.call(BLANK, row.key)) continue;
      try {
        value[row.key] = { ...BLANK[row.key], ...JSON.parse(row.value), at: Number(row.updated_at) || 0, by: str(row.updated_by, 120) };
      } catch { /* a damaged row: keep the blank setting */ }
    }
    siteCache = { db, at: Date.now(), value };
    return value;
  } catch {
    if (siteCache.db === db && siteCache.value) return siteCache.value;
    return { ...structuredClone(BLANK), database: true, error: true };
  }
}

async function saveSetting(env, key, value, by) {
  const db = await ready(database(env));
  await db.prepare('INSERT INTO site_settings (key, value, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4) '
    + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by')
    .bind(key, JSON.stringify(value), Date.now(), by).run();
  siteCache = { db: null, at: 0, value: null }; // this copy uses the new settings straight away; others within SETTINGS_TTL
}

// Maintenance is on until an admin turns it off, or until its end time passes (it then ends by itself).
const maintenanceOn = (m) => !!m && m.on === true && (!m.until || Date.now() < m.until);

/* ---------- pages this file writes: the maintenance page and short notices ---------- */

const ARROW = '<span class="plus"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3.5" stroke-linecap="round" '
  + 'stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg></span>';

function ukTime(t) {
  return new Intl.DateTimeFormat('en-GB', { timeZone: STATS_ZONE, weekday: 'short', hour: '2-digit', minute: '2-digit' }).format(new Date(t));
}

function messagePage({ title, tag, heading, text, until = null, refresh = 0, teamLink = false }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; base-uri 'none'; form-action 'none'">
${refresh ? `<meta http-equiv="refresh" content="${refresh}">\n` : ''}<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<meta name="theme-color" content="#2563EB">
<link rel="icon" type="image/png" href="/bev-icon.png?v=3c7be32d19">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Unbounded:wght@500..800&family=Instrument+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;700&display=swap">
<link rel="stylesheet" href="/styles.css?v=e4fea59588">
</head>
<body class="notice">
<div class="hero">
<div class="floor" aria-hidden="true"></div>
<div class="orb" aria-hidden="true"></div>
<div class="scan" aria-hidden="true"></div>
<header class="wrap nav"><span class="logo disp">BEV</span></header>
<main class="wrap head">
<div class="tag mono rise">${esc(tag)}</div>
<h1 class="disp rise d1">${esc(heading)}</h1>
<p class="lead rise d2">${text}</p>
${until ? `<p class="backat rise d2"><span class="dot" aria-hidden="true"></span><span>Expected back by <time datetime="${new Date(until).toISOString()}" data-local>${esc(ukTime(until))} (UK time)</time></span></p>\n` : ''}<div class="ctablock rise d3">
<span class="ctaw"><a class="cta" href="https://discord.gg/cbevs" target="_blank" rel="noopener noreferrer">${ARROW}<span>Join the BEV Discord</span></a></span>
<p class="note">News and updates are posted in the BEV Discord server.</p>
</div>
</main>
</div>
<footer class="wrap foot">
<div class="logo disp small">BEV</div>
<p>BEV is not affiliated with or endorsed by Discord.</p>
${teamLink ? '<nav class="llinks" aria-label="Team"><a href="/login">Team sign-in</a></nav>\n' : ''}</footer>
${until ? '<script src="/maintenance.js?v=dc3f1f7bdc" defer></script>\n' : ''}</body>
</html>
`;
}

function htmlResponse(body, status, extra = {}) {
  return withSecurity(new Response(body, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', ...extra } }));
}

function maintenancePage(m, method) {
  const retry = m.until ? Math.max(60, Math.round((m.until - Date.now()) / 1000)) : 1800;
  const body = messagePage({
    title: 'BEV | Down for maintenance', tag: 'Maintenance', heading: 'Temporarily down for maintenance',
    text: esc(m.message || DEFAULT_MESSAGE).replace(/\n/g, '<br>'), until: m.until && m.showUntil ? m.until : null, refresh: 120, teamLink: true,
  });
  return htmlResponse(method === 'HEAD' ? null : body, 503, { 'retry-after': String(retry) });
}

function notAdminPage(method) {
  const body = messagePage({
    title: 'BEV | Not available', tag: 'Admin', heading: 'This page is for site admins',
    text: 'Only the BEV team can open this page. <a class="inl" href="/">Go to the home page</a>.',
  });
  return htmlResponse(method === 'HEAD' ? null : body, 403);
}

/* ---------- the announcement banner, and the reminder admins see during maintenance ---------- */

function bannerHtml(b) {
  const internal = b.link.startsWith('/');
  const link = b.link
    ? ` <a href="${esc(b.link)}"${internal ? '' : ' target="_blank" rel="noopener noreferrer"'}>${esc(b.linkText || 'Find out more')}</a>` : '';
  return `<div class="sitebanner sb-${b.style}" id="sitebanner" data-id="${esc(b.id)}" role="region" aria-label="Announcement">`
    + `<div class="wrap sbw"><p>${esc(b.text)}${link}</p><button class="sbx" id="sbclose" type="button" aria-label="Close this announcement" hidden>`
    + '<span aria-hidden="true">×</span></button></div></div>';
}

const ADMIN_NOTICE = '<div class="sitebanner sb-warning" role="status"><div class="wrap sbw"><p><b>Maintenance mode is on.</b> '
  + 'Visitors see the maintenance page. Only site admins can see the website. <a href="/admin">Manage maintenance</a></p></div></div>';

function bannerFor(site, request) {
  const b = site.banner;
  if (!b || !b.on || !b.text) return '';
  // Someone who closed this banner (same text, link and style) doesn't get it again.
  if (b.id && readCookies(request).bev_banner === b.id) return '';
  return bannerHtml(b);
}

/* ---------- visit counting: no cookies, nothing about the visitor is stored ---------- */

function pageKey(pathname) {
  const p = pathname.replace(/\.html$/, '').replace(/\/index$/, '/').replace(/(.)\/+$/, '$1');
  return Object.prototype.hasOwnProperty.call(PAGES, p) ? p : null;
}

function ukDay(t = Date.now()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: STATS_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
}

// The last n days (oldest first), counted back from a YYYY-MM-DD day.
function lastDays(today, n) {
  const [y, m, d] = today.split('-').map(Number);
  const base = Date.UTC(y, m - 1, d);
  return Array.from({ length: n }, (_, i) => new Date(base - (n - 1 - i) * 86400000).toISOString().slice(0, 10));
}

function looksLikeAPerson(request) {
  if (request.method !== 'GET') return false;
  const ua = request.headers.get('user-agent') || '';
  if (!ua || NOT_A_PERSON.test(ua)) return false;
  const purpose = (request.headers.get('sec-purpose') || request.headers.get('purpose') || '').toLowerCase();
  return !purpose.includes('prefetch') && !purpose.includes('prerender');
}

// A visit is someone arriving from outside the site. Opening another page from the site is only a page view.
function arrivedFromOutside(request, url) {
  const ref = request.headers.get('referer');
  if (!ref) return true;
  try { return new URL(ref).host !== url.host; } catch { return true; }
}

async function countView(env, key, visit) {
  const db = database(env);
  if (!db) return;
  try {
    await ready(db);
    await db.prepare('INSERT INTO page_views (day, path, views, visits) VALUES (?1, ?2, 1, ?3) '
      + 'ON CONFLICT(day, path) DO UPDATE SET views = views + 1, visits = visits + ?3').bind(ukDay(), key, visit ? 1 : 0).run();
  } catch { /* counting is best effort: the page was already sent */ }
}

async function visitStats(env) {
  const db = database(env);
  if (!db) return null;
  try {
    await ready(db);
    const days = lastDays(ukDay(), 30);
    const [series, pages, total] = await db.batch([
      db.prepare('SELECT day, SUM(views) AS views, SUM(visits) AS visits FROM page_views WHERE day >= ?1 GROUP BY day').bind(days[0]),
      db.prepare('SELECT path, SUM(views) AS views, SUM(visits) AS visits FROM page_views WHERE day >= ?1 GROUP BY path ORDER BY views DESC LIMIT 10').bind(days[0]),
      db.prepare('SELECT COALESCE(SUM(views), 0) AS views, COALESCE(SUM(visits), 0) AS visits, MIN(day) AS first FROM page_views'),
    ]);
    const byDay = new Map((series.results || []).map((r) => [r.day, r]));
    const daily = days.map((day) => ({ day, views: Number(byDay.get(day)?.views) || 0, visits: Number(byDay.get(day)?.visits) || 0 }));
    const sum = (list) => list.reduce((a, d) => ({ views: a.views + d.views, visits: a.visits + d.visits }), { views: 0, visits: 0 });
    const t = (total.results && total.results[0]) || {};
    return {
      today: daily[29], yesterday: daily[28], week: sum(daily.slice(-7)), month: sum(daily),
      all: { views: Number(t.views) || 0, visits: Number(t.visits) || 0 }, since: t.first || null, daily,
      pages: (pages.results || []).map((r) => ({ path: r.path, name: PAGES[r.path] || r.path, views: Number(r.views) || 0, visits: Number(r.visits) || 0 })),
      zone: STATS_ZONE,
    };
  } catch {
    return { error: true };
  }
}

/* ---------- serving pages: banner, maintenance reminder and counting ---------- */

async function servePage(request, env, ctx, s, { noStore = false, count = true } = {}) {
  const url = new URL(request.url);
  const inject = bannerFor(s.site, request) + (s.admin && s.down ? ADMIN_NOTICE : '');
  let req = request;
  if (inject) {
    // Ask for the whole page (not "unchanged since last time"), so the banner is always added to it.
    const headers = new Headers(request.headers);
    headers.delete('if-none-match');
    headers.delete('if-modified-since');
    req = new Request(request, { headers });
  }
  let res = await env.ASSETS.fetch(req);
  // A page that doesn't exist gets BEV's own "Page not found" page (still with the 404 status).
  if (res.status === 404 && request.method === 'GET' && (request.headers.get('accept') || '').includes('text/html')) {
    const lost = await env.ASSETS.fetch(new Request(new URL('/404', url), { headers: { accept: 'text/html' } }));
    if (lost.status === 200) res = new Response(lost.body, { status: 404, headers: lost.headers });
  }
  const html = (res.headers.get('content-type') || '').includes('text/html');
  if (res.status === 200 && html && inject && request.method === 'GET') {
    const page = await res.text();
    const headers = new Headers(res.headers);
    for (const h of ['etag', 'last-modified', 'content-length']) headers.delete(h);
    headers.set('cache-control', noStore ? 'no-store' : 'no-cache');
    res = new Response(page.replace(/<body[^>]*>/i, (tag) => tag + inject), { status: 200, headers });
  } else if (noStore) {
    res = withSecurity(res, { 'cache-control': 'no-store' });
  } else if (html) {
    // Browsers check for a newer copy of every page each time (a quick "not changed" answer when there isn't one),
    // so a new upload shows straight away instead of an old copy kept in the browser.
    res = withSecurity(res, { 'cache-control': 'no-cache' });
  }
  const key = count && res.status === 200 && html && !s.admin && looksLikeAPerson(request) ? pageKey(url.pathname) : null;
  if (key) {
    const counting = countView(env, key, arrivedFromOutside(request, url));
    if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(counting);
    else await counting;
  }
  return withSecurity(res);
}

/* ---------- page gates: the dashboard (signed in) and /admin (site admins) ---------- */

async function dashboardPage(request, env, ctx, c, secure, s) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return withSecurity(new Response('Method not allowed', { status: 405 }));
  if (!s.account) return withSecurity(redirect('/login?back=' + encodeURIComponent(new URL(request.url).pathname), [hintCookie(false, secure)]));
  if (!s.session || !s.session.tok) return withSecurity(redirect('/account?need=discord#connections'));
  let view;
  try {
    view = await loadView(s.session, c);
  } catch (e) {
    return withSecurity(redirect(e instanceof Upstream && e.status === 401 ? '/account?need=discord#connections' : '/servers.html?error=discord'));
  }
  if (!view.servers.length) return withSecurity(redirect('/servers.html?error=denied'));
  return servePage(request, env, ctx, s, { noStore: true });
}

async function adminPage(request, env, ctx, secure, s) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return withSecurity(new Response('Method not allowed', { status: 405 }));
  if (!s.account) return withSecurity(redirect('/login?back=/admin', [hintCookie(false, secure)]));
  if (!s.admin) return notAdminPage(request.method);
  return servePage(request, env, ctx, s, { noStore: true, count: false });
}

/* ---------- the admin API ---------- */

const ADMIN_ROUTES = {
  '/api/admin/state': 'GET', '/api/admin/maintenance': 'POST', '/api/admin/banner': 'POST', '/api/admin/check': 'POST',
  '/api/admin/alert': 'GET', '/api/admin/alert/send': 'POST', '/api/admin/inbox': 'GET', '/api/admin/inbox/mark': 'POST',
  '/api/admin/features': 'GET', '/api/admin/features/set': 'POST', '/api/admin/suggestions': 'GET', '/api/admin/suggestions/answer': 'POST',
  '/api/admin/support': 'GET', '/api/admin/support/act': 'POST', '/api/admin/admins': 'POST', '/api/admin/health': 'GET',
  '/api/admin/data': 'GET', '/api/admin/data/table': 'GET', '/api/admin/data/download': 'GET', '/api/admin/data/upload': 'POST',
  '/api/admin/backup': 'GET', '/api/admin/backup/set': 'POST',
  '/api/admin/premium': 'GET', '/api/admin/premium/set': 'POST', '/api/admin/premium/gift': 'POST', '/api/admin/premium/paypal-plans': 'POST',
  '/api/admin/premium/check': 'POST', '/api/admin/perms': 'POST', '/api/admin/accounts': 'GET', '/api/admin/accounts/act': 'POST',
  '/api/admin/servers': 'GET', '/api/admin/servers/notify': 'POST', '/api/admin/servers/stats': 'GET',
  '/api/admin/names': 'POST',
};

/* ---------- the inbox: what still needs setting up, which site admins can mark as done ---------- */

const INBOX_MAX_DONE = 100;
const INBOX_KEY = /^[a-z0-9_]{1,40}$/;

// What's missing on the website's side. Only names of settings are mentioned, never their values.
function siteSetupItems(env, c) {
  const items = [];
  const add = (key, title, detail, how, level = 'needed') => items.push({ key, title, detail, how, level, where: 'site' });
  if (!c.clientSecret) add('site_client_secret', 'Discord sign-in', "DISCORD_CLIENT_SECRET isn't set, so nobody can sign in to the website.",
    'In the Discord Developer Portal, open BEV → OAuth2 and copy the client secret. In Cloudflare, add it as a secret called DISCORD_CLIENT_SECRET.');
  if (!c.sessionSecret) add('site_session_secret', 'Sign-in cookie key', c.sessionSecretShort
    ? 'SESSION_SECRET is shorter than 32 characters, so sign-in is switched off.' : "SESSION_SECRET isn't set, so sign-in is switched off.",
    'In Cloudflare, add a secret called SESSION_SECRET: a random string of at least 32 characters.');
  if (!c.botToken) add('site_bot_token', "BEV's bot token on the website", "DISCORD_BOT_TOKEN isn't set, so the website can't tell which servers BEV is in.",
    'In Cloudflare, add the bot token as a secret called DISCORD_BOT_TOKEN.');
  if (!c.botApiBase) add('site_bot_address', "The bot's address", "BOT_API_BASE isn't set (or isn't a full https:// address), so the dashboard can't reach BEV.",
    "In Cloudflare, add a variable called BOT_API_BASE with the bot's web address, starting with https://.");
  if (!c.botApiKey) add('site_bot_key', 'The key shared with the bot', "BOT_API_KEY isn't set, so BEV won't answer the website.",
    "In Cloudflare, add a secret called BOT_API_KEY with exactly the same value as BOT_API_KEY in the bot's settings.");
  if (!String(env.RESEND_API_KEY || '').trim()) add('site_resend', 'Emails (Resend)', "RESEND_API_KEY isn't set, so the website can't send account emails: confirming email addresses, password resets, sign-in codes and security alerts.",
    'In Resend, add bevbotdiscord.com as a sending domain and make an API key. In Cloudflare, add it as a secret called RESEND_API_KEY. You can set EMAIL_FROM (like BEV <no-reply@bevbotdiscord.com>) to change who emails come from.');
  if (!database(env)) add('site_database', 'The site database', "No D1 database is connected as SITE_DB, so maintenance mode, the banner, visits and this inbox's ticks can't be saved.",
    'In Cloudflare, create a D1 database and bind it to this site as SITE_DB (Settings → Bindings), then upload the site again.');
  return items;
}

const cleanItem = (i) => (i && typeof i === 'object' && typeof i.key === 'string' && INBOX_KEY.test(i.key) ? {
  key: i.key, title: str(i.title, 120), detail: str(i.detail, 600), how: str(i.how, 600),
  level: i.level === 'needed' ? 'needed' : 'optional', where: i.where === 'site' ? 'site' : 'bot',
} : null);

async function loadInboxDone(env) {
  const db = database(env);
  if (!db) return {};
  try {
    await ready(db);
    const row = await db.prepare("SELECT value FROM site_settings WHERE key = 'inbox_done'").first();
    const done = row ? JSON.parse(row.value) : {};
    return done && typeof done === 'object' && !Array.isArray(done) ? done : {};
  } catch {
    return {};
  }
}

async function inboxState(env, c) {
  const items = siteSetupItems(env, c);
  let botState = 'ok';
  if (!c.botApiBase || !c.botApiKey) botState = 'not_configured';
  else {
    const res = await bot(c, '/api/setup');
    if (res.error) botState = 'unreachable';
    else if (res.status === 401) botState = 'rejected';
    else if (res.status === 404) botState = 'outdated';
    else if (res.status !== 200 || !res.data || !Array.isArray(res.data.items)) botState = 'error';
    else for (const raw of res.data.items.slice(0, 30)) { const i = cleanItem(raw); if (i && i.where === 'bot') items.push(i); }
  }
  if (botState === 'outdated') {
    items.push({ key: 'bot_update', title: 'Update the bot', detail: "The bot running now can't report what it needs, so its side of this inbox is empty.",
      how: 'Upload the newest bev_bot.py, wait for the bot to restart, then press Check again.', level: 'needed', where: 'bot' });
  }
  const done = await loadInboxDone(env);
  const open = items.map((i) => ({ ...i, done: done[i.key] ? { at: Number(done[i.key].at) || 0, by: str(done[i.key].by, 120) } : null }));
  const here = new Set(items.map((i) => i.key));
  // Ticked items that aren't reported any more: kept in the Done list with the title they had.
  const gone = Object.entries(done).filter(([k]) => !here.has(k) && INBOX_KEY.test(k)).map(([key, d]) => ({
    key, title: str(d && d.title, 120) || key, detail: '', how: '', level: 'optional', where: d && d.where === 'site' ? 'site' : 'bot',
    done: { at: Number(d && d.at) || 0, by: str(d && d.by, 120) }, fixed: true,
  }));
  return { items: open.concat(gone), bot: botState, database: !!database(env), checked: Date.now() };
}

async function markInbox(request, env, s) {
  const body = await readJson(request, 2000);
  if (!body || typeof body.key !== 'string' || !INBOX_KEY.test(body.key) || typeof body.done !== 'boolean') return json({ error: 'bad_request' }, 400);
  if (!database(env)) return json({ error: 'no_database' }, 503);
  try {
    const done = await loadInboxDone(env);
    if (body.done) {
      if (!done[body.key] && Object.keys(done).length >= INBOX_MAX_DONE) {
        const oldest = Object.entries(done).sort((a, b) => (Number(a[1] && a[1].at) || 0) - (Number(b[1] && b[1].at) || 0))[0];
        if (oldest) delete done[oldest[0]];
      }
      done[body.key] = { at: Date.now(), by: `${s.session.user.name} (${s.session.user.id})`, title: str(body.title, 120), where: body.where === 'site' ? 'site' : 'bot' };
    } else {
      delete done[body.key];
    }
    await saveSetting(env, 'inbox_done', done, `${s.session.user.name} (${s.session.user.id})`);
  } catch {
    return json({ error: 'database_error' }, 503);
  }
  return json({ ok: true });
}

// The Discord alert: a notice BEV posts in every server that switched on "BEV Status Alerts".
const ALERT_MAX = 1000;
const DEFAULT_ALERT = 'BEV will be down for maintenance shortly. While it’s offline, commands and automatic features such as moderation, '
  + 'levels and logging will be paused. It should be back within a few minutes. Thank you for your patience!';

async function readJson(request, limit) {
  if (Number(request.headers.get('content-length') || '0') > limit) return null;
  let text;
  try { text = await request.text(); } catch { return null; }
  if (text.length > limit) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  } catch {
    return null;
  }
}

function cleanMaintenance(b) {
  if (typeof b.on !== 'boolean' || (b.message != null && typeof b.message !== 'string')) return null;
  const message = typeof b.message === 'string' ? b.message.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  const minutes = Number(b.minutes ?? 0);
  if (message.length > 600 || !DURATIONS.includes(minutes)) return null;
  return {
    on: b.on, message: message || DEFAULT_MESSAGE, minutes,
    until: b.on && minutes ? Date.now() + minutes * 60000 : null, showUntil: b.showUntil !== false,
  };
}

// A link in the banner: a page on this site (like /status) or any https:// address.
function safeLink(link) {
  if (/^\/(?!\/)[\w\-./?=&#%]*$/.test(link)) return true;
  try {
    const u = new URL(link);
    return u.protocol === 'https:' && !!u.hostname && !u.username && !u.password;
  } catch {
    return false;
  }
}

async function cleanBanner(b) {
  if (typeof b.on !== 'boolean') return null;
  const one = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : null);
  const text = one(b.text ?? '');
  const linkText = one(b.linkText ?? '');
  const link = typeof b.link === 'string' ? b.link.trim() : b.link == null ? '' : null;
  const style = BANNER_STYLES.includes(b.style) ? b.style : null;
  if (text === null || linkText === null || link === null || !style) return null;
  if (text.length > 200 || linkText.length > 40 || link.length > 300 || (b.on && !text) || (link && !safeLink(link))) return null;
  // The id lets people's "close" stick until the banner's wording, link or style changes.
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode([text, link, linkText, style].join('\n'))));
  const id = Array.from(hash.slice(0, 6), (x) => x.toString(16).padStart(2, '0')).join('');
  return { on: b.on, text, link, linkText: link ? linkText : '', style, id };
}

let profileCache = { at: 0, key: '', list: null };

// Names and pictures of the site admins, looked up with the bot token and remembered for 10 minutes.
async function adminProfiles(c, env) {
  const list = await adminDiscordProfiles(c);
  let accounts = new Map();
  try { accounts = env ? await accountsByDiscord(env, list.map((a) => a.id)) : new Map(); } catch { accounts = new Map(); }
  return list.map((a) => {
    const acc = accounts.get(a.id);
    return { ...a, site_username: acc ? acc.username : null, site_name: acc ? acc.display_name : null, site_avatar: acc && acc.avatar_v ? `/img/a/${acc.id}?v=${acc.avatar_v}` : null };
  });
}

async function adminDiscordProfiles(c) {
  const key = c.adminIds.join(',') + '|' + (c.botToken ? 1 : 0);
  if (profileCache.list && profileCache.key === key && Date.now() - profileCache.at < 600000) return profileCache.list;
  const list = await Promise.all(c.adminIds.map(async (id) => {
    if (!c.botToken) return { id, name: null, username: null, avatar: null };
    try {
      const u = await discord('/users/' + id, 'Bot ' + c.botToken);
      const hash = typeof u.avatar === 'string' && /^(a_)?[0-9a-f]{32}$/.test(u.avatar) ? u.avatar : null;
      return { id, name: str(u.global_name || u.username, 64) || null, username: str(u.username, 64) || null, avatar: hash ? `https://cdn.discordapp.com/avatars/${id}/${hash}.png?size=64` : null };
    } catch {
      return { id, name: null, username: null, avatar: null };
    }
  }));
  profileCache = { at: Date.now(), key, list };
  return list;
}

async function adminState(env, c, s, site) {
  return {
    me: s.session.user,
    database: { connected: !!database(env), error: !!site.error },
    maintenance: { ...site.maintenance, active: maintenanceOn(site.maintenance) },
    banner: site.banner,
    defaults: { message: DEFAULT_MESSAGE, durations: DURATIONS, alert: DEFAULT_ALERT, alertMax: ALERT_MAX },
    admins: (await adminProfiles(c, env)).map((a) => ({ ...a, main: (c.mainAdminIds || c.adminIds).includes(a.id), manager: ADMIN_MANAGER_IDS.includes(a.id) })),
    adminsFromSetting: c.adminFromSetting,
    canManageAdmins: ADMIN_MANAGER_IDS.includes(String(s.session.user.id)),
    isMainAdmin: (c.mainAdminIds || c.adminIds).includes(String(s.session.user.id)),
    sections: ADMIN_SECTIONS.map(([key, name]) => ({ key, name })),
    myPerms: adminPermsFor(c, s, s.session.user.id),
    allPerms: ADMIN_MANAGER_IDS.includes(String(s.session.user.id))
      ? Object.fromEntries(c.adminIds.map((id) => [id, adminPermsFor(c, s, id)])) : {},
    visits: adminPermsFor(c, s, s.session.user.id).visits === 'off' ? null : await visitStats(env),
    now: Date.now(),
  };
}

// Checks every link in the chain and says, in plain words, what to fix.
async function connectionCheck(env, c) {
  const checks = [];
  const add = (key, label, ok, detail) => checks.push({ key, label, ok, detail });

  add('signin', 'Sign-in settings', !!(c.clientSecret && c.sessionSecret), !c.clientSecret
    ? 'DISCORD_CLIENT_SECRET is missing in Cloudflare, so nobody can sign in.'
    : !c.sessionSecret
      ? (c.sessionSecretShort ? 'SESSION_SECRET is shorter than 32 characters. Make a longer one.' : 'SESSION_SECRET is missing in Cloudflare.')
      : 'The client secret and the session secret are both set.');

  if (!c.botToken) {
    add('token', 'Bot token', false, "DISCORD_BOT_TOKEN is missing in Cloudflare, so the site can't see which servers BEV is in.");
  } else {
    try {
      const me = await discord('/users/@me', 'Bot ' + c.botToken);
      add('token', 'Bot token', true, `Discord accepted it. The token belongs to ${str(me.username, 40) || 'your bot'}.`);
    } catch (e) {
      add('token', 'Bot token', false, e instanceof Upstream && e.status === 401
        ? 'Discord refused DISCORD_BOT_TOKEN. If the token was reset, paste the new one in Cloudflare (and in the bot\'s settings).'
        : "Couldn't reach Discord to check the token. Try again in a minute.");
    }
  }

  let reachable = false;
  if (!c.botApiBase) {
    add('address', 'Bot address', false, "BOT_API_BASE is missing or isn't a full https:// address of the bot, like https://your-bot.example.com.");
  } else {
    const started = Date.now();
    try {
      const r = await fetch(c.botApiBase + '/health', { signal: AbortSignal.timeout(60000) });
      const data = await r.json().catch(() => null);
      reachable = r.status === 200;
      add('address', 'Bot address', reachable, reachable
        ? `BEV answered in ${Date.now() - started} ms${data && data.ready === false ? ", but it's still connecting to Discord" : ''}.`
        : `${c.botApiBase} answered with error ${r.status}. Check that BOT_API_BASE is the bot's web address.`);
    } catch {
      add('address', 'Bot address', false, `Nothing answered at ${c.botApiBase}. BEV may be offline or restarting, or the address is wrong.`);
    }
  }

  if (!c.botApiKey) {
    add('key', 'Bot API key', false, 'BOT_API_KEY is missing in Cloudflare.');
  } else if (reachable) {
    const res = await bot(c, '/api/status');
    if (res.status === 200 && res.data) {
      add('key', 'Bot API key', true, `The keys match. BEV is ${res.data.online ? 'online' : 'not connected to Discord'} in ${Number(res.data.servers) || 0} server(s)`
        + `${res.data.version ? `, version ${str(res.data.version, 20)}` : ''}.`);
    } else if (res.status === 401) {
      add('key', 'Bot API key', false, 'BEV refused the key. BOT_API_KEY in Cloudflare must be exactly the same as BOT_API_KEY in the bot\'s settings.');
    } else {
      add('key', 'Bot API key', false, `BEV didn't answer the key check${res.status ? ` (error ${res.status})` : ''}.`);
    }
  } else {
    add('key', 'Bot API key', null, "Can't be checked until BEV answers at its address.");
  }

  const db = database(env);
  if (!db) {
    add('database', 'Site database', false, "No D1 database is connected as SITE_DB, so maintenance mode, the banner and visit counts can't be saved.");
  } else {
    try {
      await ready(db);
      await db.prepare('SELECT COUNT(*) AS n FROM site_settings').first();
      add('database', 'Site database', true, 'SITE_DB is connected and working.');
    } catch {
      add('database', 'Site database', false, "SITE_DB is connected but didn't answer. Cloudflare may be having problems, or today's free limit was reached.");
    }
  }
  return checks;
}

/* ---------- the Discord alert (sent by the bot) ---------- */

const whole = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);

// Only the parts of the bot's answer the Admin page shows, checked for shape.
function cleanAlertJob(j) {
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  return {
    state: j.state === 'sending' ? 'sending' : 'done',
    text: str(j.text, ALERT_MAX), by: str(j.by, 120),
    started: whole(j.started_at), finished: whole(j.finished_at) || null,
    total: whole(j.total), done: whole(j.done), sent: whole(j.sent),
    failed: (Array.isArray(j.failed) ? j.failed : []).slice(0, 25).map((f) => ({ server: str(f && f.server, 100), reason: str(f && f.reason, 200) })),
  };
}

// What went wrong talking to the bot, in a form the Admin page understands. null when the answer is usable.
function alertProblem(res) {
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 401) return json({ error: 'bot_rejected_key' }, 502);
  if (res.status === 404 || res.status === 405) return json({ error: 'bot_outdated' }, 501);
  if (res.status === 503) return json({ error: 'bot_starting' }, 503);
  if (res.status === 400) return json({ error: 'bad_request' }, 400);
  if (res.status === 409 || res.status === 429) {
    const code = res.data && res.data.error;
    return json({ error: ['busy', 'no_servers', 'cooldown'].includes(code) ? code : 'busy', retryAfter: whole(res.data && res.data.retry_after) }, res.status);
  }
  if (res.status !== 200 || !res.data || typeof res.data !== 'object') return json({ error: 'bot_error', status: res.status }, 502);
  return null;
}

async function alertApi(request, c, s, path) {
  if (path === '/api/admin/alert') {
    const res = await bot(c, '/api/bev-alert');
    const problem = alertProblem(res);
    if (problem) return problem;
    return json({ servers: whole(res.data.servers), missingChannel: whole(res.data.missing_channel), job: cleanAlertJob(res.data.job) });
  }
  const body = await readJson(request, 8000);
  const text = body && typeof body.text === 'string' ? body.text.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim() : '';
  if (!text || text.length > ALERT_MAX) return json({ error: 'bad_request' }, 400);
  const res = await bot(c, '/api/bev-alert', { method: 'POST', body: JSON.stringify({ text, by: `${s.session.user.name} (${s.session.user.id})` }) });
  const problem = alertProblem(res);
  if (problem) return problem;
  return json({ ok: true, job: cleanAlertJob(res.data.job) });
}

async function adminApi(request, env, c, url, secure, s) {
  const path = url.pathname;
  if (!Object.prototype.hasOwnProperty.call(ADMIN_ROUTES, path)) return json({ error: 'not_found' }, 404);
  if (request.method !== ADMIN_ROUTES[path]) return json({ error: 'method_not_allowed' }, 405);
  if (!c.sessionSecret || !c.clientSecret) return json({ error: 'not_configured' }, 503);
  if (request.method === 'POST' && request.headers.get('origin') !== url.origin) return json({ error: 'bad_origin' }, 403);
  if (!s.session) return json({ error: 'signed_out' }, 401, [hintCookie(false, secure)]);
  if (!s.admin) return json({ error: 'forbidden' }, 403);
  const section = adminSectionOf(path);
  if (section) {
    const level = adminPermsFor(c, s, s.session.user.id)[section];
    if (level === 'off' || (level === 'view' && request.method !== 'GET' && path !== '/api/admin/check')) return json({ error: 'no_permission', section }, 403);
  }

  if (path === '/api/admin/state') return json(await adminState(env, c, s, s.site));
  if (path === '/api/admin/perms') return changeAdminPerms(request, env, c, s);
  if (path.startsWith('/api/admin/premium')) return adminPremium(request, env, c, s, url, path);
  if (path === '/api/admin/names') return adminNames(request, c, s);
  if (path === '/api/admin/check') return json({ checks: await connectionCheck(env, c) });
  if (path.startsWith('/api/admin/alert')) return alertApi(request, c, s, path);
  if (path === '/api/admin/inbox') return json(await inboxState(env, c));
  if (path === '/api/admin/inbox/mark') return markInbox(request, env, s);
  if (path === '/api/admin/features' || path === '/api/admin/features/set') return ownerFeatures(request, env, c, s, path);
  if (path === '/api/admin/suggestions' || path === '/api/admin/suggestions/answer') return adminSuggestions(request, c, s, path);
  if (path === '/api/admin/support' || path === '/api/admin/support/act') return adminSupport(request, c, s, path);
  if (path === '/api/admin/admins') return changeAdmins(request, env, c, s);
  if (path === '/api/admin/health') return botHealth(c);
  if (path.startsWith('/api/admin/servers')) return adminServers(request, c, s, path);
  if (path.startsWith('/api/admin/data')) return botData(request, c, s, url, path);
  if (path.startsWith('/api/admin/backup')) return backupTiming(request, c, s, path);
  if (path.startsWith('/api/admin/accounts')) return adminAccounts(request, env, c, url, s);

  const body = await readJson(request, 20000);
  if (!body) return json({ error: 'bad_request' }, 400);
  const value = path === '/api/admin/maintenance' ? cleanMaintenance(body) : await cleanBanner(body);
  if (!value) return json({ error: 'bad_request' }, 400);
  if (!database(env)) return json({ error: 'no_database' }, 503);
  try {
    await saveSetting(env, path === '/api/admin/maintenance' ? 'maintenance' : 'banner', value, `${s.session.user.name} (${s.session.user.id})`);
  } catch {
    return json({ error: 'database_error' }, 503);
  }
  const site = await loadSite(env);
  return json(await adminState(env, c, s, site));
}

/* ---------- BEV's data: download, upload (admin managers only) and a read-only browser (main admins only) ---------- */

const DATA_UPLOAD_MAX = 95 * 1024 * 1024;
const TABLE_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

async function botData(request, c, s, url, path) {
  const me = String(s.session.user.id);
  if (!(c.mainAdminIds || c.adminIds).includes(me)) return json({ error: 'need_main_admin' }, 403);
  if (!c.botApiBase || !c.botApiKey) return json({ error: 'bot_not_configured' }, 503);
  const headers = { 'x-api-key': c.botApiKey };
  if (path === '/api/admin/data/download') {
    let r;
    try { r = await fetch(c.botApiBase + '/api/data/download?viewer_id=' + me, { headers, signal: AbortSignal.timeout(120000) }); } catch { return json({ error: 'bot_unreachable' }, 503); }
    if (r.status === 404) return json({ error: 'bot_outdated' }, 501);
    if (r.status !== 200) return json({ error: 'bot_error' }, 502);
    const day = new Date().toISOString().slice(0, 10);
    return new Response(r.body, { status: 200, headers: { 'content-type': 'application/octet-stream', 'cache-control': 'no-store',
      'content-disposition': `attachment; filename="bev-data-${day}.db"`, 'x-content-type-options': 'nosniff' } });
  }
  if (path === '/api/admin/data/upload') {
    if (!ADMIN_MANAGER_IDS.includes(me)) return json({ error: 'not_manager' }, 403);
    if (Number(request.headers.get('content-length') || 0) > DATA_UPLOAD_MAX) return json({ error: 'too_big' }, 413);
    const body = await request.arrayBuffer();
    if (!body.byteLength) return json({ error: 'empty' }, 400);
    if (body.byteLength > DATA_UPLOAD_MAX) return json({ error: 'too_big' }, 413);
    let r;
    try {
      r = await fetch(c.botApiBase + '/api/data/upload?viewer_id=' + me, { method: 'POST', body, headers: { ...headers, 'content-type': 'application/octet-stream' },
        signal: AbortSignal.timeout(120000) });
    } catch { return json({ error: 'bot_unreachable' }, 503); }
    let d = null;
    try { d = await r.json(); } catch { d = null; }
    if (r.status === 404) return json({ error: 'bot_outdated' }, 501);
    if (r.status !== 200 || !d || !d.ok) return json({ error: (d && str(d.error, 40)) || 'bot_error', detail: d ? str(d.detail, 300) : '' }, r.status >= 400 && r.status < 500 ? 400 : 502);
    return json({ ok: true, tables: Number(d.tables) || 0, servers: Number(d.servers) || 0, backup: str(d.backup, 200) });
  }
  let target = '/api/data/overview';
  if (path === '/api/admin/data/table') {
    const name = url.searchParams.get('name') || '';
    const guild = url.searchParams.get('guild') || '';
    const page = Math.max(0, Math.min(100000, parseInt(url.searchParams.get('page') || '0', 10) || 0));
    if (!TABLE_RE.test(name) || (guild && !ID_RE.test(guild))) return json({ error: 'bad_request' }, 400);
    target = `/api/data/table?name=${encodeURIComponent(name)}&page=${page}` + (guild ? `&guild=${guild}` : '');
  }
  const res = await bot(c, target);
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 404) return json({ error: path === '/api/admin/data/table' ? 'unknown_table' : 'bot_outdated' }, path === '/api/admin/data/table' ? 404 : 501);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error' }, 502);
  return json(res.data);
}

/* ---------- 4.63: how often BEV posts a database backup to Discord (main admins only), 30 minutes to 30 days ---------- */

function cleanBackup(d) {
  const num = (v) => (Number.isFinite(v) ? v : null);
  const l = d.last && typeof d.last === 'object' ? d.last : null;
  return { set_up: d.set_up === true, every_minutes: num(d.every_minutes), min_minutes: num(d.min_minutes) || 30, max_minutes: num(d.max_minutes) || 43200,
    keep_days: num(d.keep_days), last: l ? { at: num(l.at), ok: l.ok === true, bytes: num(l.bytes), parts: num(l.parts), note: str(l.note, 200) } : null };
}

async function backupTiming(request, c, s, path) {
  if (!(c.mainAdminIds || c.adminIds).includes(String(s.session.user.id))) return json({ error: 'need_main_admin' }, 403);
  let res;
  if (path === '/api/admin/backup/set') {
    const body = await readJson(request, 2000);
    const minutes = body ? Number(body.every_minutes) : NaN;
    if (!Number.isInteger(minutes) || minutes < 30 || minutes > 43200) return json({ error: 'bad_interval' }, 400);
    res = await bot(c, '/api/backup', { method: 'POST', body: JSON.stringify({ every_minutes: minutes }) });
  } else res = await bot(c, '/api/backup');
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 404) return json({ error: 'bot_outdated' }, 501);
  if (res.status === 400) return json({ error: 'bad_interval' }, 400);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error' }, 502);
  if (res.data.every_minutes === undefined) return json({ error: 'bot_outdated' }, 501);
  return json(cleanBackup(res.data));
}

/* ---------- every server BEV is in, and join DMs for the admin asking (site admins only) ---------- */

// Bot-looking name cleanup. The site checks the person is a site admin (above); the bot checks they're a Discord admin in the
// server they picked, and only ever renames members it listed itself.
const NAME_ACTIONS = new Set(['servers', 'preview', 'apply', 'undo']);
async function adminNames(request, c, s) {
  const body = await readJson(request, 4000);
  if (!body || !NAME_ACTIONS.has(body.action)) return json({ error: 'bad_request' }, 400);
  const guild = typeof body.guild === 'string' && /^\d{15,25}$/.test(body.guild) ? body.guild : '';
  if (body.action !== 'servers' && !guild) return json({ error: 'bad_request' }, 400);
  const ids = (Array.isArray(body.ids) ? body.ids : []).filter((i) => typeof i === 'string' && /^\d{15,25}$/.test(i)).slice(0, 25);
  const res = await bot(c, '/api/admin-names', { method: 'POST', body: JSON.stringify({ user: String(s.session.user.id), action: body.action, guild, ids }) });
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 404) return json({ error: 'bot_outdated' }, 501);
  if (res.status === 400) return json({ error: 'refused', message: typeof (res.data && res.data.message) === 'string' ? res.data.message.slice(0, 200) : '' }, 400);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error' }, 502);
  return json(res.data);
}

async function adminServers(request, c, s, path) {
  const me = String(s.session.user.id);
  if (path === '/api/admin/servers/stats') {
    const gid = new URL(request.url).searchParams.get('guild') || '';
    if (!/^\d{15,25}$/.test(gid)) return json({ error: 'bad_request' }, 400);
    const r = await bot(c, '/api/admin-servers/stats?guild=' + gid);
    if (r.error) return json({ error: r.error }, 503);
    if (r.status === 404) return json({ error: r.data && r.data.error === 'not_found' ? 'not_found' : 'bot_outdated' }, r.data && r.data.error === 'not_found' ? 404 : 501);
    if (r.status !== 200 || !r.data) return json({ error: 'bot_error' }, 502);
    return json(r.data);
  }
  let res;
  if (path === '/api/admin/servers/notify') {
    const body = await readJson(request, 2000);
    if (!body || typeof body.notify !== 'boolean') return json({ error: 'bad_request' }, 400);
    res = await bot(c, '/api/admin-servers', { method: 'POST', body: JSON.stringify({ user: me, notify: body.notify }) });
  } else res = await bot(c, '/api/admin-servers?user=' + encodeURIComponent(me));
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 404) return json({ error: 'bot_outdated' }, 501);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error' }, 502);
  if (path === '/api/admin/servers/notify') return json({ notify: !!res.data.notify });
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const servers = (Array.isArray(res.data.servers) ? res.data.servers : []).slice(0, 5000).map((g) => ({
    id: str(g.id, 25), name: str(g.name, 100), members: Number.isFinite(g.members) ? g.members : 0,
    vanity: typeof g.vanity === 'string' && /^https:\/\/discord\.gg\/[\w-]+$/.test(g.vanity) ? g.vanity : null,
    description: str(g.description, 300), icon: typeof g.icon === 'string' && g.icon.startsWith('https://cdn.discordapp.com/') ? g.icon : null,
    joined: Number.isFinite(g.joined) ? g.joined : null,
    owner_name: str(g.owner_name, 100) || null, owner_user: str(g.owner_user, 40) || null,
  }));
  return json({ servers, notify: !!res.data.notify });
}

/* ---------- bot health: each part of BEV, its background jobs and recent errors (site admins only) ---------- */

async function botHealth(c) {
  const res = await bot(c, '/api/health-details');
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 404) return json({ error: 'bot_outdated' }, 501);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error' }, 502);
  const d = res.data;
  const num = (v) => (Number.isFinite(v) ? v : null);
  const b = d.backup && typeof d.backup === 'object' ? d.backup : null;
  return json({
    version: str(d.version, 20), online: d.online === true, uptime_s: num(d.uptime_s), latency_ms: num(d.latency_ms), servers: num(d.servers),
    db_bytes: num(d.db_bytes), music_players: num(d.music_players), errors_24h: num(d.errors_24h) || 0,
    backup: b ? { at: num(b.at), ok: b.ok === true, bytes: num(b.bytes), note: str(b.note, 200) } : null,
    areas: (Array.isArray(d.areas) ? d.areas : []).slice(0, 60).map((a) => ({ area: str(a.area, 80), errors_24h: num(a.errors_24h) || 0,
      last_at: num(a.last_at), last_message: str(a.last_message, 300) })),
    recent: (Array.isArray(d.recent) ? d.recent : []).slice(0, 40).map((r) => ({ at: num(r.at), area: str(r.area, 80), kind: str(r.kind, 60),
      message: str(r.message, 300) })),
    jobs: (Array.isArray(d.jobs) ? d.jobs : []).slice(0, 80).map((j) => ({ name: str(j.name, 60), every: num(j.every), last_run: num(j.last_run),
      seconds: num(j.seconds), ok: j.ok === true ? true : j.ok === false ? false : null, error: str(j.error, 200) || null, runs: num(j.runs) || 0, late: j.late === true })),
  });
}

/* ---------- what's new: which update each person last pressed "Got it" on ---------- */

const UPDATE_ID_RE = /^[\w.-]{1,20}$/;

async function updatesApi(request, env, url, s) {
  if (request.method !== 'GET' && request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (request.method === 'POST' && request.headers.get('origin') !== url.origin) return json({ error: 'bad_origin' }, 403);
  if (!s.session) return json({ error: 'signed_out' }, 401);
  const userId = String(s.session.user.id);
  const db = database(env);
  if (request.method === 'GET') {
    if (!db) return json({ seen: null, saved: false, admin: s.admin });
    try {
      await ready(db);
      const row = await db.prepare('SELECT version FROM update_seen WHERE user_id = ?1').bind(userId).first();
      return json({ seen: row ? row.version : null, saved: true, admin: s.admin });
    } catch {
      return json({ seen: null, saved: false, admin: s.admin });
    }
  }
  let body;
  try { body = await request.json(); } catch { return json({ error: 'bad_request' }, 400); }
  const version = body && typeof body.version === 'string' ? body.version : '';
  if (!UPDATE_ID_RE.test(version)) return json({ error: 'bad_request' }, 400);
  if (!db) return json({ ok: true, saved: false });
  try {
    await ready(db);
    await db.prepare('INSERT INTO update_seen (user_id, version, seen_at) VALUES (?1, ?2, ?3) '
      + 'ON CONFLICT(user_id) DO UPDATE SET version = excluded.version, seen_at = excluded.seen_at').bind(userId, version, Date.now()).run();
    return json({ ok: true, saved: true });
  } catch {
    return json({ ok: true, saved: false });
  }
}

/* ---------- Dashboard settings: switch a feature off for every server (site admins only) ---------- */

function cleanOwnerFeatures(d) {
  const list = Array.isArray(d && d.features) ? d.features : [];
  return {
    features: list.slice(0, 200).filter((f) => f && KEY_RE.test(String(f.key))).map((f) => ({
      key: String(f.key), name: str(f.name, 60), icon: str(f.icon, 12), category: KEY_RE.test(String(f.category)) ? String(f.category) : 'other',
      about: str(f.about, 400), off: f.off === true, since: Number.isFinite(f.since) ? f.since : null,
      mode: ['on', 'off', 'except'].includes(f.mode) ? f.mode : (f.off === true ? 'off' : 'on'),
      keep: (Array.isArray(f.keep) ? f.keep : []).map(String).filter((id) => ID_RE.test(id)).slice(0, 500),
    })),
    servers: (Array.isArray(d && d.servers) ? d.servers : []).slice(0, 1000).filter((g) => g && ID_RE.test(String(g.id))).map((g) => ({
      id: String(g.id), name: str(g.name, 100), members: Number.isFinite(g.members) ? g.members : 0,
      icon: typeof g.icon === 'string' && /^https:\/\/cdn\.discordapp\.com\//.test(g.icon) ? g.icon.slice(0, 300) : null,
    })),
    categories: (Array.isArray(d && d.categories) ? d.categories : []).slice(0, 20).filter((c) => c && KEY_RE.test(String(c.key)))
      .map((c) => ({ key: String(c.key), icon: str(c.icon, 12), name: str(c.name, 40) })),
  };
}

async function ownerFeatures(request, env, c, s, path) {
  let res;
  if (path === '/api/admin/features/set') {
    const body = await readJson(request, 40000);
    if (!body || typeof body.key !== 'string' || !KEY_RE.test(body.key)) return json({ error: 'bad_request' }, 400);
    // mode: on | off | except (off everywhere except the servers in keep). The older { off: true|false } still works.
    const mode = body.mode !== undefined ? body.mode : (typeof body.off === 'boolean' ? (body.off ? 'off' : 'on') : null);
    if (!['on', 'off', 'except'].includes(mode)) return json({ error: 'bad_request' }, 400);
    const keep = mode === 'except' && Array.isArray(body.keep) ? [...new Set(body.keep.map(String).filter((id) => ID_RE.test(id)))].slice(0, 500) : [];
    res = await bot(c, '/api/owner-features', { method: 'POST', body: JSON.stringify({ key: body.key, mode, keep, by: `${s.session.user.name} (${s.session.user.id})` }) });
  } else {
    res = await bot(c, '/api/owner-features');
  }
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 404) return json({ error: 'bot_outdated' }, 501);
  if (res.status === 400) return json({ error: 'bad_request' }, 400);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error' }, 502);
  const owner = cleanOwnerFeatures(res.data);
  await rememberLlmsOff(env, owner);
  return json(owner);
}

/* ---------- /llms.txt: what AI assistants read about BEV ----------
   Features switched off on the admin page (off everywhere, or off everywhere except some servers) are left out, with
   their slash commands (llms-commands.json says which feature each command belongs to), so AI assistants only describe
   what everyone can use. The switched-off list is kept in the site database and checked with the bot every 10 minutes. */

const LLMS_TTL = 10 * 60 * 1000;
let llmsOff = { at: 0, keys: null };

function offKeysOf(owner) {
  return owner.features.filter((f) => f.mode !== 'on').map((f) => f.key).sort();
}

async function rememberLlmsOff(env, owner) {
  const keys = offKeysOf(owner);
  llmsOff = { at: Date.now(), keys };
  const db = database(env);
  if (!db) return;
  try {
    await ready(db);
    await db.prepare('INSERT INTO site_settings (key, value, updated_at, updated_by) VALUES (?1, ?2, ?3, ?4) '
      + 'ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by')
      .bind('llms_off', JSON.stringify({ keys }), Date.now(), 'BEV').run();
  } catch { /* the next check tries again */ }
}

async function llmsOffKeys(env, c) {
  if (llmsOff.keys && Date.now() - llmsOff.at < LLMS_TTL) return llmsOff.keys;
  let stored = null;
  const db = database(env);
  if (db) {
    try {
      await ready(db);
      const row = await db.prepare('SELECT value, updated_at FROM site_settings WHERE key = ?1').bind('llms_off').first();
      const keys = row && JSON.parse(row.value).keys;
      if (Array.isArray(keys)) stored = { at: Number(row.updated_at) || 0, keys: keys.map(String).filter((k) => KEY_RE.test(k)) };
    } catch { stored = null; }
  }
  if (stored && Date.now() - stored.at < LLMS_TTL) {
    llmsOff = stored;
    return stored.keys;
  }
  // Older than 10 minutes (or never saved): ask the bot, but don't keep an AI assistant waiting for a sleepy bot.
  const res = await bot(c, '/api/owner-features', { timeout: 8000 });
  if (!res.error && res.status === 200 && res.data) {
    await rememberLlmsOff(env, cleanOwnerFeatures(res.data));
    return llmsOff.keys;
  }
  if (stored) return stored.keys;
  return llmsOff.keys;                    // null: nothing known yet, so the file is served as it is
}

function filterLlms(text, offKeys, commandFeature) {
  const off = new Set(offKeys);
  const offPages = new Set(offKeys.map((k) => k.replace(/_/g, '-')));
  const kept = [];
  let skipping = false;
  for (const line of text.split('\n')) {
    if (skipping && line.startsWith('  ')) continue;           // that feature's settings
    skipping = false;
    const page = line.match(/^- .*Page: https:\/\/bevbotdiscord\.com\/features\/([\w-]+)\s*$/);
    if (page && offPages.has(page[1])) { skipping = true; continue; }
    const cmd = line.match(/^- \/([\w-]+):/);
    if (cmd && Object.prototype.hasOwnProperty.call(commandFeature, cmd[1]) && off.has(commandFeature[cmd[1]])) continue;
    kept.push(line);
  }
  // A ### group with nothing left under it goes too.
  const out = [];
  for (let i = 0; i < kept.length; i++) {
    if (kept[i].startsWith('### ')) {
      let j = i + 1;
      while (j < kept.length && kept[j].trim() === '') j++;
      if (j >= kept.length || /^#{2,3} /.test(kept[j])) { i = j - 1; continue; }
    }
    out.push(kept[i]);
  }
  let result = out.join('\n');
  // Keep the counts in "Why BEV" true.
  const fs = result.indexOf('\n## Features'), fe = result.indexOf('\n## ', fs + 5);
  if (fs >= 0) {
    const part = result.slice(fs, fe > fs ? fe : undefined);
    const features = (part.match(/^- .*Page: https:\/\/bevbotdiscord\.com\/features\//gm) || []).length;
    const commands = (result.match(/^- \/[\w-]+:/gm) || []).length;
    result = result.replace(/\b\d+ features and \d+\+? slash commands\b/, `${features} features and ${commands} slash commands`);
  }
  return result;
}

async function llmsTxt(request, env, c) {
  const url = new URL(request.url);
  const plain = (p) => env.ASSETS.fetch(new Request(new URL(p, url), { method: 'GET' }));
  const file = await plain('/llms.txt');
  if (file.status !== 200) return file;
  let text = await file.text();
  const keys = await llmsOffKeys(env, c);
  if (keys && keys.length) {
    let commandFeature = {};
    try {
      const m = await plain('/llms-commands.json');
      if (m.status === 200) commandFeature = await m.json();
    } catch { commandFeature = {}; }
    text = filterLlms(text, keys, commandFeature && typeof commandFeature === 'object' ? commandFeature : {});
  } else {
    text = filterLlms(text, [], {});
  }
  const headers = { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=300' };
  return new Response(request.method === 'HEAD' ? null : text, { status: 200, headers });
}

/* ---------- suggestions for BEV: sent from /suggest or the website, answered by site admins ---------- */

function cleanSuggestion(x) {
  const status = ['pending', 'approved', 'denied'].includes(x && x.status) ? x.status : 'pending';
  return {
    id: Number(x.id) || 0, user_id: ID_RE.test(String(x.user_id)) ? String(x.user_id) : '', username: str(x.username, 64), display: str(x.display, 64),
    avatar: typeof x.avatar === 'string' && /^https:\/\/cdn\.discordapp\.com\//.test(x.avatar) ? x.avatar.slice(0, 300) : null,
    guild: str(x.guild, 100) || null, text: str(x.text, 1500), source: x.source === 'website' ? 'website' : 'discord',
    created: Number(x.created) || 0, status, decided_at: Number(x.decided_at) || null, decided_by: str(x.decided_by, 120) || null,
    note: str(x.note, 1000) || null, told: x.told === true,
  };
}

async function adminSuggestions(request, c, s, path) {
  let res;
  if (path === '/api/admin/suggestions/answer') {
    const body = await readJson(request, 4000);
    if (!body || !Number.isInteger(body.id) || !['approved', 'denied'].includes(body.decision)) return json({ error: 'bad_request' }, 400);
    res = await bot(c, '/api/bev-suggestions/answer', { method: 'POST', body: JSON.stringify({
      id: body.id, decision: body.decision, note: str(body.note, 1000), tell: body.tell === true, by: `${s.session.user.name} (${s.session.user.id})` }) });
  } else {
    res = await bot(c, '/api/bev-suggestions');
  }
  if (res.error) return json({ error: res.error }, 503);
  if (res.status === 404 && !(res.data && res.data.error)) return json({ error: 'bot_outdated' }, 501);
  if (res.status === 400 || res.status === 404) return json({ error: 'refused', message: str(res.data && res.data.error, 300) }, 400);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error' }, 502);
  if (path === '/api/admin/suggestions/answer') return json({ ok: true, suggestion: cleanSuggestion(res.data.suggestion || {}), dm: typeof res.data.dm === 'boolean' ? res.data.dm : null });
  return json({ suggestions: (Array.isArray(res.data.suggestions) ? res.data.suggestions : []).slice(0, 300).map(cleanSuggestion), waiting: Number(res.data.waiting) || 0 });
}

// Anyone signed in can send a suggestion from the website. Who they are comes from their sign-in, never the page.
async function sendSuggestion(request, c, s) {
  if (!s.session) return json({ error: 'signed_out' }, 401);
  const body = await readJson(request, 4000);
  const text = body && typeof body.text === 'string' ? body.text.trim() : '';
  if (text.length < 5 || text.length > 1500) return json({ error: 'invalid', message: 'Write between 5 and 1,500 characters.' }, 400);
  const u = s.session.user;
  const avatar = u.avatar && /^[\w]+$/.test(u.avatar) ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null;
  const res = await bot(c, '/api/bev-suggestions/submit', { method: 'POST', body: JSON.stringify({ user_id: String(u.id), username: u.username || u.name, display: u.name, avatar, text }) });
  if (res.error) return json({ error: res.error, message: "BEV didn't answer. Try again in a minute." }, 503);
  if (res.status === 400) return json({ error: 'invalid', message: str(res.data && res.data.error, 300) }, 400);
  if (res.status === 404) return json({ error: 'bot_outdated', message: "This needs the newest version of BEV. Try again later." }, 501);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error', message: 'Something went wrong. Try again in a minute.' }, 502);
  return json({ ok: true, id: Number(res.data.id) || 0 });
}

/* ---------- ban appeals: someone banned from a server asks its staff to unban them ---------- */

// Who is appealing always comes from their sign-in; the page only says which server.
async function banAppeal(request, c, url, s) {
  const u = s.session.user;
  if (request.method === 'GET') {
    const guildId = url.searchParams.get('guild_id') || '';
    if (!ID_RE.test(guildId)) return json({ error: 'bad_request', message: 'That link is missing the server.' }, 400);
    const res = await bot(c, '/api/appeals/status?guild_id=' + guildId + '&user_id=' + String(u.id));
    if (res.error) return json({ error: res.error, message: "BEV didn't answer. Try again in a minute." }, 503);
    if (res.status === 404 && res.data && res.data.error) return json({ error: 'not_found', message: "BEV isn't in that server, so it can't take an appeal for it." }, 404);
    if (res.status === 404) return json({ error: 'bot_outdated', message: 'This needs the newest version of BEV. Try again later.' }, 501);
    if (res.status !== 200 || !res.data) return json({ error: 'bot_error', message: 'Something went wrong. Try again in a minute.' }, 502);
    const d = res.data;
    const a = d.appeal && typeof d.appeal === 'object' ? d.appeal : null;
    const g = d.guild || {};
    return json({
      guild: { id: String(g.id || guildId), name: str(g.name, 100), icon: typeof g.icon === 'string' && /^https:\/\/cdn\.discordapp\.com\//.test(g.icon) ? g.icon.slice(0, 300) : null },
      enabled: d.enabled === true, banned: d.banned === true, can_appeal: d.can_appeal === true, intro: str(d.intro, 600),
      wait_until: Number.isFinite(d.wait_until) ? d.wait_until : null, min: Number(d.min) || 20, max: Number(d.max) || 2000,
      appeal: a ? { id: Number(a.id) || 0, status: ['pending', 'approved', 'denied'].includes(a.status) ? a.status : 'pending',
                    created: Number(a.created) || 0, note: str(a.note, 500) || null } : null,
    });
  }
  const body = await readJson(request, 6000);
  const guildId = body && String(body.guild_id || '');
  const text = body && typeof body.text === 'string' ? body.text.trim() : '';
  if (!ID_RE.test(guildId)) return json({ error: 'bad_request', message: 'That link is missing the server.' }, 400);
  if (text.length < 20 || text.length > 2000) return json({ error: 'invalid', message: 'Write between 20 and 2,000 characters.' }, 400);
  const avatar = u.avatar && /^[\w]+$/.test(u.avatar) ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null;
  const res = await bot(c, '/api/appeals/submit', { method: 'POST', body: JSON.stringify({ guild_id: guildId, user_id: String(u.id), username: u.username || u.name, display: u.name, avatar, text }) });
  if (res.error) return json({ error: res.error, message: "BEV didn't answer. Try again in a minute." }, 503);
  if (res.status === 400) return json({ error: 'invalid', message: str(res.data && res.data.error, 300) || "That appeal couldn't be sent." }, 400);
  if (res.status === 404 && res.data && res.data.error) return json({ error: 'not_found', message: "BEV isn't in that server, so it can't take an appeal for it." }, 404);
  if (res.status === 404) return json({ error: 'bot_outdated', message: 'This needs the newest version of BEV. Try again later.' }, 501);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error', message: 'Something went wrong. Try again in a minute.' }, 502);
  return json({ ok: true, id: Number(res.data.id) || 0 });
}

/* ---------- the support chat: tickets with BEV's AI, passed to site admins when someone asks for a person ---------- */

const SUPPORT_WHO = new Set(['user', 'bev', 'agent', 'system', 'note']);
const SUPPORT_STATUS = new Set(['bot', 'waiting', 'agent', 'closed']);

function cleanTicket(t, admin, me) {
  t = t || {};
  const out = {
    id: Number(t.id) || 0, topic: ['question', 'suggestion'].includes(t.topic) ? t.topic : null, topic_label: str(t.topic_label, 60) || null,
    status: SUPPORT_STATUS.has(t.status) ? t.status : 'bot', created: Number(t.created) || 0, updated: Number(t.updated) || 0,
    with: t.with === 'Support Agent' ? 'Support Agent' : 'BEV',
    messages: (Array.isArray(t.messages) ? t.messages : []).slice(-300).filter(m => m && SUPPORT_WHO.has(m.who) && (admin || m.who !== 'note'))
      .map(m => Object.assign({ id: Number(m.id) || 0, who: m.who, text: str(m.text, 4000), at: Number(m.at) || 0 }, admin && m.agent ? { agent: str(m.agent, 80) } : {},
        admin && cleanFlag(m.flag, false) ? { flag: cleanFlag(m.flag, false) } : {})),
  };
  if (admin) Object.assign(out, {
    user_id: ID_RE.test(String(t.user_id)) ? String(t.user_id) : '', username: str(t.username, 64), display: str(t.display, 64),
    avatar: typeof t.avatar === 'string' && /^https:\/\/cdn\.discordapp\.com\//.test(t.avatar) ? t.avatar.slice(0, 300) : null,
    agent: str(t.agent, 80) || null, agent_is_me: !!me && t.status === 'agent' && String(t.agent_id || '') === me, escalated: Number(t.escalated) || null, closed_by: str(t.closed_by, 80) || null,
    flag: cleanFlag(t.flag, true),
  });
  return out;
}

const FLAG_LEVELS = new Set(['strong', 'aggressive', 'offensive', 'threat']);
function cleanFlag(f, whole) {
  if (!f || typeof f !== 'object' || !FLAG_LEVELS.has(f.level)) return null;
  const out = { level: f.level, label: str(f.label, 60), reason: str(f.reason, 200) };
  if (whole) Object.assign(out, { at: Number(f.at) || 0, reviewed: Number(f.reviewed) || null, count: Number(f.count) || 0 });
  return out;
}

function cleanTicketSummary(t) {
  t = t || {};
  return { id: Number(t.id) || 0, topic_label: str(t.topic_label, 60) || 'New ticket', status: SUPPORT_STATUS.has(t.status) ? t.status : 'bot',
           updated: Number(t.updated) || 0, created: Number(t.created) || 0, with: t.with === 'Support Agent' ? 'Support Agent' : 'BEV', last: str(t.last, 120) };
}

function supportError(res) {
  if (res.error) return json({ error: res.error, message: "BEV didn't answer. Try again in a minute." }, 503);
  if (res.status === 404 && !(res.data && res.data.error)) return json({ error: 'bot_outdated', message: 'This needs the newest version of BEV. Try again later.' }, 501);
  if ([400, 404, 429].includes(res.status)) return json({ error: 'refused', message: str(res.data && res.data.error, 300) }, res.status);
  if (res.status !== 200 || !res.data) return json({ error: 'bot_error', message: 'Something went wrong. Try again in a minute.' }, 502);
  return null;
}

// Who the person is always comes from their sign-in, never from the page.
async function supportChat(request, c, url, s, path) {
  const u = s.session.user;
  const uid = String(u.id);
  let res;
  if (path === '/api/support/mine') {
    res = await bot(c, '/api/site-support/mine?user_id=' + uid);
    return supportError(res) || json({ tickets: (Array.isArray(res.data.tickets) ? res.data.tickets : []).slice(0, 50).map(cleanTicketSummary) });
  }
  if (path === '/api/support/ticket') {
    const id = url.searchParams.get('id') || '';
    if (!/^\d{1,10}$/.test(id)) return json({ error: 'bad_request' }, 400);
    res = await bot(c, '/api/site-support/ticket?user_id=' + uid + '&id=' + id);
    return supportError(res) || json({ ticket: cleanTicket(res.data.ticket, false) });
  }
  const body = (await readJson(request, 6000)) || {};
  if (path === '/api/support/new') {
    const avatar = u.avatar && /^[\w]+$/.test(u.avatar) ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=128` : null;
    res = await bot(c, '/api/site-support/new', { method: 'POST', body: JSON.stringify({ user_id: uid, username: u.username || u.name, display: u.name, avatar }) });
    return supportError(res) || json({ ticket: cleanTicket(res.data.ticket, false) });
  }
  if (!Number.isInteger(body.id)) return json({ error: 'bad_request' }, 400);
  const send = { user_id: uid, id: body.id };
  if (path === '/api/support/topic') {
    if (!['question', 'suggestion', 'nevermind'].includes(body.topic)) return json({ error: 'bad_request' }, 400);
    send.topic = body.topic;
  }
  if (path === '/api/support/send') {
    if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 2000) return json({ error: 'invalid', message: 'Write a message (at most 2,000 characters).' }, 400);
    send.text = body.text;
  }
  res = await bot(c, '/api/site-support/' + path.slice('/api/support/'.length), { method: 'POST', body: JSON.stringify(send) });
  const bad = supportError(res);
  if (bad) return bad;
  if (res.data.deleted) return json({ deleted: true });
  return json({ ticket: cleanTicket(res.data.ticket, false) });
}

async function adminSupport(request, c, s, path) {
  let res;
  if (path === '/api/admin/support/act') {
    const body = await readJson(request, 6000);
    if (!body || !Number.isInteger(body.id) || !['accept', 'reply', 'note', 'close', 'reviewed'].includes(body.action)) return json({ error: 'bad_request' }, 400);
    res = await bot(c, '/api/site-support/admin/act', { method: 'POST', body: JSON.stringify({
      id: body.id, action: body.action, text: str(body.text, 2000), by: s.session.user.name, by_id: String(s.session.user.id) }) });
    return supportError(res) || json({ ticket: cleanTicket(res.data.ticket, true, String(s.session.user.id)) });
  }
  res = await bot(c, '/api/site-support/admin');
  return supportError(res) || json({ tickets: (Array.isArray(res.data.tickets) ? res.data.tickets : []).slice(0, 200).map(t => cleanTicket(t, true, String(s.session.user.id))),
                                     waiting: Number(res.data.waiting) || 0, flagged: Number(res.data.flagged) || 0 });
}

/* ---------- 4.64: Premium. Built and ready, but off until BEV's owner switches it on from /admin ---------- */
// BEV (the bot) keeps who has Premium and which features need it. This file only talks to the payment providers:
//   • Stripe: card, Apple Pay and Google Pay. Needs STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in Cloudflare.
//   • PayPal: needs PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET and PAYPAL_WEBHOOK_ID (and PAYPAL_MODE=sandbox while testing).
// Both pay out to the owner's own bank account from their Stripe or PayPal account: nothing here touches bank details.
// A payment provider's webhook says a subscription changed; this file looks the subscription up again with the provider
// (so a faked webhook can't give anyone Premium) and tells the bot how long that person's Premium runs.

const PREMIUM_PATHS = new Set(['/premium']);
const PREMIUM_FOREVER = 253402300799;
let premiumMemo = { at: 0, value: null };

function payConfig(env) {
  const get = (k) => {
    const v = String(env[k] ?? '').trim();
    return v && !/^YOUR_/i.test(v) ? v : '';
  };
  const mode = get('PAYPAL_MODE').toLowerCase() === 'live' ? 'live' : 'sandbox';
  return {
    stripeKey: get('STRIPE_SECRET_KEY'), stripeHook: get('STRIPE_WEBHOOK_SECRET'),
    paypalId: get('PAYPAL_CLIENT_ID'), paypalSecret: get('PAYPAL_CLIENT_SECRET'), paypalHook: get('PAYPAL_WEBHOOK_ID'), paypalMode: mode,
    paypalBase: mode === 'live' ? 'https://api-m.paypal.com' : 'https://api-m.sandbox.paypal.com',
  };
}

function cleanPlanList(list) {
  return (Array.isArray(list) ? list : []).slice(0, 400).map((x) => ({ key: str(x.key, 60), name: str(x.name, 160), icon: str(x.icon, 16), kind: str(x.kind, 10) }));
}

async function premiumPublic(c, fresh = false) {
  if (!fresh && premiumMemo.value && Date.now() - premiumMemo.at < 60000) return premiumMemo.value;
  const res = await bot(c, '/api/premium/public');
  if (res.status !== 200 || !res.data) return premiumMemo.value || { enabled: false, month: 500, year: 5400, free: [], premium: [], unreachable: true };
  const d = res.data;
  const value = { enabled: d.enabled === true, currency: 'GBP', month: Number(d.month) || 500, year: Number(d.year) || 5400,
    free: cleanPlanList(d.free), premium: cleanPlanList(d.premium) };
  premiumMemo = { at: Date.now(), value };
  return value;
}

async function premiumPerson(c, userId) {
  const res = await bot(c, `/api/premium/user?user_id=${userId}`);
  if (res.status !== 200 || !res.data) return null;
  const d = res.data;
  return { has: d.has === true, until: Number(d.until) || null, plan: str(d.plan, 10) || null, source: str(d.source, 10) || null,
    status: str(d.status, 40) || null, customer: str(d.customer, 120) || null,
    servers: (Array.isArray(d.servers) ? d.servers : []).slice(0, 200).map((g) => ({ id: str(g.id, 25), name: str(g.name, 100) })) };
}

async function grantPremium(c, body) {
  const res = await bot(c, '/api/premium/grant', { method: 'POST', body: JSON.stringify(body) });
  return res.status === 200;
}

/* ----- Stripe ----- */

function form(obj, prefix = '', out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}[${k}]` : k;
    if (v && typeof v === 'object') form(v, key, out);
    else if (v !== undefined && v !== null) out.append(key, String(v));
  }
  return out;
}

async function stripe(p, method, path, body) {
  const r = await fetch('https://api.stripe.com' + path, {
    method,
    headers: { authorization: `Bearer ${p.stripeKey}`, 'content-type': 'application/x-www-form-urlencoded', 'stripe-version': '2024-06-20' },
    body: body ? form(body) : undefined, signal: AbortSignal.timeout(20000),
  });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  return { status: r.status, data };
}

const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');

async function stripeSignatureOk(secret, header, payload) {
  const parts = Object.create(null);
  const sigs = [];
  for (const piece of String(header || '').split(',')) {
    const [k, v] = piece.split('=');
    if (k === 'v1') sigs.push(v); else if (k) parts[k] = v;
  }
  const t = Number(parts.t);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey('raw', te.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const want = hex(await crypto.subtle.sign('HMAC', key, te.encode(`${t}.${payload}`)));
  return sigs.some((s) => s.length === want.length && [...s].reduce((acc, ch, i) => acc | (ch.charCodeAt(0) ^ want.charCodeAt(i)), 0) === 0);
}

// Looks the subscription up with Stripe and tells the bot. Statuses that still mean "paid up" keep Premium.
async function syncStripeSubscription(c, p, subId) {
  if (!/^sub_[A-Za-z0-9]{6,80}$/.test(subId || '')) return false;
  const { status, data } = await stripe(p, 'GET', `/v1/subscriptions/${subId}`);
  if (status !== 200 || !data) return false;
  const userId = String((data.metadata && data.metadata.user_id) || '');
  if (!ID_RE.test(userId)) return false;
  const item = data.items && data.items.data && data.items.data[0];
  const end = Number(data.current_period_end || (item && item.current_period_end) || 0);
  const interval = item && item.price && item.price.recurring ? item.price.recurring.interval : null;
  const live = ['active', 'trialing', 'past_due'].includes(data.status);
  const until = live ? end : Number(data.ended_at || data.canceled_at || Date.now() / 1000);
  return grantPremium(c, { user_id: userId, until, plan: interval === 'year' ? 'year' : 'month', source: 'stripe', ref: subId,
    customer: typeof data.customer === 'string' ? data.customer : '', status: data.status });
}

async function stripeWebhook(request, env, c) {
  const p = payConfig(env);
  if (!p.stripeKey || !p.stripeHook) return json({ error: 'not_configured' }, 503);
  const payload = await request.text();
  if (payload.length > 200000) return json({ error: 'too_big' }, 413);
  if (!(await stripeSignatureOk(p.stripeHook, request.headers.get('stripe-signature'), payload))) return json({ error: 'bad_signature' }, 400);
  let event;
  try { event = JSON.parse(payload); } catch { return json({ error: 'bad_request' }, 400); }
  const o = (event && event.data && event.data.object) || {};
  let subId = '';
  if (event.type === 'checkout.session.completed') subId = o.subscription;
  else if (String(event.type).startsWith('customer.subscription.')) subId = o.id;
  else if (event.type === 'invoice.paid' || event.type === 'invoice.payment_failed') {
    subId = o.subscription || (o.parent && o.parent.subscription_details && o.parent.subscription_details.subscription) || '';
  }
  if (typeof subId === 'string' && subId) {
    const ok = await syncStripeSubscription(c, p, subId);
    if (!ok) return json({ error: 'sync_failed' }, 500);   // Stripe tries again later
  }
  return json({ ok: true });
}

/* ----- PayPal ----- */

async function paypalToken(p) {
  const r = await fetch(p.paypalBase + '/v1/oauth2/token', {
    method: 'POST', body: 'grant_type=client_credentials',
    headers: { authorization: 'Basic ' + btoa(`${p.paypalId}:${p.paypalSecret}`), 'content-type': 'application/x-www-form-urlencoded' },
    signal: AbortSignal.timeout(20000),
  });
  if (r.status !== 200) return '';
  try { return (await r.json()).access_token || ''; } catch { return ''; }
}

async function paypal(p, token, method, path, body) {
  const r = await fetch(p.paypalBase + path, {
    method, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000),
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', prefer: 'return=representation' },
  });
  let data = null;
  try { data = await r.json(); } catch { data = null; }
  return { status: r.status, data };
}

async function syncPaypalSubscription(c, p, token, subId) {
  if (!/^I-[A-Z0-9]{6,40}$/.test(subId || '')) return false;
  const { status, data } = await paypal(p, token, 'GET', `/v1/billing/subscriptions/${subId}`);
  if (status !== 200 || !data) return false;
  const userId = String(data.custom_id || '');
  if (!ID_RE.test(userId)) return false;
  const plans = await paypalPlans(c);
  const yearly = data.plan_id && data.plan_id === plans.year;
  const info = data.billing_info || {};
  const next = Date.parse(info.next_billing_time || '') / 1000;
  const last = Date.parse((info.last_payment && info.last_payment.time) || '') / 1000;
  const paidUntil = last ? last + (yearly ? 366 : 31) * 86400 : 0;
  // Active: paid up to the next charge. Cancelled or expired: what was already paid for still counts until it runs out.
  const until = data.status === 'ACTIVE' ? (next || paidUntil) : data.status === 'APPROVAL_PENDING' ? 0 : (paidUntil || Date.now() / 1000);
  return grantPremium(c, { user_id: userId, until, plan: yearly ? 'year' : 'month', source: 'paypal', ref: subId, status: String(data.status || '').toLowerCase() });
}

async function paypalPlans(c) {
  const res = await bot(c, '/api/premium/admin');
  return (res.status === 200 && res.data && res.data.paypal_plans) || {};
}

async function paypalWebhook(request, env, c) {
  const p = payConfig(env);
  if (!p.paypalId || !p.paypalSecret || !p.paypalHook) return json({ error: 'not_configured' }, 503);
  const payload = await request.text();
  if (payload.length > 200000) return json({ error: 'too_big' }, 413);
  let event;
  try { event = JSON.parse(payload); } catch { return json({ error: 'bad_request' }, 400); }
  const token = await paypalToken(p);
  if (!token) return json({ error: 'paypal_unreachable' }, 500);
  const h = (k) => request.headers.get(k) || '';
  const check = await paypal(p, token, 'POST', '/v1/notifications/verify-webhook-signature', {
    auth_algo: h('paypal-auth-algo'), cert_url: h('paypal-cert-url'), transmission_id: h('paypal-transmission-id'),
    transmission_sig: h('paypal-transmission-sig'), transmission_time: h('paypal-transmission-time'), webhook_id: p.paypalHook, webhook_event: event,
  });
  if (!check.data || check.data.verification_status !== 'SUCCESS') return json({ error: 'bad_signature' }, 400);
  const r = event.resource || {};
  const subId = String(event.event_type || '').startsWith('BILLING.SUBSCRIPTION.') ? r.id : r.billing_agreement_id;
  if (subId) {
    const ok = await syncPaypalSubscription(c, p, token, subId);
    if (!ok) return json({ error: 'sync_failed' }, 500);
  }
  return json({ ok: true });
}

/* ----- what people do on /premium ----- */

async function premiumApi(request, env, c, url, s, path) {
  if (path === '/api/premium') {
    if (request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
    const plans = await premiumPublic(c);
    const p = payConfig(env);
    const out = { ...plans, providers: { stripe: !!p.stripeKey, paypal: !!(p.paypalId && p.paypalSecret) }, signedIn: !!s.session };
    if (!plans.enabled) return json({ enabled: false });
    if (s.session) out.me = await premiumPerson(c, String(s.session.user.id));
    return json(out);
  }
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);
  if (request.headers.get('origin') !== url.origin) return json({ error: 'bad_origin' }, 403);
  if (!s.session) return json({ error: 'signed_out' }, 401);
  const plans = await premiumPublic(c, true);
  if (!plans.enabled) return json({ error: 'premium_off' }, 403);
  const userId = String(s.session.user.id);
  const p = payConfig(env);
  if (path === '/api/premium/checkout') {
    const body = await readJson(request, 500);
    const plan = body && body.plan === 'year' ? 'year' : 'month';
    const provider = body && body.provider === 'paypal' ? 'paypal' : 'stripe';
    const back = `${url.origin}/premium`;
    if (provider === 'stripe') {
      if (!p.stripeKey) return json({ error: 'stripe_not_set_up' }, 503);
      const me = await premiumPerson(c, userId);
      const session = {
        mode: 'subscription', success_url: `${back}?paid=1`, cancel_url: `${back}?cancelled=1`, client_reference_id: userId,
        allow_promotion_codes: 'true', metadata: { user_id: userId }, subscription_data: { metadata: { user_id: userId } },
        line_items: { 0: { quantity: 1, price_data: { currency: 'gbp', unit_amount: plan === 'year' ? plans.year : plans.month,
          recurring: { interval: plan }, product_data: { name: plan === 'year' ? 'BEV Premium (yearly)' : 'BEV Premium (monthly)' } } } },
      };
      if (me && /^cus_/.test(me.customer || '')) session.customer = me.customer;
      const r = await stripe(p, 'POST', '/v1/checkout/sessions', session);
      if (r.status !== 200 || !r.data || !/^https:\/\/checkout\.stripe\.com\//.test(r.data.url || '')) return json({ error: 'stripe_error' }, 502);
      return json({ url: r.data.url });
    }
    if (!p.paypalId || !p.paypalSecret) return json({ error: 'paypal_not_set_up' }, 503);
    const ids = await paypalPlans(c);
    if (!ids[plan] || ids.mode !== p.paypalMode) return json({ error: 'paypal_plans_missing' }, 503);
    const token = await paypalToken(p);
    if (!token) return json({ error: 'paypal_error' }, 502);
    const r = await paypal(p, token, 'POST', '/v1/billing/subscriptions', {
      plan_id: ids[plan], custom_id: userId,
      application_context: { brand_name: 'BEV', user_action: 'SUBSCRIBE_NOW', shipping_preference: 'NO_SHIPPING', return_url: `${back}?paid=1`, cancel_url: `${back}?cancelled=1` },
    });
    const link = r.data && Array.isArray(r.data.links) ? r.data.links.find((l) => l.rel === 'approve') : null;
    if (!link || !/^https:\/\/www\.(sandbox\.)?paypal\.com\//.test(link.href || '')) return json({ error: 'paypal_error' }, 502);
    return json({ url: link.href });
  }
  if (path === '/api/premium/manage') {
    const me = await premiumPerson(c, userId);
    if (!me || !me.source) return json({ error: 'no_subscription' }, 400);
    if (me.source === 'paypal') return json({ url: p.paypalMode === 'live' ? 'https://www.paypal.com/myaccount/autopay/' : 'https://www.sandbox.paypal.com/myaccount/autopay/' });
    if (me.source !== 'stripe' || !/^cus_/.test(me.customer || '') || !p.stripeKey) return json({ error: 'no_subscription' }, 400);
    const r = await stripe(p, 'POST', '/v1/billing_portal/sessions', { customer: me.customer, return_url: `${url.origin}/premium` });
    if (r.status !== 200 || !r.data || !/^https:\/\/billing\.stripe\.com\//.test(r.data.url || '')) return json({ error: 'stripe_portal_error' }, 502);
    return json({ url: r.data.url });
  }
  return json({ error: 'not_found' }, 404);
}

/* ----- the Admin page's Premium section (admins allowed "premium" in their admin permissions) ----- */

async function adminPremium(request, env, c, s, url, path) {
  const p = payConfig(env);
  const providerState = () => ({
    stripe: { key: !!p.stripeKey, keyLive: /^sk_live_/.test(p.stripeKey), webhook: !!p.stripeHook, webhookUrl: `${url.origin}/api/stripe/webhook` },
    paypal: { id: !!p.paypalId, secret: !!p.paypalSecret, webhook: !!p.paypalHook, mode: p.paypalMode, webhookUrl: `${url.origin}/api/paypal/webhook` },
  });
  const load = async () => {
    const res = await bot(c, '/api/premium/admin');
    if (res.error) return { error: res.error };
    if (res.status === 404) return { error: 'bot_outdated' };
    if (res.status !== 200 || !res.data) return { error: 'bot_error' };
    return res.data;
  };
  const answer = (d) => (d.error ? json({ error: d.error }, d.error === 'bot_outdated' ? 501 : 503) : json({ ...cleanAdminPremium(d), providers: providerState() }));
  if (path === '/api/admin/premium') return answer(await load());
  const body = (await readJson(request, 60000)) || {};
  if (path === '/api/admin/premium/set') {
    const out = {};
    if (typeof body.enabled === 'boolean') out.enabled = body.enabled;
    if (body.reset_tiers === true) out.reset_tiers = true;
    if (body.tiers && typeof body.tiers === 'object') {
      out.tiers = { features: {}, settings: {} };
      for (const part of ['features', 'settings']) {
        for (const [k, v] of Object.entries(body.tiers[part] || {}).slice(0, 600)) if (/^[a-z0-9_]{1,60}$/.test(k) && typeof v === 'boolean') out.tiers[part][k] = v;
      }
    }
    const res = await bot(c, '/api/premium/admin', { method: 'POST', body: JSON.stringify(out) });
    premiumMemo = { at: 0, value: null };
    if (res.status !== 200 || !res.data) return json({ error: res.error || 'bot_error' }, 502);
    return answer(res.data);
  }
  if (path === '/api/admin/premium/gift') {
    const id = String(body.user_id || '');
    const forever = body.forever === true;
    const days = forever ? 1 : Number(body.days);
    if (!ID_RE.test(id) || !Number.isInteger(days) || days < 0 || days > 3660) return json({ error: 'bad_request' }, 400);
    // "Until I take it away": the last second of the year 9999, which the bot also treats as never ending.
    const until = forever ? PREMIUM_FOREVER : days ? Date.now() / 1000 + days * 86400 : 0;
    const what = forever ? 'Given until taken away' : days ? `Given for ${days} days` : 'Taken away';
    const ok = await grantPremium(c, { user_id: id, until, plan: 'gift', source: 'admin', status: days ? 'gift' : 'removed',
      note: `${what} by ${s.session.user.name} (${s.session.user.id})` });
    if (!ok) return json({ error: 'bot_error' }, 502);
    return answer(await load());
  }
  if (path === '/api/admin/premium/paypal-plans') {
    if (!p.paypalId || !p.paypalSecret) return json({ error: 'paypal_not_set_up' }, 400);
    const token = await paypalToken(p);
    if (!token) return json({ error: 'paypal_login_failed' }, 502);
    const prices = await premiumPublic(c, true);
    const product = await paypal(p, token, 'POST', '/v1/catalogs/products', { name: 'BEV Premium', type: 'SERVICE', category: 'SOFTWARE' });
    if (!product.data || !product.data.id) return json({ error: 'paypal_error' }, 502);
    const makePlan = (unit, pence, name) => paypal(p, token, 'POST', '/v1/billing/plans', {
      product_id: product.data.id, name, status: 'ACTIVE',
      billing_cycles: [{ frequency: { interval_unit: unit, interval_count: 1 }, tenure_type: 'REGULAR', sequence: 1, total_cycles: 0,
        pricing_scheme: { fixed_price: { value: (pence / 100).toFixed(2), currency_code: 'GBP' } } }],
      payment_preferences: { auto_bill_outstanding: true, payment_failure_threshold: 1 },
    });
    const month = await makePlan('MONTH', prices.month, 'BEV Premium (monthly)');
    const year = await makePlan('YEAR', prices.year, 'BEV Premium (yearly)');
    if (!month.data || !month.data.id || !year.data || !year.data.id) return json({ error: 'paypal_error' }, 502);
    const res = await bot(c, '/api/premium/admin', { method: 'POST', body: JSON.stringify({ paypal_plans: { product: product.data.id, month: month.data.id, year: year.data.id, mode: p.paypalMode } }) });
    if (res.status !== 200 || !res.data) return json({ error: 'bot_error' }, 502);
    return answer(res.data);
  }
  if (path === '/api/admin/premium/check') {
    const checks = [];
    const add = (key, label, ok, detail) => checks.push({ key, label, ok, detail });
    if (!p.stripeKey) add('stripe', 'Stripe', false, 'STRIPE_SECRET_KEY isn\'t set in Cloudflare yet.');
    else {
      const r = await stripe(p, 'GET', '/v1/balance');
      add('stripe', 'Stripe', r.status === 200, r.status === 200 ? `Connected (${/^sk_live_/.test(p.stripeKey) ? 'live' : 'test'} mode).` : 'Stripe refused the key. Copy the secret key again.');
    }
    add('stripe_hook', 'Stripe webhook', !!p.stripeHook, p.stripeHook ? 'STRIPE_WEBHOOK_SECRET is set.' : 'STRIPE_WEBHOOK_SECRET isn\'t set, so payments can\'t switch Premium on.');
    if (!p.paypalId || !p.paypalSecret) add('paypal', 'PayPal', false, 'PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET aren\'t both set.');
    else {
      const ok = !!(await paypalToken(p));
      add('paypal', 'PayPal', ok, ok ? `Connected (${p.paypalMode}).` : 'PayPal refused the client ID and secret, or PAYPAL_MODE is wrong.');
      const plans = await paypalPlans(c);
      add('paypal_plans', 'PayPal plans', !!(plans.month && plans.year && plans.mode === p.paypalMode),
        plans.month && plans.mode === p.paypalMode ? 'Monthly and yearly plans are made.' : 'Press "Make the PayPal plans".');
    }
    add('paypal_hook', 'PayPal webhook', !!p.paypalHook, p.paypalHook ? 'PAYPAL_WEBHOOK_ID is set.' : 'PAYPAL_WEBHOOK_ID isn\'t set, so PayPal payments can\'t switch Premium on.');
    return json({ checks, providers: providerState() });
  }
  return json({ error: 'not_found' }, 404);
}

function cleanAdminPremium(d) {
  const b = (v) => v === true;
  return {
    enabled: b(d.enabled), month: Number(d.month) || 500, year: Number(d.year) || 5400,
    features: (Array.isArray(d.features) ? d.features : []).slice(0, 200).map((f) => ({ key: str(f.key, 60), name: str(f.name, 100), icon: str(f.icon, 16),
      category: str(f.category, 30), premium: b(f.premium), default: b(f.default),
      settings: (Array.isArray(f.settings) ? f.settings : []).slice(0, 60).map((x) => ({ key: str(x.key, 60), label: str(x.label, 120), premium: b(x.premium), default: b(x.default) })) })),
    categories: (Array.isArray(d.categories) ? d.categories : []).slice(0, 30).map((x) => ({ key: str(x.key, 30), icon: str(x.icon, 16), name: str(x.name, 60) })),
    people: (Array.isArray(d.people) ? d.people : []).slice(0, 500).map((x) => ({ user_id: str(x.user_id, 25), until: Number(x.until) || 0, plan: str(x.plan, 10),
      source: str(x.source, 10), status: str(x.status, 40), note: str(x.note, 200), active: b(x.active) })),
    paypalPlans: d.paypal_plans && typeof d.paypal_plans === 'object' ? { month: !!d.paypal_plans.month, year: !!d.paypal_plans.year, mode: str(d.paypal_plans.mode, 10) } : {},
    freeCount: Number(d.free_count) || 0, premiumCount: Number(d.premium_count) || 0,
  };
}

/* ---------- 4.64: what each site admin can see and do on /admin (chosen by the admin managers) ---------- */

const ADMIN_SECTIONS = [
  ['inbox', 'Inbox'], ['suggestions', 'Suggestions'], ['support', 'Support chats'], ['feats', 'Dashboard settings'], ['maint', 'Maintenance mode'],
  ['alert', 'Discord alert'], ['bann', 'Announcement banner'], ['visits', 'Visits'], ['health', 'Bot health'], ['bdata', "BEV's data"],
  ['check', 'Connection check'], ['premium', 'Premium and payments'], ['admins', 'Site admins'], ['accounts', 'Website accounts'],
];
const ADMIN_SECTION_KEYS = new Set(ADMIN_SECTIONS.map(([k]) => k));
const PERM_LEVELS = ['off', 'view', 'full'];
// Until a manager changes it, admins can use what they always could; Premium and payments start hidden from them.
const PERM_DEFAULT = { premium: 'off' };

function adminPermsFor(c, s, id) {
  if (ADMIN_MANAGER_IDS.includes(String(id))) return Object.fromEntries(ADMIN_SECTIONS.map(([k]) => [k, 'full']));
  const saved = (s.site && s.site.adminPerms && s.site.adminPerms.perms && s.site.adminPerms.perms[String(id)]) || {};
  return Object.fromEntries(ADMIN_SECTIONS.map(([k]) => [k, PERM_LEVELS.includes(saved[k]) ? saved[k] : (PERM_DEFAULT[k] || 'full')]));
}

function adminSectionOf(path) {
  if (path.startsWith('/api/admin/inbox')) return 'inbox';
  if (path.startsWith('/api/admin/suggestions')) return 'suggestions';
  if (path.startsWith('/api/admin/support')) return 'support';
  if (path.startsWith('/api/admin/features')) return 'feats';
  if (path === '/api/admin/maintenance') return 'maint';
  if (path.startsWith('/api/admin/alert')) return 'alert';
  if (path === '/api/admin/banner') return 'bann';
  if (path === '/api/admin/health') return 'health';
  if (path.startsWith('/api/admin/data') || path.startsWith('/api/admin/backup')) return 'bdata';
  if (path === '/api/admin/check') return 'check';
  if (path.startsWith('/api/admin/premium')) return 'premium';
  if (path === '/api/admin/admins' || path === '/api/admin/perms') return 'admins';
  if (path.startsWith('/api/admin/accounts')) return 'accounts';
  return null;
}

async function changeAdminPerms(request, env, c, s) {
  const me = String(s.session.user.id);
  if (!ADMIN_MANAGER_IDS.includes(me)) return json({ error: 'not_manager' }, 403);
  if (!database(env)) return json({ error: 'no_database' }, 503);
  const body = await readJson(request, 4000);
  const id = body && String(body.id || '');
  if (!ID_RE.test(id || '') || !c.adminIds.includes(id)) return json({ error: 'not_admin' }, 400);
  if (ADMIN_MANAGER_IDS.includes(id)) return json({ error: 'manager_has_all' }, 400);
  const changes = body.perms && typeof body.perms === 'object' ? body.perms : {};
  const all = structuredClone((s.site.adminPerms && s.site.adminPerms.perms) || {});
  const mine = { ...(all[id] || {}) };
  for (const [k, v] of Object.entries(changes)) {
    if (!ADMIN_SECTION_KEYS.has(k) || !PERM_LEVELS.includes(v)) return json({ error: 'bad_request' }, 400);
    mine[k] = v;
  }
  all[id] = mine;
  try {
    await saveSetting(env, 'adminPerms', { perms: all }, `${s.session.user.name} (${me})`);
  } catch {
    return json({ error: 'database_error' }, 503);
  }
  s.site = await loadSite(env);
  return json(await adminState(env, c, s, s.site));
}

/* =====================================================================================================================
 * 👤 ACCOUNTS
 * Everyone who uses the dashboard has a BEV website account: a username (unique, first come first served), a display
 * name (anything, shared names are fine), an email address and a password. They sign in with their username or email
 * and password, or with a passkey, and can add two-step sign-in (an authenticator app, codes by email, recovery codes).
 * Their Discord account stays linked to the website account until they unlink it themselves; the dashboard uses it to
 * see their servers. Every account has a profile at /u/<username>, public unless they make it private.
 *
 * Kept in the SITE_DB database (tables made here the first time they're needed). Emails go out through Resend:
 *   RESEND_API_KEY  secret    a Resend API key that can send from the address below
 *   EMAIL_FROM      variable  optional: who emails come from, e.g. BEV <no-reply@bevbotdiscord.com>
 * Secrets stored for an account (the authenticator key, Discord's tokens) are encrypted with SESSION_SECRET.
 * ===================================================================================================================== */

const ACCOUNT_TTL = 30 * 86400;               // seconds a sign-in lasts
const SUDO_MS = 10 * 60 * 1000;               // how long a "confirm it's you" lasts for sensitive changes
const USERNAME_RE = /^[a-z0-9_.]{3,20}$/;
const USERNAME_EVERY = 7 * 86400 * 1000;      // usernames can change once a week
const RESERVED_NAMES = new Set(['admin', 'administrator', 'bevbot', 'bev_bot', 'support', 'help', 'root', 'system', 'staff', 'mod',
  'moderator', 'official', 'owner', 'api', 'login', 'signup', 'signin', 'logout', 'account', 'accounts', 'settings', 'dashboard', 'discord',
  'everyone', 'here', 'null', 'undefined', 'me', 'you', 'user', 'users', 'profile', 'security', 'team', 'bevteam', 'premium', 'billing']);
const PROFILE_THEMES = ['midnight', 'aurora', 'ember', 'forest', 'ocean', 'rose', 'gold', 'mono'];
const PROFILE_BG_BLUR = ['none', 'soft', 'strong'];
const PROFILE_BG_POS = ['top', 'center', 'bottom'];
const PROFILE_LINKS_MAX = 6;
// Still pictures are shrunk in the browser first; animated ones (GIF, animated WebP, APNG) are kept as they
// are so they stay animated, so they can be bigger. D1 keeps up to 2,000,000 bytes in one row.
const AVATAR_MAX = 1536 * 1024;
const BANNER_MAX = 1900000;
const RECOVERY_COUNT = 10;
const EMAIL_FROM_DEFAULT = 'BEV <no-reply@bevbotdiscord.com>';
const SITE_URL_DEFAULT = 'https://bevbotdiscord.com';

let accountSchemaReady = false;

async function accountDb(env) {
  const db = database(env);
  if (!db) return null;
  if (!accountSchemaReady) {
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS accounts (id TEXT PRIMARY KEY, username TEXT NOT NULL, username_lc TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL, email TEXT, email_lc TEXT UNIQUE, email_verified INTEGER NOT NULL DEFAULT 0, pw TEXT,
        created INTEGER NOT NULL, username_at INTEGER NOT NULL DEFAULT 0, lang TEXT, public INTEGER NOT NULL DEFAULT 1,
        profile TEXT NOT NULL DEFAULT '{}', avatar_v INTEGER NOT NULL DEFAULT 0, banner_v INTEGER NOT NULL DEFAULT 0,
        totp TEXT, totp_last INTEGER NOT NULL DEFAULT 0, recovery TEXT, email_2fa INTEGER NOT NULL DEFAULT 0,
        login_alerts INTEGER NOT NULL DEFAULT 1, discord_id TEXT UNIQUE, discord TEXT, discord_tok TEXT, servers TEXT,
        disabled INTEGER NOT NULL DEFAULT 0, last_login INTEGER, views INTEGER NOT NULL DEFAULT 0)`),
      db.prepare('CREATE TABLE IF NOT EXISTS account_images (key TEXT PRIMARY KEY, type TEXT NOT NULL, data BLOB NOT NULL, updated INTEGER NOT NULL)'),
      db.prepare(`CREATE TABLE IF NOT EXISTS passkeys (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, jwk TEXT NOT NULL, alg INTEGER NOT NULL,
        counter INTEGER NOT NULL DEFAULT 0, name TEXT, created INTEGER NOT NULL, last_used INTEGER, transports TEXT)`),
      db.prepare('CREATE INDEX IF NOT EXISTS passkeys_account ON passkeys (account_id)'),
      db.prepare(`CREATE TABLE IF NOT EXISTS account_sessions (id TEXT PRIMARY KEY, account_id TEXT NOT NULL, created INTEGER NOT NULL,
        last_seen INTEGER NOT NULL, expires INTEGER NOT NULL, sudo_until INTEGER NOT NULL DEFAULT 0, device TEXT, place TEXT, method TEXT)`),
      db.prepare('CREATE INDEX IF NOT EXISTS account_sessions_account ON account_sessions (account_id)'),
      db.prepare('CREATE TABLE IF NOT EXISTS account_tokens (hash TEXT PRIMARY KEY, account_id TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL, data TEXT)'),
      db.prepare('CREATE TABLE IF NOT EXISTS account_events (id INTEGER PRIMARY KEY AUTOINCREMENT, account_id TEXT NOT NULL, at INTEGER NOT NULL, kind TEXT NOT NULL, detail TEXT, place TEXT)'),
      db.prepare('CREATE INDEX IF NOT EXISTS account_events_account ON account_events (account_id, at)'),
      db.prepare('CREATE TABLE IF NOT EXISTS rate_limits (key TEXT PRIMARY KEY, n INTEGER NOT NULL, reset INTEGER NOT NULL)'),
    ]);
    for (const col of ['bg_v INTEGER NOT NULL DEFAULT 0', 'granted TEXT', 'ban_until INTEGER', 'ban_reason TEXT', 'banned_at INTEGER', 'banned_by TEXT']) {
      try { await db.prepare('ALTER TABLE accounts ADD COLUMN ' + col).run(); } catch { /* already there */ }
    }
    accountSchemaReady = true;
  }
  databaseForBadges = db;
  return db;
}

/* ---------- small helpers ---------- */

const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));
const randomToken = (n = 32) => toB64u(randomBytes(n));
const sha256 = async (data) => new Uint8Array(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? te.encode(data) : data));
const sha256hex = async (data) => hex(await sha256(data));
const vaultSecret = (c) => c.sessionSecret + '|bev-account-vault';
const lc = (v) => String(v || '').trim().toLowerCase();

function clientPlace(request) {
  const cf = request.cf || {};
  return [cf.city, cf.country].filter((x) => typeof x === 'string' && x).join(', ').slice(0, 60) || null;
}

function clientDevice(request) {
  const ua = request.headers.get('user-agent') || '';
  const browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox' : /BEVDesktop\//.test(ua) ? 'BEV app'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'A browser';
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android' : /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'Mac' : /CrOS/.test(ua) ? 'ChromeOS' : /Linux/.test(ua) ? 'Linux' : '';
  return os ? `${browser} on ${os}` : browser;
}

function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for') || 'unknown';
}

// True when this key has been used more than `max` times in the last `seconds` (and counts this use).
async function limited(db, key, max, seconds) {
  const now = Math.floor(Date.now() / 1000);
  try {
    const row = await db.prepare(`INSERT INTO rate_limits (key, n, reset) VALUES (?1, 1, ?2)
      ON CONFLICT(key) DO UPDATE SET n = CASE WHEN reset < ?3 THEN 1 ELSE n + 1 END, reset = CASE WHEN reset < ?3 THEN ?2 ELSE reset END
      RETURNING n`).bind(key, now + seconds, now).first();
    if (Math.random() < 0.01) await db.prepare('DELETE FROM rate_limits WHERE reset < ?').bind(now - 3600).run();
    return !!row && row.n > max;
  } catch {
    return false;
  }
}

function cleanText(v, max) {
  // Anything people type: no control characters, no invisible formatting tricks, trimmed and cut to length.
  return String(v ?? '').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F‪-‮⁦-⁩]/g, '').replace(/[ \t]+/g, ' ').trim().slice(0, max);
}

function cleanUsername(v) {
  return lc(v).replace(/^@/, '');
}

function usernameProblem(name) {
  if (!USERNAME_RE.test(name)) return 'username_format';
  if (/^[._]|[._]$|\.\./.test(name)) return 'username_format';
  if (RESERVED_NAMES.has(name.replace(/[._]/g, ''))) return 'username_reserved';
  return null;
}

const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[a-z]{2,24}$/i;

/* ---------- passwords (PBKDF2, 100k rounds: the most Cloudflare Workers allow) ---------- */

async function hashPassword(password, saltBytes = randomBytes(16), rounds = 100000) {
  const key = await crypto.subtle.importKey('raw', te.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: saltBytes, iterations: rounds }, key, 256));
  return `pbkdf2$${rounds}$${toB64u(saltBytes)}$${toB64u(bits)}`;
}

async function checkPassword(password, stored) {
  const parts = String(stored || '').split('$');
  if (parts.length !== 4 || parts[0] !== 'pbkdf2') {
    await hashPassword(String(password || ''));   // same work either way, so timing doesn't show whether an account exists
    return false;
  }
  const again = await hashPassword(String(password || ''), fromB64u(parts[2]), Number(parts[1]) || 100000);
  return safeEqual(again, stored);
}

function passwordProblem(password, account) {
  const p = String(password || '');
  if (p.length < 10) return 'password_short';
  if (p.length > 200) return 'password_long';
  const low = p.toLowerCase();
  if (account && [account.username, account.email && account.email.split('@')[0]].some((x) => x && x.length >= 4 && low.includes(String(x).toLowerCase()))) return 'password_personal';
  if (/^(.)\1+$/.test(p) || /^(?:0123456789|1234567890|password|qwertyuiop)/i.test(p)) return 'password_weak';
  return null;
}

// Have I Been Pwned's k-anonymity check: only the first 5 characters of the password's SHA-1 ever leave here.
async function passwordBreached(password) {
  try {
    const digest = hex(new Uint8Array(await crypto.subtle.digest('SHA-1', te.encode(password)))).toUpperCase();
    const r = await fetch('https://api.pwnedpasswords.com/range/' + digest.slice(0, 5), { headers: { 'Add-Padding': 'true' }, signal: AbortSignal.timeout(3000) });
    if (!r.ok) return 0;
    const line = (await r.text()).split('\n').find((l) => l.startsWith(digest.slice(5)));
    return line ? Number(line.split(':')[1]) || 0 : 0;
  } catch {
    return 0;   // the check is a bonus: if it can't be reached, the password is still allowed
  }
}

/* ---------- email (Resend) ---------- */

function siteUrl(env, url) {
  const set = String(env.SITE_URL || '').trim();
  if (/^https:\/\/[^/]+$/.test(set)) return set;
  return url ? url.origin : SITE_URL_DEFAULT;
}

function emailHtml(title, paragraphs, button) {
  const p = paragraphs.map((t) => `<p style="margin:0 0 14px;font-size:15px;line-height:1.55;color:#CBD5E1">${t}</p>`).join('');
  const b = button ? `<p style="margin:22px 0"><a href="${esc(button.url)}" style="display:inline-block;padding:12px 22px;border-radius:999px;background:#2563EB;color:#fff;font-weight:700;text-decoration:none">${esc(button.text)}</a></p>
    <p style="margin:0 0 14px;font-size:13px;color:#94A3B8">Or copy this link: <span style="word-break:break-all">${esc(button.url)}</span></p>` : '';
  return `<!doctype html><html><body style="margin:0;padding:24px;background:#0B0D17;font-family:Arial,Helvetica,sans-serif">
<div style="max-width:520px;margin:0 auto;padding:28px;border-radius:16px;background:#111827;border:1px solid #1F2937">
<div style="font-size:22px;font-weight:800;color:#fff;letter-spacing:.5px;margin-bottom:18px">BEV</div>
<h1 style="margin:0 0 16px;font-size:20px;color:#fff">${esc(title)}</h1>${p}${b}
<p style="margin:24px 0 0;font-size:12px;color:#64748B">You got this email because of your account on bevbotdiscord.com. If this wasn't you, change your password and turn on two-step sign-in.</p>
</div></body></html>`;
}

// Returns true when Resend accepted it. Never throws: an email that can't go out mustn't break what the person is doing.
async function sendEmail(env, to, subject, title, paragraphs, button) {
  const key = String(env.RESEND_API_KEY || '').trim();
  if (!key || !to) return false;
  const text = [title, '', ...paragraphs.map((t) => t.replace(/<[^>]+>/g, '')), button ? `\n${button.text}: ${button.url}` : ''].join('\n');
  try {
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ from: String(env.EMAIL_FROM || '').trim() || EMAIL_FROM_DEFAULT, to: [to], subject, html: emailHtml(title, paragraphs, button), text }),
      signal: AbortSignal.timeout(8000),
    });
    return r.ok;
  } catch {
    return false;
  }
}

const emailReady = (env) => !!String(env.RESEND_API_KEY || '').trim();

async function makeToken(db, accountId, kind, seconds, data = null) {
  const token = randomToken(32);
  await db.prepare('DELETE FROM account_tokens WHERE account_id = ? AND kind = ?').bind(accountId, kind).run();
  await db.prepare('INSERT INTO account_tokens (hash, account_id, kind, expires, data) VALUES (?, ?, ?, ?, ?)')
    .bind(await sha256hex(token), accountId, kind, Date.now() + seconds * 1000, data === null ? null : JSON.stringify(data)).run();
  return token;
}

async function useToken(db, token, kind) {
  if (typeof token !== 'string' || token.length < 20 || token.length > 100) return null;
  const hash = await sha256hex(token);
  const row = await db.prepare('SELECT * FROM account_tokens WHERE hash = ? AND kind = ?').bind(hash, kind).first();
  if (!row) return null;
  await db.prepare('DELETE FROM account_tokens WHERE hash = ?').bind(hash).run();
  if (row.expires < Date.now()) return null;
  return { accountId: row.account_id, data: row.data ? JSON.parse(row.data) : null };
}

async function sendVerifyEmail(env, db, url, account, email = account.email, change = false) {
  const token = await makeToken(db, account.id, change ? 'email_change' : 'verify', 24 * 3600, change ? { email } : null);
  const link = `${siteUrl(env, url)}/verify?token=${token}`;
  return sendEmail(env, email, change ? 'Confirm your new email address' : 'Confirm your email address',
    change ? 'Confirm your new email address' : 'Confirm your email address',
    [`Hi ${esc(account.display_name)},`, change ? `Press the button to use <b>${esc(email)}</b> for your BEV account <b>@${esc(account.username)}</b>.`
      : `Press the button to confirm this email address for your BEV account <b>@${esc(account.username)}</b>. It lets you reset your password and get security alerts.`,
    'The link works for 24 hours.'], { text: change ? 'Use this email' : 'Confirm my email', url: link });
}

async function securityEmail(env, account, title, line, request) {
  if (!account.email || !account.email_verified) return;
  const where = request ? [clientDevice(request), clientPlace(request)].filter(Boolean).join(' • ') : '';
  await sendEmail(env, account.email, title, title, [`Hi ${esc(account.display_name)},`, line, where ? `Where: ${esc(where)}` : '',
    'If this was you, there\'s nothing to do. If it wasn\'t, sign in and change your password straight away.'].filter(Boolean),
  { text: 'Open my account', url: SITE_URL_DEFAULT + '/account#security' });
}

async function logEvent(db, accountId, kind, detail, request) {
  try {
    await db.prepare('INSERT INTO account_events (account_id, at, kind, detail, place) VALUES (?, ?, ?, ?, ?)')
      .bind(accountId, Date.now(), kind, detail ? String(detail).slice(0, 200) : null, request ? [clientDevice(request), clientPlace(request)].filter(Boolean).join(' • ').slice(0, 120) : null).run();
    // keep the newest 100
    await db.prepare('DELETE FROM account_events WHERE account_id = ? AND id NOT IN (SELECT id FROM account_events WHERE account_id = ? ORDER BY at DESC LIMIT 100)')
      .bind(accountId, accountId).run();
  } catch { /* the history is a convenience */ }
}

/* ---------- two-step sign-in: authenticator apps (TOTP, RFC 6238) and recovery codes ---------- */

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

function base32(bytes) {
  let bits = 0, value = 0, out = '';
  for (const b of bytes) {
    value = (value << 8) | b; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(text) {
  const clean = String(text || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) return null;
    value = (value << 5) | i; bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return new Uint8Array(out);
}

async function hotp(secret, counter) {
  const key = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const msg = new Uint8Array(8);
  let c = counter;
  for (let i = 7; i >= 0; i--) { msg[i] = c & 255; c = Math.floor(c / 256); }
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg));
  const off = mac[19] & 15;
  const code = ((mac[off] & 127) << 24) | (mac[off + 1] << 16) | (mac[off + 2] << 8) | mac[off + 3];
  return String(code % 1000000).padStart(6, '0');
}

// The time step a code matches (one step either side allowed for clocks that are a little off), or -1.
async function totpStep(secret, code, now = Date.now()) {
  const want = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(want)) return -1;
  const step = Math.floor(now / 30000);
  for (const s of [step, step - 1, step + 1]) if (safeEqual(await hotp(secret, s), want)) return s;
  return -1;
}

async function totpSecretOf(c, account) {
  if (!account.totp) return null;
  const v = await unseal(account.totp, vaultSecret(c));
  return v && v.s ? unbase32(v.s) : null;
}

function makeRecoveryCodes() {
  const abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from({ length: RECOVERY_COUNT }, () => {
    const b = randomBytes(10);
    const s = Array.from(b, (x) => abc[x % abc.length]).join('');
    return s.slice(0, 5) + '-' + s.slice(5);
  });
}

async function useRecoveryCode(db, account, code) {
  const clean = String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (clean.length !== 10) return false;
  const want = await sha256hex(clean.slice(0, 5) + '-' + clean.slice(5));
  const list = JSON.parse(account.recovery || '[]');
  const i = list.indexOf(want);
  if (i < 0) return false;
  list.splice(i, 1);
  await db.prepare('UPDATE accounts SET recovery = ? WHERE id = ?').bind(JSON.stringify(list), account.id).run();
  account.recovery = JSON.stringify(list);
  return true;
}

/* ---------- passkeys (WebAuthn): a small CBOR reader, COSE keys, and signature checks with WebCrypto ---------- */

function cbor(bytes, start = 0) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = start;
  const len = (ai) => {
    if (ai < 24) return ai;
    if (ai === 24) return view.getUint8(pos++);
    if (ai === 25) { const v = view.getUint16(pos); pos += 2; return v; }
    if (ai === 26) { const v = view.getUint32(pos); pos += 4; return v; }
    if (ai === 27) { const v = view.getUint32(pos) * 2 ** 32 + view.getUint32(pos + 4); pos += 8; return v; }
    throw new Error('cbor');
  };
  const item = () => {
    const b = view.getUint8(pos++);
    const major = b >> 5, ai = b & 31;
    if (major === 0) return len(ai);
    if (major === 1) return -1 - len(ai);
    if (major === 2) { const n = len(ai); const v = bytes.slice(pos, pos + n); pos += n; return v; }
    if (major === 3) { const n = len(ai); const v = td.decode(bytes.slice(pos, pos + n)); pos += n; return v; }
    if (major === 4) { const n = len(ai); const a = []; for (let i = 0; i < n; i++) a.push(item()); return a; }
    if (major === 5) { const n = len(ai); const m = new Map(); for (let i = 0; i < n; i++) { const k = item(); m.set(k, item()); } return m; }
    if (major === 7) { if (ai === 20) return false; if (ai === 21) return true; if (ai === 22 || ai === 23) return null; }
    throw new Error('cbor');
  };
  const value = item();
  return { value, end: pos };
}

function parseAuthData(a) {
  if (a.length < 37) throw new Error('authdata');
  const out = { rpIdHash: a.slice(0, 32), flags: a[32], counter: new DataView(a.buffer, a.byteOffset + 33, 4).getUint32(0) };
  if (out.flags & 0x40) {
    const n = (a[53] << 8) | a[54];
    out.credId = a.slice(55, 55 + n);
    const key = cbor(a, 55 + n);
    out.cose = key.value;
  }
  return out;
}

function coseToJwk(cose) {
  const kty = cose.get(1), alg = cose.get(3);
  if (kty === 2 && cose.get(-1) === 1) return { alg: -7, jwk: { kty: 'EC', crv: 'P-256', x: toB64u(cose.get(-2)), y: toB64u(cose.get(-3)), ext: true } };
  if (kty === 3) return { alg: -257, jwk: { kty: 'RSA', n: toB64u(cose.get(-1)), e: toB64u(cose.get(-2)), alg: 'RS256', ext: true } };
  if (kty === 1 && cose.get(-1) === 6) return { alg: -8, jwk: { kty: 'OKP', crv: 'Ed25519', x: toB64u(cose.get(-2)), ext: true } };
  throw new Error('unsupported key ' + kty + ' ' + alg);
}

function derToRaw(der) {
  // ECDSA signatures from authenticators are DER (SEQUENCE of two INTEGERs); WebCrypto wants r||s, 32 bytes each.
  let p = 2;
  if (der[1] & 0x80) p = 2 + (der[1] & 0x7f);
  const read = () => {
    if (der[p] !== 0x02) throw new Error('der');
    const n = der[p + 1];
    let v = der.slice(p + 2, p + 2 + n);
    p += 2 + n;
    while (v.length > 32 && v[0] === 0) v = v.slice(1);
    const out = new Uint8Array(32);
    out.set(v, 32 - v.length);
    return out;
  };
  const r = read(), s = read();
  const raw = new Uint8Array(64);
  raw.set(r); raw.set(s, 32);
  return raw;
}

async function verifySignature(alg, jwk, signature, data) {
  if (alg === -7) {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, derToRaw(signature), data);
  }
  if (alg === -257) {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    return crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, signature, data);
  }
  if (alg === -8) {
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'Ed25519' }, false, ['verify']);
    return crypto.subtle.verify({ name: 'Ed25519' }, key, signature, data);
  }
  return false;
}

function rpId(url) { return url.hostname; }

// What the browser sent back (all base64url) after navigator.credentials.create / get.
function clientData(b64, type, challenge, url) {
  const raw = fromB64u(String(b64 || ''));
  const data = JSON.parse(td.decode(raw));
  if (data.type !== type) throw new Error('type');
  if (!safeEqual(String(data.challenge || ''), challenge)) throw new Error('challenge');
  if (data.origin !== url.origin) throw new Error('origin');
  return raw;
}

async function newChallenge(c, kind, accountId = null, extra = {}) {
  const challenge = randomToken(32);
  const state = await seal({ k: kind, ch: challenge, a: accountId, exp: Date.now() + 5 * 60 * 1000, ...extra }, vaultSecret(c));
  return { challenge, state };
}

async function readChallenge(c, state, kind) {
  const v = await unseal(String(state || ''), vaultSecret(c));
  if (!v || v.k !== kind || typeof v.exp !== 'number' || v.exp < Date.now()) return null;
  return v;
}

async function verifyRegistration(c, url, state, cred) {
  const st = await readChallenge(c, state, 'reg');
  if (!st) throw new Error('expired');
  clientData(cred && cred.clientDataJSON, 'webauthn.create', st.ch, url);
  const att = cbor(fromB64u(String(cred.attestationObject || ''))).value;
  const auth = parseAuthData(att.get('authData'));
  if (!safeEqual(hex(auth.rpIdHash), await sha256hex(rpId(url)))) throw new Error('rp');
  if (!(auth.flags & 0x01)) throw new Error('presence');
  if (!auth.credId || !auth.cose) throw new Error('no key');
  const { alg, jwk } = coseToJwk(auth.cose);
  return { accountId: st.a, id: toB64u(auth.credId), alg, jwk, counter: auth.counter };
}

async function verifyAssertion(db, c, url, state, cred) {
  const st = await readChallenge(c, state, 'auth');
  if (!st) throw new Error('expired');
  const raw = clientData(cred && cred.clientDataJSON, 'webauthn.get', st.ch, url);
  const id = String(cred.id || '');
  const key = await db.prepare('SELECT * FROM passkeys WHERE id = ?').bind(id).first();
  if (!key) throw new Error('unknown passkey');
  if (st.a && st.a !== key.account_id) throw new Error('wrong account');
  const authData = fromB64u(String(cred.authenticatorData || ''));
  const auth = parseAuthData(authData);
  if (!safeEqual(hex(auth.rpIdHash), await sha256hex(rpId(url)))) throw new Error('rp');
  if (!(auth.flags & 0x01)) throw new Error('presence');
  const signed = new Uint8Array(authData.length + 32);
  signed.set(authData);
  signed.set(await sha256(raw), authData.length);
  if (!(await verifySignature(key.alg, JSON.parse(key.jwk), fromB64u(String(cred.signature || '')), signed))) throw new Error('signature');
  if (auth.counter && key.counter && auth.counter <= key.counter) throw new Error('counter');   // a cloned authenticator
  await db.prepare('UPDATE passkeys SET counter = ?, last_used = ? WHERE id = ?').bind(auth.counter, Date.now(), id).run();
  return { accountId: key.account_id, verified: !!(auth.flags & 0x04), passkey: key };
}

/* ---------- sessions ---------- */

async function createAccountSession(db, c, request, account, method, secure) {
  const id = randomToken(24);
  const now = Date.now();
  await db.prepare('INSERT INTO account_sessions (id, account_id, created, last_seen, expires, sudo_until, device, place, method) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .bind(id, account.id, now, now, now + ACCOUNT_TTL * 1000, now + SUDO_MS, clientDevice(request), clientPlace(request), method).run();
  await db.prepare('UPDATE accounts SET last_login = ? WHERE id = ?').bind(now, account.id).run();
  // keep at most 20 sign-ins per account
  await db.prepare('DELETE FROM account_sessions WHERE account_id = ? AND id NOT IN (SELECT id FROM account_sessions WHERE account_id = ? ORDER BY last_seen DESC LIMIT 20)')
    .bind(account.id, account.id).run();
  const cookie = await seal({ sid: id, exp: now + ACCOUNT_TTL * 1000 }, c.sessionSecret);
  return [setCookie(cookieNames(secure).session, cookie, ACCOUNT_TTL, secure), hintCookie(true, secure, ACCOUNT_TTL)];
}

const clearSessionCookies = (secure) => [setCookie(cookieNames(secure).session, '', 0, secure), hintCookie(false, secure)];

// The signed-in account (and its session row), or null.
async function readAccount(request, env, c, secure) {
  if (!c.sessionSecret) return null;
  const raw = readCookies(request)[cookieNames(secure).session];
  if (!raw) return null;
  const v = await unseal(raw, c.sessionSecret);
  if (!v || typeof v.sid !== 'string' || typeof v.exp !== 'number' || v.exp < Date.now()) return null;
  const db = await accountDb(env);
  if (!db) return null;
  const row = await db.prepare('SELECT s.id AS sid, s.sudo_until, s.last_seen AS seen, s.expires AS sexp, a.* FROM account_sessions s JOIN accounts a ON a.id = s.account_id WHERE s.id = ?')
    .bind(v.sid).first();
  if (!row || row.sexp < Date.now() || row.disabled || banActive(row)) return null;
  if (Date.now() - row.seen > 5 * 60 * 1000) {
    try { await db.prepare('UPDATE account_sessions SET last_seen = ? WHERE id = ?').bind(Date.now(), row.sid).run(); } catch { /* fine */ }
  }
  return row;
}

/* ---------- Discord linked to an account: tokens kept (encrypted) so the dashboard can list the person's servers ---------- */

async function saveDiscordLink(db, c, accountId, user, token) {
  const tok = await seal({ a: token.access_token, r: token.refresh_token || null, e: Date.now() + (Number(token.expires_in) || 604800) * 1000 }, vaultSecret(c));
  const discordUser = { id: String(user.id), name: String(user.global_name || user.username || 'Discord user').slice(0, 64), username: String(user.username || '').slice(0, 64) || null, avatar: user.avatar || null };
  await db.prepare('UPDATE accounts SET discord_id = ?, discord = ?, discord_tok = ? WHERE id = ?').bind(discordUser.id, JSON.stringify(discordUser), tok, accountId).run();
  return discordUser;
}

// A working Discord access token for this account, refreshed when it has run out. '' if Discord needs linking again.
async function discordToken(db, c, account) {
  if (!account.discord_tok) return '';
  const t = await unseal(account.discord_tok, vaultSecret(c));
  if (!t || !t.a) return '';
  if (t.e > Date.now() + 5 * 60 * 1000) return t.a;
  if (!t.r || !c.clientSecret) return '';
  try {
    const r = await fetch(DISCORD + '/oauth2/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'refresh_token', refresh_token: t.r }),
      signal: AbortSignal.timeout(8000),
    });
    if (!r.ok) {
      if (r.status === 400 || r.status === 401) await db.prepare('UPDATE accounts SET discord_tok = NULL WHERE id = ?').bind(account.id).run();
      return '';
    }
    const token = await r.json();
    const sealed = await seal({ a: token.access_token, r: token.refresh_token || t.r, e: Date.now() + (Number(token.expires_in) || 604800) * 1000 }, vaultSecret(c));
    await db.prepare('UPDATE accounts SET discord_tok = ? WHERE id = ?').bind(sealed, account.id).run();
    account.discord_tok = sealed;
    return token.access_token;
  } catch {
    return '';
  }
}

// What the rest of this file calls "the session": the linked Discord user and a token, for accounts that have one.
async function legacySession(env, c, account) {
  if (!account || !account.discord_id || !account.discord) return null;
  const db = await accountDb(env);
  const tok = await discordToken(db, c, account);
  let user = null;
  try { user = JSON.parse(account.discord); } catch { user = null; }
  if (!user || !ID_RE.test(String(user.id))) return null;
  return { user, tok, acct: account.id, exp: Date.now() + 3600 * 1000, discordBroken: !tok };
}

/* ---------- what the pages get ---------- */

// Account pictures: a = profile picture, b = banner, g = profile background (shown behind the profile card).
const IMAGE_COLS = { a: 'avatar_v', b: 'banner_v', g: 'bg_v' };
const imageUrl = (kind, account) => {
  const v = account[IMAGE_COLS[kind]];
  return v ? `/img/${kind}/${account.id}?v=${v}` : null;
};

function discordAvatarUrl(user, size = 128) {
  if (!user || !ID_RE.test(String(user.id)) || typeof user.avatar !== 'string' || !/^(a_)?[0-9a-f]{32}$/.test(user.avatar)) return null;
  return `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=${size}`;
}

// With no picture of their own, an account shows its linked Discord picture (animated ones stay animated), like the top bar does.
function fallbackPicture(account) {
  let du = null;
  try { du = account.discord ? JSON.parse(account.discord) : null; } catch { du = null; }
  const url = discordAvatarUrl(du, 256);
  return url && /^a_/.test(String(du.avatar)) ? url.replace('.png?', '.gif?') : url;
}

function profileOf(account) {
  let p = {};
  try { p = JSON.parse(account.profile || '{}') || {}; } catch { p = {}; }
  const show = p.show && typeof p.show === 'object' ? p.show : {};
  return {
    bio: str(p.bio, 600), pronouns: str(p.pronouns, 30), location: str(p.location, 40),
    status: { emoji: str(p.status && p.status.emoji, 16), text: str(p.status && p.status.text, 80) },
    accent: /^#[0-9a-f]{6}$/i.test(p.accent || '') ? p.accent : '#2563eb',
    theme: PROFILE_THEMES.includes(p.theme) ? p.theme : 'midnight',
    links: (Array.isArray(p.links) ? p.links : []).slice(0, PROFILE_LINKS_MAX).map((l) => ({ label: str(l && l.label, 30), url: str(l && l.url, 200) }))
      .filter((l) => /^https:\/\/[^\s]+$/i.test(l.url)),
    tags: (Array.isArray(p.tags) ? p.tags : []).slice(0, 8).map((t) => str(t, 24)).filter(Boolean),
    featured: ID_RE.test(String(p.featured || '')) ? String(p.featured) : null,
    tz: str(p.tz, 64),
    // The background behind the profile card: how blurred and how dark (so the card stays readable).
    bg: { blur: PROFILE_BG_BLUR.includes(p.bg && p.bg.blur) ? p.bg.blur : 'none',
      dim: Number.isInteger(p.bg && p.bg.dim) ? Math.min(80, Math.max(0, p.bg.dim)) : 35,
      pos: PROFILE_BG_POS.includes(p.bg && p.bg.pos) ? p.bg.pos : 'center' },
    hidden_servers: (Array.isArray(p.hidden_servers) ? p.hidden_servers : []).map(String).filter((id) => ID_RE.test(id)).slice(0, 200),
    show: {
      joined: show.joined !== false, servers: show.servers !== false, discord: show.discord !== false, badges: show.badges !== false,
      localtime: show.localtime === true, views: show.views !== false,
    },
  };
}

/* ---------- badges, like Discord's: earned automatically, or given by the BEV team ---------- */
// Tiers show only their highest badge on a profile; the account page lists every badge and how to get it.
const DAY_MS = 86400000;
const AGE_TIERS = [
  [1825, 'age_5y', '👑', 'Five-year veteran', 'Had a BEV account for 5 years'],
  [1095, 'age_3y', '💎', 'Three-year veteran', 'Had a BEV account for 3 years'],
  [730, 'age_2y', '🏆', 'Two-year veteran', 'Had a BEV account for 2 years'],
  [365, 'age_1y', '🎂', 'One year', 'Had a BEV account for a year'],
  [180, 'age_6m', '🌳', 'Six months', 'Had a BEV account for 6 months'],
  [90, 'age_3m', '🍀', 'Three months', 'Had a BEV account for 3 months'],
  [30, 'age_1m', '🌿', 'One month', 'Had a BEV account for a month'],
  [7, 'age_1w', '🌱', 'One week', 'Had a BEV account for a week'],
  [0, 'age_new', '🐣', 'New here', 'Made a BEV account'],
];
const MEMBER_TIERS = [
  [100000, 'members_100k', '🌍', 'Mega community', 'Own servers with BEV that have 100,000 members between them'],
  [10000, 'members_10k', '🌆', 'Huge community', 'Own servers with BEV that have 10,000 members between them'],
  [1000, 'members_1k', '🏙️', 'Big community', 'Own servers with BEV that have 1,000 members between them'],
  [100, 'members_100', '🏘️', 'Community builder', 'Own servers with BEV that have 100 members between them'],
];
const VIEW_TIERS = [
  [10000, 'views_10k', '🔥', 'Famous', 'Get 10,000 profile views'],
  [1000, 'views_1k', '🌟', 'Popular', 'Get 1,000 profile views'],
  [100, 'views_100', '👀', 'Getting noticed', 'Get 100 profile views'],
];
// Given by hand on the Admin page.
const GRANTED_BADGES = [
  ['developer', '💻', 'Developer', 'Develops BEV'],
  ['early_developer', '🧪', 'Early developer', 'Helped develop BEV in its early days'],
  ['bug_hunter', '🐛', 'Bug hunter', 'Found and reported a bug in BEV'],
  ['helper', '🤝', 'Helper', 'Helps people in the BEV community'],
  ['contributor', '🛠️', 'Contributor', 'Helped build BEV'],
  ['translator', '🗣️', 'Translator', 'Helped translate BEV'],
  ['partner', '💠', 'Partner', 'An official BEV partner'],
  ['supporter', '💜', 'Supporter', 'Supported BEV'],
  ['creator', '✅', 'Verified creator', 'A creator the BEV team has verified'],
  ['artist', '🎨', 'Artist', 'Made art for BEV'],
  ['event_winner', '🏅', 'Event winner', 'Won a BEV community event'],
];
const GRANTED_KEYS = new Set(GRANTED_BADGES.map((b) => b[0]));

function ageText(ms) {
  const days = Math.max(0, Math.floor(ms / DAY_MS));
  if (days < 1) return 'less than a day';
  if (days < 7) return days + (days === 1 ? ' day' : ' days');
  if (days < 30) { const w = Math.floor(days / 7); return w + (w === 1 ? ' week' : ' weeks'); }
  if (days < 365) { const m = Math.floor(days / 30); return m + (m === 1 ? ' month' : ' months'); }
  const y = Math.floor(days / 365), m = Math.floor((days % 365) / 30);
  return y + (y === 1 ? ' year' : ' years') + (m ? ', ' + m + (m === 1 ? ' month' : ' months') : '');
}

function grantedOf(account) {
  try { return (JSON.parse(account.granted || '[]') || []).filter((k) => GRANTED_KEYS.has(k)); } catch { return []; }
}

// Things the badges need that aren't on the account row: how many accounts came first, and passkeys.
async function badgeFacts(account) {
  const facts = { place: null, passkeys: 0 };
  try {
    const db = accountSchemaReady ? databaseForBadges : null;
    if (!db) return facts;
    const [before, keys] = await db.batch([
      db.prepare('SELECT COUNT(*) AS n FROM accounts WHERE created < ?').bind(account.created),
      db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE account_id = ?').bind(account.id),
    ]);
    facts.place = ((before.results && before.results[0] && before.results[0].n) || 0) + 1;
    facts.passkeys = (keys.results && keys.results[0] && keys.results[0].n) || 0;
  } catch { /* badges that need these just don't show */ }
  return facts;
}
let databaseForBadges = null;

// Every badge: { key, icon, name, how, group, earned, desc }. `earned` badges come first, in display order.
function badgeCatalog(account, c, servers, facts) {
  const now = Date.now();
  const age = now - (account.created || now);
  const did = String(account.discord_id || '');
  const p = profileOf(account);
  const members = (servers || []).reduce((n, x) => n + (Number(x.members) || 0), 0);
  const views = account.views || 0;
  const granted = grantedOf(account);
  const out = [];
  const add = (group, key, icon, name, how, earned, desc) => out.push({ group, key, icon, name, how, earned: !!earned, desc: desc || how });
  const topTier = (tiers, value) => (tiers.find(([min]) => value >= min) || [])[1];
  // The BEV team
  add('team', 'team', '⚡', 'BEV team', 'Runs BEV', did && (c.mainAdminIds || []).includes(did));
  add('team', 'staff', '🧰', 'Site admin', 'Helps run the BEV website', did && !(c.mainAdminIds || []).includes(did) && (c.adminIds || []).includes(did));
  // Given by hand
  for (const [key, icon, name, how] of GRANTED_BADGES) add('special', key, icon, name, how, granted.includes(key), how);
  // Firsts
  add('first', 'original_100', '🥇', 'Original 100', 'One of the first 100 BEV accounts', facts.place && facts.place <= 100, `Account #${facts.place} on BEV`);
  add('first', 'pioneer', '🧭', 'Pioneer', 'One of the first 1,000 BEV accounts', facts.place && facts.place > 100 && facts.place <= 1000, `Account #${facts.place} on BEV`);
  add('first', 'early', '🌅', 'Early member', 'Made an account before 1 March 2027', account.created < Date.UTC(2027, 2, 1));
  // Account age: only the highest one is earned
  const ageKey = topTier(AGE_TIERS, Math.floor(age / DAY_MS));
  for (const [, key, icon, name, how] of AGE_TIERS.slice().reverse()) {
    add('age', key, icon, name, how, key === ageKey, `Member for ${ageText(age)} • joined ${new Date(account.created).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}`);
  }
  // Servers
  const owned = (servers || []).length;
  add('community', 'owner', '🏠', 'Server owner', 'Own a server that has BEV', owned >= 1, owned === 1 ? 'Owns a server with BEV' : `Owns ${owned} servers with BEV`);
  add('community', 'multi_owner', '🧩', 'Server collector', 'Own 3 or more servers that have BEV', owned >= 3, `Owns ${owned} servers with BEV`);
  const memberKey = topTier(MEMBER_TIERS, members);
  for (const [, key, icon, name, how] of MEMBER_TIERS.slice().reverse()) add('community', key, icon, name, how, key === memberKey, `${members.toLocaleString('en-GB')} members across their servers`);
  add('community', 'listed', '🔭', 'On Find a server', 'Own a server that is listed on Find a server', (servers || []).some((x) => x.invite));
  // Security
  const twoStep = !!(account.totp || account.email_2fa);
  add('security', 'verified', '✉️', 'Verified email', 'Confirm your email address', account.email_verified);
  add('security', 'secure', '🛡️', 'Two-step sign-in', 'Turn on two-step sign-in', twoStep);
  add('security', 'passkey', '🔐', 'Passkey', 'Add a passkey to your account', facts.passkeys > 0);
  add('security', 'fort_knox', '🏰', 'Fort Knox', 'Confirmed email, two-step sign-in and a passkey', account.email_verified && twoStep && facts.passkeys > 0);
  add('security', 'discord', '🔗', 'Discord linked', 'Link your Discord account', !!account.discord_id);
  // Profile
  const hasLinks = p.links.length;
  add('profile', 'picture_perfect', '🖼️', 'Picture perfect', 'Add a profile picture and a banner', account.avatar_v && account.banner_v);
  add('profile', 'storyteller', '📖', 'Storyteller', 'Write a bio of at least 50 characters', p.bio.length >= 50);
  add('profile', 'connected', '🌐', 'Well connected', 'Add 3 or more links to your profile', hasLinks >= 3);
  add('profile', 'complete', '✨', 'All set up', 'Fill in your picture, banner, bio, status, a link and your pronouns or location',
    account.avatar_v && account.banner_v && p.bio && (p.status.text || p.status.emoji) && hasLinks && (p.pronouns || p.location));
  // Profile views: only the highest one is earned
  const viewKey = topTier(VIEW_TIERS, views);
  for (const [, key, icon, name, how] of VIEW_TIERS.slice().reverse()) add('popular', key, icon, name, how, key === viewKey, `${views.toLocaleString('en-GB')} profile views`);
  const order = ['team', 'special', 'first', 'age', 'community', 'security', 'popular', 'profile'];
  return out.sort((a, b) => (b.earned - a.earned) || (order.indexOf(a.group) - order.indexOf(b.group)));
}

const badgesOf = (catalog) => catalog.filter((b) => b.earned).map(({ key, icon, name, desc, group }) => ({ key, icon, label: name, desc, group }));

// Every server BEV is in, with member counts (from the bot), for profiles. Cached for 5 minutes.
let botServerCache = { at: 0, map: null };
async function botServers(c) {
  if (botServerCache.map && Date.now() - botServerCache.at < 300000) return botServerCache.map;
  const res = await bot(c, '/api/admin-servers?user=0', { timeout: 15000 });
  if (res.status !== 200 || !res.data || !Array.isArray(res.data.servers)) return botServerCache.map || new Map();
  const map = new Map(res.data.servers.map((s) => [String(s.id), { id: String(s.id), name: str(s.name, 100), members: Number(s.members) || 0,
    icon: /^https:\/\/cdn\.discordapp\.com\//.test(str(s.icon, 300)) ? str(s.icon, 300) : null,
    owner_id: ID_RE.test(String(s.owner_id || '')) ? String(s.owner_id) : null }]));
  botServerCache = { at: Date.now(), map };
  return map;
}

// The servers this account's Discord owns and BEV is in, most members first. `all` includes ones they hid.
// Worked out live from the bot (each server's owner), so they show as soon as Discord is linked, with no need to open
// My servers. If the bot can't be reached, the list saved last time My servers was opened is used instead.
async function ownedServers(c, account, all = false) {
  const did = String(account.discord_id || '');
  if (!ID_RE.test(did)) return [];
  const p = profileOf(account);
  const live = await botServers(c);
  let list = [...live.values()].filter((b) => b.owner_id === did);
  if (!live.size) {
    let saved = [];
    try { saved = JSON.parse(account.servers || '[]') || []; } catch { saved = []; }
    list = saved.filter((o) => o && ID_RE.test(String(o.id))).map((o) => ({ id: String(o.id), name: str(o.name, 100), icon: null, members: 0 }));
  }
  if (!list.length) return [];
  let invites = new Map();
  try {
    const dir = await directoryList(c);
    invites = new Map(dir.map((s) => [s.id, s.invite]));
  } catch { invites = new Map(); }
  return list.map((b) => ({ id: b.id, name: b.name, icon: b.icon, members: b.members, invite: invites.get(b.id) || null, hidden: p.hidden_servers.includes(b.id) }))
    .filter((s) => all || !s.hidden).sort((a, b) => b.members - a.members);
}

async function accountSelf(env, c, account, request) {
  const db = await accountDb(env);
  const [keys, sessions, events] = await Promise.all([
    db.prepare('SELECT id, name, created, last_used FROM passkeys WHERE account_id = ? ORDER BY created').bind(account.id).all(),
    db.prepare('SELECT id, created, last_seen, device, place, method FROM account_sessions WHERE account_id = ? AND expires > ? ORDER BY last_seen DESC').bind(account.id, Date.now()).all(),
    db.prepare('SELECT at, kind, detail, place FROM account_events WHERE account_id = ? ORDER BY at DESC LIMIT 30').bind(account.id).all(),
  ]);
  let discordUser = null;
  try { discordUser = account.discord ? JSON.parse(account.discord) : null; } catch { discordUser = null; }
  const servers = await ownedServers(c, account, true);
  return {
    account: {
      id: account.id, username: account.username, display_name: account.display_name, email: account.email, email_verified: !!account.email_verified,
      created: account.created, lang: account.lang || null, public: !!account.public, profile: profileOf(account),
      avatar: imageUrl('a', account), avatar_fallback: fallbackPicture(account), banner: imageUrl('b', account), background: imageUrl('g', account), views: account.views || 0,
      username_next: (account.username_at || 0) + USERNAME_EVERY, has_password: !!account.pw, login_alerts: !!account.login_alerts,
      two_factor: { totp: !!account.totp, email: !!account.email_2fa, recovery_left: account.totp ? JSON.parse(account.recovery || '[]').length : 0 },
      passkeys: (keys.results || []).map((k) => ({ id: k.id, name: k.name || 'Passkey', created: k.created, last_used: k.last_used || null })),
      discord: discordUser ? { ...discordUser, avatar_url: discordAvatarUrl(discordUser), working: !!account.discord_tok } : null,
    },
    sessions: (sessions.results || []).map((x) => ({ id: x.id, created: x.created, last_seen: x.last_seen, device: x.device, place: x.place, method: x.method, current: x.id === account.sid })),
    events: (events.results || []).map((e) => ({ at: e.at, kind: e.kind, detail: e.detail, place: e.place })),
    servers,
    ...(await (async () => {
      const catalog = badgeCatalog(account, c, servers.filter((s) => !s.hidden), await badgeFacts(account));
      return { badges: badgesOf(catalog), badge_catalog: catalog };
    })()),
    sudo: (account.sudo_until || 0) > Date.now(),
    email_ready: emailReady(env),
  };
}

async function profilePublic(env, c, account, viewer) {
  const self = !!viewer && viewer.id === account.id;
  const base = { username: account.username, display_name: account.display_name, avatar: imageUrl('a', account), self };
  const p = profileOf(account);
  if (!account.public && !self) return { ...base, private: true, theme: p.theme, accent: p.accent };
  const servers = p.show.servers ? await ownedServers(c, account) : [];
  let discordUser = null;
  try { discordUser = account.discord ? JSON.parse(account.discord) : null; } catch { discordUser = null; }
  return {
    ...base, private: false, public: !!account.public, banner: imageUrl('b', account), background: imageUrl('g', account), bg: p.bg, created: p.show.joined ? account.created : null,
    bio: p.bio, pronouns: p.pronouns, location: p.location, status: p.status, accent: p.accent, theme: p.theme, links: p.links, tags: p.tags,
    tz: p.show.localtime ? p.tz : null, views: p.show.views ? account.views || 0 : null,
    badges: p.show.badges ? badgesOf(badgeCatalog(account, c, p.show.servers ? servers : await ownedServers(c, account), await badgeFacts(account))) : [],
    servers, featured: servers.find((s) => s.id === p.featured) || null,
    discord: p.show.discord && discordUser ? { username: discordUser.username, name: discordUser.name, avatar: discordAvatarUrl(discordUser, 64) } : null,
    // Only falls back to the Discord picture when the profile already shows the linked Discord account.
    avatar: base.avatar || (p.show.discord ? fallbackPicture(account) : null),
  };
}

/* ---------- images: profile pictures and banners ---------- */

function imageType(bytes) {
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes.length > 12 && td.decode(bytes.slice(0, 4)) === 'RIFF' && td.decode(bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  if (bytes.length > 6 && td.decode(bytes.slice(0, 3)) === 'GIF') return 'image/gif';
  return null;
}

async function saveImage(db, account, kind, bytes) {
  const type = imageType(bytes);
  if (!type) return 'image_type';
  if (bytes.length > (kind === 'a' ? AVATAR_MAX : BANNER_MAX)) return 'image_big';
  await db.prepare('INSERT OR REPLACE INTO account_images (key, type, data, updated) VALUES (?, ?, ?, ?)').bind(`${kind}:${account.id}`, type, bytes, Date.now()).run();
  const col = IMAGE_COLS[kind];
  await db.prepare(`UPDATE accounts SET ${col} = ${col} + 1 WHERE id = ?`).bind(account.id).run();
  return null;
}

async function imageRoute(env, url) {
  const m = /^\/img\/([abg])\/([A-Za-z0-9_-]{8,64})$/.exec(url.pathname);
  if (!m) return null;
  const db = await accountDb(env);
  if (!db) return new Response('Not found', { status: 404 });
  const row = await db.prepare('SELECT type, data FROM account_images WHERE key = ?').bind(`${m[1]}:${m[2]}`).first();
  if (!row) return new Response('Not found', { status: 404, headers: { 'cache-control': 'no-store' } });
  return new Response(new Uint8Array(row.data), {
    headers: { 'content-type': row.type, 'cache-control': url.searchParams.get('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
      'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" },
  });
}

/* ---------- finding accounts ---------- */

const accountBy = (db, col, value) => db.prepare(`SELECT * FROM accounts WHERE ${col} = ?`).bind(value).first();

async function findForLogin(db, login) {
  const v = lc(login).replace(/^@/, '');
  if (!v) return null;
  return v.includes('@') ? accountBy(db, 'email_lc', v) : accountBy(db, 'username_lc', v);
}

function twoStepMethods(account, hasPasskeys) {
  const m = [];
  if (account.totp) m.push('totp', 'recovery');
  if (account.email_2fa && account.email && account.email_verified) m.push('email');
  if ((account.totp || account.email_2fa) && hasPasskeys) m.push('passkey');
  return m;
}

async function passkeyCount(db, accountId) {
  const row = await db.prepare('SELECT COUNT(*) AS n FROM passkeys WHERE account_id = ?').bind(accountId).first();
  return row ? row.n : 0;
}

// After the first step: signed straight in, or a ticket for the second step.
// A banned account can't sign in, and its sessions stop working, until the ban ends (or for good).
function banActive(a) { return !!(a && a.ban_until && a.ban_until > Date.now()); }
function banReply(a) { return json({ error: 'account_banned', reason: a.ban_reason || null, until: a.ban_until >= BAN_FOREVER ? null : a.ban_until }, 403); }

async function afterFirstStep(env, c, db, request, account, method, secure, back) {
  if (account.disabled) return json({ error: 'account_disabled' }, 403);
  if (banActive(account)) return banReply(account);
  const methods = twoStepMethods(account, method === 'passkey' ? 0 : await passkeyCount(db, account.id));
  if (methods.length && method !== 'passkey') {
    const ticket = await seal({ k: '2fa', a: account.id, m: method, exp: Date.now() + 10 * 60 * 1000, back }, vaultSecret(c));
    return json({ ok: true, two_step: true, ticket, methods, email_hint: methods.includes('email') ? maskEmail(account.email) : null });
  }
  return finishSignIn(env, c, db, request, account, method, secure, back);
}

function maskEmail(email) {
  const [u, d] = String(email || '').split('@');
  if (!d) return '';
  return (u.length <= 2 ? u[0] + '*' : u[0] + '*'.repeat(Math.min(6, u.length - 2)) + u.slice(-1)) + '@' + d;
}

async function finishSignIn(env, c, db, request, account, method, secure, back, ctx) {
  if (banActive(account)) return banReply(account);
  const cookies = await createAccountSession(db, c, request, account, method, secure);
  await logEvent(db, account.id, 'sign_in', method, request);
  const linked = await linkPending(env, c, db, request, account, secure);
  cookies.push(...linked.cookies);
  if (account.login_alerts && account.email_verified && account.last_login) {
    const job = securityEmail(env, account, 'New sign-in to your BEV account', `Someone signed in to <b>@${esc(account.username)}</b> (${esc(methodName(method))}).`, request);
    if (ctx && ctx.waitUntil) ctx.waitUntil(job); else await job;
  }
  const safeBack = typeof back === 'string' && /^\/[\w\-./?=&%#]*$/.test(back) && !back.startsWith('//') ? back : '/servers.html';
  return json({ ok: true, back: safeBack, linked: linked.linked || null }, 200, cookies);
}

const methodName = (m) => ({ password: 'password', passkey: 'passkey', discord: 'Discord', totp: 'password and authenticator app', recovery: 'password and a recovery code',
  email: 'password and an email code', reset: 'a password reset' })[m] || m;

// Someone came from "Sign in with Discord" without an account: once they sign in or sign up, their Discord is linked.
async function linkPending(env, c, db, request, account, secure) {
  const out = { cookies: [], linked: null };
  const raw = readCookies(request)[pendingCookie(secure)];
  if (!raw) return out;
  out.cookies.push(setCookie(pendingCookie(secure), '', 0, secure));
  const p = await unseal(raw, vaultSecret(c));
  if (!p || p.exp < Date.now() || !p.u || account.discord_id) return out;
  const taken = await accountBy(db, 'discord_id', String(p.u.id));
  if (taken) return out;
  const user = await saveDiscordLink(db, c, account.id, p.u, p.t);
  await logEvent(db, account.id, 'discord_linked', user.username || user.name, request);
  out.linked = user;
  return out;
}

const pendingCookie = (secure) => (secure ? '__Host-' : '') + 'bev_pending';

/* ---------- the account API ---------- */

const ACCOUNT_PUBLIC = new Set(['/api/account/signup', '/api/account/login', '/api/account/login/2fa', '/api/account/login/2fa/email',
  '/api/account/passkey/options', '/api/account/passkey/login', '/api/account/forgot', '/api/account/reset', '/api/account/verify',
  '/api/account/username-free', '/api/account/pending', '/api/profile']);
const ACCOUNT_SUDO = new Set(['/api/account/email', '/api/account/password', '/api/account/2fa/totp/setup', '/api/account/2fa/totp/disable',
  '/api/account/2fa/recovery', '/api/account/2fa/email', '/api/account/passkeys/options', '/api/account/passkeys/remove', '/api/account/discord/unlink',
  '/api/account/delete']);

async function accountApi(request, env, c, url, secure, s, ctx) {
  const path = url.pathname;
  const db = await accountDb(env);
  if (!db) return json({ error: 'no_database' }, 503);
  if (!c.sessionSecret) return json({ error: 'not_configured' }, 503);
  const post = request.method === 'POST';
  if (post && request.headers.get('origin') !== url.origin) return json({ error: 'bad_origin' }, 403);
  if (!post && request.method !== 'GET') return json({ error: 'method_not_allowed' }, 405);
  const me = s.account;
  if (!ACCOUNT_PUBLIC.has(path) && !me) return json({ error: 'signed_out' }, 401);
  if (ACCOUNT_SUDO.has(path) && !((me.sudo_until || 0) > Date.now())) return json({ error: 'confirm_needed' }, 403);
  const body = post ? (await readJson(request, path === '/api/account/avatar' || path === '/api/account/banner' || path === '/api/account/background' ? 2600 * 1024 : 16 * 1024)) || {} : {};
  const ip = clientIp(request);

  /* ----- public ----- */
  if (path === '/api/profile' && !post) {
    const name = cleanUsername(url.searchParams.get('u'));
    const account = name ? await accountBy(db, 'username_lc', name) : null;
    if (!account || account.disabled || banActive(account)) return json({ error: 'not_found' }, 404);
    if ((!me || me.id !== account.id) && account.public && !(await limited(db, `view:${account.id}:${ip}`, 1, 6 * 3600))) {
      await db.prepare('UPDATE accounts SET views = views + 1 WHERE id = ?').bind(account.id).run();
      account.views = (account.views || 0) + 1;
    }
    return json(await profilePublic(env, c, account, me));
  }
  if (path === '/api/account/username-free' && !post) {
    const name = cleanUsername(url.searchParams.get('u'));
    const problem = usernameProblem(name);
    if (problem) return json({ free: false, problem });
    const taken = await accountBy(db, 'username_lc', name);
    return json({ free: !taken || !!(me && taken.id === me.id) });
  }
  if (path === '/api/account/pending' && !post) {
    const raw = readCookies(request)[pendingCookie(secure)];
    const p = raw ? await unseal(raw, vaultSecret(c)) : null;
    if (!p || p.exp < Date.now() || !p.u) return json({ pending: null });
    return json({ pending: { name: p.u.global_name || p.u.username, username: p.u.username, avatar: discordAvatarUrl(p.u) } });
  }
  if (path === '/api/account/signup' && post) {
    if (await limited(db, `signup:${ip}`, 5, 3600)) return json({ error: 'slow_down' }, 429);
    const username = cleanUsername(body.username);
    const display = cleanText(body.display_name, 32) || username;
    const email = cleanText(body.email, 254).toLowerCase();
    const password = String(body.password || '');
    const problem = usernameProblem(username) || (!EMAIL_RE.test(email) ? 'email_format' : null) || passwordProblem(password, { username, email });
    if (problem) return json({ error: problem }, 400);
    if (await accountBy(db, 'username_lc', username)) return json({ error: 'username_taken' }, 409);
    if (await accountBy(db, 'email_lc', email)) return json({ error: 'email_taken' }, 409);
    const breached = await passwordBreached(password);
    if (breached) return json({ error: 'password_breached', count: breached }, 400);
    const id = 'u' + hex(randomBytes(10));
    const lang = /^[a-z]{2}$/.test(String(body.lang || '')) ? String(body.lang) : null;
    try {
      await db.prepare(`INSERT INTO accounts (id, username, username_lc, display_name, email, email_lc, pw, created, lang, public, profile)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, '{}')`).bind(id, username, username, display, email, email, await hashPassword(password), Date.now(), lang).run();
    } catch {
      return json({ error: 'username_taken' }, 409);   // two people picked it in the same moment: first one wins
    }
    const account = await accountBy(db, 'id', id);
    await logEvent(db, id, 'created', null, request);
    const sent = await sendVerifyEmail(env, db, url, account);
    const cookies = await createAccountSession(db, c, request, account, 'password', secure);
    const linked = await linkPending(env, c, db, request, account, secure);
    return json({ ok: true, email_sent: sent, linked: linked.linked, back: '/account?welcome=1' }, 200, [...cookies, ...linked.cookies]);
  }
  if (path === '/api/account/login' && post) {
    const login = String(body.login || '').slice(0, 254);
    if (await limited(db, `login:${ip}`, 30, 900)) return json({ error: 'slow_down' }, 429);
    const account = await findForLogin(db, login);
    if (await limited(db, `login:${account ? account.id : lc(login).replace(/^@/, '')}`, 10, 900)) return json({ error: 'slow_down' }, 429);
    const ok = await checkPassword(String(body.password || ''), account ? account.pw : null);
    if (!account || !ok) {
      if (account) await logEvent(db, account.id, 'sign_in_failed', 'wrong password', request);
      return json({ error: 'wrong_login' }, 401);
    }
    return afterFirstStep(env, c, db, request, account, 'password', secure, body.back);
  }
  if (path === '/api/account/login/2fa/email' && post) {
    const t = await unseal(String(body.ticket || ''), vaultSecret(c));
    if (!t || t.k !== '2fa' || t.exp < Date.now()) return json({ error: 'expired' }, 400);
    const account = await accountBy(db, 'id', t.a);
    if (!account || !account.email_2fa || !account.email_verified) return json({ error: 'bad_request' }, 400);
    if (await limited(db, `emailcode:${account.id}`, 5, 900)) return json({ error: 'slow_down' }, 429);
    const code = String(100000 + (new DataView(randomBytes(4).buffer).getUint32(0) % 900000));
    await db.prepare('DELETE FROM account_tokens WHERE account_id = ? AND kind = ?').bind(account.id, 'login_code').run();
    await db.prepare('INSERT INTO account_tokens (hash, account_id, kind, expires) VALUES (?, ?, ?, ?)')
      .bind(await sha256hex(`code:${account.id}:${code}`), account.id, 'login_code', Date.now() + 10 * 60 * 1000).run();
    const sent = await sendEmail(env, account.email, `Your BEV sign-in code: ${code}`, 'Your sign-in code', [`Hi ${esc(account.display_name)},`,
      `Your code to finish signing in to <b>@${esc(account.username)}</b> is:`, `<span style="font-size:28px;font-weight:800;letter-spacing:6px;color:#fff">${code}</span>`,
      'It works for 10 minutes. Never share it with anyone, including anyone saying they\'re from BEV.']);
    return sent ? json({ ok: true }) : json({ error: 'email_failed' }, 503);
  }
  if (path === '/api/account/login/2fa' && post) {
    const t = await unseal(String(body.ticket || ''), vaultSecret(c));
    if (!t || t.k !== '2fa' || t.exp < Date.now()) return json({ error: 'expired' }, 400);
    const account = await accountBy(db, 'id', t.a);
    if (!account) return json({ error: 'expired' }, 400);
    if (await limited(db, `2fa:${account.id}`, 8, 900)) return json({ error: 'slow_down' }, 429);
    const method = String(body.method || '');
    let ok = false;
    if (method === 'totp' && account.totp) {
      const secret = await totpSecretOf(c, account);
      const step = secret ? await totpStep(secret, body.code) : -1;
      ok = step > (account.totp_last || 0);
      if (ok) await db.prepare('UPDATE accounts SET totp_last = ? WHERE id = ?').bind(step, account.id).run();
    } else if (method === 'recovery' && account.totp) {
      ok = await useRecoveryCode(db, account, body.code);
      if (ok) {
        await logEvent(db, account.id, 'recovery_code_used', `${JSON.parse(account.recovery || '[]').length} left`, request);
        ctx && ctx.waitUntil && ctx.waitUntil(securityEmail(env, account, 'A recovery code was used', 'One of your recovery codes was just used to sign in to your BEV account.', request));
      }
    } else if (method === 'email' && account.email_2fa) {
      const hash = await sha256hex(`code:${account.id}:${String(body.code || '').replace(/\s/g, '')}`);
      const row = await db.prepare('SELECT * FROM account_tokens WHERE hash = ? AND kind = ?').bind(hash, 'login_code').first();
      ok = !!row && row.expires > Date.now();
      if (row) await db.prepare('DELETE FROM account_tokens WHERE hash = ?').bind(hash).run();
    } else if (method === 'passkey') {
      try {
        const r = await verifyAssertion(db, c, url, body.state, body.credential);
        ok = r.accountId === account.id;
      } catch { ok = false; }
    }
    if (!ok) {
      await logEvent(db, account.id, 'sign_in_failed', 'wrong two-step code', request);
      return json({ error: 'wrong_code' }, 401);
    }
    return finishSignIn(env, c, db, request, account, t.m === 'discord' ? 'discord' : method, secure, t.back, ctx);
  }
  if (path === '/api/account/passkey/options' && post) {
    // For signing in (no account yet: any passkey for this site), or the second step (that account's passkeys), or confirming it's you.
    let accountId = null, allow = [];
    if (body.ticket) {
      const t = await unseal(String(body.ticket), vaultSecret(c));
      if (!t || t.k !== '2fa' || t.exp < Date.now()) return json({ error: 'expired' }, 400);
      accountId = t.a;
    } else if (body.confirm && me) accountId = me.id;
    if (accountId) {
      const keys = await db.prepare('SELECT id, transports FROM passkeys WHERE account_id = ?').bind(accountId).all();
      allow = (keys.results || []).map((k) => ({ type: 'public-key', id: k.id, transports: k.transports ? JSON.parse(k.transports) : undefined }));
      if (!allow.length) return json({ error: 'no_passkeys' }, 400);
    }
    const { challenge, state } = await newChallenge(c, 'auth', accountId);
    return json({ state, publicKey: { challenge, rpId: rpId(url), timeout: 120000, userVerification: 'preferred', allowCredentials: allow } });
  }
  if (path === '/api/account/passkey/login' && post) {
    if (await limited(db, `passkey:${ip}`, 30, 900)) return json({ error: 'slow_down' }, 429);
    let result;
    try { result = await verifyAssertion(db, c, url, body.state, body.credential); } catch { return json({ error: 'passkey_failed' }, 401); }
    const account = await accountBy(db, 'id', result.accountId);
    if (!account) return json({ error: 'passkey_failed' }, 401);
    if (me && body.confirm) {
      if (account.id !== me.id) return json({ error: 'passkey_failed' }, 401);
      await db.prepare('UPDATE account_sessions SET sudo_until = ? WHERE id = ?').bind(Date.now() + SUDO_MS, me.sid).run();
      return json({ ok: true });
    }
    return afterFirstStep(env, c, db, request, account, result.verified ? 'passkey' : 'password', secure, body.back);
  }
  if (path === '/api/account/forgot' && post) {
    if (await limited(db, `forgot:${ip}`, 5, 3600)) return json({ error: 'slow_down' }, 429);
    const account = await findForLogin(db, body.login);
    // The same answer whether or not the account exists, so this can't be used to find out who has one.
    if (account && account.email && !(await limited(db, `forgot:${account.id}`, 3, 3600))) {
      const token = await makeToken(db, account.id, 'reset', 3600);
      await sendEmail(env, account.email, 'Reset your BEV password', 'Reset your password', [`Hi ${esc(account.display_name)},`,
        `Someone asked to reset the password for <b>@${esc(account.username)}</b>. If it was you, press the button. The link works for 1 hour.`,
        'If it wasn\'t you, you can ignore this email: your password stays the same.'], { text: 'Choose a new password', url: `${siteUrl(env, url)}/reset?token=${token}` });
    }
    return json({ ok: true, email_ready: emailReady(env) });
  }
  if (path === '/api/account/reset' && post) {
    const problem0 = passwordProblem(body.password);
    if (problem0) return json({ error: problem0 }, 400);
    const used = await useToken(db, body.token, 'reset');
    if (!used) return json({ error: 'link_expired' }, 400);
    const account = await accountBy(db, 'id', used.accountId);
    if (!account) return json({ error: 'link_expired' }, 400);
    const problem = passwordProblem(body.password, account);
    if (problem) return json({ error: problem }, 400);
    const breached = await passwordBreached(String(body.password));
    if (breached) return json({ error: 'password_breached', count: breached }, 400);
    // This link is the first proof that whoever holds the email owns the account. If the email was never
    // confirmed before, someone else may have made the account, so the sign-in methods they added go too.
    const firstProof = !account.email_verified;
    await db.batch([
      db.prepare('UPDATE accounts SET pw = ?, email_verified = 1 WHERE id = ?').bind(await hashPassword(String(body.password)), account.id),
      db.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(account.id),   // everyone else is signed out
      db.prepare('DELETE FROM account_tokens WHERE account_id = ?').bind(account.id),     // and any pending email-change or other links
      ...(firstProof ? [
        db.prepare('DELETE FROM passkeys WHERE account_id = ?').bind(account.id),
        db.prepare('UPDATE accounts SET totp = NULL, totp_last = 0, recovery = NULL, email_2fa = 0, discord_id = NULL, discord = NULL, discord_tok = NULL, servers = NULL WHERE id = ?').bind(account.id),
      ] : []),
    ]);
    if (firstProof) Object.assign(account, { totp: null, recovery: null, email_2fa: 0 });
    await logEvent(db, account.id, 'password_reset', null, request);
    ctx && ctx.waitUntil && ctx.waitUntil(securityEmail(env, account, 'Your BEV password was reset', 'The password for your BEV account was just reset, and every device was signed out.', request));
    return json({ ok: true, two_step: twoStepMethods(account, 0).length > 0 });
  }
  if (path === '/api/account/verify' && post) {
    const token = String(body.token || '');
    let used = await useToken(db, token, 'verify');
    if (used) {
      await db.prepare('UPDATE accounts SET email_verified = 1 WHERE id = ?').bind(used.accountId).run();
      await logEvent(db, used.accountId, 'email_verified', null, request);
      return json({ ok: true, kind: 'verify' });
    }
    used = await useToken(db, token, 'email_change');
    if (used && used.data && EMAIL_RE.test(used.data.email)) {
      const account = await accountBy(db, 'id', used.accountId);
      if (await accountBy(db, 'email_lc', used.data.email)) return json({ error: 'email_taken' }, 409);
      const old = account.email;
      await db.prepare('UPDATE accounts SET email = ?, email_lc = ?, email_verified = 1, email_2fa = CASE WHEN email_2fa = 1 THEN 1 ELSE 0 END WHERE id = ?')
        .bind(used.data.email, used.data.email, account.id).run();
      await logEvent(db, account.id, 'email_changed', maskEmail(used.data.email), request);
      if (old && old !== used.data.email) {
        ctx && ctx.waitUntil && ctx.waitUntil(sendEmail(env, old, 'Your BEV email address was changed', 'Your email address was changed', [`Hi ${esc(account.display_name)},`,
          `The email address for <b>@${esc(account.username)}</b> was changed to ${esc(maskEmail(used.data.email))}.`, 'If this wasn\'t you, contact bevbotsupport@gmail.com straight away.']));
      }
      return json({ ok: true, kind: 'email_change' });
    }
    return json({ error: 'link_expired' }, 400);
  }

  /* ----- signed in ----- */
  if (path === '/api/account' && !post) return json(await accountSelf(env, c, me, request));
  if (path === '/api/account/logout' && post) {
    await db.prepare('DELETE FROM account_sessions WHERE id = ?').bind(me.sid).run();
    return json({ ok: true }, 200, clearSessionCookies(secure));
  }
  if (path === '/api/account/reauth' && post) {
    if (await limited(db, `reauth:${me.id}`, 10, 900)) return json({ error: 'slow_down' }, 429);
    let ok = false;
    if (body.password) ok = await checkPassword(String(body.password), me.pw);
    else if (body.code && me.totp) {
      const secret = await totpSecretOf(c, me);
      const step = secret ? await totpStep(secret, body.code) : -1;
      ok = step > (me.totp_last || 0);
      if (ok) await db.prepare('UPDATE accounts SET totp_last = ? WHERE id = ?').bind(step, me.id).run();
    }
    if (!ok) return json({ error: body.password ? 'wrong_password' : 'wrong_code' }, 401);
    await db.prepare('UPDATE account_sessions SET sudo_until = ? WHERE id = ?').bind(Date.now() + SUDO_MS, me.sid).run();
    return json({ ok: true });
  }
  if (path === '/api/account/profile' && post) {
    const p = profileOf(me);
    const updates = {};
    if ('display_name' in body) {
      const d = cleanText(body.display_name, 32);
      if (!d) return json({ error: 'display_name_empty' }, 400);
      updates.display_name = d;
    }
    if ('public' in body) updates.public = body.public ? 1 : 0;
    if ('lang' in body) updates.lang = /^[a-z]{2}$/.test(String(body.lang || '')) ? String(body.lang) : null;
    if ('login_alerts' in body) updates.login_alerts = body.login_alerts ? 1 : 0;
    const pr = body.profile && typeof body.profile === 'object' ? body.profile : null;
    if (pr) {
      if ('bio' in pr) p.bio = cleanText(String(pr.bio || '').replace(/\r/g, ''), 600).replace(/\n{3,}/g, '\n\n');
      if ('pronouns' in pr) p.pronouns = cleanText(pr.pronouns, 30);
      if ('location' in pr) p.location = cleanText(pr.location, 40);
      if ('status' in pr) p.status = { emoji: cleanText(pr.status && pr.status.emoji, 16), text: cleanText(pr.status && pr.status.text, 80) };
      if ('accent' in pr && /^#[0-9a-f]{6}$/i.test(String(pr.accent || ''))) p.accent = String(pr.accent).toLowerCase();
      if ('theme' in pr && PROFILE_THEMES.includes(pr.theme)) p.theme = pr.theme;
      if ('tz' in pr) p.tz = cleanText(pr.tz, 64);
      if ('bg' in pr && pr.bg && typeof pr.bg === 'object') {
        if (PROFILE_BG_BLUR.includes(pr.bg.blur)) p.bg.blur = pr.bg.blur;
        if (Number.isFinite(Number(pr.bg.dim))) p.bg.dim = Math.min(80, Math.max(0, Math.round(Number(pr.bg.dim))));
        if (PROFILE_BG_POS.includes(pr.bg.pos)) p.bg.pos = pr.bg.pos;
      }
      if ('links' in pr) {
        const links = (Array.isArray(pr.links) ? pr.links : []).slice(0, PROFILE_LINKS_MAX).map((l) => ({ label: cleanText(l && l.label, 30), url: cleanText(l && l.url, 200) }));
        if (links.some((l) => !/^https:\/\/[^\s<>"]+\.[^\s<>"]+$/i.test(l.url))) return json({ error: 'link_format' }, 400);
        p.links = links;
      }
      if ('tags' in pr) p.tags = (Array.isArray(pr.tags) ? pr.tags : []).map((t) => cleanText(t, 24)).filter(Boolean).slice(0, 8);
      if ('featured' in pr) p.featured = ID_RE.test(String(pr.featured || '')) ? String(pr.featured) : null;
      if ('hidden_servers' in pr) p.hidden_servers = (Array.isArray(pr.hidden_servers) ? pr.hidden_servers : []).map(String).filter((id) => ID_RE.test(id)).slice(0, 200);
      if ('show' in pr && pr.show && typeof pr.show === 'object') {
        for (const k of Object.keys(p.show)) if (k in pr.show) p.show[k] = !!pr.show[k];
      }
      updates.profile = JSON.stringify(p);
    }
    const cols = Object.keys(updates);
    if (cols.length) await db.prepare(`UPDATE accounts SET ${cols.map((k) => k + ' = ?').join(', ')} WHERE id = ?`).bind(...cols.map((k) => updates[k]), me.id).run();
    return json(await accountSelf(env, c, await accountBy(db, 'id', me.id).then((a) => ({ ...a, sid: me.sid, sudo_until: me.sudo_until })), request));
  }
  if (path === '/api/account/username' && post) {
    const name = cleanUsername(body.username);
    const problem = usernameProblem(name);
    if (problem) return json({ error: problem }, 400);
    if (name === me.username_lc) return json({ ok: true });
    if ((me.username_at || 0) + USERNAME_EVERY > Date.now()) return json({ error: 'username_too_soon', next: (me.username_at || 0) + USERNAME_EVERY }, 400);
    if (await accountBy(db, 'username_lc', name)) return json({ error: 'username_taken' }, 409);
    try {
      await db.prepare('UPDATE accounts SET username = ?, username_lc = ?, username_at = ? WHERE id = ?').bind(name, name, Date.now(), me.id).run();
    } catch {
      return json({ error: 'username_taken' }, 409);
    }
    await logEvent(db, me.id, 'username_changed', `@${me.username} → @${name}`, request);
    return json({ ok: true, username: name });
  }
  if (path === '/api/account/email' && post) {
    const email = cleanText(body.email, 254).toLowerCase();
    if (!EMAIL_RE.test(email)) return json({ error: 'email_format' }, 400);
    if (await accountBy(db, 'email_lc', email)) return json({ error: 'email_taken' }, 409);
    if (await limited(db, `emailchange:${me.id}`, 5, 3600)) return json({ error: 'slow_down' }, 429);
    const sent = await sendVerifyEmail(env, db, url, me, email, true);
    return sent ? json({ ok: true }) : json({ error: 'email_failed' }, 503);
  }
  if (path === '/api/account/verify/resend' && post) {
    if (me.email_verified) return json({ ok: true, already: true });
    if (await limited(db, `verify:${me.id}`, 3, 3600)) return json({ error: 'slow_down' }, 429);
    return (await sendVerifyEmail(env, db, url, me)) ? json({ ok: true }) : json({ error: 'email_failed' }, 503);
  }
  if (path === '/api/account/password' && post) {
    const next = String(body.password || '');
    const problem = passwordProblem(next, me);
    if (problem) return json({ error: problem }, 400);
    const breached = await passwordBreached(next);
    if (breached) return json({ error: 'password_breached', count: breached }, 400);
    await db.prepare('UPDATE accounts SET pw = ? WHERE id = ?').bind(await hashPassword(next), me.id).run();
    if (body.sign_out_others !== false) await db.prepare('DELETE FROM account_sessions WHERE account_id = ? AND id != ?').bind(me.id, me.sid).run();
    await logEvent(db, me.id, 'password_changed', null, request);
    ctx && ctx.waitUntil && ctx.waitUntil(securityEmail(env, me, 'Your BEV password was changed', 'The password for your BEV account was just changed.', request));
    return json({ ok: true });
  }
  if (path === '/api/account/2fa/totp/setup' && post) {
    const secret = base32(randomBytes(20));
    await db.prepare('DELETE FROM account_tokens WHERE account_id = ? AND kind = ?').bind(me.id, 'totp_setup').run();
    await db.prepare('INSERT INTO account_tokens (hash, account_id, kind, expires, data) VALUES (?, ?, ?, ?, ?)')
      .bind(await sha256hex('totp_setup:' + me.id), me.id, 'totp_setup', Date.now() + 15 * 60 * 1000, JSON.stringify({ s: await seal({ s: secret }, vaultSecret(c)) })).run();
    const label = encodeURIComponent('BEV:' + me.username);
    return json({ secret, uri: `otpauth://totp/${label}?secret=${secret}&issuer=BEV&algorithm=SHA1&digits=6&period=30` });
  }
  if (path === '/api/account/2fa/totp/enable' && post) {
    const row = await db.prepare('SELECT * FROM account_tokens WHERE hash = ? AND kind = ?').bind(await sha256hex('totp_setup:' + me.id), 'totp_setup').first();
    if (!row || row.expires < Date.now()) return json({ error: 'setup_expired' }, 400);
    const sealed = JSON.parse(row.data).s;
    const v = await unseal(sealed, vaultSecret(c));
    const step = v ? await totpStep(unbase32(v.s), body.code) : -1;
    if (step < 0) return json({ error: 'wrong_code' }, 401);
    const codes = makeRecoveryCodes();
    const hashes = await Promise.all(codes.map((x) => sha256hex(x)));
    await db.prepare('UPDATE accounts SET totp = ?, totp_last = ?, recovery = ? WHERE id = ?').bind(sealed, step, JSON.stringify(hashes), me.id).run();
    await db.prepare('DELETE FROM account_tokens WHERE hash = ?').bind(row.hash).run();
    await logEvent(db, me.id, '2fa_on', 'authenticator app', request);
    ctx && ctx.waitUntil && ctx.waitUntil(securityEmail(env, me, 'Two-step sign-in is on', 'An authenticator app was added to your BEV account. You\'ll need a code from it when you sign in.', request));
    return json({ ok: true, recovery: codes });
  }
  if (path === '/api/account/2fa/totp/disable' && post) {
    await db.prepare('UPDATE accounts SET totp = NULL, totp_last = 0, recovery = NULL WHERE id = ?').bind(me.id).run();
    await logEvent(db, me.id, '2fa_off', 'authenticator app', request);
    ctx && ctx.waitUntil && ctx.waitUntil(securityEmail(env, me, 'Your authenticator app was removed', 'The authenticator app was removed from your BEV account.', request));
    return json({ ok: true });
  }
  if (path === '/api/account/2fa/recovery' && post) {
    if (!me.totp) return json({ error: 'bad_request' }, 400);
    const codes = makeRecoveryCodes();
    await db.prepare('UPDATE accounts SET recovery = ? WHERE id = ?').bind(JSON.stringify(await Promise.all(codes.map((x) => sha256hex(x)))), me.id).run();
    await logEvent(db, me.id, 'recovery_codes_new', null, request);
    return json({ ok: true, recovery: codes });
  }
  if (path === '/api/account/2fa/email' && post) {
    if (body.on && !(me.email && me.email_verified)) return json({ error: 'email_unverified' }, 400);
    if (body.on && !emailReady(env)) return json({ error: 'email_not_ready' }, 503);
    await db.prepare('UPDATE accounts SET email_2fa = ? WHERE id = ?').bind(body.on ? 1 : 0, me.id).run();
    await logEvent(db, me.id, body.on ? '2fa_on' : '2fa_off', 'email codes', request);
    return json({ ok: true });
  }
  if (path === '/api/account/passkeys/options' && post) {
    const keys = await db.prepare('SELECT id FROM passkeys WHERE account_id = ?').bind(me.id).all();
    if ((keys.results || []).length >= 10) return json({ error: 'too_many_passkeys' }, 400);
    const { challenge, state } = await newChallenge(c, 'reg', me.id);
    return json({ state, publicKey: {
      challenge, rp: { name: 'BEV', id: rpId(url) }, user: { id: toB64u(te.encode(me.id)), name: me.username, displayName: me.display_name },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
      timeout: 120000, attestation: 'none', excludeCredentials: (keys.results || []).map((k) => ({ type: 'public-key', id: k.id })),
      authenticatorSelection: { residentKey: 'required', requireResidentKey: true, userVerification: 'preferred' },
    } });
  }
  if (path === '/api/account/passkeys/add' && post) {
    let reg;
    try { reg = await verifyRegistration(c, url, body.state, body.credential); } catch { return json({ error: 'passkey_failed' }, 400); }
    if (reg.accountId !== me.id) return json({ error: 'passkey_failed' }, 400);
    const name = cleanText(body.name, 40) || clientDevice(request);
    const transports = Array.isArray(body.credential && body.credential.transports) ? JSON.stringify(body.credential.transports.map(String).slice(0, 6)) : null;
    try {
      await db.prepare('INSERT INTO passkeys (id, account_id, jwk, alg, counter, name, created, transports) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(reg.id, me.id, JSON.stringify(reg.jwk), reg.alg, reg.counter, name, Date.now(), transports).run();
    } catch {
      return json({ error: 'passkey_exists' }, 409);
    }
    await logEvent(db, me.id, 'passkey_added', name, request);
    ctx && ctx.waitUntil && ctx.waitUntil(securityEmail(env, me, 'A passkey was added to your BEV account', `A passkey called <b>${esc(name)}</b> was added. It can be used to sign in.`, request));
    return json({ ok: true });
  }
  if (path === '/api/account/passkeys/rename' && post) {
    await db.prepare('UPDATE passkeys SET name = ? WHERE id = ? AND account_id = ?').bind(cleanText(body.name, 40) || 'Passkey', String(body.id || ''), me.id).run();
    return json({ ok: true });
  }
  if (path === '/api/account/passkeys/remove' && post) {
    const r = await db.prepare('DELETE FROM passkeys WHERE id = ? AND account_id = ?').bind(String(body.id || ''), me.id).run();
    if (r.meta && r.meta.changes) {
      await logEvent(db, me.id, 'passkey_removed', null, request);
      ctx && ctx.waitUntil && ctx.waitUntil(securityEmail(env, me, 'A passkey was removed from your BEV account', 'A passkey was removed from your account.', request));
    }
    return json({ ok: true });
  }
  if (path === '/api/account/sessions/revoke' && post) {
    if (body.id === 'others') await db.prepare('DELETE FROM account_sessions WHERE account_id = ? AND id != ?').bind(me.id, me.sid).run();
    else await db.prepare('DELETE FROM account_sessions WHERE account_id = ? AND id = ?').bind(me.id, String(body.id || '')).run();
    await logEvent(db, me.id, 'signed_out_device', body.id === 'others' ? 'every other device' : null, request);
    return json({ ok: true, signed_out_here: body.id === me.sid }, 200, body.id === me.sid ? clearSessionCookies(secure) : []);
  }
  if ((path === '/api/account/avatar' || path === '/api/account/banner' || path === '/api/account/background') && post) {
    const kind = path.endsWith('avatar') ? 'a' : path.endsWith('banner') ? 'b' : 'g';
    if (await limited(db, `img:${me.id}`, 20, 3600)) return json({ error: 'slow_down' }, 429);
    if (body.remove) {
      await db.prepare('DELETE FROM account_images WHERE key = ?').bind(`${kind}:${me.id}`).run();
      await db.prepare(`UPDATE accounts SET ${IMAGE_COLS[kind]} = 0 WHERE id = ?`).bind(me.id).run();
      return json({ ok: true, url: null });
    }
    let bytes = null;
    if (kind === 'a' && body.import === 'discord') {
      let du = null;
      try { du = me.discord ? JSON.parse(me.discord) : null; } catch { du = null; }
      const src = discordAvatarUrl(du, 256);
      if (!src) return json({ error: 'no_discord_avatar' }, 400);
      // An animated Discord picture is brought over animated (as a GIF), unless it's too big; then as a still one.
      const tries = /^a_/.test(String(du.avatar)) ? [src.replace('.png?', '.gif?'), src] : [src];
      for (const u of tries) {
        try {
          const r = await fetch(u, { signal: AbortSignal.timeout(8000) });
          if (r.ok) bytes = new Uint8Array(await r.arrayBuffer());
        } catch { bytes = null; }
        if (bytes && bytes.length <= AVATAR_MAX) break;
        bytes = null;
      }
      if (!bytes) return json({ error: 'import_failed' }, 502);
    } else {
      const m = /^data:image\/(png|jpeg|webp|gif);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.image || ''));
      if (!m) return json({ error: 'image_type' }, 400);
      try { bytes = Uint8Array.from(atob(m[2]), (ch) => ch.charCodeAt(0)); } catch { return json({ error: 'image_type' }, 400); }
    }
    const problem = await saveImage(db, me, kind, bytes);
    if (problem) return json({ error: problem }, 400);
    const fresh = await accountBy(db, 'id', me.id);
    return json({ ok: true, url: imageUrl(kind, fresh) });
  }
  if (path === '/api/account/discord/link' && !post) return redirect('/auth/login?link=1');
  if (path === '/api/account/discord/unlink' && post) {
    if (!me.discord_id) return json({ ok: true });
    const t = me.discord_tok ? await unseal(me.discord_tok, vaultSecret(c)) : null;
    if (t && t.r) {
      try {
        await fetch(DISCORD + '/oauth2/token/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, token: t.r, token_type_hint: 'refresh_token' }), signal: AbortSignal.timeout(5000) });
      } catch { /* unlinked here either way */ }
    }
    await db.prepare('UPDATE accounts SET discord_id = NULL, discord = NULL, discord_tok = NULL, servers = NULL WHERE id = ?').bind(me.id).run();
    viewCache.delete(String(me.discord_id));
    await logEvent(db, me.id, 'discord_unlinked', null, request);
    ctx && ctx.waitUntil && ctx.waitUntil(securityEmail(env, me, 'Discord was unlinked from your BEV account', 'Your Discord account was unlinked. Link it again to use the dashboard.', request));
    return json({ ok: true });
  }
  if (path === '/api/account/export' && !post) {
    const data = await accountSelf(env, c, me, request);
    data.exported = new Date().toISOString();
    return new Response(JSON.stringify(data, null, 2), { headers: { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="bev-account-${me.username}.json"`, 'cache-control': 'no-store' } });
  }
  if (path === '/api/account/delete' && post) {
    if (cleanUsername(body.confirm) !== me.username_lc) return json({ error: 'confirm_username' }, 400);
    const t = me.discord_tok ? await unseal(me.discord_tok, vaultSecret(c)) : null;
    if (t && t.r && c.clientSecret) {
      try {
        await fetch(DISCORD + '/oauth2/token/revoke', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, token: t.r, token_type_hint: 'refresh_token' }), signal: AbortSignal.timeout(5000) });
      } catch { /* deleted either way */ }
    }
    const old = { ...me };
    await db.batch([
      db.prepare('DELETE FROM passkeys WHERE account_id = ?').bind(me.id),
      db.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(me.id),
      db.prepare('DELETE FROM account_tokens WHERE account_id = ?').bind(me.id),
      db.prepare('DELETE FROM account_events WHERE account_id = ?').bind(me.id),
      db.prepare('DELETE FROM account_images WHERE key IN (?, ?, ?)').bind('a:' + me.id, 'b:' + me.id, 'g:' + me.id),
      db.prepare('DELETE FROM accounts WHERE id = ?').bind(me.id),
    ]);
    if (old.discord_id) viewCache.delete(String(old.discord_id));
    ctx && ctx.waitUntil && ctx.waitUntil(sendEmail(env, old.email_verified ? old.email : null, 'Your BEV account was deleted', 'Your account was deleted',
      [`Hi ${esc(old.display_name)},`, `Your BEV account <b>@${esc(old.username)}</b> and everything in it has been deleted. Your username is free for someone else to use.`]));
    return json({ ok: true }, 200, clearSessionCookies(secure));
  }
  return json({ error: 'not_found' }, 404);
}

/* ---------- Discord sign-in, linking and the list of servers they own ---------- */

// After Discord says who they are: link it, sign in with it, or hold it until they make an account.
async function discordArrived(env, c, request, url, secure, purpose, back, user, token, ctx) {
  const db = await accountDb(env);
  if (!db) return redirect('/login?error=setup');
  const current = await readAccount(request, env, c, secure);
  const owner = await accountBy(db, 'discord_id', String(user.id));
  if (purpose === 'link' || (current && !current.discord_id && !owner)) {
    if (!current) return redirect('/login?error=signin_first');
    if (owner && owner.id !== current.id) return redirect('/account?error=discord_taken#connections');
    if (current.discord_id && current.discord_id !== String(user.id)) return redirect('/account?error=unlink_first#connections');
    await saveDiscordLink(db, c, current.id, user, token);
    await logEvent(db, current.id, 'discord_linked', user.username, request);
    if (ctx && ctx.waitUntil) ctx.waitUntil(securityEmail(env, current, 'Discord was linked to your BEV account', `The Discord account <b>@${esc(user.username || '')}</b> was linked.`, request));
    return redirect('/account?linked=1#connections');
  }
  if (owner) {
    if (owner.disabled) return redirect('/login?error=disabled');
    if (banActive(owner)) {
      const q = new URLSearchParams({ error: 'banned' });
      if (owner.ban_until < BAN_FOREVER) q.set('until', String(owner.ban_until));
      if (owner.ban_reason) q.set('reason', owner.ban_reason);
      return redirect('/login?' + q.toString());
    }
    await saveDiscordLink(db, c, owner.id, user, token);    // fresh tokens
    const methods = twoStepMethods(owner, await passkeyCount(db, owner.id));
    if (methods.length) {
      const ticket = await seal({ k: '2fa', a: owner.id, m: 'discord', exp: Date.now() + 10 * 60 * 1000, back }, vaultSecret(c));
      return redirect('/login?step=2&ticket=' + encodeURIComponent(ticket) + '&methods=' + methods.join(','));
    }
    const cookies = await createAccountSession(db, c, request, owner, 'discord', secure);
    await logEvent(db, owner.id, 'sign_in', 'discord', request);
    return redirect(back || '/servers.html', cookies);
  }
  // No account has this Discord yet: remember it for 30 minutes while they sign up (or sign in to the account they already have).
  const pending = await seal({ u: user, t: token, exp: Date.now() + 30 * 60 * 1000 }, vaultSecret(c));
  return redirect('/signup?discord=1', [setCookie(pendingCookie(secure), pending, 1800, secure)]);
}

// The dashboard's list of servers also tells the account which servers they own, for their profile.
async function rememberOwnedServers(env, account, view) {
  if (!account) return;
  const owned = view.servers.filter((s) => s.owner && s.botPresent).map((s) => ({ id: s.id, name: s.name }));
  const text = JSON.stringify(owned);
  if (text === account.servers) return;
  try {
    const db = await accountDb(env);
    await db.prepare('UPDATE accounts SET servers = ? WHERE id = ?').bind(text, account.id).run();
    account.servers = text;
  } catch { /* the profile shows the old list */ }
}

/* ---------- owners on Find a server ---------- */

async function ownerProfiles(env, ownerIds) {
  const out = new Map();
  const db = await accountDb(env);
  const ids = [...new Set(ownerIds.filter((id) => ID_RE.test(String(id))).map(String))];
  if (!db || !ids.length) return out;
  for (let i = 0; i < ids.length; i += 90) {
    const part = ids.slice(i, i + 90);
    const rows = await db.prepare(`SELECT id, username, display_name, avatar_v, discord_id, public, disabled, ban_until FROM accounts WHERE discord_id IN (${part.map(() => '?').join(',')})`)
      .bind(...part).all();
    for (const a of rows.results || []) {
      if (a.disabled || banActive(a) || !a.public) continue;
      out.set(String(a.discord_id), { username: a.username, display_name: a.display_name, avatar: a.avatar_v ? `/img/a/${a.id}?v=${a.avatar_v}` : null });
    }
  }
  return out;
}

/* ---------- site admins: accounts by username ---------- */

async function accountsByDiscord(env, ids) {
  const out = new Map();
  const db = await accountDb(env);
  if (!db || !ids.length) return out;
  const rows = await db.prepare(`SELECT username, display_name, discord_id, avatar_v, id FROM accounts WHERE discord_id IN (${ids.map(() => '?').join(',')})`).bind(...ids).all();
  for (const a of rows.results || []) out.set(String(a.discord_id), a);
  return out;
}

const ADMIN_ACCOUNT_ACTIONS = ['disable', 'enable', 'signout', 'clear_profile', 'clear_avatar', 'clear_banner', 'clear_background', 'grant_badge', 'revoke_badge', 'ban', 'unban'];
// Ban lengths an admin can pick, in days (0 = for good).
const BAN_DAYS = [1, 3, 7, 30, 90, 365, 0];
const BAN_FOREVER = 253402300799000;   // the last moment of the year 9999

async function adminAccounts(request, env, c, url, s) {
  const db = await accountDb(env);
  if (!db) return json({ error: 'no_database' }, 503);
  if (request.method === 'GET') {
    const q = lc(url.searchParams.get('q')).replace(/^@/, '').slice(0, 64);
    const total = await db.prepare('SELECT COUNT(*) AS n FROM accounts').first();
    const rows = q
      ? await db.prepare('SELECT * FROM accounts WHERE username_lc LIKE ?1 OR email_lc LIKE ?1 OR lower(display_name) LIKE ?1 OR discord_id = ?2 ORDER BY created DESC LIMIT 50').bind('%' + q.replace(/[%_]/g, '') + '%', q).all()
      : await db.prepare('SELECT * FROM accounts ORDER BY created DESC LIMIT 50').all();
    return json({ total: total ? total.n : 0, ban_days: BAN_DAYS, grantable: GRANTED_BADGES.map(([key, icon, name]) => ({ key, icon, name })), accounts: (rows.results || []).map((a) => {
      let du = null;
      try { du = a.discord ? JSON.parse(a.discord) : null; } catch { du = null; }
      return { id: a.id, username: a.username, display_name: a.display_name, email: maskEmail(a.email), email_verified: !!a.email_verified, created: a.created,
        last_login: a.last_login || null, public: !!a.public, disabled: !!a.disabled, two_step: !!(a.totp || a.email_2fa), avatar: imageUrl('a', a), granted: grantedOf(a),
        ban: banActive(a) ? { reason: a.ban_reason || null, until: a.ban_until >= BAN_FOREVER ? null : a.ban_until, at: a.banned_at || null, by: a.banned_by || null } : null,
        discord: du ? { id: du.id, username: du.username } : null };
    }) });
  }
  if (!(c.mainAdminIds || c.adminIds).includes(String(s.session.user.id))) return json({ error: 'need_main_admin' }, 403);
  const body = (await readJson(request, 2000)) || {};
  const action = String(body.action || '');
  // From a support chat the account is found by its linked Discord account.
  const target = body.discord_id && ID_RE.test(String(body.discord_id)) ? await accountBy(db, 'discord_id', String(body.discord_id))
    : await accountBy(db, 'id', String(body.id || ''));
  if (!ADMIN_ACCOUNT_ACTIONS.includes(action)) return json({ error: 'bad_request' }, 400);
  if (!target) return json({ error: body.discord_id ? 'no_account_for_discord' : 'bad_request' }, body.discord_id ? 404 : 400);
  if (['ban', 'disable', 'signout', 'clear_profile', 'clear_avatar', 'clear_banner', 'clear_background'].includes(action)) {
    const targetDiscord = String(target.discord_id || '');
    const protectedTarget = (c.mainAdminIds || []).includes(targetDiscord) || ADMIN_MANAGER_IDS.includes(targetDiscord);
    if (action === 'ban' && targetDiscord === String(s.session.user.id)) return json({ error: 'not_yourself' }, 400);
    if (protectedTarget && targetDiscord !== String(s.session.user.id)) return json({ error: 'not_main_admin' }, 400);
  }
  if (action === 'ban') {
    const days = Number(body.days);
    if (!BAN_DAYS.includes(days)) return json({ error: 'bad_request' }, 400);
    const reason = cleanText(body.reason, 300) || null;
    const until = days === 0 ? BAN_FOREVER : Date.now() + days * DAY_MS;
    await db.batch([
      db.prepare('UPDATE accounts SET ban_until = ?, ban_reason = ?, banned_at = ?, banned_by = ? WHERE id = ?').bind(until, reason, Date.now(), String(s.session.user.name || ''), target.id),
      db.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(target.id),
    ]);
    await logEvent(db, target.id, 'admin_ban', (days ? `${days} day${days === 1 ? '' : 's'}` : 'for good') + (reason ? `: ${reason}` : ''), null);
    if (target.email && target.email_verified) {
      const when = days ? 'until ' + new Date(until).toLocaleString('en-GB', { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' }) + ' (UK time)' : 'for good';
      try {
        await sendEmail(env, target.email, 'Your BEV account has been banned', 'Your BEV account has been banned',
          [`Hi ${esc(target.display_name)},`, `The BEV team has banned your account <b>@${esc(target.username)}</b> ${esc(when)}.`,
           reason ? `Reason: ${esc(reason)}` : '', 'While it is banned you can’t sign in to the BEV website or use the dashboard. Your Discord servers are not affected.',
           'If you think this is a mistake, email bevbotsupport@gmail.com.'].filter(Boolean));
      } catch { /* the ban still stands */ }
    }
    return json({ ok: true });
  }
  if (action === 'unban') {
    await db.prepare('UPDATE accounts SET ban_until = NULL, ban_reason = NULL, banned_at = NULL, banned_by = NULL WHERE id = ?').bind(target.id).run();
    await logEvent(db, target.id, 'admin_unban', `by a site admin (${s.session.user.name})`, null);
    return json({ ok: true });
  }
  if (action === 'grant_badge' || action === 'revoke_badge') {
    const badge = String(body.badge || '');
    if (!GRANTED_KEYS.has(badge)) return json({ error: 'bad_request' }, 400);
    const have = new Set(grantedOf(target));
    if (action === 'grant_badge') have.add(badge); else have.delete(badge);
    await db.prepare('UPDATE accounts SET granted = ? WHERE id = ?').bind(JSON.stringify([...have]), target.id).run();
    await logEvent(db, target.id, action === 'grant_badge' ? 'badge_given' : 'badge_taken', GRANTED_BADGES.find((b) => b[0] === badge)[2], null);
    return json({ ok: true, granted: [...have] });
  }
  if (action === 'disable') {
    await db.prepare('UPDATE accounts SET disabled = 1 WHERE id = ?').bind(target.id).run();
    await db.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(target.id).run();
  } else if (action === 'enable') await db.prepare('UPDATE accounts SET disabled = 0 WHERE id = ?').bind(target.id).run();
  else if (action === 'signout') await db.prepare('DELETE FROM account_sessions WHERE account_id = ?').bind(target.id).run();
  else if (action === 'clear_profile') await db.prepare("UPDATE accounts SET profile = '{}', display_name = username WHERE id = ?").bind(target.id).run();
  else if (action === 'clear_avatar' || action === 'clear_banner' || action === 'clear_background') {
    const k = action === 'clear_avatar' ? 'a' : action === 'clear_banner' ? 'b' : 'g';
    await db.prepare('DELETE FROM account_images WHERE key = ?').bind(`${k}:${target.id}`).run();
    await db.prepare(`UPDATE accounts SET ${IMAGE_COLS[k]} = 0 WHERE id = ?`).bind(target.id).run();
  }
  await logEvent(db, target.id, 'admin_' + action, `by a site admin (${s.session.user.name})`, null);
  return json({ ok: true });
}

/* ---------- entry ---------- */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const c = config(env);
    const secure = url.protocol === 'https:';
    const path = url.pathname;
    try {
      // Signing in always works, so admins can still sign in while the site is in maintenance.
      if (path === '/auth/login' && request.method === 'GET') return withSecurity(await login(c, url, secure));
      if (path === '/auth/callback' && request.method === 'GET') return withSecurity(await callback(request, env, c, url, secure, ctx));
      if (path === '/auth/logout' && request.method === 'POST') return withSecurity(await logout(request, env, c, url, secure));
      if (path.startsWith('/img/') && request.method === 'GET') return (await imageRoute(env, url)) || withSecurity(new Response('Not found', { status: 404 }));
      if (path === '/llms.txt' && (request.method === 'GET' || request.method === 'HEAD')) return withSecurity(await llmsTxt(request, env, c));
      // Features merged into others: their old pages point to the new one, so old links still work.
      const moved = MOVED_PAGES[path.replace(/\.html$/, '')];
      if (moved && (request.method === 'GET' || request.method === 'HEAD')) return withSecurity(new Response(null, { status: 301, headers: { location: moved } }));
      if (STATIC_FILE.test(path)) return env.ASSETS.fetch(request);

      // The app checks its license even while the website is in maintenance.
      if (BREACH_PATH.test(path)) return withSecurity(await breachProxy(request, c, url));
      if (path === '/api/paypal/webhook') return withSecurity(await paypalHook(request, c));
      if (path === '/api/padloom/report') return withSecurity(await padloomReport(request, env, c));
      if (path === '/api/breach-sales') return withSecurity(await salesHook(request, env, c));

      const site = await loadSite(env);
      applyAdmins(c, site);
      const account = await readAccount(request, env, c, secure);
      const session = account ? await legacySession(env, c, account) : null;
      const admin = !!session && c.adminIds.includes(String(session.user.id));
      // Main site admins see everything on any dashboard they can open, even parts a server took away. Regular site admins don't.
      const mainAdmin = admin && (c.mainAdminIds || c.adminIds).includes(String(session.user.id));
      const s = { site, session, account, admin, mainAdmin, down: maintenanceOn(site.maintenance) };

      // Payment providers telling BEV about a subscription: checked against the provider itself, so they skip sign-in.
      if (path === '/api/stripe/webhook' && request.method === 'POST') return withSecurity(await stripeWebhook(request, env, c));
      if (path === '/api/paypal/webhook' && request.method === 'POST') return withSecurity(await paypalWebhook(request, env, c));
      if (path === '/api/admin/keys') return withSecurity(await keysApi(request, c, url, secure, s));
      if (path === '/api/admin/keys/sales') return withSecurity(await salesApi(request, env, c, secure, s));
      if (path === '/api/admin/padloom') return withSecurity(await padloomApi(request, c, url, secure, s));
      if (path.startsWith('/api/admin/')) return withSecurity(await adminApi(request, env, c, url, secure, s));
      if (s.down && !admin && path !== '/api/me') {
        if (path.startsWith('/api/')) return withSecurity(json({ error: 'maintenance' }, 503));
        return maintenancePage(site.maintenance, request.method);
      }
      if (path === '/api/updates') return withSecurity(await updatesApi(request, env, url, s));
      if (path === '/api/profile' || path === '/api/account' || path.startsWith('/api/account/')) return withSecurity(await accountApi(request, env, c, url, secure, s, ctx));
      if (path.startsWith('/api/')) return withSecurity(await api(request, c, url, secure, s, env));
      if (DASHBOARD_PATHS.has(path)) return await dashboardPage(request, env, ctx, c, secure, s);
      if (KEYS_PATHS.has(path)) return await keysPage(request, env, ctx, c, url, secure, s);
      if (PADLOOM_PATHS.has(path)) return await padloomPage(request, env, ctx, c, url, secure, s);
      if (ADMIN_PATHS.has(path)) return await adminPage(request, env, ctx, secure, s);
      // A profile: /u/<username> shows profile.html, which loads the profile itself.
      if (/^\/u\/[A-Za-z0-9_.]{3,20}\/?$/.test(path)) {
        return await servePage(new Request(new URL('/profile', url), request), env, ctx, s, { noStore: true, count: false });
      }
      // A bracket's page: /bracket/<server>/<bracket> shows bracket.html, which loads the bracket itself.
      if (/^\/bracket\/\d{15,25}\/\d{1,10}\/?$/.test(path)) {
        return await servePage(new Request(new URL('/bracket', url), request), env, ctx, s, { noStore: true, count: false });
      }
      return await servePage(request, env, ctx, s);
    } catch {
      return withSecurity(json({ error: 'server_error' }, 500));
    }
  },
};
