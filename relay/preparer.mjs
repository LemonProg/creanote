// Avant la mise en ligne de son propre serveur : prend la version téléphone et la page des liens web,
// fabriquées avec chaque version de CreaNote. Ne touche à rien si elles sont déjà là.
import { execFileSync } from "node:child_process";
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const ici = fileURLToPath(new URL(".", import.meta.url)), pub = ici + "public/";
const depot = "https://github.com/LemonProg/creanote/releases/latest/download/";

if (!existsSync(pub + "app/index.html") || !existsSync(pub + "v/index.html")) {
  const r = await fetch(depot + "CreaNote-serveur.tar.gz");
  if (!r.ok) throw new Error(`Fichiers du serveur introuvables sur GitHub (${r.status}).`);
  const f = ici + "serveur.tar.gz";
  writeFileSync(f, Buffer.from(await r.arrayBuffer()));
  try { execFileSync("tar", ["-xzf", f, "-C", pub, "app", "v"]); } finally { rmSync(f); }
}
// L'installeur reste celui de GitHub : un serveur personnel n'a pas à le garder à jour.
if (!existsSync(pub + "CreaNote.dmg")) writeFileSync(pub + "_redirects", `/CreaNote.dmg ${depot}CreaNote.dmg 302\n`);
