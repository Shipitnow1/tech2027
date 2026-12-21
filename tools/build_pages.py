#!/usr/bin/env python3
"""Build one page per view and per candidate (/attal/, /votes/, /en/attal/...), the sitemap and the CSV of the lines.
Usage, from the repository root: python3 tools/build_pages.py"""
import re, json, os, unicodedata, csv, io, datetime
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
def slug(s): return re.sub(r'[^a-z0-9]+', '-', unicodedata.normalize('NFD', s).encode('ascii', 'ignore').decode().lower()).strip('-')
def data(html): return json.loads(re.search(r'<script type="application/json" id="data">(.*?)</script>', html, re.S).group(1))
SITE = 'https://tech2027.fr'
fr = open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read()
en_path = os.path.join(ROOT, 'en', 'index.html')
en = open(en_path, encoding='utf-8').read() if os.path.exists(en_path) else None
D = data(fr)
for c in D['candidates']: c['s'] = ' '.join(c['n'].split(' ')[1:])
cands = [(slug(c['s']), c) for c in D['candidates']]
PAGES = [('explorer', 'explorer', ("Explorer les mesures", "Toutes les mesures des sept candidats, à filtrer par profil, sujet, candidat ou type de source, chacune avec sa source."),
                            ("Explore the measures", "All the measures of the seven candidates, to filter by profile, topic, candidate or source type, each with its source.")),
         ('comparer', 'comparer', ("Comparer les candidats", "Les mesures des candidats côte à côte, sujet par sujet, telles qu'ils les ont écrites ou dites."),
                            ("Compare the candidates", "The candidates' measures side by side, topic by topic, as they wrote or said them.")),
         ('votes', 'votes', ("Ce que leurs groupes ont voté", "Les votes, à l'Assemblée nationale et dans leur propre assemblée, des groupes des sept candidats sur la fiscalité, la recherche et l'innovation."),
                            ("What their groups voted", "How the seven candidates' groups voted on tax, research and innovation, in the National Assembly and in their own assembly.")),
         ('ecosysteme', 'ecosysteme', ("Ce que demande l'écosystème tech", "Les propositions de France Digitale, France Invest, Numeum et CroissancePlus, et ce qu'en disent les sept candidats."),
                            ("What the tech ecosystem asks for", "The proposals of France Digitale, France Invest, Numeum and CroissancePlus, and what the seven candidates say about them.")),
         ('methode', 'methode', ("Méthode", "Ce qui entre sur le site, comment il est tenu à jour, ce qu'il ne fait pas, et comment corriger une erreur."),
                            ("Method", "What gets on the site, how it is kept up to date, what it does not do, and how to correct an error."))]
for sl, c in cands:
    PAGES.append((sl, 'fiche-' + sl, (c['n'] + " : ses mesures pour la tech", "Les mesures de " + c['n'] + " (" + c['p'] + ") pour les startups, leurs salariés et les investisseurs, chacune reliée à sa source."),
                                    (c['n'] + "'s measures for tech", c['n'] + "'s measures (" + c['p'] + ") for startups, their employees and investors, each linked to its source.")))
