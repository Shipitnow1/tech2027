#!/usr/bin/env python3
"""Build en/index.html from the French index.html. Usage: python3 tools/build_en.py index.html en/index.html"""
import re, json, sys, os, zlib
HERE = os.path.dirname(os.path.abspath(__file__))
L = lambda n: json.load(open(os.path.join(HERE, 'en', n), encoding='utf-8'))
THTML, TATTR, TJS, TDATA = L('t_html.json'), L('t_attr.json'), L('t_js.json'), L('t_data.json')
EXTRA = L('t_extra.json') if os.path.exists(os.path.join(HERE, 'en', 't_extra.json')) else {}
TDATA.update(EXTRA.get('data', {}))
# Version 52 (propositions, priorités, comparaisons, lettre) : textes exacts, français -> anglais.
V52 = L('t_v52.json')
TDATA.update(V52['data'])
MON = ['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre']
MEN = ['January','February','March','April','May','June','July','August','September','October','November','December']
def fdate(s):
    s = re.sub(r'\b1er\b', '1', s)
    for f, e in zip(MON, MEN): s = re.sub(r'\b' + f + r'\b', e, s)
    return s.replace('consulté le ', 'accessed ')

src = open(sys.argv[1], encoding='utf-8').read()
m = re.search(r'(<script type="application/json" id="data">)(.*?)(</script>)', src, re.S)
D = json.loads(m.group(2))
missing = []
for x in D['measures']:
    ok = x.get('xe') and x.get('xk') == format(zlib.crc32(x['x'].encode('utf-8')), '08x')
    e = x['xe'] if ok else None
    x['xf'] = x['x']
    x.pop('xe', None); x.pop('xk', None)
    if e: x['x'] = e
    else: missing.append(x['id']); x['x'] = x['x'] + ' (French original)'
    for a in x.get('at', []):
        a['l'] = re.sub(r'^Voir le passage, à ', 'See the passage, at ', a['l'])
        a['l'] = re.sub(r'^Redit au débat IA de BFMTV', "Said again in BFMTV's AI debate", a['l']).replace(', à ', ', at ').replace('« deux ou trois ans »', '"two or three years"')
def srcd(s):
    for f, e in (('mis à jour le ', 'updated '), ('modifié le ', 'amended '), ('(non daté)', '(undated)'), ('non daté', 'undated')): s = s.replace(f, e)
    return fdate(s)
for k, s in D['sources'].items():
    s['d'] = srcd(s['d'])
    s['l'] = re.sub(r'\bn° ?(\d)', r'no. \1', s['l'])
def tr(o):
    if isinstance(o, dict): return {k: (v if (k in ('u', 'id', 'k', 'c', 'col', 'logo', 'email', 's', 'cs', 'pour', 'contre', 'o', 't', 'a') and not isinstance(v, (list, dict))) or k in ('cs', 'pour', 'contre') else tr(v)) for k, v in o.items()}
    if isinstance(o, list): return [tr(v) for v in o]
    if isinstance(o, str): return TDATA.get(o, o)
    return o
for key in ('themes', 'facts', 'pcr', 'votes', 'orgs', 'cross'): D[key] = tr(D[key])
for th in D['themes']: th['c'] = TDATA.get(th.get('c', ''), th.get('c', ''))
for f in D.get('figs', []):
    f['h'] = TDATA.get(f['h'], f['h']); f['n'] = TDATA.get(f['n'], f['n'])
    for p in f['pts']:
        p['m'] = re.sub(r'(\d+) Md€', r'€\1bn', p['m'])
        p['l'] = TDATA.get(p['l'], p['l']) if p.get('l') else '€' + str(p['v']).replace('.0', '') + 'bn'
        if p.get('x'): p['x'] = TDATA.get(p['x'], p['x'])
    for n in f.get('none', []): n['x'] = TDATA.get(n['x'], n['x'])
    f['u'] = ''
for v in D['votes'].get('own', []):
    if v.get('p') in ('Pour', 'Contre', 'Abstention'): v['p'] = {'Pour': 'For', 'Contre': 'Against', 'Abstention': 'Abstention'}[v['p']]
for v in D['votes'].get('list', []):
    for k2, pv in list((v.get('p') or {}).items()): v['p'][k2] = {'pour': 'for', 'contre': 'against', 'abstention': 'abstention'}.get(pv, pv)
