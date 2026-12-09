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

## Les notes (`POST /v1/rate`)

Depuis la version 53 du site, une proposition ne reçoit plus un soutien d'un clic mais une note d'importance de 1 à 10.

- Corps : `{ "id": "p-12", "n": 8, "c": "<identifiant du navigateur>", "pf": "f|s|i" (facultatif), "m": "t" (facultatif : note donnée pendant le test) }`. `n = 0` efface la note.
- Une note par navigateur et par proposition : la dernière remplace la précédente. Plafonds par réseau et par jour : 25 nouvelles notes par proposition, 1 500 en tout. Changer une note déjà donnée reste possible.
- Réponse : `{ "id", "n": la note gardée, "a": [nombre de notes à 1, à 2, ... à 10] }`.
- `GET /v1/votes` renvoie en plus `r` (par proposition : `a` pour tous les profils, puis `f`, `s`, `i`) et `u` (nombre de navigateurs ayant au moins une note). Les champs `t`, `p`, `n` de l'ancien soutien restent servis pour les pages encore ouvertes.
- Tables : `notes` (une ligne par note, avec l'empreinte du navigateur, l'empreinte du réseau du jour, le profil, le mode) et `rates` (compteurs par proposition et par profil). Tous les jours à 3 h UTC, la tâche horaire recalcule `rates` et le nombre de participants à partir de `notes`.
- Essais : `node test_rate.mjs`.
