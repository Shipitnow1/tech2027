// Présidentielle Tech 2027 : serveur de notes, de votes et de suggestions.
// Une note d'importance de 1 à 10 par navigateur et par proposition, plafonnée par réseau et par jour.
// (/v1/vote, le soutien d'un clic des versions 51 et 52 du site, reste servi pour les pages encore ouvertes.)
// Aucune adresse IP n'est conservée : seulement une empreinte salée, qui change chaque jour.

import DATA from './ask-data.js';
import { makeIndex, retrieve, messages, clean as cleanAnswer, SCHEMA as ASK_SCHEMA } from './ask.js';

const PF = { f: 'Founder', s: 'Employee', i: 'Investor' };   // libellés de la file Notion
const NET_PID_CAP = 25;    // votes par proposition, par réseau et par jour
const NET_DAY_CAP = 1500;  // votes par réseau et par jour
const SUG_NET_CAP = 3;     // suggestions par réseau et par jour
const ASK_NET_CAP = 15;    // questions à l'assistant par réseau et par jour
const ASK_MODEL = '@cf/google/gemma-4-26b-a4b-it';   // mesuré le 9 décembre 2026 : environ 31 neurones par question, réflexion coupée
const ASK_BUDGET = 9000;   // neurones par jour avant la pause : le compte gratuit en donne 10 000
const IX = makeIndex(DATA);
const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID",
  "CREATE TABLE IF NOT EXISTS votes (pid TEXT NOT NULL, cid TEXT NOT NULL, net TEXT NOT NULL, pf TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL, PRIMARY KEY (pid, cid)) WITHOUT ROWID",
  "CREATE INDEX IF NOT EXISTS votes_net ON votes (net, pid)",
  "CREATE TABLE IF NOT EXISTS counts (pid TEXT NOT NULL, pf TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (pid, pf)) WITHOUT ROWID",
  "CREATE TABLE IF NOT EXISTS suggestions (id INTEGER PRIMARY KEY AUTOINCREMENT, x TEXT NOT NULL, pf TEXT NOT NULL DEFAULT '', name TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT '', net TEXT NOT NULL, ts INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0)",
  "CREATE INDEX IF NOT EXISTS sug_net ON suggestions (net)",
  "CREATE TABLE IF NOT EXISTS notes (pid TEXT NOT NULL, cid TEXT NOT NULL, net TEXT NOT NULL, pf TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL, mode TEXT NOT NULL DEFAULT '', ts INTEGER NOT NULL, PRIMARY KEY (pid, cid)) WITHOUT ROWID",
  "CREATE INDEX IF NOT EXISTS notes_net ON notes (net, pid)",
  "CREATE INDEX IF NOT EXISTS notes_cid ON notes (cid)",
  "CREATE TABLE IF NOT EXISTS rates (pid TEXT NOT NULL, pf TEXT NOT NULL, " + [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(k => 'c' + k + ' INTEGER NOT NULL DEFAULT 0').join(', ') + ", PRIMARY KEY (pid, pf)) WITHOUT ROWID",
  "CREATE TABLE IF NOT EXISTS ask (day TEXT NOT NULL, net TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, neu REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, net)) WITHOUT ROWID"
];

let READY = null;   // promesse : schéma créé et sel chargé, une fois par instance
let SALT = '';
let MEM = null;     // { at, body } : totaux gardés 20 secondes en mémoire

async function ready(env) {
  if (!READY) READY = (async () => {
    await env.DB.batch(SCHEMA.map(s => env.DB.prepare(s)));
    const fresh = hex(crypto.getRandomValues(new Uint8Array(32)));
    await env.DB.prepare("INSERT OR IGNORE INTO meta (k, v) VALUES ('salt', ?1)").bind(fresh).run();
    const row = await env.DB.prepare("SELECT v FROM meta WHERE k = 'salt'").first();
    SALT = (env.SALT || '') + row.v;
  })().catch(e => { READY = null; throw e; });
  return READY;
}

const hex = u8 => [...u8].map(b => b.toString(16).padStart(2, '0')).join('');
async function sha(s) { return hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))); }
const day = () => new Date().toISOString().slice(0, 10);

