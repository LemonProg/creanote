<div align="center">

<img src="docs/images/logo.svg" width="128" alt="Logo de CreaNote">

# CreaNote

**Tes idées à plat, chez toi.**

Une alternative à Milanote, libre et gratuite, pour Mac : de grands tableaux où poser notes, images, tâches et croquis.<br>
**Claude peut dessiner sur tes tableaux**, et **un simple lien les montre à n'importe qui, sans rien installer**.<br>
Tes données restent sur ton Mac, et ce que tu partages est chiffré.

[**Télécharger pour Mac**](https://creanote-relais.lemonprog.workers.dev/CreaNote.dmg) · [Site](https://creanote-relais.lemonprog.workers.dev) · [Avoir son propre serveur](docs/serveur.md) · [English](README.md)

[![Licence AGPL-3.0](https://img.shields.io/badge/licence-AGPL--3.0-0f6b5c)](LICENSE)
[![Dernière version](https://img.shields.io/github/v/release/LemonProg/creanote?label=version&color=ff6f4e)](https://github.com/LemonProg/creanote/releases/latest)
![macOS 13.3 ou plus récent, Apple Silicon](https://img.shields.io/badge/macOS-13.3%2B%20Apple%20Silicon-1f262d)

<img src="docs/images/tableau.webp" alt="Un tableau CreaNote : un brief, une image, une palette de couleurs, des tâches, un budget et un commentaire">

</div>

## Sommaire

- [Pourquoi CreaNote](#pourquoi-creanote)
- [Claude dans tes tableaux](#claude-dans-tes-tableaux)
- [Partager un lien, sans rien installer](#partager-un-lien-sans-rien-installer)
- [Installer](#installer)
- [Tout ce qu'on peut faire](#tout-ce-quon-peut-faire)
- [Travailler à plusieurs](#travailler-à-plusieurs)
- [Ce qui est chiffré, et ce qui ne l'est pas](#ce-qui-est-chiffré-et-ce-qui-ne-lest-pas)
- [Serveur commun ou serveur à toi](#serveur-commun-ou-serveur-à-toi)
- [Questions fréquentes](#questions-fréquentes)
- [Sous le capot](#sous-le-capot)
- [Participer](#participer)
- [Licence](#licence)

## Pourquoi CreaNote

- **Claude y travaille avec toi.** Demande un storyboard, une planche d'ambiance ou un planning, et regarde les cartes apparaître sur ton tableau. [Comment ça marche](#claude-dans-tes-tableaux).
- **Un tableau se montre avec un lien.** Ton client l'ouvre dans son navigateur : rien à installer, pas de compte à créer. [Comment ça marche](#partager-un-lien-sans-rien-installer).
- **Tes tableaux sont chez toi.** Ils sont enregistrés sur ton Mac et marchent sans internet. Pas de compte, pas d'e-mail, pas de mot de passe.
- **Le partage est chiffré de bout en bout.** Le serveur transmet des messages qu'il ne sait pas lire. Seules les personnes invitées ont la clé.
- **C'est gratuit, sans version payante.** Ni limite de cartes, ni publicité, ni mesure d'audience.
- **C'est léger.** Le moteur est écrit en Rust et l'application utilise le moteur web déjà présent dans macOS.
- **C'est ouvert.** Tout le code est ici, serveur compris. Tu peux le lire, le modifier et héberger ton propre serveur.

L'application est en français et en anglais.

## Claude dans tes tableaux

CreaNote contient son propre serveur MCP : [Claude](https://claude.ai/download) peut donc y faire ce que tu fais à la main. Tout passe par l'application, sur ton Mac.

<img src="docs/images/storyboard.webp" alt="Un storyboard de quatre plans dessiné par Claude dans CreaNote, avec un bouton Annuler">

Demande-lui par exemple :

- « Fais-moi un storyboard de six plans pour une scène au lever du jour. »
- « Fais un storyboard avec les images de mon dossier Repérages. »
- « Transforme ce brief en tableau, avec une palette, un planning et des tâches. »
- « Lis mon tableau Film Atlas et dis-moi ce qui manque. »

**Ce qu'il sait faire.** Poser tes images et tes fichiers, depuis le web ou ton Mac, sans les redessiner ; ajouter textes, liens avec aperçu, colonnes, tâches datées, tableurs, lieux, commentaires, couleurs, flèches et dessins ; modifier, ranger, déplacer ou copier des cartes ; chercher, exporter, retrouver une ancienne version.

**Ce qu'il ne fait pas.** Partager un tableau, inviter quelqu'un, changer tes réglages ou ses propres accès, vider la corbeille : cela reste à toi.

**Tu gardes la main.** Au départ, Claude n'a accès à rien : tu choisis tableau par tableau, en lecture ou en modification. Tout ce qu'il fait apparaît en direct et s'annule.

**Pour le relier**, clique sur **Claude** en haut de CreaNote, puis **Relier Claude**. Ça marche avec l'application Claude et avec Claude Code. Il faut un compte Claude ; CreaNote reste gratuit.

Ce que Claude lit dans un tableau autorisé, textes et images, est envoyé à Anthropic pour qu'il te réponde.

## Partager un lien, sans rien installer

Ouvre un tableau, clique sur **Partager**, puis **Créer le lien**, et envoie-le. L'autre personne voit ton tableau dans son navigateur, sur ordinateur ou téléphone. **Elle n'installe rien et ne crée pas de compte.**

<img src="docs/images/page-web.webp" alt="Un tableau ouvert dans un navigateur par un lien web, marqué Lecture seule">

- La page est **en lecture seule** : on s'y promène, on zoome, on ouvre les sous-tableaux, sans rien changer.
- Elle **suit tes changements** tant que CreaNote est ouvert sur ton Mac.
- Elle ne montre ni les commentaires, ni les noms, ni la corbeille, ni ce qui reste à trier.
- Elle est chiffrée : le serveur ne sait pas la lire. Toute personne qui a le lien, oui.
- **Coupe le lien** quand tu veux, et la page se ferme.

Pour modifier un tableau ensemble, en direct, va voir [Travailler à plusieurs](#travailler-à-plusieurs).

## Installer

Il faut un Mac avec une puce Apple (M1 ou plus récent) et macOS 13.3 ou plus récent.

1. **[Télécharge CreaNote](https://creanote-relais.lemonprog.workers.dev/CreaNote.dmg)**, ouvre le fichier et glisse CreaNote dans Applications.
2. **Lance CreaNote.** macOS le bloque, car il n'est pas signé auprès d'Apple (99 $ par an). Ferme le message.
3. **Autorise-le** dans Réglages Système, Confidentialité et sécurité, puis « Ouvrir quand même ». C'est à faire une seule fois.

Ensuite, les mises à jour se proposent toutes seules au lancement. Un clic suffit. Chacune est signée, et CreaNote refuse un fichier modifié.

## Tout ce qu'on peut faire

### Poser ses idées

| | |
| --- | --- |
| **Notes** | Titres, gras, listes, liens, code, couleurs |
| **Images, vidéos, sons, fichiers** | Glissés depuis le Finder, avec un aperçu de la première page pour les PDF |
| **Liens** | Avec titre et image ; YouTube et Vimeo se lisent sur place |
| **Tâches** | Échéances, rappels, répétitions, personnes |
| **Tableaux dans des tableaux** | Autant de niveaux que tu veux |
| **Colonnes et lignes** | Pour ranger et relier |
| **Tableurs** | De vraies formules, dans une carte |
| **Documents** | Pour écrire long, à part du tableau |
| **Couleurs, croquis, lieux, commentaires** | Une image donne sa palette d'un clic ; les lieux s'affichent sur une carte |

### Dessiner

Stylo, gomme et formes, directement sur le tableau, dans un croquis ou par-dessus une image.

<img src="docs/images/dessin.webp" width="720" alt="Les formes à dessiner : ligne, flèche, rectangle, ellipse, triangle et étoile">

### S'y retrouver

- **⌘K** cherche dans tous les tableaux et lance aussi les actions.
- **Mes tâches** réunit celles de tous les tableaux, les retards d'abord.
- **À trier** garde ce qui n'a pas encore de place.
- Favoris, mini-carte, modèles, présentation en plein écran, mode sombre.

<img src="docs/images/taches.webp" width="720" alt="La liste Mes tâches, avec les retards en premier">

### Ne rien perdre

- **Versions** : chaque tableau modifié garde ses états précédents. Tu peux en nommer un pour le garder sans limite.
- **Corbeille** et annulation, même pour ce qu'a fait Claude.
- **Sauvegarde automatique et chiffrée** sur un disque externe, avec un code de secours pour tout retrouver sur un autre Mac.

### Emporter et montrer

- **Exports** : PDF, PNG, Word, Markdown, texte, ZIP, et une archive `.creanote` qui contient tout un projet. Cette archive n'est pas chiffrée.
- **Lien web en lecture seule** : [rien à installer](#partager-un-lien-sans-rien-installer) pour ceux qui l'ouvrent.
- **Téléphone** : tes tableaux dans le navigateur de ton iPhone ou Android, après avoir scanné un code sur ton Mac.

<img src="docs/images/telephone.webp" width="720" alt="CreaNote sur téléphone : accueil, tableau, menu et tâches">

### Capturer depuis le navigateur

Une extension envoie dans CreaNote une image, une page, un texte ou une capture d'écran. Elle marche avec Chrome, Arc, Brave, Dia, Edge et Vivaldi, pas avec Safari ni Firefox. CreaNote la prépare et te montre comment l'ajouter, dans **Réglages, Capturer depuis le navigateur**. Elle parle directement à l'application, sans passer par un serveur.

## Travailler à plusieurs

C'est pour les personnes qui modifient le tableau avec toi : chacune a donc besoin de CreaNote sur un Mac. Pour seulement montrer un tableau, [envoie un lien](#partager-un-lien-sans-rien-installer).

1. Ouvre un tableau et clique sur **Partager**, active le partage, puis **Copier l'invitation**.
2. Envoie le message à la personne.
3. Elle installe CreaNote et colle ce message sur son accueil.

Il n'y a ni compte ni serveur à régler. Vous voyez les changements et les curseurs en direct, et chacun peut continuer sans connexion : tout se remet ensemble ensuite. Tu peux inviter en lecture seule et retirer quelqu'un à tout moment. Une personne invitée ne voit que le tableau partagé et ses sous-tableaux, jamais le reste.

Garde l'invitation pour les bonnes personnes : elle contient la clé du projet.

## Ce qui est chiffré, et ce qui ne l'est pas

| | |
| --- | --- |
| **Un projet partagé** | Chiffré sur ton Mac avant de partir. Chaque projet a sa propre clé, que le serveur n'a jamais. |
| **Un lien web** | Chiffré aussi. La clé est dans la partie du lien que le navigateur n'envoie pas. Quiconque a le lien peut regarder. |
| **La sauvegarde automatique** | Chiffrée. Seul le code de secours l'ouvre ailleurs. |
| **Les tableaux sur ton Mac** | **Pas chiffrés par CreaNote.** Active FileVault dans les réglages de macOS pour protéger le disque. |
| **Une archive `.creanote`, un export** | Pas chiffrés. |

Même sans pouvoir lire, **le serveur voit** les adresses IP, les horaires, la taille des échanges et le nombre d'appareils reliés à un partage. Quelqu'un que tu retires garde ce qu'il avait déjà reçu.

CreaNote joint internet pour quatre choses : demander s'il existe une mise à jour (désactivable), synchroniser ce que tu partages, afficher les liens, vidéos et cartes que tu poses, et chercher une image à son adresse. Le chiffrement n'a pas été audité par un organisme extérieur. Pour signaler une faille : [SECURITY.md](SECURITY.md).

## Serveur commun ou serveur à toi

Tout est réglé d'avance sur le **serveur commun**, gratuit et ouvert à tous. En contrepartie, il a des limites :

- 200 Mo par projet partagé ;
- 20 nouveaux partages par jour et par connexion ;
- un partage que personne n'ouvre pendant 6 mois est effacé du serveur. Il reste sur les Mac, et se remet en ligne quand la personne qui l'a créé rouvre CreaNote ;
- une place totale limitée. S'il est plein, tes tableaux continuent de marcher sur ton Mac, et la synchronisation reprend dès qu'il y a de la place.

Tu n'utilises pas ce serveur si tu travailles seul, sans téléphone relié ni lien web. Voir les [conditions](https://creanote-relais.lemonprog.workers.dev/conditions) et la [confidentialité](https://creanote-relais.lemonprog.workers.dev/confidentialite).

Pour ne dépendre de personne, crée **ton propre serveur** sur un compte Cloudflare gratuit :

[![Installer sur Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/LemonProg/creanote/tree/main/relay)

Le [guide pas à pas](docs/serveur.md) prend une dizaine de minutes. Tu colles ensuite l'adresse dans **Réglages, Serveur de partage**.

## Questions fréquentes

**Est-ce que quelqu'un peut voir mes tableaux ?** Non, sauf les personnes que tu invites et celles qui ont un lien web que tu as créé. La personne qui tient le serveur ne peut pas les lire.

**Que se passe-t-il si le serveur s'arrête ?** Tes tableaux sont sur ton Mac et continuent de marcher. Tu perds seulement le direct, jusqu'à ce que tu choisisses un autre serveur.

**Et si je perds mon Mac ?** CreaNote n'a pas de compte pour tout récupérer. Active la sauvegarde automatique et range le code de secours ailleurs.

**Faut-il Claude ?** Non. CreaNote marche sans, et Claude reste coupé tant que tu ne l'as pas relié.

**Mon client a-t-il besoin de CreaNote ?** Non. Un lien web s'ouvre dans n'importe quel navigateur récent.

**Windows, Linux ou Mac Intel ?** Pas pour l'instant.

**Peut-on importer depuis Milanote ?** Non.

## Sous le capot

| Partie | Technique |
| --- | --- |
| Moteur | Rust, [Loro](https://loro.dev) pour fusionner les changements, SQLite |
| Application | [Tauri 2](https://tauri.app) |
| Interface | TypeScript, sans framework |
| Téléphone et liens web | Le même moteur, en WebAssembly |
| Serveur | Cloudflare Worker et Durable Objects |
| Chiffrement | XChaCha20-Poly1305, Ed25519, X25519, BLAKE3 |

    (cd ui && npm ci && node build.mjs)
    cd app && npm ci && npm run bundle

Il faut un Mac, Rust 1.92 et Node 22. Le détail est dans le [guide du développeur](docs/developper.md).

## Participer

Les idées, les bugs et les propositions de code sont les bienvenus. Commence par [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[AGPL-3.0](LICENSE). Tu peux utiliser, modifier et redistribuer CreaNote. Si tu proposes une version modifiée, même seulement par un serveur, tu dois en publier le code.

CreaNote est un projet indépendant, sans lien avec Milanote ni avec Anthropic.
