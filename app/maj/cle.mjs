// Crée la clé de signature des mises à jour dans le Trousseau de ce Mac et affiche la clé publique.
// À lancer une seule fois. La clé privée n'est ni affichée ni laissée sur le disque.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { nouvelleCle } from "./outils.mjs";

const nom = "CreaNote signature des mises à jour", lire = () => spawnSync("/usr/bin/security", ["find-generic-password", "-s", nom, "-a", "creanote", "-w"], { encoding: "utf8" });
if (lire().status === 0) { console.error("Une clé existe déjà dans le Trousseau : rien n'a été changé."); process.exit(1); }
const dossier = mkdtempSync(join(tmpdir(), "creanote-cle-"));
try {
  const { privee, publique } = nouvelleCle(dossier);
  // Par l'entrée standard, pour que la clé n'apparaisse pas dans la liste des processus.
  execFileSync("/usr/bin/security", ["-i"], { input: `add-generic-password -s "${nom}" -a creanote -w "${privee}"\n`, stdio: ["pipe", "ignore", "inherit"] });
  if (lire().stdout.trim() !== privee) throw new Error("La clé n'a pas été enregistrée correctement dans le Trousseau.");
  console.log(publique);
} finally { rmSync(dossier, { recursive: true, force: true }); }
