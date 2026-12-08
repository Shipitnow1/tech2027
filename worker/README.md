# Serveur de votes de tech2027.fr

Un petit programme hébergé chez Cloudflare (Workers + base D1), gratuit à ce niveau d'usage.

- `GET /v1/votes` : les totaux par proposition, et par profil quand il est indiqué.
- `POST /v1/vote` : soutenir ou retirer son soutien. Un vote par navigateur et par proposition ; au plus 25 votes par proposition, par réseau et par jour.
- `POST /v1/suggest` : proposer une mesure. Elle part dans la file de relecture ; rien n'est publié sans validation.

Ce que la base garde : la proposition, la date, le profil s'il est donné, une empreinte de l'identifiant du navigateur, et une empreinte du réseau qui change chaque jour. Aucune adresse IP.

Réglages (dans `wrangler.jsonc`) : `ORIGINS`, les sites autorisés à voter ; `LIMITS`, le nombre de propositions par organisation.
Secrets à poser dans Cloudflare, pour la file de relecture : `NOTION_TOKEN` et `NOTION_DB`.
