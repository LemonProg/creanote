#!/bin/bash
# Essai de l'app fabriquée, sur la machine Mac de GitHub : lancement, clavier, images, exports, fermeture.
# À ne lancer que là : il pilote le clavier. Usage : essai-mac.sh CreaNote.app <dossier des captures>
set -u
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "Réservé à GitHub : cet essai tape au clavier."; exit 1; }
app=$1 out=$2 data=$(mktemp -d) ko=0
mkdir -p "$out"; cp -R tests/echantillon/. "$data"
export CREANOTE_DONNEES=$data
dit() { echo "$1"; echo "$1" >> "$out/essai.txt"; }
verifie() { if eval "$2"; then dit "ok  $1"; else dit "KO  $1"; ko=1; fi; }
touche() { osascript -e "tell application \"System Events\" to $1" 2>> "$out/journal.txt" || dit "clavier refusé : $1"; sleep "${2:-0.8}"; }
action() { touche 'keystroke "k" using command down'; touche "keystroke \"$1\"" 1; touche 'key code 36' "${2:-1.5}"; }
photo() { screencapture -x -t jpg "$out/$1.jpg" && sips -Z 900 -s formatOptions 35 "$out/$1.jpg" > /dev/null; }
lance() { "$app/Contents/MacOS/creanote" >> "$out/journal.txt" 2>&1 & pid=$!; sleep "${1:-6}"; }
ferme() { for _ in $(seq 50); do kill -0 $pid 2>/dev/null || return 0; sleep 0.1; done; return 1; }
contient() { [ "$(sqlite3 "$data/creanote.db" "SELECT count(*) FROM items WHERE body LIKE '%$1%'")" = 1 ]; }

langue() { sqlite3 "$data/creanote.db" "INSERT INTO kv(k,v) VALUES('settings','{\"lang\":\"$1\"}') ON CONFLICT(k) DO UPDATE SET v=json_set(v,'\$.lang','$1')"; }

# Le Mac de GitHub est en anglais : l'application doit l'être aussi. La suite se passe en français.
lance 10; verifie "l'application s'ouvre" "kill -0 $pid"; photo 0-anglais
touche 'keystroke "q" using command down' 0; ferme || kill $pid; langue fr
lance; photo 1-nouveautes
touche 'key code 53'; photo 2-accueil
touche 'keystroke "t"'; photo 3-taches; touche 'key code 53'
action "projet exemple" 2; photo 4-tableau
action "archiver" 3; verifie "archive enregistrée" 'ls "$HOME"/Downloads/*.creanote'
action "exporter ce" 1; photo 5-exporter
touche 'key code 36' 5; photo 6-exporte; verifie "export PDF avec une image" 'ls "$HOME"/Downloads/*.pdf'; ls -l "$HOME/Downloads" >> "$out/essai.txt"
touche 'key code 53'; action "nouvelle note" 1.5; touche 'keystroke "essai fermeture"' 0
touche 'keystroke "q" using command down' 0; verifie "⌘Q ferme l'application" ferme
verifie "⌘Q garde la note en cours" 'contient "essai fermeture"'
lance; verifie "l'application se relance" "kill -0 $pid"; photo 7-relance
action "nouvelle note" 1.5; touche 'keystroke "essai menu pomme"' 0
osascript -e 'tell application id "app.creanote.bureau" to quit' 2>> "$out/journal.txt"; ferme || kill $pid
contient "essai menu pomme" && dit "ok  fermeture par le Dock : note gardée" || dit "info  fermeture par le Dock : fin de la note perdue"
# Sauvegarde sur un disque externe : ici une image disque au format des clés USB.
image=$(mktemp -d)/essai.dmg copie="/Volumes/ESSAI/Sauvegarde CreaNote"
hdiutil create -quiet -size 200m -fs ExFAT -volname ESSAI "$image" && hdiutil attach -quiet "$image"
lance; action "reglages" 1.5
touche "click at {420, 78}" 0.5; touche 'key code 119' 1; photo 8-reglages; touche "click at {379, 198}" 3; photo 9-choix
touche 'keystroke "g" using {command down, shift down}' 1.5; touche 'keystroke "/Volumes/ESSAI"' 1.5; touche 'key code 36' 1.5; touche 'key code 36' 6; photo 10-code
verifie "sauvegarde écrite sur le disque choisi" 'ls "$copie"/tableaux/*.liste'
verifie "rien de lisible sur le disque" '[ -d "$copie/tableaux" ] && ! grep -raq "essai fermeture\|SQLite format" "$copie/tableaux" "$copie/fichiers"'
touche 'key code 53'; photo 11-active
hdiutil detach -quiet -force /Volumes/ESSAI; touche 'keystroke "q" using command down' 0; ferme || kill $pid
lance; verifie "l'application s'ouvre sans le disque" "kill -0 $pid"; verifie "le dossier n'est pas recréé" '[ ! -e "$copie" ]'
touche 'keystroke "q" using command down' 0; ferme || kill $pid
verifie "base intacte" '[ "$(sqlite3 "$data/creanote.db" "pragma integrity_check")" = ok ]'
exit $ko
