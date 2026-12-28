// Checks the site's side of Breach Plus sales: only the bot can add a sale, each order number counts once, nothing but the order
// number and the time is kept, and only people the bot lets see the keys page can read the graph's numbers.
//
//     node tools/check_sales.mjs        (needs Node 22.5 or newer, for its built-in SQLite)
import { DatabaseSync } from 'node:sqlite';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const copy = join(mkdtempSync(join(tmpdir(), 'bevsales-')), 'worker.mjs');
writeFileSync(copy, readFileSync(join(here, '..', 'site', '_worker.js'), 'utf8') + '\nexport { salesApi, config };\n');
const { default: worker, salesApi, config } = await import(pathToFileURL(copy).href);

let ok = 0, fail = 0;
function check(name, cond, extra) { if (cond) ok++; else { fail++; console.log('FAIL', name, extra === undefined ? '' : JSON.stringify(extra)); } }

// A pretend D1 database, on real SQLite.
function d1() {
  const sql = new DatabaseSync(':memory:');
  const make = (text, args = []) => ({
    bind: (...a) => make(text, a),
    run: async () => { sql.prepare(text).run(...args); return { success: true }; },
    all: async () => ({ results: sql.prepare(text).all(...args) }),
    first: async () => sql.prepare(text).get(...args) || null,
  });
  return { sql, prepare: (text) => make(text), batch: async (list) => { const out = []; for (const s of list) out.push(await s.run()); return out; } };
}
const db = d1();
const env = { SITE_DB: db, BOT_API_KEY: 'the-shared-key', BOT_API_BASE: 'https://bot.example' };
const now = Math.floor(Date.now() / 1000);
const post = (body, key = 'the-shared-key', method = 'POST') => worker.fetch(new Request('https://bevbotdiscord.com/api/breach-sales', {
  method, headers: { 'content-type': 'application/json', ...(key === null ? {} : { 'x-api-key': key }) }, body: method === 'POST' ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined }), env, {});
const rows = () => db.sql.prepare('SELECT ref, at FROM breach_sales ORDER BY ref').all().map((r) => ({ ...r }));

// ----- only the bot can add a sale -----
let r = await post({ sales: [{ ref: 'BRP-000001', at: now }] }, null);
check('with no key the address does not exist', r.status === 404);
r = await post({ sales: [{ ref: 'BRP-000001', at: now }] }, 'the-shared-kez');
check('a wrong key is turned away', r.status === 404);
r = await post({ sales: [{ ref: 'BRP-000001', at: now }] }, '');
check('an empty key is turned away', r.status === 404);
r = await worker.fetch(new Request('https://bevbotdiscord.com/api/breach-sales', { method: 'POST', headers: { 'x-api-key': 'k' }, body: '{}' }), { SITE_DB: db }, {});
check('a site with no shared key set takes nothing', r.status === 404);
let none = true;
try { none = rows().length === 0; } catch { none = true; }
check('nothing was saved by any of that', none);
r = await post(null, 'the-shared-key', 'GET');
check('it can only be posted to', r.status === 405);

// ----- the bot adds sales -----
r = await post({ sales: [{ ref: 'BRP-000001', at: now - 100 }, { ref: 'BRP-000002', at: now - 50 }] });
check('the bot is told they were saved', r.status === 200 && (await r.json()).ok === true);
check('both are kept', rows().length === 2, rows());
check('only the order number and the time are kept', JSON.stringify(Object.keys(rows()[0]).sort()) === '["at","ref"]');
r = await post({ sales: [{ ref: 'BRP-000001', at: now - 5, buyer: 'someone', amount: '20.00' }, { ref: 'BRP-000003', at: now }] });
check('a sale sent twice counts once and keeps its first time', r.status === 200 && rows().length === 3 && rows()[0].at === now - 100, rows());
check('anything extra the message carried is dropped', !JSON.stringify(rows()).includes('someone'));

