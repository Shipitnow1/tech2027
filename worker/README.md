# Serveur de votes de tech2027.fr

Un petit programme hébergé chez Cloudflare (Workers + base D1), gratuit à ce niveau d'usage.

- `GET /v1/votes` : les totaux par proposition, et par profil quand il est indiqué.
- `POST /v1/vote` : soutenir ou retirer son soutien. Un vote par navigateur et par proposition ; au plus 25 votes par proposition, par réseau et par jour.
- `POST /v1/suggest` : proposer une mesure. Elle part dans la file de relecture ; rien n'est publié sans validation.

Ce que la base garde : la proposition, la date, le profil s'il est donné, une empreinte de l'identifiant du navigateur, et une empreinte du réseau qui change chaque jour. Aucune adresse IP.

Réglages (dans `wrangler.jsonc`) : `ORIGINS`, les sites autorisés à voter ; `LIMITS`, le nombre de propositions par organisation.
Secrets à poser dans Cloudflare, pour la file de relecture : `NOTION_TOKEN` et `NOTION_DB`.

## L'assistant (`POST /v1/ask`)

Corps : `{ "q": "la question", "prev": "la question d'avant, facultative", "c": "identifiant du navigateur" }`. Réponse : `{ status, answer, props, lines, abroad }`.

- Le serveur choisit dans `src/ask-data.js` les propositions, les lignes de candidats et les faits d'autres pays qui touchent à la question (`src/ask.js`), puis interroge un modèle hébergé par Cloudflare (liaison `AI`). Il ne renvoie que des identifiants qui existent : la page affiche elle-même les textes et leurs sources.
- `src/ask-data.js` est fabriqué par `tools/build_ask.py` à partir de la page du site. Il faut le refaire quand les données changent.
- La question n'est écrite ni en base ni dans les journaux. La table `ask` ne garde que des compteurs par jour, effacés après une semaine.
- Plafonds : 15 questions par réseau et par jour ; pause jusqu'au lendemain (minuit UTC) quand le jour a consommé `ASK_BUDGET` neurones (9 000 ; le compte gratuit en donne 10 000). Mesure du 9 décembre 2026 : environ 31 neurones par question avec `@cf/google/gemma-4-26b-a4b-it`, réflexion coupée.
- `GET /v1/votes` ajoute `"ask": true` quand l'assistant peut répondre : la page l'affiche alors.
- Essais : `node test_ask.mjs`.
