// Recherche en ligne pour l'assistant : seulement sur une liste fermée de sites officiels, institutionnels et de candidats.
// Le service de recherche (Tavily) reçoit la question du visiteur, rien d'autre. La clé est un secret posé dans Cloudflare : SEARCH_KEY.
// Sans clé, ou quand le plafond du jour est atteint, l'assistant répond comme avant, à partir des seules données du site.

// Sites publics français, européens et internationaux. Les sites des candidats viennent des données du site (DATA.dom).
export const OFFICIAL = [
  'gouv.fr', 'service-public.gouv.fr', 'entreprendre.service-public.gouv.fr', 'legifrance.gouv.fr', 'economie.gouv.fr', 'entreprises.gouv.fr', 'impots.gouv.fr', 'bofip.impots.gouv.fr',
  'travail-emploi.gouv.fr', 'enseignementsup-recherche.gouv.fr', 'strategie-plan.gouv.fr', 'info.gouv.fr', 'elysee.fr', 'vie-publique.fr', 'insee.fr', 'urssaf.fr',
  'assemblee-nationale.fr', 'senat.fr', 'conseil-constitutionnel.fr', 'ccomptes.fr', 'banque-france.fr', 'cae-eco.fr', 'cnil.fr', 'bpifrance.fr', 'francetravail.fr',
  'europa.eu', 'eur-lex.europa.eu', 'ec.europa.eu', 'europarl.europa.eu', 'consilium.europa.eu', 'ecb.europa.eu', 'eurostat.ec.europa.eu',
  'oecd.org', 'imf.org', 'worldbank.org', 'ilo.org', 'wipo.int',
];
export const WEB_DAY = 30;      // recherches par jour au plus : le compte gratuit de Tavily donne 1 000 crédits par mois, une recherche simple en coûte un
const MAX = 5, SNIP = 600;

export function host(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return ''; } }
function allowed(h, doms) { return doms.some(d => h === d || h.endsWith('.' + d)); }

// Renvoie au plus cinq résultats { t, u, h, d, x } venant des sites autorisés, ou [] si la recherche échoue.
export async function search(key, q, candDoms, fetchImpl = fetch) {
  const doms = [...new Set([...OFFICIAL, ...(candDoms || [])])];
  const ctl = new AbortController(), tm = setTimeout(() => ctl.abort(), 6000);
  try {
    const r = await fetchImpl('https://api.tavily.com/search', {
      method: 'POST', signal: ctl.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
      body: JSON.stringify({ query: q.slice(0, 380), search_depth: 'basic', max_results: MAX, include_domains: doms, include_answer: false, include_published_date: true, topic: 'general' }),
    });
    if (!r.ok) { console.error('web', r.status); return []; }
    const j = await r.json();
    const out = [];
    for (const x of (j && j.results) || []) {
      const u = String(x.url || ''), h = host(u);
      if (!/^https:\/\//.test(u) || !h || !allowed(h, doms)) continue;   // une page hors liste n'entre jamais, même si le service la renvoie
      const t = String(x.title || h).replace(/\s+/g, ' ').trim().slice(0, 160);
      const body = String(x.content || '').replace(/\s+/g, ' ').trim().slice(0, SNIP);
      if (!body) continue;
      const d = /^\d{4}-\d{2}-\d{2}/.test(String(x.published_date || '')) ? String(x.published_date).slice(0, 10) : '';
      out.push({ t, u, h, d, x: body });
      if (out.length >= MAX) break;
    }
    return out;
  } catch (e) {
    console.error('web', String(e && e.message).slice(0, 120));
    return [];
  } finally { clearTimeout(tm); }
}
