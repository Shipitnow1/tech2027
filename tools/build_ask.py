# Fabrique worker/src/ask-data.js : les données du site réduites à ce que l'assistant a le droit de lire.
# Usage : python3 tools/build_ask.py <index.html du site> <sortie.json>
import re, json, sys
src, dst = sys.argv[1], sys.argv[2]
s = open(src, encoding='utf-8').read()
d = json.loads(re.search(r'<script type="application/json" id="data">(.*?)</script>', s, re.S).group(1))
ITEM = {}
for o in d['orgs']:
    for p in o['parts']:
        for it in p['items']:
            ITEM[it['id']] = (it, o)
SUB = {x['k']: x for x in d.get('cross', [])}
def who(p):
    out = []
    for c in p['o']:
        n = ITEM[c['id']][1]['n']
        if n not in out: out.append(n)
    return ' · '.join(out)
props = []
for p in d.get('props', []):
    tx = []
    for c in p['o']:
        it, o = ITEM[c['id']]
        tx.append(o['n'] + ' écrit : ' + (' '.join(c['m']) if c.get('m') else (c.get('px') or it.get('x') or it['h'])))
    enj = [("Chiffre avancé par l'organisation, non vérifié par le site : " if e.get('by') else 'Repère de source officielle : ') + e['x'] for e in p.get('enj', [])]
    props.append({'id': p['id'], 't': p['t'], 'h': p['h'], 'who': who(p), 'sub': p.get('sub', ''), 'ab': p.get('ab', ''), 'obj': (p.get('sum', '') + ' ' + p.get('obj', '')).strip(), 'tx': tx, 'enj': enj})
pcr = {x['k']: x['h'] for x in d.get('pcr', [])}
ab = d.get('abroad', {})
from urllib.parse import urlparse
from collections import Counter
_h = Counter()
for m in d['measures']:
    if m.get('lv', 'A') == 'A':
        for k in m.get('s', []):
            u = (d['sources'].get(k) or {}).get('u', '')
            h = (urlparse(u).hostname or '').lower()
            if h and h != 'youtu.be': _h['.'.join(h.split('.')[-2:])] += 1
DOM = [h for h, n in _h.items() if n >= 2]
out = {
  'v': d.get('verified', ''),
  'th': {t['k']: t['n'] for t in d['themes']},
  'cands': [{'k': c['k'], 'n': c['n']} for c in d['candidates']],
  'props': props,
  'lines': [{'id': m['id'], 'c': m['c'], 't': m['t'], 'x': m['x']} for m in d['measures'] if m.get('id')],
  'subs': [{'k': x['k'], 'h': x['h'], 'ids': [e['id'] for e in x['c'] if e.get('id')]} for x in d.get('cross', [])],
  'abroad': [{'k': k, 'h': pcr.get(k, k), 'f': [f['c'] + ' : ' + (f.get('x') or f.get('n') or '') for f in v]} for k, v in ab.get('q', {}).items()],
  'models': [m['n'] + ' (' + m['w'] + ') : ' + m['x'] for m in ab.get('models', [])],
  # Sites des candidats, pour la recherche en ligne de l'assistant : les domaines qui portent au moins deux lignes « Source du candidat ».
  'dom': sorted(DOM),
}
open(dst, 'w', encoding='utf-8').write('// Fichier fabriqué par tools/build_ask.py à partir des données du site. Ne pas modifier à la main.\nexport default ' + json.dumps(out, ensure_ascii=False, separators=(',', ':')) + ';\n')
print('ask-data', len(json.dumps(out, ensure_ascii=False)), 'caractères |', len(props), 'propositions |', len(out['lines']), 'lignes |', len(out['abroad']), 'blocs autres pays')