# "Et ailleurs ?" : faits officiels par pays et modèles cités. Chaque fait porte xe et xk, comme une ligne.
if D.get('abroad'):
    AB = D['abroad']
    def abx(o, tag):
        ok = o.get('xe') and o.get('xk') == format(zlib.crc32(o['x'].encode('utf-8')), '08x')
        e = o['xe'] if ok else None
        o.pop('xe', None); o.pop('xk', None)
        if e: o['x'] = e
        elif o['x'] in TDATA: o['x'] = TDATA[o['x']]
        else: missing.append('abroad:' + tag); o['x'] = o['x'] + ' (French original)'
    def abd(s):
        for f, e in (('déposé le ', 'filed '), ('vérifié le ', 'verified '), ('chiffres de ', 'figures from '), ('publié le ', 'published '), ('mis à jour le ', 'updated '), ('état du ', 'as of ')): s = s.replace(f, e)
        return fdate(s)
    def absrc(lst):
        for s in lst or []:
            s['l'] = TDATA.get(s['l'], re.sub(r'« (.+?) »', r'"\1"', s['l']))
            s['d'] = abd(s['d'])
    AB['rule'] = TDATA.get(AB['rule'], AB['rule'])
    for mo in AB.get('models', []):
        mo['n'] = TDATA.get(mo['n'], mo['n']); mo['w'] = TDATA.get(mo['w'], mo['w'])
        abx(mo, mo['k']); absrc(mo.get('s'))
    for qk, lst in AB.get('q', {}).items():
        for e in lst:
            fr = e['c']; e['c'] = TDATA.get(fr, fr)
            if e.get('n'): e['n'] = TDATA.get(e['n'], e['n'])
            if e.get('x'): abx(e, qk + ':' + fr)
            absrc(e.get('s'))
# Propositions des visiteurs : chacune porte xe et xk, comme une ligne.
for it in D.get('community') or []:
    ok = it.get('xe') and it.get('xk') == format(zlib.crc32(it['x'].encode('utf-8')), '08x')
    e = it['xe'] if ok else None
    it.pop('xe', None); it.pop('xk', None)
    if e: it['x'] = e
    else: missing.append('community:' + str(it.get('id'))); it['x'] = it['x'] + ' (French original)'
# Tout ce qui est venu avec la version 52 : chaque texte est traduit par son texte exact ; sans traduction, il reste en français et il est signalé.
CTRY = V52.get('c', {})
def lab(t):
    if t in TDATA: return TDATA[t]
    t = re.sub(r'« ?(.+?) ?»', r'"\1"', t)
    return fdate(re.sub(r'\bn° ?(\d)', r'no. \1', t))
VRE = re.compile(r'^(Adopté|Rejeté) : (\d+) pour, (\d+) contre, (\d+) abstentions?\.$')
def pat(o):
    m = VRE.match(o)
    if m: return ('Adopted' if m.group(1) == 'Adopté' else 'Rejected') + ': ' + m.group(2) + ' for, ' + m.group(3) + ' against, ' + m.group(4) + ' abstention' + ('' if m.group(4) == '1' else 's') + '.'
    if re.fullmatch(r'[\d,]+ %', o): return o.replace(',', '.').replace(' %', '%')
    if re.fullmatch(r'[\d,]+ à \d+ %', o): return o.replace(',', '.').replace(' à ', ' to ').replace(' %', '%')
    return o
def dt(s):
    for f, e in (('lu le ', 'read '), ('consulté le ', 'accessed '), ('déposé le ', 'filed '), ('vérifié le ', 'verified '), ('publié le ', 'published '), ('mis à jour le ', 'updated '), ('modifié le ', 'amended '), ('état du ', 'as of ')): s = s.replace(f, e)
    return fdate(s)
ENV = set(TDATA.values())
FRW = re.compile(r"[éèêàçùûîôœ]|\b(?:le|la|les|des|une|du|et|pour|sur|dans|est|sont|avec|sans|qui|que|au|aux)\b")
def v52(o, path=''):
    if isinstance(o, dict):
        r = {}
        for k, v in o.items():
            if isinstance(v, str):
                if k in ('u', 'id', 'k', 'hx', 'col', 'logo', 'topic', 'sub') and not (k == 'sub' and v in TDATA): r[k] = v
                elif k == 'l': r[k] = lab(v)
                elif k == 'd' and 'u' in o: r[k] = TDATA.get(v, dt(v))
                elif k == 'c' and path.startswith(('insp', 'abroad')): r[k] = CTRY.get(v, TDATA.get(v, v))
                else:
                    r[k] = TDATA.get(v, pat(v))
                    if r[k] == v and v not in ENV and ' ' in v and FRW.search(v): missing.append(path + '.' + k + ':' + v[:40])
            else: r[k] = v52(v, path + '.' + k)
        return r
    if isinstance(o, list): return [v52(v, path) for v in o]
    if isinstance(o, str):
        e = TDATA.get(o, pat(o))
        if e == o and o not in ENV and ' ' in o and FRW.search(o): missing.append(path + ':' + o[:40])
        return e
    return o
for key in ('props', 'gloss', 'insp', 'gv', 'topics', 'voices', 'weeks', 'log', 'orgs', 'votes'):
    if key in D: D[key] = v52(D[key], key)
