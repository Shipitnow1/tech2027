// Présidentielle Tech 2027 : serveur de notes, de votes et de suggestions.
// Une note d'importance de 1 à 10 par navigateur et par proposition, plafonnée par réseau et par jour.
// (/v1/vote, le soutien d'un clic des versions 51 et 52 du site, reste servi pour les pages encore ouvertes.)
// Aucune adresse IP n'est conservée : seulement une empreinte salée, qui change chaque jour.

import DATA from './ask-data.js';
import DATA_EN from './ask-data-en.js';
import { makeIndex, retrieve, messages, clean as cleanAnswer, SCHEMA as ASK_SCHEMA } from './ask.js';
import { search as webSearch, WEB_DAY } from './web.js';

const PF = { f: 'Founder', s: 'Employee', i: 'Investor' };   // libellés de la file Notion
const NET_PID_CAP = 25;    // votes par proposition, par réseau et par jour
const NET_DAY_CAP = 1500;  // votes par réseau et par jour
const SUG_NET_CAP = 3;     // suggestions par réseau et par jour
const ASK_NET_CAP = 15;    // questions à l'assistant par réseau et par jour
const CM_NET_CAP = 40;     // commentaires par réseau et par jour
const TOP_NET_CAP = 100;   // premiers choix d'une priorité n° 1 par réseau et par jour
const ASK_MODEL = '@cf/google/gemma-4-26b-a4b-it';   // mesuré le 9 décembre 2026 : environ 31 neurones par question, réflexion coupée
const ASK_BUDGET = 9000;   // neurones par jour avant la pause : le compte gratuit en donne 10 000
const IX = makeIndex(DATA), IX_EN = makeIndex(DATA_EN, true);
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
  // Commentaires des visiteurs sur une proposition : privés, envoyés à la file Notion « visitor comments », jamais publiés. Un par navigateur et par proposition.
  "CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY AUTOINCREMENT, pid TEXT NOT NULL, cid TEXT NOT NULL, x TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, pf TEXT NOT NULL DEFAULT '', net TEXT NOT NULL, ts INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0, UNIQUE (pid, cid))",
  "CREATE INDEX IF NOT EXISTS cm_net ON comments (net)",
  // Priorité n° 1 : la proposition qu'un visiteur place avant les autres à la fin du test. Une seule par navigateur.
  "CREATE TABLE IF NOT EXISTS tops (cid TEXT PRIMARY KEY, pid TEXT NOT NULL, pf TEXT NOT NULL DEFAULT '', net TEXT NOT NULL, ts INTEGER NOT NULL) WITHOUT ROWID",
  "CREATE INDEX IF NOT EXISTS tops_net ON tops (net)",
  "CREATE TABLE IF NOT EXISTS ask (day TEXT NOT NULL, net TEXT NOT NULL, n INTEGER NOT NULL DEFAULT 0, neu REAL NOT NULL DEFAULT 0, PRIMARY KEY (day, net)) WITHOUT ROWID",
  // Participations validées par email : une personne = une empreinte d'adresse email. L'adresse elle-même n'est gardée que pour qui demande à être tenu informé.
  "CREATE TABLE IF NOT EXISTS people (id TEXT PRIMARY KEY, prof TEXT NOT NULL DEFAULT '{}', pf TEXT NOT NULL DEFAULT '', cv TEXT NOT NULL, cts INTEGER NOT NULL, news INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL, updated INTEGER NOT NULL) WITHOUT ROWID",
  "CREATE TABLE IF NOT EXISTS links (cid TEXT PRIMARY KEY, person TEXT NOT NULL, ts INTEGER NOT NULL) WITHOUT ROWID",
  "CREATE INDEX IF NOT EXISTS links_person ON links (person)",
  "CREATE TABLE IF NOT EXISTS tokens (t TEXT PRIMARY KEY, kind TEXT NOT NULL, person TEXT NOT NULL, cid TEXT NOT NULL DEFAULT '', prof TEXT NOT NULL DEFAULT '{}', news INTEGER NOT NULL DEFAULT 0, mail TEXT NOT NULL DEFAULT '', net TEXT NOT NULL, exp INTEGER NOT NULL) WITHOUT ROWID",
  "CREATE INDEX IF NOT EXISTS tokens_net ON tokens (net)",
  "CREATE TABLE IF NOT EXISTS news (person TEXT PRIMARY KEY, mail TEXT NOT NULL, ts INTEGER NOT NULL) WITHOUT ROWID",
  // Relances pour finir le test : l'adresse est gardée seulement jusqu'à la fin du test, l'arrêt demandé ou la dernière relance. t est le jeton du lien (aléatoire), c l'identifiant du navigateur d'origine.
  "CREATE TABLE IF NOT EXISTS later (t TEXT PRIMARY KEY, c TEXT NOT NULL, cid TEXT NOT NULL, mail TEXT NOT NULL, person TEXT NOT NULL, net TEXT NOT NULL, ts INTEGER NOT NULL, nxt INTEGER NOT NULL, n INTEGER NOT NULL DEFAULT 0, cv TEXT NOT NULL) WITHOUT ROWID",
  "CREATE INDEX IF NOT EXISTS later_nxt ON later (nxt)",
  "CREATE INDEX IF NOT EXISTS later_net ON later (net)"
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
  const { rv, uv, rp } = await validated(env);
  let ask = false;
  if (env.AI) { const a = await env.DB.prepare("SELECT neu FROM ask WHERE day = ?1 AND net = '*'").bind(day()).first(); ask = !a || a.neu < budget(env); }
  const out = { t, p, n, r, u, rv, uv, rp }; if (ask) out.ask = true;
  // La validation par email n'ouvre sur le site que quand l'envoi et la vérification anti-robot sont configurés.
  if (env.EMAIL && env.MAIL_FROM && env.TURNSTILE_SECRET) out.pj = true;
  out.cm = true;   // la page n'affiche les commentaires que si le serveur sait les recevoir
  MEM = { at: Date.now(), body: out };
  return MEM.body;
}