// ----- rubbish is left out, and never blocks the rest -----
r = await post({ sales: [{ ref: "BRP-000009'; DROP TABLE breach_sales; --", at: now }, { ref: 'BRP-12', at: now }, { ref: 'BRP-000010', at: now + 99999 }, { ref: 'BRP-000011', at: 5 },
  { ref: 'BRP-000012', at: '1700000000' }, { ref: 12, at: now }, null, 'x', { ref: 'BRP-000004', at: now }] });
check('bad entries are skipped and the good one is saved', r.status === 200 && rows().map((x) => x.ref).join() === 'BRP-000001,BRP-000002,BRP-000003,BRP-000004', rows());
check('an empty list is refused', (await post({ sales: [] })).status === 400);
check('something that is not a list is refused', (await post({ sales: 'BRP-000001' })).status === 400 && (await post('[1]')).status === 400 && (await post('{')).status === 400);
check('more than 200 at once is refused', (await post({ sales: Array.from({ length: 201 }, (_, i) => ({ ref: 'BRP-' + String(900000 + i), at: now })) })).status === 400);
check('200 at once is fine', (await post({ sales: Array.from({ length: 200 }, (_, i) => ({ ref: 'BRP-' + String(800000 + i), at: now - 86400 * 400 })) })).status === 200 && rows().length === 204);
check('a huge message is refused', (await post({ sales: [{ ref: 'BRP-000001', at: now }], pad: 'x'.repeat(30000) })).status === 400);
r = await worker.fetch(new Request('https://bevbotdiscord.com/api/breach-sales', { method: 'POST', headers: { 'x-api-key': 'the-shared-key' }, body: JSON.stringify({ sales: [{ ref: 'BRP-000050', at: now }] }) }),
  { BOT_API_KEY: 'the-shared-key' }, {});
check('with no database the bot is told to try again later', r.status === 503);

// ----- who can read the graph's numbers: decided by the bot, exactly like the keys page -----
const c = config(env);
let botSays = { status: 200, body: { can: { see: true, grant: false, manage: false, owner: false } } }, asked = [];
globalThis.fetch = async (url, init) => { asked.push({ url: String(url), key: init.headers['x-api-key'] }); if (botSays === 'down') throw new Error('down'); return new Response(JSON.stringify(botSays.body), { status: botSays.status }); };
const get = (session, method = 'GET') => salesApi(new Request('https://bevbotdiscord.com/api/admin/keys/sales', { method }), env, c, true, { session });
const me = { user: { id: '382429959886602265', name: 'bev' } };
check('signed out: refused', (await get(null)).status === 401 && asked.length === 0);
r = await get(me);
const got = await r.json();
check('someone the bot lets in gets the times, oldest first', r.status === 200 && got.sales.length === 204 && got.sales.every((t, i) => i === 0 || got.sales[i - 1] <= t) && Math.abs(got.now - now) < 5);
check('and nothing but times', got.sales.every((t) => Number.isSafeInteger(t)) && JSON.stringify(Object.keys(got).sort()) === '["now","sales"]');
check('the bot was asked about exactly that person', asked.length === 1 && asked[0].url === 'https://bot.example/api/breach-admin?viewer_id=382429959886602265' && asked[0].key === 'the-shared-key', asked);
botSays = { status: 200, body: { can: { see: false, grant: false, manage: false, owner: false } } };
r = await get(me);
check('someone the bot does not let in: it does not exist, and no numbers leak', r.status === 404 && !(await r.text()).includes('sales'));
botSays = 'down';
check('the bot is down: nobody is let in', (await get(me)).status === 503);
botSays = { status: 401, body: { error: 'Unauthorized' } };
check('the bot refuses the site: nobody is let in', (await get(me)).status === 503);
botSays = { status: 200, body: { can: { see: true } } };
check('it can only be read, not posted to', (await get(me, 'POST')).status === 404);

console.log(`${ok} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
