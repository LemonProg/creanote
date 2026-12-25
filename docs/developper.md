# Développer CreaNote

Le code, les commentaires et les messages sont en français. Le moteur est en Rust, l'interface en TypeScript sans framework.

L'application parle aussi anglais. Un texte s'écrit en français dans le code, et sa traduction va dans `ui/anglais.json` (interface) ou `core/src/anglais.json` (moteur). La fabrication de l'interface s'arrête si une traduction manque ; mettre `false` pour un texte que personne ne lit. `node build.mjs --inutiles`, dans `ui/`, liste les traductions qui ne servent plus. `tests/anglais.mjs` ouvre chaque écran en anglais et refuse un mot français. `tests/images.mjs` refait les images des README.

    (cd ui && npm ci && node build.mjs)
    cargo run -p creanote-core --features dev-server --bin creanote-dev -- ./donnees 7700 ui/dist

Puis ouvre `http://localhost:7700` : c'est la même application, servie à un navigateur. `CREANOTE_RELAIS=http://127.0.0.1:8787` lui donne un serveur de partage local (`cd relay && npx wrangler dev`). Sans cela, elle utiliserait le serveur commun.

| Dossier | Contenu |
| --- | --- |
| `core` | données, synchronisation, recherche, formules, exports (Rust) |
| `app` | fenêtre et accès au système (Tauri) |
| `telephone` | la même application pour le navigateur d'un téléphone (WebAssembly) |
| `extension` | extension du navigateur, embarquée dans l'application |
| `ui` | interface (TypeScript, sans framework) ; téléphone dans `src/tel`, page des liens web dans `src/page` |
| `relay` | serveur relais (Cloudflare Worker) |
| `tests` | `npm test` : trois instances synchronisées, Claude, puis l'interface dans Chromium |

`npm test` demande `ui/dist`, `creanote-dev`, la version téléphone et un Chromium (`CHROME=<chemin>`). Google Chrome ne suffit pas : il refuse de charger l'extension depuis un dossier. Une instance d'essai ne joint jamais le vrai serveur.

## Comment ça marche

- **Données.** Chaque tableau est un document [Loro](https://loro.dev) (CRDT) dans une base SQLite, sous `~/Library/Application Support/app.creanote.bureau`. Les fichiers sont rangés par empreinte. Rien de cela n'est chiffré par CreaNote sur le Mac : c'est le rôle de FileVault.
- **Projet partagé.** Il a un secret de 32 octets, tiré au hasard sur le Mac qui partage et transmis dans l'invitation. En dérivent le nom de la salle et les jetons que voit le serveur, qui ne permettent pas de remonter au secret. Chaque message est chiffré (XChaCha20-Poly1305) et signé par un éditeur (Ed25519).
- **Serveur** (`relay/src/index.js`). Une « salle » par projet, dans un Durable Object. Elle garde et redistribue des messages qu'elle ne sait pas lire.
- **Propriétaire d'une salle.** Un jeton dérivé de la clé propre au Mac et du nom de la salle. Lui seul peut la fermer ou en changer la clé. Les autres membres ont les clés du projet, pas ce jeton.
- **Clé de création** (`CREATE_KEY`), facultative : lève les limites, et ferme n'importe quelle salle. Elle ne doit jamais être mise dans l'application.
- **Limites du serveur ouvert** (`relay/wrangler.jsonc`) : place par salle et au total, nouvelles salles par jour, effacement après une longue absence. Le Mac propriétaire refait alors la salle et y renvoie tout.
- **Retrait d'une personne** : nouvelle clé, nouvelle salle, ancienne effacée. Chaque personne qui reste reçoit la nouvelle clé, chiffrée pour son seul Mac (X25519).
- **Claude** : `core/src/mcp.rs` (relais lancé par `creanote --mcp`, outils), `core/src/claude.rs` (droits, journal, actions), `core/src/claude/gestes.rs` (réglages, tableur, traits, rangement), `core/src/claude/sources.rs` (images, liens et lieux, chargés par l'application), `core/src/dessin.rs` (filtrage des dessins SVG).
- **Navigateur** : `extension` et `core/src/capture.rs`, reliés par « native messaging », sans port réseau. Ne change pas `key` dans `extension/manifest.json` : l'identifiant autorisé en dépend.

## Construire

Rust 1.92 ou plus récent et Node 22 sont nécessaires.

    cd app && npm ci && npm run bundle && cd ..
    pipx run dmgbuild==2.0.0 -s app/dmg/reglages.py -D app=target/release/bundle/macos/CreaNote.app CreaNote CreaNote.dmg

La seconde commande fabrique l'installeur et sa fenêtre illustrée. Le dessin est dans `app/dmg/fond.html` ; après une retouche, `node app/dmg/fond.mjs` refait les images.

L'action GitHub « Application Mac » fait la même chose, à la demande.

## Version téléphone et page des liens web

Le même moteur (`core`), compilé en WebAssembly. Il demande la cible Rust `wasm32-unknown-unknown`, clang et `wasm-bindgen` 0.2.130 :

    node telephone/fabriquer.mjs

Le résultat va dans `relay/public/app` et `relay/public/v`, non suivis par git. L'action GitHub le fabrique aussi (« CreaNote-telephone »).

## Publier une version

Depuis le Mac dont le Trousseau contient la clé de signature, avec le `.dmg` et les dossiers `app` et `v` fabriqués par l'action GitHub :

    (cd app && npm ci) && (cd relay && npm ci)
    node app/maj/publier.mjs CreaNote.dmg "Ce qui change, en une ou deux phrases." --github

Le script signe la mise à jour, met le site en ligne et crée la version sur GitHub. `--sans-deployer` s'arrête avant la mise en ligne. Le numéro se change dans `Cargo.toml` et doit augmenter. Quand le serveur change, il passe avant l'application : c'est ce que fait le script.

L'application cherche les mises à jour sur le site, puis sur GitHub si le site ne répond pas. Elle refuse toute archive modifiée, signée par une autre clé ou annoncée sous un autre numéro.

La clé privée ne va ni dans le dépôt, ni dans le `.dmg`, ni sur GitHub. Si elle est perdue, il faut en créer une autre (`node app/maj/cle.mjs`), inscrire la clé publique dans `app/tauri.conf.json`, et chacun doit réinstaller CreaNote à la main.

`node app/maj/essai.mjs` essaie une vraie mise à jour avec une app à part ; l'action GitHub le fait avec l'option « essai_maj ».

## Fermer un partage signalé

Le message d'un signalement contient le lien de la page. Depuis le dossier `relay`, avec la clé de création :

    CREATE_KEY=… node fermer.mjs "https://…/v/#…"

Le script demande confirmation, puis efface la copie du serveur. Ce qui est sur le Mac de la personne n'est pas touché.
