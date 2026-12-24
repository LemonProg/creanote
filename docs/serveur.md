# Avoir son propre serveur

[English](self-hosting.md)

Le serveur fait passer les changements entre les personnes qui partagent un projet, sans pouvoir les lire. Il tient dans l'offre gratuite de Cloudflare, sans carte bancaire. Tu n'en as pas besoin si tu travailles seul.

## Sans terminal

Il faut un compte GitHub et un compte [Cloudflare](https://dash.cloudflare.com/sign-up), gratuits tous les deux.

1. Clique ici : [![Installer sur Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LemonProg/creanote/tree/main/relay)
2. Cloudflare copie le serveur dans ton compte GitHub et te montre un formulaire. Deux cases comptent :
   - **CREATE_KEY** : invente un mot de passe long et garde-le. C'est ta « clé de création ».
   - **OPEN** : écris `0` pour que ton serveur ne serve qu'à toi et à tes invités.
3. Lance l'installation, puis copie l'adresse affichée. Elle finit par `workers.dev`.
4. Dans CreaNote, ouvre **Réglages, Serveur de partage**, puis colle l'adresse et la clé.

Tes invités n'ont rien à régler : l'invitation contient l'adresse, et ils n'ont pas besoin de la clé.

## Avec un terminal

Il faut Node.js 22.

    git clone https://github.com/LemonProg/creanote
    cd creanote/relay
    npm install
    npx wrangler login

Mets `"OPEN": "0"` dans `wrangler.jsonc`, puis :

    npm run deploy
    npx wrangler secret put CREATE_KEY

`npm run deploy` télécharge aussi la version téléphone et la page des liens web de la dernière version de CreaNote.

## Les réglages

| Réglage | Effet |
| --- | --- |
| `CREATE_KEY` | Tes partages n'ont plus de limite de place, et tu peux fermer n'importe quel partage du serveur. |
| `OPEN` | `0` : il faut la clé pour créer un partage. `1` : tout le monde peut, dans les limites ci-dessous. |
| `ROOM_MB`, `TOTAL_MB` | Place par partage et en tout, pour les partages créés sans la clé. |
| `NEW_PER_DAY` | Nouveaux partages par jour et par connexion, sans la clé. |
| `SLEEP_DAYS` | Jours sans visite avant d'effacer un partage créé sans la clé. |

Pour le bouton « Signaler » des pages web, écris ton adresse e-mail dans `public/contact.txt`.

## Ce que permet l'offre gratuite

Au 24 décembre 2026 : 5 Go en tout, 100 000 demandes et 100 000 écritures par jour. Au-delà, le partage s'arrête jusqu'au lendemain (minuit, heure UTC) et rien n'est facturé. Les tableaux restent utilisables sur chaque Mac. Voir les [tarifs de Cloudflare](https://developers.cloudflare.com/durable-objects/platform/pricing/).

## Mettre à jour

Le serveur ne se met pas à jour tout seul. Avec un terminal : `git pull`, puis `npm install && npm run deploy`. Avec le bouton, remplace les fichiers de ta copie GitHub par ceux du dossier `relay` : Cloudflare la remet en ligne. Mets le serveur à jour avant l'application.

## Changer de serveur

Le changement vaut pour les **nouveaux** partages. Ceux qui existent restent où ils ont été créés. Pour en déplacer un, arrête le partage et partage de nouveau le tableau.
