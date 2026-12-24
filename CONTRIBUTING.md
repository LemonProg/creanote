# Participer à CreaNote

*English speakers: issues and pull requests in English are welcome. The code and its comments are in French.*

## Un bug, une idée

Ouvre une « issue ». Pour un bug, indique la version de CreaNote (dans Réglages), celle de macOS, ce que tu as fait et ce qui s'est passé. N'y mets ni lien d'invitation ni lien web : ils contiennent la clé du projet, et tout le monde peut lire cette page.

Une faille de sécurité ne se signale pas ici, mais en privé : voir [SECURITY.md](SECURITY.md).

## Du code

1. Pour un changement important, ouvre d'abord une « issue » pour en parler.
2. Lis le [guide du développeur](docs/developper.md) pour lancer l'application et les essais.
3. Propose un changement à la fois, avec un essai dans `tests` quand c'est possible.
4. Vérifie que `cargo test -p creanote-core`, `npm run check` (dans `ui`) et `npm test` (dans `tests`) passent.

À garder en tête :

- rien ne quitte le Mac sans que la personne l'ait demandé ;
- le serveur ne doit jamais pouvoir lire un contenu ;
- une version récente doit continuer à partager avec la précédente ;
- une dépendance de plus doit valoir son poids.

Ta contribution est publiée sous la licence du projet, l'AGPL-3.0.