const budget = env => { const b = +env.ASK_BUDGET; return b > 0 ? b : ASK_BUDGET; };

// Une question à l'assistant. La question n'est ni écrite en base ni dans les journaux : on ne garde que des compteurs.
async function ask(req, env) {
  if (!env.AI) return json(req, env, { error: 'off' }, 503);
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  const q = clean(b.q, 600), prev = clean(b.prev, 300), c = String(b.c || ''), ix = b.l === 'en' ? IX_EN : IX;
  if (q.length < 3 || !/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  const [, net] = await who(req, c), db = env.DB, d = day();
  const rs = await db.prepare("SELECT net, n, neu FROM ask WHERE day = ?1 AND net IN ('*', ?2)").bind(d, net).all();
  let used = 0, mine = 0; for (const r of rs.results) { if (r.net === '*') used = r.neu; else mine = r.n; }
  if (used >= budget(env)) return json(req, env, { error: 'budget' }, 429);
  if (mine >= ASK_NET_CAP) return json(req, env, { error: 'limit' }, 429);
  const up = "INSERT INTO ask (day, net, n, neu) VALUES (?1, ?2, 1, 0) ON CONFLICT (day, net) DO UPDATE SET n = n + 1";
  await db.batch([db.prepare(up).bind(d, net), db.prepare(up).bind(d, '*')]);   // comptée avant l'appel : dix onglets ouverts ne passent pas le plafond
  const sel = retrieve(ix, q, prev);
  // Recherche en ligne, sur la liste fermée de web.js, tant que le plafond du jour n'est pas atteint. Compteur seul : la question n'est pas gardée.
  sel.web = [];
  if (env.SEARCH_KEY) {
    const w = await db.prepare("SELECT n FROM ask WHERE day = ?1 AND net = '*web'").bind(d).first();
    const cap = +env.WEB_DAY > 0 ? +env.WEB_DAY : WEB_DAY;
    if (!w || w.n < cap) { await db.prepare(up).bind(d, '*web').run(); sel.web = await webSearch(env.SEARCH_KEY, q, DATA.dom || []); }
  }
  let out;
  try {
    out = await env.AI.run(env.ASK_MODEL || ASK_MODEL, { messages: messages(ix, q, prev, sel), max_tokens: 500, temperature: 0.2,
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
  const a = cleanAnswer(ix, text, sel.web);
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

// ---------- Participations validées ----------
// Une personne compte une fois : pour chaque proposition, sa note la plus récente, quel que soit le navigateur.
// Les résultats par profil ne sont publiés que pour un groupe d'au moins MIN_GROUP personnes.
const MIN_GROUP = 10;
const CLAIM_NET_CAP = 5;        // demandes de lien par réseau et par jour
const CLAIM_MAIL_CAP = 3;       // liens envoyés à une même adresse par jour
const TOKEN_HOURS = 48;
const CONSENT_V = 'c1-2026-12-09';
const PROF = {   // valeurs permises, rien d'autre n'est gardé
  r: ['fond', 'sal_st', 'sal_gg', 'inv', 'indep', 'etu', 'pub', 'autre'],
  s: ['1', '2-10', '11-50', '51-250', '251-5000', '5000+', 'na'],
  sec: ['logiciel', 'ia', 'deeptech', 'fintech', 'sante', 'climat', 'conso', 'services', 'public', 'autre'],
  st: ['none', 'seed', 'a', 'b', 'ipo', 'na'],
  reg: ['ara', 'bfc', 'bre', 'cvl', 'cor', 'ges', 'hdf', 'idf', 'nor', 'naq', 'occ', 'pdl', 'pac', 'om', 'etr'],
  age: ['18-24', '25-34', '35-44', '45-54', '55-64', '65+'],
  g: ['f', 'h', 'a'],
  src: ['linkedin', 'x', 'presse', 'bao', 'org', 'newsletter', 'recherche', 'autre'],
  el: ['o', 'n']
};
const R2PF = { fond: 'f', sal_st: 's', sal_gg: 's', inv: 'i' };
const DISPOSABLE = new Set(('yopmail.com yopmail.fr yopmail.net mailinator.com guerrillamail.com guerrillamail.net sharklasers.com grr.la 10minutemail.com 10minutemail.net tempmail.com temp-mail.org temp-mail.io tempmailo.com throwawaymail.com trashmail.com trashmail.fr jetable.org jetable.fr getnada.com nada.email dispostable.com maildrop.cc mailnesia.com mohmal.com mintemail.com fakeinbox.com spamgourmet.com emailondeck.com tempinbox.com moakt.com burnermail.io mailpoof.com tmpmail.org tmpmail.net discard.email 33mail.com spambox.us anonaddy.me trbvm.com mail.tm emailfake.com crazymailing.com mailcatch.com inboxkitten.com mytemp.email').split(' '));

function profIn(o) {
  const p = {}; if (!o || typeof o !== 'object') return p;
  for (const k of Object.keys(PROF)) if (PROF[k].includes(o[k])) p[k] = o[k];
  return p;
}
function mailIn(e) {
  const m = String(e || '').trim().toLowerCase();
  if (m.length > 120 || !/^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,80}\.[a-z]{2,24}$/.test(m)) return '';
  return m;
}
function canon(m) {   // une adresse Gmail avec des points ou un +suffixe reste la même personne
  let [u, d] = m.split('@'); if (d === 'googlemail.com') d = 'gmail.com';
  u = u.replace(/\+.*$/, ''); if (d === 'gmail.com') u = u.replace(/\./g, '');
  return u + '@' + d;
}
const personOf = async m => (await sha(SALT + '|e|' + canon(m))).slice(0, 32);
const tok = () => hex(crypto.getRandomValues(new Uint8Array(24)));
function site(env) { return String(env.SITE || origins(env)[0] || 'https://tech2027.fr').replace(/\/+$/, ''); }

async function human(req, env, t) {
  if (!env.TURNSTILE_SECRET) return env.DEV === '1';
  const f = new FormData(); f.append('secret', env.TURNSTILE_SECRET); f.append('response', String(t || '').slice(0, 2048));
  const ip = req.headers.get('CF-Connecting-IP'); if (ip) f.append('remoteip', ip);
  try { const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body: f }); const j = await r.json(); return !!j.success; } catch (e) { return false; }
}
async function mail(env, to, subject, text, html) {
  if (env.EMAIL && env.MAIL_FROM) { await env.EMAIL.send({ from: { email: env.MAIL_FROM, name: 'Présidentielle Tech 2027' }, to, subject, text, html }); return 'sent'; }
  if (env.DEV === '1') return 'dev';
  throw new Error('mail_off');
}
const escH = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function letter(kind, link) {
  const v = kind === 'v';
  const subject = v ? 'Validez votre participation à Présidentielle Tech 2027' : 'Supprimer vos réponses à Présidentielle Tech 2027';
  const lines = v ? ['Bonjour,', 'Pour que vos réponses au test comptent dans les résultats, ouvrez ce lien dans les 48 heures :', link, 'Une adresse email correspond à une seule participation : si vous revenez plus tard avec la même adresse, vous modifiez vos réponses, vous n\'en ajoutez pas.', 'Si vous n\'avez rien demandé, ignorez ce message : rien ne sera enregistré.']
                   : ['Bonjour,', 'Pour supprimer votre participation, votre profil et vos notes, ouvrez ce lien dans les 48 heures :', link, 'Si vous n\'avez rien demandé, ignorez ce message.'];
  const text = lines.join('\n\n') + '\n\nPrésidentielle Tech 2027 · tech2027.fr';
  const html = '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#15181F">' + lines.map(l => l === link ? '<p><a href="' + escH(link) + '" style="display:inline-block;background:#4C6BFF;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">' + (v ? 'Valider ma participation' : 'Supprimer mes données') + '</a></p>' : '<p>' + escH(l) + '</p>').join('') + '<p style="color:#6B7280;font-size:13px">Présidentielle Tech 2027 · tech2027.fr</p></div>';
  return { subject, text, html };
}

// Demande de validation : envoie un lien à l'adresse donnée. Rien n'est enregistré comme participation avant le clic.
async function claim(req, env, kind) {
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  if (b.w) return json(req, env, { ok: true });   // champ piège
  const m = mailIn(b.e), c = String(b.c || '');
  if (!m || !/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  if (kind === 'v' && b.ok !== true) return json(req, env, { error: 'consent' }, 400);
  if (DISPOSABLE.has(m.split('@')[1])) return json(req, env, { error: 'disposable' }, 400);
  if (!(await human(req, env, b.ts))) return json(req, env, { error: 'captcha' }, 403);
  const [cid, net] = await who(req, c), db = env.DB, now = Date.now(), person = await personOf(m);
  const k = await db.prepare('SELECT COALESCE(SUM(net = ?1), 0) AS a, COALESCE(SUM(person = ?2), 0) AS p FROM tokens WHERE net = ?1 OR person = ?2').bind(net, person).first();
  if (k.a >= CLAIM_NET_CAP || k.p >= CLAIM_MAIL_CAP) return json(req, env, { error: 'limit' }, 429);
  if (kind === 'x') { const ex = await db.prepare('SELECT 1 FROM people WHERE id = ?1').bind(person).first(); if (!ex) return json(req, env, { ok: true }); }   // même réponse : on ne révèle pas qui a participé
  const t = tok(), prof = JSON.stringify(profIn(b.p)), news = b.news === true ? 1 : 0;
  await db.prepare('INSERT INTO tokens (t, kind, person, cid, prof, news, mail, net, exp) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)')
    .bind(await sha(t), kind, person, kind === 'v' ? cid : '', prof, news, news ? m : '', net, now + TOKEN_HOURS * 3600e3).run();
  const link = new URL(req.url).origin + '/v1/confirm?t=' + t, L = letter(kind, link);
  let how;
  try { how = await mail(env, m, L.subject, L.text, L.html); } catch (e) {
    await db.prepare('DELETE FROM tokens WHERE t = ?1').bind(await sha(t)).run();
    console.error('mail', String(e && e.message).slice(0, 200)); return json(req, env, { error: 'mail' }, 502);
  }
  return json(req, env, how === 'dev' ? { ok: true, dev: link } : { ok: true });
}

// ---------- Relances pour finir le test ----------
// Le visiteur donne son adresse : il reçoit tout de suite un lien pour reprendre le test, depuis n'importe quel appareil,
// puis au plus deux relances (LATER_DAYS), seulement si le test n'est pas fini. La ligne, et donc l'adresse, est effacée
// dès que le test est fini, que la personne arrête les relances, ou après la dernière relance.
const LATER_DAYS = [2, 6];
const LATER_NET_CAP = 5;      // demandes par réseau et par jour
const LATER_MAIL_CAP = 3;     // demandes pour une même adresse par jour
const LATER_V = 'l1-2026-12-11';
const NPROPS = (DATA.props || []).length;
const laterAt = d => { const x = new Date(Date.now() + d * 864e5); x.setUTCHours(17, 0, 0, 0); return x.getTime(); };   // vers 18 h, heure de Paris
async function leftOf(env, cid) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM notes WHERE cid = ?1 AND pid LIKE 'p-%' AND n > 0").bind(cid).first();
  return Math.max(0, NPROPS - (r ? r.n : 0));
}
function laterLetter(env, kind, t, left) {
  const go = site(env) + '/#reprendre-' + t, stop = String(env.API_ORIGIN || 'https://tech2027-votes.steep-mud-9416.workers.dev').replace(/\/+$/, '') + '/v1/stop?t=' + t;
  const n = left + ' proposition' + (left > 1 ? 's' : ''), mins = Math.max(1, Math.round(left * 1.0));
  const subject = kind === 0 ? 'Votre lien pour finir le test Présidentielle Tech 2027' : kind === 1 ? 'Il vous reste ' + n + ' à noter' : 'Dernier rappel : il vous reste ' + n + ' à noter';
  const lines = [
    'Bonjour,',
    kind === 0 ? 'Voici votre lien pour reprendre le test là où vous l\'avez laissé, depuis n\'importe quel appareil. Il vous reste ' + n + ' à regarder et à noter, environ ' + mins + ' minute' + (mins > 1 ? 's' : '') + '.'
               : 'Vous avez commencé le test Présidentielle Tech 2027. Il vous reste ' + n + ' à regarder et à noter, environ ' + mins + ' minute' + (mins > 1 ? 's' : '') + '.',
    go,
    'Vos notes comptent : les résultats du test seront transmis aux équipes de campagne des candidats, sans consigne de vote.',
    kind === 0 ? 'Si vous n\'avez pas fini, nous vous enverrons au plus deux rappels, dans 2 jours et dans 6 jours. Votre adresse est effacée dès que le test est fini, ou au plus tard après le dernier rappel.'
               : kind === 1 ? 'Vous recevrez au plus un dernier rappel. Votre adresse est effacée dès que le test est fini, ou au plus tard après ce dernier rappel.'
               : 'C\'est le dernier message : votre adresse est maintenant effacée.',
    'Ne plus rien recevoir : ' + stop
  ];
  const text = lines.join('\n\n') + '\n\nPrésidentielle Tech 2027 · tech2027.fr';
  const html = '<div style="font-family:Arial,sans-serif;font-size:15px;line-height:1.5;color:#15181F">' + lines.map(l => l === go
    ? '<p><a href="' + escH(go) + '" style="display:inline-block;background:#4C6BFF;color:#fff;padding:10px 16px;border-radius:8px;text-decoration:none">Reprendre le test</a></p>'
    : l.indexOf('Ne plus rien recevoir') === 0 ? '<p style="font-size:13px;color:#566174"><a href="' + escH(stop) + '" style="color:#566174">Ne plus rien recevoir</a></p>'
    : '<p>' + escH(l) + '</p>').join('') + '<p style="font-size:13px;color:#566174">Présidentielle Tech 2027 · <a href="' + escH(site(env)) + '" style="color:#566174">tech2027.fr</a></p></div>';
  return { subject, text, html };
}
async function later(req, env) {
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  if (b.w) return json(req, env, { ok: true });   // champ piège
  const m = mailIn(b.e), c = String(b.c || '');
  if (!m || !/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  if (b.ok !== true) return json(req, env, { error: 'consent' }, 400);
  if (DISPOSABLE.has(m.split('@')[1])) return json(req, env, { error: 'disposable' }, 400);
  if (!(await human(req, env, b.ts))) return json(req, env, { error: 'captcha' }, 403);
  const [cid, net] = await who(req, c), db = env.DB, now = Date.now(), person = await personOf(m);
  const k = await db.prepare('SELECT COALESCE(SUM(net = ?1), 0) AS a, COALESCE(SUM(person = ?2), 0) AS p FROM later WHERE ts > ?3 AND (net = ?1 OR person = ?2)').bind(net, person, now - 864e5).first();
  if (k.a >= LATER_NET_CAP || k.p >= LATER_MAIL_CAP) return json(req, env, { error: 'limit' }, 429);
  const left = await leftOf(env, cid);
  if (!left) return json(req, env, { ok: true, done: true });
  const t = tok(), L = laterLetter(env, 0, t, left);
  // Une seule demande en cours par navigateur : la nouvelle remplace l'ancienne.
  await db.batch([
    db.prepare('DELETE FROM later WHERE cid = ?1').bind(cid),
    db.prepare('INSERT INTO later (t, c, cid, mail, person, net, ts, nxt, n, cv) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?9)').bind(t, c, cid, m, person, net, now, laterAt(LATER_DAYS[0]), LATER_V)
  ]);
  let how;
  try { how = await mail(env, m, L.subject, L.text, L.html); } catch (e) {
    await db.prepare('DELETE FROM later WHERE t = ?1').bind(t).run();
    console.error('mail', String(e && e.message).slice(0, 200)); return json(req, env, { error: 'mail' }, 502);
  }
  return json(req, env, how === 'dev' ? { ok: true, left, dev: site(env) + '/#reprendre-' + t } : { ok: true, left });
}
// Le lien de l'email ouvre le site, qui demande ici l'identifiant du navigateur d'origine et les notes déjà données.
async function resume(req, env) {
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  const t = String(b.t || ''); if (!/^[a-f0-9]{48}$/.test(t)) return json(req, env, { error: 'bad_request' }, 400);
  const row = await env.DB.prepare('SELECT c, cid FROM later WHERE t = ?1').bind(t).first();
  if (!row) return json(req, env, { error: 'gone' }, 404);
  const rs = await env.DB.prepare("SELECT pid, n FROM notes WHERE cid = ?1 AND pid LIKE 'p-%' AND n > 0").bind(row.cid).all(), notes = {};
  for (const x of rs.results) notes[x.pid] = x.n;
  return json(req, env, { c: row.c, notes });
}
async function stopLater(req, env) {
  const t = new URL(req.url).searchParams.get('t') || '';
  if (/^[a-f0-9]{48}$/.test(t)) await env.DB.prepare('DELETE FROM later WHERE t = ?1').bind(t).run();
  return Response.redirect(site(env) + '/#relances-arretees', 302);
}
// Toutes les heures : les relances dues. Un test fini efface la ligne sans rien envoyer.
async function laterRun(env) {
  const db = env.DB, now = Date.now();
  const rs = await db.prepare('SELECT t, cid, mail, n FROM later WHERE nxt <= ?1 ORDER BY nxt LIMIT 40').bind(now).all();
  for (const r of rs.results) {
    const left = await leftOf(env, r.cid), n = r.n + 1, last = n >= LATER_DAYS.length;
    if (!left) { await db.prepare('DELETE FROM later WHERE t = ?1').bind(r.t).run(); continue; }
    const L = laterLetter(env, last ? 2 : 1, r.t, left);   // le même lien dans chaque message
    try { await mail(env, r.mail, L.subject, L.text, L.html); } catch (e) { console.error('mail', String(e && e.message).slice(0, 200)); continue; }
    if (last) await db.prepare('DELETE FROM later WHERE t = ?1').bind(r.t).run();
    else await db.prepare('UPDATE later SET n = ?2, nxt = ?3 WHERE t = ?1').bind(r.t, n, laterAt(LATER_DAYS[n] - LATER_DAYS[n - 1])).run();
  }
  await db.prepare('DELETE FROM later WHERE ts < ?1').bind(now - (LATER_DAYS[LATER_DAYS.length - 1] + 2) * 864e5).run();   // filet : rien au-delà de 8 jours
}

// Le lien de l'email : valide la participation, ou supprime tout.
async function confirm(req, env) {
  const t = new URL(req.url).searchParams.get('t') || '', go = h => Response.redirect(site(env) + '/#' + h, 302);
  if (!/^[a-f0-9]{48}$/.test(t)) return go('participation-lien');
  const db = env.DB, now = Date.now(), th = await sha(t);
  const row = await db.prepare('SELECT * FROM tokens WHERE t = ?1').bind(th).first();
  if (!row || row.exp < now) { if (row) await db.prepare('DELETE FROM tokens WHERE t = ?1').bind(th).run(); return go('participation-lien'); }
  if (row.kind === 'x') { await forgetPerson(env, row.person); await db.prepare('DELETE FROM tokens WHERE person = ?1').bind(row.person).run(); return go('participation-supprimee'); }
  const prof = JSON.parse(row.prof || '{}'), pf = R2PF[prof.r] || '';
  const old = await db.prepare('SELECT prof FROM people WHERE id = ?1').bind(row.person).first();
  const merged = Object.keys(prof).length ? prof : (old ? JSON.parse(old.prof || '{}') : {});
  const q = [
    db.prepare('INSERT INTO people (id, prof, pf, cv, cts, news, created, updated) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?5, ?5) ON CONFLICT (id) DO UPDATE SET prof = ?2, pf = ?3, cv = ?4, cts = ?5, news = MAX(news, ?6), updated = ?5')
      .bind(row.person, JSON.stringify(merged), R2PF[merged.r] || pf, CONSENT_V, now, row.news),
    db.prepare('INSERT INTO links (cid, person, ts) VALUES (?1, ?2, ?3) ON CONFLICT (cid) DO UPDATE SET person = ?2, ts = ?3').bind(row.cid, row.person, now),
    db.prepare('DELETE FROM tokens WHERE t = ?1').bind(th)
  ];
  if (row.news && row.mail) q.push(db.prepare('INSERT INTO news (person, mail, ts) VALUES (?1, ?2, ?3) ON CONFLICT (person) DO UPDATE SET mail = ?2, ts = ?3').bind(row.person, row.mail, now));
  await db.batch(q); MEM = null;
  return go('participation-validee');
}

async function forgetPerson(env, person) {
  const db = env.DB;
  await db.batch([
    db.prepare('DELETE FROM notes WHERE cid IN (SELECT cid FROM links WHERE person = ?1)').bind(person),
    db.prepare('DELETE FROM tops WHERE cid IN (SELECT cid FROM links WHERE person = ?1)').bind(person),
    db.prepare('DELETE FROM links WHERE person = ?1').bind(person),
    db.prepare('DELETE FROM news WHERE person = ?1').bind(person),
    db.prepare('DELETE FROM later WHERE person = ?1').bind(person),
    db.prepare('DELETE FROM people WHERE id = ?1').bind(person)
  ]);
  await rebuild(env);
}

// Ce navigateur appartient-il à une participation validée ? Modifier son profil, ou tout supprimer, depuis ce navigateur.
async function me(req, env, act) {
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  const c = String(b.c || ''); if (!/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  const [cid] = await who(req, c), db = env.DB;
  const l = await db.prepare('SELECT l.person, p.prof, p.news, p.updated FROM links l JOIN people p ON p.id = l.person WHERE l.cid = ?1').bind(cid).first();
  if (!l) return json(req, env, { v: false });
  if (act === 'forget') { await forgetPerson(env, l.person); return json(req, env, { v: false, gone: true }); }
  if (act === 'profile') {
    const p = profIn(b.p);
    await db.prepare('UPDATE people SET prof = ?2, pf = ?3, updated = ?4 WHERE id = ?1').bind(l.person, JSON.stringify(p), R2PF[p.r] || '', Date.now()).run();
    if (!b.news) await db.batch([db.prepare('UPDATE people SET news = 0 WHERE id = ?1').bind(l.person), db.prepare('DELETE FROM news WHERE person = ?1').bind(l.person)]);
    MEM = null; return json(req, env, { v: true, p, news: !!b.news && !!l.news });
  }
  return json(req, env, { v: true, p: JSON.parse(l.prof || '{}'), news: !!l.news });
}

async function validated(env) {
  const rs = await env.DB.prepare(`WITH v AS (SELECT l.person, p.prof, n.pid, n.n, ROW_NUMBER() OVER (PARTITION BY l.person, n.pid ORDER BY n.ts DESC) AS rk
      FROM notes n JOIN links l ON l.cid = n.cid JOIN people p ON p.id = l.person)
    SELECT pid, n, json_extract(prof, '$.r') AS role, COUNT(*) AS k FROM v WHERE rk = 1 GROUP BY pid, n, role`).all();
  const rv = {}, byRole = {};
  for (const x of rs.results) {
    if (!(x.n >= 1 && x.n <= 10)) continue;
    (rv[x.pid] = rv[x.pid] || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])[x.n - 1] += x.k;
    if (x.role) { const o = byRole[x.role] = byRole[x.role] || {}; (o[x.pid] = o[x.pid] || [0, 0, 0, 0, 0, 0, 0, 0, 0, 0])[x.n - 1] += x.k; }
  }
  const uvr = await env.DB.prepare("SELECT COUNT(*) AS n, json_extract(prof, '$.r') AS role FROM people WHERE EXISTS (SELECT 1 FROM links l JOIN notes n ON n.cid = l.cid WHERE l.person = people.id) GROUP BY role").all();
  let uv = 0; const big = {};
  for (const x of uvr.results) { uv += x.n; if (x.role && x.n >= MIN_GROUP) big[x.role] = x.n; }
  const rp = {}; for (const r of Object.keys(big)) rp[r] = { n: big[r], r: byRole[r] || {} };
  return { rv, uv, rp };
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

// Un commentaire sur une proposition. Texte vide : le commentaire de ce navigateur est retiré de la base.
async function comment(req, env, ctx) {
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  if (b.w) return json(req, env, { ok: true });   // champ piège rempli : un robot
  const id = String(b.id || ''), x = clean(b.x, 600), c = String(b.c || ''), pf = PF[b.pf] ? b.pf : '', n = Number.isInteger(b.n) && b.n >= 0 && b.n <= 10 ? b.n : 0;
  if (!validPid(id, env) || !/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  const [cid, net] = await who(req, c), db = env.DB, now = Date.now();
  if (!x) { await db.prepare('DELETE FROM comments WHERE pid = ?1 AND cid = ?2').bind(id, cid).run(); return json(req, env, { ok: true, x: '' }); }
  if (b.ok !== true) return json(req, env, { error: 'consent' }, 400);
  if (x.length < 3) return json(req, env, { error: 'bad_request' }, 400);
  const k = await db.prepare('SELECT COUNT(*) AS n FROM comments WHERE net = ?1').bind(net).first();
  if (k.n >= CM_NET_CAP) return json(req, env, { error: 'limit' }, 429);
  await db.prepare('INSERT INTO comments (pid, cid, x, n, pf, net, ts) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7) ON CONFLICT (pid, cid) DO UPDATE SET x = ?3, n = ?4, pf = ?5, ts = ?7, sent = 0').bind(id, cid, x, n, pf, net, now).run();
  const row = await db.prepare('SELECT id, pid, x, n, pf, ts FROM comments WHERE pid = ?1 AND cid = ?2').bind(id, cid).first();
  if (row) ctx.waitUntil(cmNotion(env, row).catch(() => false));
  return json(req, env, { ok: true, x });
}

async function cmNotion(env, row) {
  if (!env.NOTION_TOKEN || !env.NOTION_CM_DB) return false;
  const txt = s => [{ type: 'text', text: { content: s } }];
  const p = IX.props[row.pid];
  const props = {
    'Comment': { title: txt(row.x) },
    'Proposal': { rich_text: txt(p ? p.h : row.pid) },
    'Site id': { rich_text: txt(row.pid) },
    'Note': { number: row.n || 0 },
    'Profile': { select: { name: PF[row.pf] || 'Not given' } },
    'Received': { date: { start: new Date(row.ts).toISOString() } },
    'Status': { select: { name: 'To read' } }
  };
  const r = await fetch('https://api.notion.com/v1/pages', { method: 'POST',
    headers: { 'authorization': 'Bearer ' + env.NOTION_TOKEN, 'notion-version': '2022-06-28', 'content-type': 'application/json' },
    body: JSON.stringify({ parent: { database_id: env.NOTION_CM_DB }, properties: props }) });
  if (!r.ok) return false;
  await env.DB.prepare('UPDATE comments SET sent = 1 WHERE id = ?1 AND ts = ?2').bind(row.id, row.ts).run();
  return true;
}

// La priorité n° 1 d'un visiteur. Une seule par navigateur : un nouveau choix remplace le précédent, un identifiant vide le retire.
async function top(req, env) {
  const b = await body(req); if (!b) return json(req, env, { error: 'bad_request' }, 400);
  const id = String(b.id || ''), pf = PF[b.pf] ? b.pf : '', c = String(b.c || '');
  if ((id && (!/^p-/.test(id) || !validPid(id, env))) || !/^[a-f0-9]{16,64}$/.test(c)) return json(req, env, { error: 'bad_request' }, 400);
  const [cid, net] = await who(req, c), db = env.DB;
  if (!id) { await db.prepare('DELETE FROM tops WHERE cid = ?1').bind(cid).run(); return json(req, env, { ok: true, id: '' }); }
  const cur = await db.prepare('SELECT pid FROM tops WHERE cid = ?1').bind(cid).first();
  if (!cur) { const k = await db.prepare('SELECT COUNT(*) AS n FROM tops WHERE net = ?1').bind(net).first(); if (k.n >= TOP_NET_CAP) return json(req, env, { error: 'limit' }, 429); }
  await db.prepare('INSERT INTO tops (cid, pid, pf, net, ts) VALUES (?1, ?2, ?3, ?4, ?5) ON CONFLICT (cid) DO UPDATE SET pid = ?2, pf = ?3, ts = ?5').bind(cid, id, pf, net, Date.now()).run();
  return json(req, env, { ok: true, id });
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
      if (req.method === 'GET' && url.pathname === '/v1/confirm') { await ready(env); return await confirm(req, env); }
      if (req.method === 'GET' && url.pathname === '/v1/stop') { await ready(env); return await stopLater(req, env); }
      if (req.method === 'POST' && (url.pathname === '/v1/later' || url.pathname === '/v1/resume')) {
        if (!allowed(req, env)) return json(req, env, { error: 'origin' }, 403);
        await ready(env);
        return url.pathname === '/v1/later' ? await later(req, env) : await resume(req, env);
      }
      if (req.method === 'POST' && ['/v1/claim', '/v1/unclaim', '/v1/me', '/v1/profile', '/v1/forget'].includes(url.pathname)) {
        if (!allowed(req, env)) return json(req, env, { error: 'origin' }, 403);
        await ready(env);
        const p = url.pathname;
        return p === '/v1/claim' ? await claim(req, env, 'v') : p === '/v1/unclaim' ? await claim(req, env, 'x') : await me(req, env, p === '/v1/me' ? '' : p.slice(4));
      }
      if (req.method === 'POST' && (url.pathname === '/v1/vote' || url.pathname === '/v1/rate' || url.pathname === '/v1/suggest' || url.pathname === '/v1/ask' || url.pathname === '/v1/comment' || url.pathname === '/v1/top')) {
        if (!allowed(req, env)) return json(req, env, { error: 'origin' }, 403);
        await ready(env);
        return url.pathname === '/v1/vote' ? await vote(req, env) : url.pathname === '/v1/rate' ? await rate(req, env) : url.pathname === '/v1/ask' ? await ask(req, env) : url.pathname === '/v1/comment' ? await comment(req, env, ctx) : url.pathname === '/v1/top' ? await top(req, env) : await suggest(req, env, ctx);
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
    const cs = await env.DB.prepare('SELECT id, pid, x, n, pf, ts FROM comments WHERE sent = 0 AND ts < ?1 ORDER BY id LIMIT 20').bind(Date.now() - 60000).all();
    for (const row of cs.results) { try { await cmNotion(env, row); } catch (e) {} }
    if (new Date(event && event.scheduledTime || Date.now()).getUTCHours() === 3 || (event && event.cron === 'rebuild')) await rebuild(env);
    await env.DB.prepare('DELETE FROM ask WHERE day < ?1').bind(new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10)).run();   // compteurs de l'assistant : une semaine, pas plus
    await env.DB.prepare('DELETE FROM tokens WHERE exp < ?1').bind(Date.now()).run();   // liens non utilisés : 48 heures
    await laterRun(env);
    const keep = Date.parse(env.KEEP_UNTIL || '2027-06-30T23:59:59Z');   // fin de conservation annoncée sur le site
    if (Date.now() > keep) { await env.DB.batch(['DELETE FROM news', 'DELETE FROM links', 'DELETE FROM people', 'DELETE FROM tokens', 'DELETE FROM later', 'DELETE FROM comments'].map(s => env.DB.prepare(s))); MEM = null; }
  }
};