def page(html, lang, sl, h, title, desc, img=None):
    base = '/' if lang == 'fr' else '/en/'
    url = SITE + base + sl + '/'
    full = title + ' · ' + ('Présidentielle Tech 2027' if lang == 'fr' else 'Presidential Tech 2027')
    t = re.sub(r'<title>.*?</title>', '<title>' + full + '</title>', html, count=1, flags=re.S)
    t = re.sub(r'(<meta name="description" content=")[^"]*', lambda m: m.group(1) + desc.replace('"', '&quot;'), t, count=1)
    t = re.sub(r'(<meta property="og:title" content=")[^"]*', lambda m: m.group(1) + full.replace('"', '&quot;'), t, count=1)
    t = re.sub(r'(<meta property="og:description" content=")[^"]*', lambda m: m.group(1) + desc.replace('"', '&quot;'), t, count=1)
    t = re.sub(r'(<meta property="og:url" content=")[^"]*', lambda m: m.group(1) + url, t, count=1)
    if img and os.path.exists(os.path.join(ROOT, 'img', img)): t = re.sub(r'(<meta property="og:image" content=")[^"]*', lambda m: m.group(1) + SITE + '/img/' + img, t, count=1); t = re.sub(r'(<meta property="og:image:alt" content=")[^"]*', lambda m: m.group(1) + full.replace('"', '&quot;'), t, count=1)
    t = re.sub(r'<link rel="canonical" href="[^"]*">', '<link rel="canonical" href="' + url + '">', t, count=1)
    t = re.sub(r'<link rel="alternate" hreflang="fr" href="[^"]*">', '<link rel="alternate" hreflang="fr" href="' + SITE + '/' + sl + '/">', t, count=1)
    t = re.sub(r'<link rel="alternate" hreflang="en" href="[^"]*">', '<link rel="alternate" hreflang="en" href="' + SITE + '/en/' + sl + '/">', t, count=1)
    t = t.replace('class="lang" href="/en/"', 'class="lang" href="/en/' + sl + '/"').replace('class="lang" href="/"', 'class="lang" href="/' + sl + '/"')
    t = re.sub(r'(["\'(])(\.\./)?(img|fonts|video)/', lambda m: m.group(1) + ('../../' if lang == 'en' else '../') + m.group(3) + '/', t)
    t = t.replace('<script>', '<script>window.__H = ' + json.dumps(h) + ';</script>\n<script>', 1)
    d = os.path.join(ROOT, sl) if lang == 'fr' else os.path.join(ROOT, 'en', sl)
    os.makedirs(d, exist_ok=True)
    open(os.path.join(d, 'index.html'), 'w', encoding='utf-8').write(t)
    return url
urls = [SITE + '/'] + ([SITE + '/en/'] if en else [])
for sl, h, f, e in PAGES:
    fi = ('og-' + sl + '.png') if h.startswith('fiche-') else None
    urls.append(page(fr, 'fr', sl, h, *f, img=fi))
    if en: urls.append(page(en, 'en', sl, h, *e, img=(('og-en-' + sl + '.png') if fi else None)))
today = datetime.date.today().isoformat()
open(os.path.join(ROOT, 'sitemap.xml'), 'w', encoding='utf-8').write('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + ''.join('  <url><loc>' + u + '</loc><lastmod>' + today + '</lastmod></url>\n' for u in urls) + '</urlset>\n')
TH = {t['k']: t['n'] for t in D['themes']}
LV = {'A': 'Source du candidat', 'D': 'Dit en débat', 'B': 'Rapporté par la presse'}
CN = {c['k']: c['n'] for c in D['candidates']}
buf = io.StringIO(); w = csv.writer(buf, delimiter=';', lineterminator='\n')
w.writerow(['id', 'candidat', 'sujet', 'etiquette', 'texte', 'texte_en', 'sources', 'adresses_des_sources', 'dates_des_sources'])
for m in D['measures']:
    ss = [D['sources'][k] for k in m['s'] if k in D['sources']]
    w.writerow([m['id'], CN.get(m['c'], m['c']), TH.get(m['t'], m['t']), LV.get(m['lv'], m['lv']), m['x'], m.get('xe', ''), ' | '.join(s['l'] for s in ss), ' | '.join(s['u'] for s in ss), ' | '.join(s['d'] for s in ss)])
os.makedirs(os.path.join(ROOT, 'donnees'), exist_ok=True)
open(os.path.join(ROOT, 'donnees', 'mesures.csv'), 'w', encoding='utf-8-sig').write(buf.getvalue())
print('pages', len(PAGES) * (2 if en else 1), 'urls', len(urls), 'lines', len(D['measures']))