function origins(env) { return String(env.ORIGINS || 'https://tech2027.fr').split(',').map(s => s.trim()).filter(Boolean); }
function allowed(req, env) {
  const o = req.headers.get('Origin') || '';
  if (origins(env).includes(o)) return o;
  if (env.DEV === '1' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(o)) return o;
  return '';
}
function cors(req, env) {
  return { 'Access-Control-Allow-Origin': allowed(req, env) || origins(env)[0], 'Vary': 'Origin',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Max-Age': '86400' };
}
function json(req, env, data, status, extra) {
  return new Response(JSON.stringify(data), { status: status || 200,
    headers: Object.assign({ 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }, cors(req, env), extra || {}) });
}
async function body(req) {
  const t = await req.text();
  if (!t || t.length > 4000) return null;
  try { const o = JSON.parse(t); return o && typeof o === 'object' && !Array.isArray(o) ? o : null; } catch (e) { return null; }
}
function limits(env) {
  const o = {};
  String(env.LIMITS || 'fd:24,fi:10,nu:5,cp:34,p:300,v:300').split(',').forEach(p => { const m = /^\s*([a-z]{1,4}):(\d{1,4})\s*$/.exec(p); if (m) o[m[1]] = +m[2]; });
  return o;
}
function validPid(id, env) {
  const m = /^([a-z]{1,4})-([1-9]\d{0,3})$/.exec(id); if (!m) return false;
  const max = limits(env)[m[1]]; return !!max && +m[2] <= max;
}
async function who(req, c) {
  const ip = req.headers.get('CF-Connecting-IP') || '0.0.0.0';
  return [ (await sha(SALT + '|c|' + c)).slice(0, 32), (await sha(SALT + '|n|' + day() + '|' + ip)).slice(0, 24) ];
}
const clean = (s, max) => String(s == null ? '' : s).replace(/[\x00-\x1f\x7f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);

async function totals(env) {
  if (MEM && Date.now() - MEM.at < 20000) return MEM.body;
  const rs = await env.DB.prepare('SELECT pid, pf, n FROM counts WHERE n > 0').all();
  const t = {}, p = {}; let n = 0;
  for (const r of rs.results) {
    t[r.pid] = (t[r.pid] || 0) + r.n; n += r.n;
    if (r.pf) { (p[r.pid] = p[r.pid] || {})[r.pf] = r.n; }
  }
  // Notes : pour chaque proposition, le nombre de notes à chaque valeur de 1 à 10, tous profils (a) puis par profil déclaré.
  const rr = await env.DB.prepare('SELECT * FROM rates').all(), r = {};
  for (const x of rr.results) {
    const a = COLS.map(c => Math.max(0, x[c] || 0)); if (!a.some(v => v > 0)) continue;
    const o = r[x.pid] = r[x.pid] || { a: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
    a.forEach((v, k) => { o.a[k] += v; }); if (x.pf) o[x.pf] = a;
  }
  const um = await env.DB.prepare("SELECT v FROM meta WHERE k = 'raters'").first(), u = um ? Math.max(0, +um.v || 0) : 0;
  let ask = false;
  if (env.AI) { const a = await env.DB.prepare("SELECT neu FROM ask WHERE day = ?1 AND net = '*'").bind(day()).first(); ask = !a || a.neu < budget(env); }
  MEM = { at: Date.now(), body: ask ? { t, p, n, r, u, ask: true } : { t, p, n, r, u } };
  return MEM.body;
}

const budget = env => { const b = +env.ASK_BUDGET; return b > 0 ? b : ASK_BUDGET; };

// Une question à l'assistant. La question n'est ni écrite en base ni dans les journaux : on ne garde que des compteurs.
async function ask(req, env) {
  if (!env.AI) return json(req, env, { error: 'off' }, 503);
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  const q = clean(b.q, 600), prev = clean(b.prev, 300), c = String(b.c || '');
  if (q.length < 3 || !/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  const [, net] = await who(req, c), db = env.DB, d = day();
  const rs = await db.prepare("SELECT net, n, neu FROM ask WHERE day = ?1 AND net IN ('*', ?2)").bind(d, net).all();
  let used = 0, mine = 0; for (const r of rs.results) { if (r.net === '*') used = r.neu; else mine = r.n; }
  if (used >= budget(env)) return json(req, env, { error: 'budget' }, 429);
  if (mine >= ASK_NET_CAP) return json(req, env, { error: 'limit' }, 429);
  const up = "INSERT INTO ask (day, net, n, neu) VALUES (?1, ?2, 1, 0) ON CONFLICT (day, net) DO UPDATE SET n = n + 1";
  await db.batch([db.prepare(up).bind(d, net), db.prepare(up).bind(d, '*')]);   // comptée avant l'appel : dix onglets ouverts ne passent pas le plafond
  const sel = retrieve(IX, q, prev);
  let out;
  try {
    out = await env.AI.run(env.ASK_MODEL || ASK_MODEL, { messages: messages(IX, q, prev, sel), max_tokens: 500, temperature: 0.2,
      response_format: { type: 'json_schema', json_schema: ASK_SCHEMA }, chat_template_kwargs: { enable_thinking: false } });
  } catch (e) {
    const m = String(e && e.message);
    console.error('ask', m.slice(0, 200));
    if (/neuron|allocation|quota|limit|429|4006/i.test(m)) { await db.prepare("UPDATE ask SET neu = ?2 WHERE day = ?1 AND net = '*'").bind(d, budget(env)).run(); MEM = null; return json(req, env, { error: 'budget' }, 429); }
    return json(req, env, { error: 'model' }, 502);
  }
  const u = (out && out.usage) || {};
  const neu = typeof u.neurons === 'number' ? u.neurons : ((u.prompt_tokens || 3500) * 9091 + (u.completion_tokens || 250) * 27273) / 1e6;
  await db.prepare("UPDATE ask SET neu = neu + ?2 WHERE day = ?1 AND net = '*'").bind(d, neu).run();
  const text = out && out.choices ? out.choices[0] && out.choices[0].message && out.choices[0].message.content : out && out.response;
  const a = cleanAnswer(IX, text);
  if (!a) return json(req, env, { error: 'model' }, 502);
  return json(req, env, a);
}

async function vote(req, env) {
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  const id = String(b.id || ''), on = b.on !== false, pf = PF[b.pf] ? b.pf : '', c = String(b.c || '');
  if (!validPid(id, env) || !/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  const [cid, net] = await who(req, c), db = env.DB, now = Date.now();
  const cur = await db.prepare('SELECT pf FROM votes WHERE pid = ?1 AND cid = ?2').bind(id, cid).first();
  let mine = !!cur;
  if (on && !cur) {
    const r = await db.prepare('SELECT COUNT(*) AS a, COALESCE(SUM(pid = ?2), 0) AS p FROM votes WHERE net = ?1').bind(net, id).first();
    if (r.p >= NET_PID_CAP || r.a >= NET_DAY_CAP) return json(req, env, { error: 'limit' }, 429);
    try {
      await db.batch([
        db.prepare('INSERT INTO votes (pid, cid, net, pf, ts) VALUES (?1, ?2, ?3, ?4, ?5)').bind(id, cid, net, pf, now),
        db.prepare('INSERT INTO counts (pid, pf, n) VALUES (?1, ?2, 1) ON CONFLICT (pid, pf) DO UPDATE SET n = n + 1').bind(id, pf)
      ]);
    } catch (e) { if (!/UNIQUE|constraint/i.test(String(e && e.message))) throw e; }   // déjà voté entre-temps : rien à compter
    mine = true; MEM = null;
  } else if (on && cur && pf && cur.pf !== pf) {
    await db.batch([
      db.prepare('UPDATE counts SET n = n - (SELECT COUNT(*) FROM votes WHERE pid = ?1 AND cid = ?2 AND pf = ?3) WHERE pid = ?1 AND pf = ?3').bind(id, cid, cur.pf),
      db.prepare('INSERT INTO counts (pid, pf, n) SELECT ?1, ?4, 1 WHERE EXISTS (SELECT 1 FROM votes WHERE pid = ?1 AND cid = ?2 AND pf = ?3) ON CONFLICT (pid, pf) DO UPDATE SET n = n + 1').bind(id, cid, cur.pf, pf),
      db.prepare('UPDATE votes SET pf = ?4 WHERE pid = ?1 AND cid = ?2 AND pf = ?3').bind(id, cid, cur.pf, pf)
    ]);
    MEM = null;
  } else if (!on && cur) {
    await db.batch([
      db.prepare('UPDATE counts SET n = n - (SELECT COUNT(*) FROM votes WHERE pid = ?1 AND cid = ?2) WHERE pid = ?1 AND pf = ?3').bind(id, cid, cur.pf),
      db.prepare('DELETE FROM votes WHERE pid = ?1 AND cid = ?2').bind(id, cid)
    ]);
    mine = false; MEM = null;
  }
  const t = await db.prepare('SELECT COALESCE(SUM(n), 0) AS n FROM counts WHERE pid = ?1').bind(id).first();
  return json(req, env, { id, on: mine, n: t.n });
}

// Une note d'importance de 1 à 10 sur une proposition. n = 0 efface la note. Une note par navigateur et par proposition : la dernière remplace la précédente.
const COLS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map(k => 'c' + k);   // noms de colonnes fixes : jamais de texte venu du visiteur dans une requête
const RATERS_UP = "INSERT INTO meta (k, v) SELECT 'raters', '1' WHERE (SELECT COUNT(*) FROM notes WHERE cid = ?1) = 1 ON CONFLICT (k) DO UPDATE SET v = CAST(CAST(v AS INTEGER) + 1 AS TEXT)";
const RATERS_DOWN = "UPDATE meta SET v = CAST(MAX(0, CAST(v AS INTEGER) - 1) AS TEXT) WHERE k = 'raters' AND NOT EXISTS (SELECT 1 FROM notes WHERE cid = ?1)";
async function rate(req, env) {
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  const id = String(b.id || ''), n = b.n, pf = PF[b.pf] ? b.pf : '', c = String(b.c || ''), mode = b.m === 't' ? 't' : '';
  if (!validPid(id, env) || !Number.isInteger(n) || n < 0 || n > 10 || !/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  const [cid, net] = await who(req, c), db = env.DB, now = Date.now();
  const dec = cur => db.prepare(`UPDATE rates SET ${COLS[cur.n - 1]} = ${COLS[cur.n - 1]} - 1 WHERE pid = ?1 AND pf = ?2 AND EXISTS (SELECT 1 FROM notes WHERE pid = ?1 AND cid = ?3 AND n = ?4 AND pf = ?2)`).bind(id, cur.pf, cid, cur.n);
  for (let turn = 0; turn < 2; turn++) {
    const cur = await db.prepare('SELECT n, pf FROM notes WHERE pid = ?1 AND cid = ?2').bind(id, cid).first();
    if (!cur && n === 0) break;
    if (!cur) {
      const k = await db.prepare('SELECT COUNT(*) AS a, COALESCE(SUM(pid = ?2), 0) AS p FROM notes WHERE net = ?1').bind(net, id).first();
      if (k.p >= NET_PID_CAP || k.a >= NET_DAY_CAP) return json(req, env, { error: 'limit' }, 429);
      try {
        await db.batch([
          db.prepare('INSERT INTO notes (pid, cid, net, pf, n, mode, ts) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)').bind(id, cid, net, pf, n, mode, now),
          db.prepare(`INSERT INTO rates (pid, pf, ${COLS[n - 1]}) VALUES (?1, ?2, 1) ON CONFLICT (pid, pf) DO UPDATE SET ${COLS[n - 1]} = ${COLS[n - 1]} + 1`).bind(id, pf),
          db.prepare(RATERS_UP).bind(cid)
        ]);
        MEM = null; break;
      } catch (e) { if (!/UNIQUE|constraint/i.test(String(e && e.message))) throw e; continue; }   // notée entre-temps par le même navigateur : on repasse en modification
    }
    if (n === 0) {
      await db.batch([dec(cur), db.prepare('DELETE FROM notes WHERE pid = ?1 AND cid = ?2 AND n = ?3 AND pf = ?4').bind(id, cid, cur.n, cur.pf), db.prepare(RATERS_DOWN).bind(cid)]);
      MEM = null; break;
    }
    const npf = pf || cur.pf;
    if (n !== cur.n || npf !== cur.pf) {
      await db.batch([
        dec(cur),
        db.prepare('UPDATE notes SET n = ?5, pf = ?6, mode = CASE WHEN n = ?5 THEN mode ELSE ?7 END, ts = ?8 WHERE pid = ?1 AND cid = ?2 AND n = ?3 AND pf = ?4').bind(id, cid, cur.n, cur.pf, n, npf, mode, now),
        db.prepare(`INSERT INTO rates (pid, pf, ${COLS[n - 1]}) SELECT ?1, ?2, 1 WHERE EXISTS (SELECT 1 FROM notes WHERE pid = ?1 AND cid = ?3 AND n = ?4 AND pf = ?2 AND ts = ?5) ON CONFLICT (pid, pf) DO UPDATE SET ${COLS[n - 1]} = ${COLS[n - 1]} + 1`).bind(id, npf, cid, n, now)
      ]);
      MEM = null;
    }
    break;
  }
  const me = await db.prepare('SELECT n FROM notes WHERE pid = ?1 AND cid = ?2').bind(id, cid).first();
  const rs = await db.prepare('SELECT * FROM rates WHERE pid = ?1').bind(id).all(), a = [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const x of rs.results) COLS.forEach((col, k) => { a[k] += Math.max(0, x[col] || 0); });
  return json(req, env, { id, n: me ? me.n : 0, a });
}
// Une fois par jour : les compteurs sont recalculés à partir des notes elles-mêmes, pour qu'un incident ne laisse aucun écart.
async function rebuild(env) {
  const db = env.DB;
  await db.batch([
    db.prepare('DELETE FROM rates'),
    db.prepare('INSERT INTO rates (pid, pf, ' + COLS.join(', ') + ') SELECT pid, pf, ' + COLS.map((c, k) => 'SUM(n = ' + (k + 1) + ')').join(', ') + ' FROM notes GROUP BY pid, pf'),
    db.prepare("INSERT INTO meta (k, v) VALUES ('raters', CAST((SELECT COUNT(DISTINCT cid) FROM notes) AS TEXT)) ON CONFLICT (k) DO UPDATE SET v = excluded.v")
  ]);
  MEM = null;
}

async function toNotion(env, row) {
  if (!env.NOTION_TOKEN || !env.NOTION_DB) return false;
  const txt = s => [{ type: 'text', text: { content: s } }];
  const props = {
    'Proposal': { title: txt(row.x) },
    'Status': { select: { name: 'To review' } },
    'Profile': { select: { name: PF[row.pf] || 'Not given' } },
    'Received': { date: { start: new Date(row.ts).toISOString() } }
  };
  if (row.name) props['Name'] = { rich_text: txt(row.name) };
  if (row.link) props['Link'] = { url: row.link };
  const r = await fetch('https://api.notion.com/v1/pages', { method: 'POST',
    headers: { 'authorization': 'Bearer ' + env.NOTION_TOKEN, 'notion-version': '2022-06-28', 'content-type': 'application/json' },
    body: JSON.stringify({ parent: { database_id: env.NOTION_DB }, properties: props }) });
  if (!r.ok) return false;
  await env.DB.prepare('UPDATE suggestions SET sent = 1 WHERE id = ?1').bind(row.id).run();
  return true;
}

async function suggest(req, env, ctx) {
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  if (b.w) return json(req, env, { ok: true });   // champ piège rempli : un robot, on n'enregistre rien
  const x = clean(b.x, 400), pf = PF[b.pf] ? b.pf : '', name = clean(b.name, 80), link = clean(b.link, 200), c = String(b.c || '');
  if (x.length < 20 || !/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  if (link && !/^https:\/\/([a-z]{2,3}\.)?linkedin\.com\/in\/[^\s?#]{2,100}\/?$/i.test(link)) return json(req, env, { error: 'bad_link' }, 400);
  const [, net] = await who(req, c), db = env.DB, now = Date.now();
  const r = await db.prepare('SELECT COUNT(*) AS n FROM suggestions WHERE net = ?1').bind(net).first();
  if (r.n >= SUG_NET_CAP) return json(req, env, { error: 'limit' }, 429);
  const ins = await db.prepare('INSERT INTO suggestions (x, pf, name, link, net, ts) VALUES (?1, ?2, ?3, ?4, ?5, ?6)').bind(x, pf, name, link, net, now).run();
  ctx.waitUntil(toNotion(env, { id: ins.meta.last_row_id, x, pf, name, link, ts: now }).catch(() => false));
  return json(req, env, { ok: true });
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(req, env) });
    try {
      if (req.method === 'GET' && url.pathname === '/') return json(req, env, { ok: true, service: 'tech2027-votes' });
      if (req.method === 'GET' && url.pathname === '/v1/votes') { await ready(env); return json(req, env, await totals(env), 200, { 'cache-control': 'public, max-age=15' }); }
      if (req.method === 'POST' && (url.pathname === '/v1/vote' || url.pathname === '/v1/rate' || url.pathname === '/v1/suggest' || url.pathname === '/v1/ask')) {
        if (!allowed(req, env)) return json(req, env, { error: 'origin' }, 403);
        await ready(env);
        return url.pathname === '/v1/vote' ? await vote(req, env) : url.pathname === '/v1/rate' ? await rate(req, env) : url.pathname === '/v1/ask' ? await ask(req, env) : await suggest(req, env, ctx);
      }
      return json(req, env, { error: 'not_found' }, 404);
    } catch (e) {
      console.error('error', e && e.message);
      return json(req, env, { error: 'server' }, 500);
    }
  },
  // Toutes les heures : renvoie vers Notion les suggestions qui n'ont pas pu partir.
  async scheduled(event, env, ctx) {
    await ready(env);
    const rs = await env.DB.prepare('SELECT id, x, pf, name, link, ts FROM suggestions WHERE sent = 0 AND ts < ?1 ORDER BY id LIMIT 10').bind(Date.now() - 60000).all();
    for (const row of rs.results) { try { await toNotion(env, row); } catch (e) {} }
    if (new Date(event && event.scheduledTime || Date.now()).getUTCHours() === 3 || (event && event.cron === 'rebuild')) await rebuild(env);
    await env.DB.prepare('DELETE FROM ask WHERE day < ?1').bind(new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)).run();   // compteurs de l'assistant : une semaine, pas plus
  }
};
