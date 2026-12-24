// Prépare une version pour le site : installeur, archive signée et annonce, puis met le tout en ligne.
//   node app/maj/publier.mjs CreaNote.dmg "Ce qui change, en une ou deux phrases." [--sans-deployer] [--github]
// `--github` crée aussi la version sur GitHub : installeur, mise à jour de secours et fichiers pour qui installe son propre serveur.
// À lancer sur le Mac dont le Trousseau contient la clé de signature.
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { archiver, manifeste, paire, racine, run, signer, versionDe } from "./outils.mjs";

const [dmg, notes] = process.argv.slice(2).filter((a) => !a.startsWith("--"));
if (!dmg || !notes) { console.error('Usage : node app/maj/publier.mjs CreaNote.dmg "Ce qui change" [--sans-deployer] [--github]'); process.exit(1); }
const conf = JSON.parse(readFileSync(join(racine, "app/tauri.conf.json"), "utf8")).plugins.updater, site = new URL(conf.endpoints[0]).origin;
let secours;
const pub = join(racine, "relay/public"), tmp = mkdtempSync(join(tmpdir(), "creanote-maj-")), volume = join(tmp, "volume");

run("/usr/bin/hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", volume, dmg]);
try {
  const app = join(volume, "CreaNote.app"), version = versionDe(app), nom = `CreaNote-${version}.app.tar.gz`, archive = join(tmp, nom);
  run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  archiver(app, archive);
  if (statSync(archive).size > 25 * 1024 * 1024) throw new Error("Archive de plus de 25 Mo : Cloudflare la refuserait.");
  const cle = run("/usr/bin/security", ["find-generic-password", "-s", "CreaNote signature des mises à jour", "-a", "creanote", "-w"]);
  const signature = signer(archive, version, cle);
  if (paire(signature) !== paire(conf.pubkey)) throw new Error("La clé du Trousseau n'est pas celle que l'application attend : personne ne pourrait installer cette mise à jour.");
  for (const f of readdirSync(pub)) if (/^CreaNote-.*\.app\.tar\.gz$/.test(f)) rmSync(join(pub, f));
  copyFileSync(archive, join(pub, nom));
  copyFileSync(dmg, join(pub, "CreaNote.dmg"));
  writeFileSync(join(pub, "maj.json"), manifeste(version, notes, `${site}/${nom}`, signature));
  // La même archive et la même signature, à l'adresse de secours que l'application essaie si le site ne répond pas.
  const depot = new URL(conf.endpoints[1]).pathname.split("/").slice(1, 3).join("/");
  secours = { version, depot, annonce: manifeste(version, notes, `https://github.com/${depot}/releases/download/v${version}/${nom}`, signature), nom };
  console.log(`CreaNote ${version} est prête dans relay/public.`);
} finally {
  run("/usr/bin/hdiutil", ["detach", volume, "-quiet"]);
  rmSync(tmp, { recursive: true, force: true });
}
// Sans elle, la mise en ligne retirerait CreaNote des téléphones.
if (!existsSync(join(pub, "app/index.html"))) throw new Error("La version téléphone manque dans relay/public/app : lance node telephone/fabriquer.mjs, ou prends celle de l'action GitHub.");
if (!existsSync(join(pub, "v/index.html"))) throw new Error("La page des liens web manque dans relay/public/v : elle se fabrique avec la version téléphone.");
// Le bouton « Signaler » des pages web écrit à cette adresse. Le fichier n'est pas dans le dépôt : chaque serveur a la sienne.
if (!/^[^\s@]+@[^\s@]+$/.test(existsSync(join(pub, "contact.txt")) ? readFileSync(join(pub, "contact.txt"), "utf8").trim() : "")) throw new Error("L'adresse de contact manque : écris-la dans relay/public/contact.txt.");
if (!process.argv.includes("--sans-deployer")) run("npx", ["wrangler", "deploy"], { cwd: join(racine, "relay"), stdio: "inherit" });
if (process.argv.includes("--github")) {
  const { version, depot, annonce, nom } = secours, d = mkdtempSync(join(tmpdir(), "creanote-github-"));
  try {
    writeFileSync(join(d, "maj.json"), annonce);
    run("/usr/bin/tar", ["--no-xattrs", "--no-mac-metadata", "-czf", join(d, "CreaNote-serveur.tar.gz"), "-C", pub, "app", "v"], { env: { ...process.env, COPYFILE_DISABLE: "1" } });
    run("gh", ["release", "create", `v${version}`, "--repo", depot, "--title", `CreaNote ${version}`, "--notes", notes, join(pub, "CreaNote.dmg"), join(pub, nom), join(d, "maj.json"), join(d, "CreaNote-serveur.tar.gz")], { stdio: "inherit" });
  } finally { rmSync(d, { recursive: true, force: true }); }
}
