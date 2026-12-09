#!/usr/bin/env python3
"""Build en/index.html from the French index.html. Usage: python3 tools/build_en.py index.html en/index.html"""
import re, json, sys, os, zlib
HERE = os.path.dirname(os.path.abspath(__file__))
L = lambda n: json.load(open(os.path.join(HERE, 'en', n), encoding='utf-8'))
THTML, TATTR, TJS, TDATA = L('t_html.json'), L('t_attr.json'), L('t_js.json'), L('t_data.json')
EXTRA = L('t_extra.json') if os.path.exists(os.path.join(HERE, 'en', 't_extra.json')) else {}
TDATA.update(EXTRA.get('data', {}))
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
for k, s in D['sources'].items(): s['d'] = fdate(s['d'])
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
data = json.dumps(D, ensure_ascii=False).replace('</', '<\\/')

t = src[:m.start(2)] + '__DATA__' + src[m.end(2):]
# split code and markup
parts = re.split(r'(<script\b[^>]*>.*?</script>|<style\b[^>]*>.*?</style>)', t, flags=re.S)
out = []
for p in parts:
    if p.startswith('<style'): out.append(p); continue
    if p.startswith('<script'):
        if 'application/json' in p[:80]: out.append(p); continue
        for a, b in EXTRA.get('code', []): p = p.replace(a, b)
        for fr, en in sorted(TJS.items(), key=lambda kv: -len(kv[0])):
            p = p.replace("'" + fr + "'", "'" + en.replace("\\'", "'").replace("'", "\\'") + "'")
        out.append(p); continue
    for fr, en in sorted(THTML.items(), key=lambda kv: -len(kv[0])):
        p = re.sub(r'>(\s*)' + re.escape(fr) + r'(\s*)<', lambda mm: '>' + mm.group(1) + en + mm.group(2) + '<', p)
    for fr, en in TATTR.items(): p = p.replace('="' + fr + '"', '="' + en.replace('"', '&quot;') + '"')
    for a, b in EXTRA.get('markup', []): p = p.replace(a, b)
    out.append(p)
t = ''.join(out)
t = re.sub(r'<html lang="fr"', '<html lang="en"', t, count=1)
t = t.replace('<link rel="canonical" href="https://tech2027.fr/">', '<link rel="canonical" href="https://tech2027.fr/en/">')
t = t.replace('<a class="lang" href="/en/" hreflang="en" lang="en" title="English version">EN</a>', '<a class="lang" href="/" hreflang="fr" lang="fr" title="Version française">FR</a>')
t = re.sub(r'(["\'(])(img|fonts)/', r'\1../\2/', t)
t = t.replace('__DATA__', data)
os.makedirs(os.path.dirname(os.path.abspath(sys.argv[2])), exist_ok=True)
open(sys.argv[2], 'w', encoding='utf-8').write(t)
print('built', sys.argv[2], 'untranslated lines:', len(missing), ' '.join(missing))