AT = {k: v52(v, 'abroad') for k, v in D.get('abroad', {}).items() if k not in ('models', 'q', 'rule')}
if D.get('abroad'):
    D['abroad'].update(AT); D['abroad']['q'] = v52(D['abroad']['q'], 'abroad.q')
# Noms des sources (institutions, types de documents) : traduits hors guillemets, un titre cité garde sa langue.
TSRC = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'en', 't_src.json'), encoding='utf8'))
def srcl(x):
    keep = []
    for f, e in TSRC:
        if '"' in f: x = x.replace(f, e)
    x = re.sub(r'"[^"]*"|«[^»]*»', lambda m: keep.append(m.group(0)) or '\x00%d\x00' % (len(keep) - 1), x)
    for f, e in TSRC: x = x.replace(f, e)
    return re.sub('\x00(\\d+)\x00', lambda m: keep[int(m.group(1))], x)
def srcw(o):
    if isinstance(o, dict):
        for k, v in o.items():
            if k == 'l' and isinstance(v, str): o[k] = srcl(v)
            else: srcw(v)
    elif isinstance(o, list):
        for v in o: srcw(v)
srcw(D)
data = json.dumps(D, ensure_ascii=False).replace('</', '<\\/')

t = src[:m.start(2)] + '__DATA__' + src[m.end(2):]
def jsrep(js, T):
    # Remplace chaque chaîne entre apostrophes qui a sa traduction, sans toucher aux commentaires ni aux expressions régulières.
    out = []; i = 0; n = len(js); last = 0
    while i < n:
        c = js[i]
        if js.startswith('/*', i): i = js.index('*/', i) + 2; continue
        if js.startswith('//', i) and js[i - 1] in ' \n;{}':
            i = js.find('\n', i)
            if i < 0: break
            continue
        if c in '"\'`':
            j = i + 1
            while js[j] != c: j += 2 if js[j] == '\\' else 1
            if c == "'" and js[i + 1:j] in T: out.append(js[last:i + 1] + T[js[i + 1:j]]); last = j
            i = j + 1; continue
        if c == '/' and re.search(r'[(,=:\[!&|?{};\n+]\s*$|return\s*$', js[max(0, i - 12):i]):
            j = i + 1; cl = False
            while (js[j] != '/' or cl) and js[j] != '\n':
                if js[j] == '\\': j += 1
                elif js[j] == '[': cl = True
                elif js[j] == ']': cl = False
                j += 1
            i = j + 1; continue
        i += 1
    return ''.join(out) + js[last:]
TALL = {fr: en.replace("\\'", "'").replace("'", "\\'") for fr, en in TJS.items()}
TALL.update({fr.replace("\\'", "'").replace("'", "\\'"): en for fr, en in list(TALL.items())})
TALL.update(V52['js'])
THTML.update(V52['html']); TATTR.update(V52['attr'])
# split code and markup
parts = re.split(r'(<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>)', t, flags=re.S)
out = []
for p in parts:
    if p.startswith('<style'): out.append(p); continue
    if p.startswith('<script'):
        if 'application/json' in p[:80]: out.append(p); continue
        for a, b in V52['code'] + EXTRA.get('code', []): p = p.replace(a, b)
        p = jsrep(p, TALL)
        out.append(p); continue
    for fr, en in sorted(THTML.items(), key=lambda kv: -len(kv[0])):
        p = re.sub(r'>(\s*)' + re.escape(fr) + r'(\s*)<', lambda mm: '>' + mm.group(1) + en + mm.group(2) + '<', p)
    for fr, en in TATTR.items(): p = p.replace('="' + fr + '"', '="' + en.replace('"', '&quot;') + '"')
    for a, b in EXTRA.get('markup', []): p = p.replace(a, b)
    out.append(p)
t = ''.join(out)
t = re.sub(r'<html lang="fr"', '<html lang="en"', t, count=1).replace('content="fr_FR"', 'content="en_GB"')
t = t.replace('<link rel="canonical" href="https://tech2027.fr/">', '<link rel="canonical" href="https://tech2027.fr/en/">')
t = t.replace('<a class="lang" href="/en/" hreflang="en" lang="en" title="English version">EN</a>', '<a class="lang" href="/" hreflang="fr" lang="fr" title="Version française">FR</a>')
t = re.sub(r'(["\'(])(img|fonts|video)/', r'\1../\2/', t)
t = t.replace('__DATA__', data)
os.makedirs(os.path.dirname(os.path.abspath(sys.argv[2])), exist_ok=True)
open(sys.argv[2], 'w', encoding='utf-8').write(t)
t = t.replace('<a href="/en/" hreflang="en" lang="en">English version</a>', '<a href="/" hreflang="fr" lang="fr">Version française</a>')
open(sys.argv[2], 'w', encoding='utf-8').write(t)
print('built', sys.argv[2], 'untranslated lines:', len(missing), ' '.join(missing))
