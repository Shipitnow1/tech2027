#!/usr/bin/env python3
"""Draw the link-preview images (img/og.png, img/og-en.png, img/og-<slug>.png, img/og-en-<slug>.png) from index.html.
Needs Playwright and Chrome. Run locally, from the repository root: python3 tools/make_og.py"""
import re, json, os, sys, unicodedata, asyncio
from playwright.async_api import async_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
D = json.loads(re.search(r'<script type="application/json" id="data">(.*?)</script>', open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read(), re.S).group(1))
def slug(s): return re.sub(r'[^a-z0-9]+', '-', unicodedata.normalize('NFD', s).encode('ascii', 'ignore').decode().lower()).strip('-')
FONTS = ''.join("@font-face{font-family:'%s';font-weight:%d;src:url(file://%s/fonts/%s-latin-%d-normal.woff2)}" % (f, w, ROOT, s, w) for f, s, ws in [('Inter Tight', 'inter-tight', [600, 700]), ('Inter', 'inter', [400, 500, 600]), ('JetBrains Mono', 'jetbrains-mono', [400, 500])] for w in ws)
used = set(k for m in D['measures'] for k in m['s']) | set(k for t in D['themes'] for k in t.get('cs', []))
NM, NS = len(D['measures']), len(used)
TH = [t['k'] for t in D['themes']]
TL = {'fr': {'fisc': 'Fiscalité', 'rd': 'Aides & CIR', 'rh': 'Talents', 'fonds': 'Financement', 'ia': 'IA', 'etat': 'État & Europe'},
      'en': {'fisc': 'Tax', 'rd': 'Aid & R&D credit', 'rh': 'Talent', 'fonds': 'Funding', 'ia': 'AI', 'etat': 'State & Europe'}}
TXT = {'fr': {'h': 'Ce que la présidentielle promet à la tech.', 'pill': 'Sept candidats · six sujets · sans consigne de vote', 'c': 'Ses mesures pour la tech, chacune reliée à sa source', 'n': 'mesures', 'brand': 'Présidentielle Tech 2027'},
       'en': {'h': 'What the presidential race promises tech.', 'pill': 'Seven candidates · six topics · no voting advice', 'c': 'Measures for tech, each linked to its source', 'n': 'measures', 'brand': 'Presidential Tech 2027'}}
LOGO = '<svg width="44" height="44" viewBox="0 0 64 64"><rect width="64" height="64" rx="15" fill="#15181F"/><rect x="13" y="30" width="10" height="21" rx="3" fill="#4C6BFF"/><rect x="27" y="21" width="10" height="30" rx="3" fill="#F5F6F8"/><rect x="41" y="12" width="10" height="39" rx="3" fill="#FF5A5F"/></svg>'
CSS = FONTS + '''*{margin:0;box-sizing:border-box}body{width:1200px;height:630px;overflow:hidden;background:#08090C;color:#EDEFF4;font-family:Inter}
.f{position:relative;width:1200px;height:630px;padding:56px 64px;display:flex;flex-direction:column;background:radial-gradient(60% 60% at 50% 0%,rgba(76,107,255,.16),transparent 70%)}
.top{display:flex;align-items:center;gap:14px;font-family:'Inter Tight';font-weight:700;font-size:24px}.top span{margin-left:auto;font-family:'JetBrains Mono';font-weight:400;font-size:18px;color:#9AA1B2}
.pill{align-self:flex-start;font-family:'JetBrains Mono';font-size:19px;color:#C9CEDA;border:1px solid #262A34;border-radius:999px;padding:9px 18px;margin-top:44px}
h1{font-family:'Inter Tight';font-weight:700;letter-spacing:-.04em;line-height:1;margin-top:24px}
.chips{display:flex;flex-wrap:wrap;gap:10px;margin-top:auto}.chips b{display:inline-flex;align-items:center;gap:9px;font-weight:500;font-size:20px;background:#11131A;border:1px solid #1C1F27;border-radius:999px;padding:9px 18px}.chips i{width:12px;height:12px;border-radius:50%}
.bar{position:absolute;left:0;right:0;bottom:0;height:8px;display:flex}.bar i{flex:1}
.rows{margin-top:auto;display:grid;grid-template-columns:repeat(6,1fr);gap:12px}.rows div{background:#0F1117;border:1px solid #1C1F27;border-radius:16px;padding:14px 16px}.rows small{display:block;font-size:16px;color:#9AA1B2}.rows strong{font-family:'Inter Tight';font-size:40px;font-weight:700}
.sub{font-size:24px;color:#9AA1B2;margin-top:14px}'''
def page(body): return '<!DOCTYPE html><html><head><meta charset="utf-8"><style>' + CSS + '</style></head><body><div class="f">' + body + '<div class="bar"><i style="background:#4C6BFF"></i><i style="background:#F5F6F8"></i><i style="background:#FF5A5F"></i></div></div></body></html>'
def general(lang):
    T = TXT[lang]
    chips = ''.join('<b><i style="background:%s"></i>%s</b>' % (c.get('col', '#4C6BFF'), ' '.join(c['n'].split(' ')[1:])) for c in D['candidates'])
    return page('<div class="top">' + LOGO + T['brand'] + '<span>tech2027.fr</span></div><p class="pill">' + T['pill'] + '</p><h1 style="font-size:84px;max-width:15ch">' + T['h'] + '</h1><div class="chips">' + chips + '</div>')
def cand(c, lang):
    T = TXT[lang]; ms = [m for m in D['measures'] if m['c'] == c['k']]
    cells = ''.join('<b>%s</b>' % TL[lang][t] for t in TH)
    return page('<div class="top">' + LOGO + T['brand'] + '<span>tech2027.fr</span></div><p class="pill" style="border-color:' + c.get('col', '#4C6BFF') + '">' + c['p'] + '</p><h1 style="font-size:96px">' + c['n'] + '</h1><p class="sub">' + T['c'] + '</p><div class="chips">' + cells + '</div>')
async def main():
    jobs = [('og.png', general('fr')), ('og-en.png', general('en'))]
    for c in D['candidates']:
        s = slug(' '.join(c['n'].split(' ')[1:]))
        jobs += [('og-%s.png' % s, cand(c, 'fr')), ('og-en-%s.png' % s, cand(c, 'en'))]
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), args=['--no-sandbox'])
        pg = await b.new_page(viewport={'width': 1200, 'height': 630})
        for name, html in jobs:
            tmp = os.path.join(ROOT, 'img', '_og_tmp.html'); open(tmp, 'w', encoding='utf-8').write(html)
            await pg.goto('file://' + tmp); await pg.evaluate('document.fonts.ready'); await pg.wait_for_timeout(150)
            await pg.screenshot(path=os.path.join(ROOT, 'img', name)); os.remove(tmp)
        await b.close()
    print(len(jobs), 'images')
asyncio.run(main())
